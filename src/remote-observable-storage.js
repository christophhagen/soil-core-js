import { SoilConnectionError, SoilError, SoilTimeoutError } from "./errors.js";
import { Message, MessageType } from "./message.js";
import { checkDepth, checkLimit, checkPath, formatPath, hasPrefix } from "./path.js";
import { Sample, SampleTree } from "./sample-tree.js";
import { endOfNow, now, toSeconds } from "./time.js";
import { Value } from "./value.js";
import { WebSocketConnection } from "./websocket-connection.js";

/**
 * Connect to an observable storage over a websocket.
 *
 * The function returns immediately. Operations wait until the connection is established.
 * @param {string|URL} url The websocket URL of the server, e.g. `ws://localhost:8080/soil`
 * @param {Object} [options] The options of `WebSocketConnection` and `RemoteObservableStorage`
 * @returns {RemoteObservableStorage}
 */
export function connect(url, options = {}) {
    const connection = new WebSocketConnection(url, options);
    const storage = new RemoteObservableStorage(connection, options);
    connection.open();
    return storage;
}

/**
 * The status of a connection:
 * - `connecting`: The connection is (re-)established, operations wait for the connection
 * - `connected`: The connection is open
 * - `closed`: The connection was closed permanently, all operations fail
 * @typedef {"connecting"|"connected"|"closed"} ConnectionStatus
 */

/**
 * Access a remote storage, and observe changes to the data.
 *
 * The remote component is expected to be a `HostedObservableStorage`.
 * When the connection is lost, all subscriptions are restored after reconnecting.
 */
export class RemoteObservableStorage {

    /** The connection to the remote */
    connection;

    #requestTimeout;
    #unsubscribeDelay;

    /** @type {ConnectionStatus} */
    #status = "connecting";
    /** @type {Error|null} */
    #error = null;
    #statusCallbacks = new Set();

    #lastRequestId = 0;
    /** All operations waiting for a response, or to be sent (in order), by their id. @type {Map<number, Operation>} */
    #operations = new Map();
    /** The ids of operations that timed out, to ignore late responses */
    #expiredIds = new Set();

    /** The subscriptions, with their path as the key. @type {Map<string, Subscription>} */
    #subscriptions = new Map();

    /**
     * Use a connection to access a remote storage.
     * @param {WebSocketConnection} connection The connection, which should not be opened yet.
     *   It reports errors (e.g. of the authentication) as the second argument of `didClose`.
     * @param {Object} [options]
     * @param {number} [options.requestTimeout] The number of seconds to wait for each operation, including the time to connect (default: 30)
     * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription without observers (default: 1)
     */
    constructor(connection, { requestTimeout = 30, unsubscribeDelay = 1 } = {}) {
        this.connection = connection;
        this.#requestTimeout = requestTimeout;
        this.#unsubscribeDelay = unsubscribeDelay;
        connection.setReceiver({
            didOpen: () => this.#didOpen(),
            didClose: (willReconnect, error) => this.#didClose(willReconnect, error),
            didReceive: (message) => this.#didReceive(message),
        });
    }

    // MARK: Connection

    /** @returns {ConnectionStatus} */
    get status() {
        return this.#status;
    }

    /**
     * The reason why the last connection attempt failed, e.g. a `SoilAuthenticationError`, or `null`.
     * @returns {Error|null}
     */
    get error() {
        return this.#error;
    }

    /**
     * Get notified about the current status, and all changes to it.
     * @param {(status: ConnectionStatus, error: Error|null) => void} callback
     *   Called with the status, and the reason why the last connection attempt failed (see `error`).
     *   Also called for each failed attempt with an error, e.g. when the authentication timed out.
     * @returns {() => void} A function to stop notifications
     */
    onStatus(callback) {
        const entry = { callback };
        this.#statusCallbacks.add(entry);
        notify(callback, this.#status, this.#error);
        return () => { this.#statusCallbacks.delete(entry); };
    }

    /** Close the connection. All pending operations fail, and observers receive no further updates. */
    close() {
        this.connection.close();
        // The connection doesn't notify if it was not opened
        this.#didClose(false);
    }

    #setStatus(status, error = null) {
        if (status === this.#status && error === null) return;
        // Keep the reason for closing
        if (this.#status === "closed") return;
        this.#status = status;
        this.#error = error;
        for (const { callback } of [...this.#statusCallbacks]) {
            notify(callback, status, error);
        }
    }

    /** The error for operations after the connection was closed, with the reason for closing as the cause */
    #closedError() {
        const reason = this.#error ? `: ${this.#error.message}` : "";
        return new SoilConnectionError(`The connection is closed${reason}`, { cause: this.#error ?? undefined });
    }

    #didOpen() {
        // Restore subscriptions first, so that no changes are missed by subsequent reads
        for (const { path, depth } of this.#subscriptions.values()) {
            this.connection.send(Message.include(path, depth));
        }
        for (const operation of [...this.#operations.values()]) {
            this.#send(operation);
        }
        this.#setStatus("connected");
    }

    #didClose(willReconnect, error = null) {
        this.#expiredIds.clear();
        for (const operation of [...this.#operations.values()]) {
            if (!willReconnect) {
                this.#fail(operation, error ?? new SoilConnectionError("The connection was closed"));
            } else if (operation.message.type === MessageType.request) {
                // Reading is repeated after reconnecting
                operation.reset();
            } else if (operation.isSent) {
                // Unknown if the data arrived, so don't repeat
                this.#fail(operation, new SoilConnectionError("The connection was lost before the operation was confirmed"));
            }
        }
        if (!willReconnect) {
            for (const subscription of this.#subscriptions.values()) {
                clearTimeout(subscription.removalTimer);
            }
            this.#subscriptions.clear();
        }
        this.#setStatus(willReconnect ? "connecting" : "closed", error);
    }

    #didReceive(message) {
        if (message.type !== MessageType.data) return;
        if (message.id !== null) {
            const operation = this.#operations.get(message.id);
            if (operation) {
                if (operation.update(message)) this.#complete(operation);
                return;
            }
            if (this.#expiredIds.has(message.id)) return;
        }
        this.#distribute(message);
    }

    // MARK: Operations

    /**
     * Send a message once connected, and wait for the response.
     * @param {(id: number|null) => Message} createMessage Creates the message (again) when it is sent
     * @param {Object} [options]
     * @returns {Promise<SampleTree|undefined>}
     */
    #perform(createMessage, { timeout = this.#requestTimeout, acknowledge = true } = {}) {
        return new Promise((resolve, reject) => {
            if (this.#status === "closed") throw this.#closedError();
            this.#lastRequestId += 1;
            const id = this.#lastRequestId;
            const operation = new Operation(id, () => createMessage(acknowledge ? id : null), resolve, reject);
            // Longer delays overflow and expire immediately
            if (timeout * 1000 < 2 ** 31) {
                operation.timer = setTimeout(() => this.#didTimeOut(operation), timeout * 1000);
            }
            this.#operations.set(id, operation);
            if (this.#status === "connected") this.#send(operation);
        });
    }

    #send(operation) {
        // A callback may have closed the connection or finished the operation in the meantime
        if (!this.#operations.has(operation.id) || operation.isSent) return;
        try {
            operation.message = operation.createMessage();
            this.connection.send(operation.message);
        } catch (error) {
            // If the socket is closing, then keep the operation until reconnected
            if (!(error instanceof SoilConnectionError)) this.#fail(operation, error);
            return;
        }
        operation.isSent = true;
        if (operation.message.id === null) this.#complete(operation);
    }

    #complete(operation) {
        this.#remove(operation);
        operation.resolve(operation.result);
    }

    #fail(operation, error) {
        this.#remove(operation);
        operation.reject(error);
    }

    #remove(operation) {
        clearTimeout(operation.timer);
        this.#operations.delete(operation.id);
    }

    #didTimeOut(operation) {
        if (operation.isSent) this.#expiredIds.add(operation.id);
        const { type, path } = operation.message;
        this.#fail(operation, new SoilTimeoutError(`The ${type} operation for ${formatPath(path)} timed out`));
    }

    // MARK: Reading

    /**
     * Read the data at a path and below, within an interval.
     *
     * If `from` is later than `to`, or only `to` is set, then `limit` selects the newest samples, otherwise the oldest.
     * The samples in the result are always sorted by time, with the oldest first.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.from] The start of the interval (exclusive, default: beginning of time)
     * @param {import("./time.js").Timestamp} [options.to] The end of the interval (inclusive, default: end of time)
     * @param {number|null} [options.depth] The number of levels below the path to include (default: all)
     * @param {number} [options.limit] The maximum number of samples for each node
     * @param {number} [options.timeout] The number of seconds to wait for the response
     * @returns {Promise<SampleTree>}
     * @throws {SoilTimeoutError} if not all data was received in time
     * @throws {SoilConnectionError} if the connection was closed
     */
    async tree(path, { from, to, depth, limit, timeout } = {}) {
        const interval = { from: toSeconds(from), to: toSeconds(to) };
        return this.#read(path, () => interval, { depth, limit, timeout });
    }

    /** Read data, with the interval determined when the request is sent */
    async #read(path, interval, { depth, limit, timeout }) {
        path = checkPath(path);
        depth = checkDepth(depth);
        limit = checkLimit(limit);
        return this.#perform((id) => Message.request(path, { ...interval(), depth, limit, id }), { timeout });
    }

    /**
     * Read the current values at a path and below.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] The options `depth` and `timeout`, see `tree()`
     * @returns {Promise<SampleTree>}
     */
    async currentTree(path, { depth, timeout } = {}) {
        return this.#read(path, () => ({ to: endOfNow() }), { limit: 1, depth, timeout });
    }

    /**
     * Read the samples of a single path.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] The options `from`, `to`, `limit` and `timeout`, see `tree()`
     * @returns {Promise<Sample[]>} The samples, oldest first
     */
    async samples(path, { from, to, limit, timeout } = {}) {
        return (await this.tree(path, { from, to, limit, timeout, depth: 0 })).samples;
    }

    /**
     * Read the newest sample of a single path.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.before] Read the sample at or before this time (default: current time)
     * @param {number} [options.timeout] The number of seconds to wait for the response
     * @returns {Promise<Sample|null>}
     */
    async currentSample(path, { before, timeout } = {}) {
        const end = toSeconds(before);
        const tree = await this.#read(path, () => ({ to: end ?? endOfNow() }), { limit: 1, depth: 0, timeout });
        return tree.newestSample;
    }

    /**
     * Read the newest value of a single path.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] See `currentSample()`
     * @returns {Promise<Value|null>}
     */
    async currentValue(path, options) {
        return (await this.currentSample(path, options))?.value ?? null;
    }

    // MARK: Writing

    /**
     * Write a value.
     * @param {import("./path.js").Path} path
     * @param {*} value The value, converted using `Value.from()`
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.time] The timestamp of the value (default: determined by the remote)
     * @param {number} [options.timeout] The number of seconds to wait for the confirmation
     * @param {boolean} [options.acknowledge] Wait until the remote confirms that the data was received (default: `true`)
     * @returns {Promise<void>}
     * @throws {SoilTimeoutError} if the operation was not confirmed in time
     * @throws {SoilConnectionError} if the connection was lost
     */
    async write(path, value, { time, ...options } = {}) {
        await this.writeTree(path, SampleTree.value(value, time), options);
    }

    /**
     * Write multiple samples to a single path.
     * @param {import("./path.js").Path} path
     * @param {Iterable<Sample>} samples
     * @param {Object} [options] The options `timeout` and `acknowledge`, see `write()`
     * @returns {Promise<void>}
     */
    async writeSamples(path, samples, options) {
        await this.writeTree(path, new SampleTree(samples), options);
    }

    /**
     * Write data to a path and below.
     * @param {import("./path.js").Path} path
     * @param {SampleTree|Object} tree The data, converted using `SampleTree.from()`
     * @param {Object} [options] The options `time` (if not part of the tree), `timeout` and `acknowledge`, see `write()`
     * @returns {Promise<void>}
     */
    async writeTree(path, tree, { time, timeout, acknowledge } = {}) {
        path = checkPath(path);
        tree = SampleTree.from(tree, toSeconds(time));
        await this.#perform((id) => Message.tree(tree, path, { id }), { timeout, acknowledge });
    }

    /**
     * Delete data at a path and below.
     *
     * Observers are not notified about deleted data.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.from] The start of the interval (exclusive, default: beginning of time)
     * @param {import("./time.js").Timestamp} [options.to] The end of the interval (inclusive, default: end of time)
     * @param {number|null} [options.depth] The number of levels below the path to delete (default: all)
     * @param {number} [options.timeout] The number of seconds to wait for the confirmation
     * @param {boolean} [options.acknowledge] Wait until the remote confirms the deletion (default: `true`)
     * @returns {Promise<void>}
     */
    async delete(path, { from, to, depth, timeout, acknowledge } = {}) {
        const interval = { from: toSeconds(from), to: toSeconds(to) };
        path = checkPath(path);
        depth = checkDepth(depth);
        await this.#perform((id) => Message.delete(path, { ...interval, depth, id }), { timeout, acknowledge });
    }

    // MARK: Observation

    /**
     * Get notified about new data at a path and below.
     *
     * Only data received after the call is provided, use `watch()` to include the current value.
     * @param {import("./path.js").Path} path
     * @param {(tree: SampleTree, path: import("./path.js").Path) => void} callback
     *   Called with the new data, and the path of the root of the tree.
     *   Samples without a timestamp are from the current time.
     * @param {Object} [options]
     * @param {number|null} [options.depth] The number of levels below the path to observe (default: all)
     * @returns {() => void} A function to stop the observation
     */
    observe(path, callback, { depth } = {}) {
        path = checkPath(path);
        depth = checkDepth(depth);
        if (typeof callback !== "function") throw new TypeError("The callback must be a function");
        if (this.#status === "closed") throw this.#closedError();

        const key = JSON.stringify(path);
        let subscription = this.#subscriptions.get(key);
        const isNew = !subscription;
        if (isNew) {
            subscription = { path, depth, observers: new Set(), removalTimer: null };
            this.#subscriptions.set(key, subscription);
        }
        clearTimeout(subscription.removalTimer);

        // Only a single rule is needed for a path, which must cover the depths of all observers
        const isWider = !isNew && subscription.depth !== null && (depth === null || depth > subscription.depth);
        if (isWider) subscription.depth = depth;
        if ((isNew || isWider) && this.#status === "connected") this.#sendRule(Message.include(path, depth));

        const observer = { callback, depth };
        subscription.observers.add(observer);
        return () => {
            if (!subscription.observers.delete(observer) || subscription.observers.size > 0) return;
            if (this.#subscriptions.get(key) !== subscription) return;
            // Keep the rule for a while, in case that the path is observed again (e.g. when views are replaced)
            subscription.removalTimer = setTimeout(() => {
                this.#subscriptions.delete(key);
                // Only delete the rules at the exact path
                if (this.#status === "connected") this.#sendRule(Message.deleteRules(path, 0));
            }, this.#unsubscribeDelay * 1000);
        };
    }

    /**
     * Get the current value of a single path, and all changes to it.
     * @param {import("./path.js").Path} path
     * @param {(sample: Sample|null) => void} callback Called with the current sample, or `null` if there is none.
     *   Samples older than the current one are ignored.
     * @param {Object} [options]
     * @param {(error: Error) => void} [options.onError] Called when the initial value can't be read (default: log the error)
     * @returns {() => void} A function to stop watching
     */
    watch(path, callback, options = {}) {
        let newestTime = null; // Only set from timestamps provided by the remote
        let hasUpdate = false;
        return this.#load(path, {
            ...options,
            willLoad: () => { hasUpdate = false; },
            load: () => this.currentSample(path),
            didLoad: (sample) => {
                // The result may be older than changes received in the meantime
                if (hasUpdate && (sample === null || newestTime === null || sample.time <= newestTime)) return;
                newestTime = sample?.time ?? null;
                callback(sample);
            },
            didReceive: (samples) => {
                const sample = samples.at(-1);
                if (sample.time !== null) {
                    if (newestTime !== null && sample.time < newestTime) return;
                    newestTime = sample.time;
                }
                hasUpdate = true;
                callback(sample.withTimeSet());
            },
        });
    }

    /**
     * Get the recent samples of a single path, and all changes to it.
     * @param {import("./path.js").Path} path
     * @param {(samples: readonly Sample[]) => void} callback Called with all samples (oldest first), initially and when new samples arrive
     * @param {Object} [options]
     * @param {number} [options.duration] The age of the oldest sample to include, in seconds (default: unlimited)
     * @param {number} [options.limit] The maximum number of samples (default: 1000)
     * @param {(error: Error) => void} [options.onError] Called when the initial samples can't be read (default: log the error)
     * @returns {() => void} A function to stop watching
     */
    watchSamples(path, callback, { duration = Infinity, limit = 1000, ...options } = {}) {
        let samples = [];
        let received = null; // Samples that arrive while loading
        const update = () => {
            const start = now() - duration;
            samples = samples.sort(Sample.compare).filter(({ time }) => time > start).slice(-limit);
            callback([...samples]);
        };
        return this.#load(path, {
            ...options,
            willLoad: () => { received ??= []; },
            load: () => {
                const to = endOfNow();
                // Reverse interval, to select the newest samples
                return this.samples(path, duration === Infinity ? { to, limit } : { from: to, to: to - duration, limit });
            },
            didLoad: (loaded) => {
                // Changes may already be part of the result
                const additional = received.filter((sample) => !loaded.some((other) => other.equals(sample)));
                received = null;
                samples = [...loaded, ...additional];
                update();
            },
            didFail: () => {
                samples = [...samples, ...received];
                received = null;
                update();
            },
            didReceive: (newSamples) => {
                if (received) {
                    // Samples without time are stored before they are distributed, so they are part of the result.
                    // They can't be identified there, since the time of the stored sample is unknown.
                    received.push(...newSamples.filter(({ time }) => time !== null));
                    return;
                }
                samples = [...samples, ...newSamples.map((sample) => sample.withTimeSet())];
                update();
            },
        });
    }

    /**
     * Observe a single path, and load the existing data initially, and each time the connection is established.
     */
    #load(path, { willLoad, load, didLoad, didFail, didReceive, onError = logError }) {
        path = checkPath(path);
        let isActive = true;
        let attempt = 0;
        const stopObserving = this.observe(path, (tree) => {
            if (isActive && tree.samples.length > 0) didReceive(tree.samples);
        }, { depth: 0 });
        const reload = async () => {
            attempt += 1;
            const current = attempt;
            willLoad();
            let result;
            try {
                result = await load();
            } catch (error) {
                if (isActive && current === attempt && this.#status !== "closed") {
                    if (didFail) notify(didFail);
                    notify(onError, error);
                }
                return;
            }
            if (isActive && current === attempt) notify(didLoad, result);
        };
        const stopStatus = this.onStatus((status) => {
            // A previous load may still be pending, but it ends at the time when it was started
            if (status === "connected") reload();
        });
        return () => {
            isActive = false;
            stopStatus();
            stopObserving();
        };
    }

    #sendRule(message) {
        try {
            this.connection.send(message);
        } catch (error) {
            // Rules are restored after reconnecting
            if (!(error instanceof SoilConnectionError)) throw error;
        }
    }

    /** Forward received data to all matching observers */
    #distribute(message) {
        for (const { path, observers } of [...this.#subscriptions.values()]) {
            for (const observer of [...observers]) {
                const match = select(message, path, observer.depth);
                // Check if the observer was removed by another callback
                if (match && observers.has(observer)) notify(observer.callback, match.tree, match.path);
            }
        }
    }
}

/**
 * Select the part of a message that matches an observed path.
 * @returns {{tree: SampleTree, path: string[]}|null}
 */
function select(message, path, depth) {
    let tree = message.data;
    let treePath = message.path;
    if (hasPrefix(path, message.path)) {
        // The observed path is part of the tree
        tree = tree.node(path.slice(message.path.length));
        treePath = path;
    } else if (!hasPrefix(message.path, path)) {
        return null;
    }
    const remainingDepth = depth === null ? null : depth - (treePath.length - path.length);
    if (!tree || (remainingDepth !== null && remainingDepth < 0)) return null;
    const limited = tree.limited(remainingDepth);
    return limited.isEmpty ? null : { tree: limited, path: [...treePath] };
}

/**
 * @typedef {Object} Subscription
 * @property {string[]} path
 * @property {number|null} depth The depth of the rule
 * @property {Set<{callback: Function, depth: number|null}>} observers
 * @property {*} removalTimer
 */

/** An operation waiting to be sent, or for a response */
class Operation {

    isSent = false;
    timer = null;

    /** The received data */
    #tree = new SampleTree();
    #receivedMessages = 0;
    /** @type {number|null} */
    #expectedMessages = null;

    constructor(id, createMessage, resolve, reject) {
        this.id = id;
        this.createMessage = createMessage;
        this.message = createMessage();
        this.resolve = resolve;
        this.reject = reject;
    }

    /** Discard all data, to send the operation again */
    reset() {
        this.isSent = false;
        this.#tree = new SampleTree();
        this.#receivedMessages = 0;
        this.#expectedMessages = null;
    }

    /** The requested data, or `undefined` if the operation is not a request */
    get result() {
        return this.message.type === MessageType.request ? this.#tree : undefined;
    }

    /**
     * Process a response.
     * @returns {boolean} `true`, if the operation is complete
     */
    update(response) {
        // All other operations are confirmed by a single message
        if (this.message.type !== MessageType.request) return true;

        const { path, depth } = this.message;
        // Ignore data that was not requested
        if (!hasPrefix(response.path, path)) return false;
        const relativePath = response.path.slice(path.length);
        if (depth !== null && relativePath.length > depth) return false;

        // The count should be the same for all messages, otherwise use the highest
        if (response.count !== null) {
            this.#expectedMessages = Math.max(response.count, this.#expectedMessages ?? 0);
        }
        this.#receivedMessages += 1;
        this.#tree.merge(response.data, relativePath);
        return this.#receivedMessages === this.#expectedMessages;
    }
}

/** Call a function provided by the user, without interrupting the library on errors */
function notify(callback, ...args) {
    try {
        callback(...args);
    } catch (error) {
        console.error("SOIL: Error in callback", error);
    }
}

function logError(error) {
    console.error(error instanceof SoilError ? `SOIL: ${error.message}` : error);
}
