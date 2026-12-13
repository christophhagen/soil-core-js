import { checkReceiver, checkRequest, checkRule, withStorageFunctions } from "./components.js";
import { SoilConnectionError, SoilError, SoilTimeoutError } from "./errors.js";
import { getDefaultLogger } from "./log.js";
import { Message, MessageType } from "./message.js";
import { checkDepth, checkPath, formatPath, hasPrefix } from "./path.js";
import { PathRules } from "./path-rules.js";
import { SampleTree, uniqueSamples } from "./sample-tree.js";
import { endOfNow, now } from "./time.js";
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
 * A connection to a remote component, which exchanges messages.
 *
 * Implemented by `WebSocketConnection`, `LocalConnection`, `StreamConnection` and `DataMessageSplitter`.
 * @typedef {Object} MessageConnection
 * @property {(message: Message) => (void|Promise<void>)} send Send a message.
 *   Throws (or rejects with) a `SoilConnectionError` if the connection is not open.
 * @property {(receiver: import("./websocket-connection.js").ConnectionReceiver) => void} setReceiver Set the handler of received messages and status changes
 * @property {() => void} close Close the connection permanently
 * @property {boolean} [isOpen] Indicate that messages can be sent
 * @property {() => void} [retry] Connect immediately, instead of waiting for the next attempt after a failure
 */

// Functions shared by the base class and the mixins, which are not part of the public interface
const perform = Symbol("perform");
const restore = Symbol("restore");
const didReceiveData = Symbol("didReceiveData");
const didStop = Symbol("didStop");
const sendRule = Symbol("sendRule");

/**
 * The base of all components that access a remote component over a connection.
 *
 * Operations wait until the connection is established, and are sent again after reconnecting if they were not completed.
 * Data messages without `id` are processed by the subclass. Responses to requests (with an `id`) are matched to the requests.
 */
export class RemoteComponent {

    /** The connection to the remote */
    connection;

    #requestTimeout;
    /** @type {import("./log.js").Logger|null} */
    #logger;

    /** @type {ConnectionStatus} */
    #status = "connecting";
    /** @type {Error|null} */
    #error = null;
    #statusCallbacks = new Set();
    /** Indicate that the connection is open, which is already the case while restoring the state */
    #isOpen = false;

    #lastRequestId = 0;
    /**
     * All operations waiting to be sent (in order), and requests waiting for their response, by their id.
     * Only requests have responses, all other operations are finished once sent.
     * @type {Map<number, Operation>}
     */
    #operations = new Map();

    /**
     * Use a connection to access a remote component.
     * @param {MessageConnection} connection The connection, which should not be opened yet.
     *   It reports errors (e.g. of the authentication) as the second argument of `didClose`.
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] The number of seconds to wait for each operation, including the time to connect (default: 30, `null`: no limit).
     *   Requests deliver the data received so far once the time is up, other operations fail if they could not be sent.
     * @param {import("./log.js").Logger} [options.logger] The logger for errors in callbacks and receivers (default: the default logger)
     */
    constructor(connection, { requestTimeout = 30, logger = null } = {}) {
        this.connection = connection;
        this.#requestTimeout = requestTimeout;
        this.#logger = logger;
        connection.setReceiver({
            didOpen: () => this.#didOpen(),
            didClose: (willReconnect, error) => this.#didClose(willReconnect, error),
            didReceive: (message) => this.#didReceive(message),
        });
        // Connections that are already open don't notify.
        // Deferred, so that the fields of subclasses are initialized.
        queueMicrotask(() => {
            if (connection.isOpen === true && !this.#isOpen) this.#didOpen();
        });
    }

    // MARK: Connection

    /** The logger for errors in callbacks and receivers */
    get logger() {
        return this.#logger ?? getDefaultLogger();
    }

    /** @returns {ConnectionStatus} */
    get status() {
        return this.#status;
    }

    /**
     * The reason why the last connection attempt failed, or `null`:
     * a `SoilAuthenticationError`, or a `SoilConnectionError` that describes how the websocket was closed.
     * @returns {Error|null}
     */
    get error() {
        return this.#error;
    }

    /**
     * Get notified about the current status, and all changes to it.
     * @param {(status: ConnectionStatus, error: Error|null) => void} callback
     *   Called with the status, and the reason why the last connection attempt failed (see `error`).
     *   Also called for each failed attempt with an error, e.g. when the server is unreachable, or the authentication timed out.
     * @returns {() => void} A function to stop notifications
     */
    onStatus(callback) {
        const entry = { callback };
        this.#statusCallbacks.add(entry);
        notify(this.logger, callback, this.#status, this.#error);
        return () => { this.#statusCallbacks.delete(entry); };
    }

    /**
     * Connect immediately, instead of waiting for the next attempt after a failure (e.g. when the user asks to retry).
     * Only has an effect for connections that support it, like `WebSocketConnection`.
     */
    retry() {
        if (this.#status === "connecting") this.connection.retry?.();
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
            notify(this.logger, callback, status, error);
        }
    }

    /** The error for operations after the connection was closed, with the reason for closing as the cause */
    closedError() {
        const reason = this.#error ? `: ${this.#error.message}` : "";
        return new SoilConnectionError(`The connection is closed${reason}`, { cause: this.#error ?? undefined });
    }

    #didOpen() {
        if (this.#status === "closed") return;
        this.#isOpen = true;
        // Restore subscriptions first, so that no changes are missed by subsequent reads
        this[restore]();
        for (const operation of [...this.#operations.values()]) {
            this.#send(operation);
        }
        this.#setStatus("connected");
    }

    #didClose(willReconnect, error = null) {
        if (this.#status === "closed") return;
        this.#isOpen = false;
        for (const operation of [...this.#operations.values()]) {
            if (!willReconnect) {
                this.#fail(operation, error ?? new SoilConnectionError("The connection was closed"));
            } else {
                // Requests waiting for a response are repeated after reconnecting, with the same id
                operation.reset();
            }
        }
        if (!willReconnect) this[didStop]();
        this.#setStatus(willReconnect ? "connecting" : "closed", error);
    }

    #didReceive(message) {
        if (message.type !== MessageType.data) return;
        if (message.id === null) {
            // Data messages without an id are not responses
            this[didReceiveData](message);
            return;
        }
        // Responses that don't belong to an outstanding request (e.g. after a timeout, or exceeding the count) are dropped
        const operation = this.#operations.get(message.id);
        if (operation?.isSent && operation.message.id === message.id && operation.update(message)) {
            this.#complete(operation);
        }
    }

    /** Restore the state of the remote after connecting, before other operations are sent */
    [restore]() {}

    /** Process a data message that is not a response */
    [didReceiveData](_message) {}

    /** The connection was closed permanently */
    [didStop]() {}

    /**
     * Send a subscription message, which is restored after reconnecting if it can't be sent.
     * @returns {boolean} `true` if the message was passed to the connection
     */
    [sendRule](message) {
        if (!this.#isOpen) return false;
        try {
            const result = this.connection.send(message);
            result?.catch?.(() => {});
            return true;
        } catch (error) {
            if (!(error instanceof SoilConnectionError)) throw error;
            return false;
        }
    }

    // MARK: Operations

    /**
     * Send a message once connected, and wait for the response of a request.
     * @param {(id: number) => Message} createMessage Creates the message (again) when it is sent.
     *   Only requests use the id, all other messages have no response.
     * @param {Object} [options]
     * @returns {Promise<SampleTree|undefined>}
     */
    [perform](createMessage, { timeout = this.#requestTimeout } = {}) {
        return new Promise((resolve, reject) => {
            // `null` means no timeout, as for unlimited depths and limits
            timeout ??= Infinity;
            if (typeof timeout !== "number" || !(timeout >= 0)) {
                throw new TypeError("A timeout must be a non-negative number of seconds, or null for no timeout");
            }
            if (this.#status === "closed") throw this.closedError();
            this.#lastRequestId += 1;
            const id = this.#lastRequestId;
            const operation = new Operation(id, () => createMessage(id), resolve, reject);
            // Longer delays overflow and expire immediately
            if (timeout * 1000 < 2 ** 31) {
                operation.timer = setTimeout(() => this.#didTimeOut(operation), timeout * 1000);
            }
            this.#operations.set(id, operation);
            if (this.#status === "connected") this.#send(operation);
        });
    }

    async #send(operation) {
        // A callback may have closed the connection or finished the operation in the meantime
        if (!this.#operations.has(operation.id) || operation.isSent) return;
        operation.isSent = true;
        try {
            operation.message = operation.createMessage();
            await this.connection.send(operation.message);
        } catch (error) {
            operation.isSent = false;
            // If the connection is closing, then keep the operation until reconnected
            if (!(error instanceof SoilConnectionError)) this.#fail(operation, error);
            return;
        }
        // SOIL has no acknowledgements, so only requests wait for a response
        if (operation.message.type !== MessageType.request) this.#complete(operation);
    }

    #complete(operation) {
        if (!this.#remove(operation)) return;
        operation.resolve(operation.result);
    }

    #fail(operation, error) {
        if (!this.#remove(operation)) return;
        operation.reject(error);
    }

    #remove(operation) {
        clearTimeout(operation.timer);
        return this.#operations.delete(operation.id);
    }

    #didTimeOut(operation) {
        if (operation.isSent && operation.message.type === MessageType.request) {
            // The response is incomplete, so deliver the data received so far. Later responses are dropped.
            this.#complete(operation);
            return;
        }
        const { type, path } = operation.message;
        this.#fail(operation, new SoilTimeoutError(`The ${type} operation for ${formatPath(path)} could not be sent in time`));
    }
}

// MARK: Storage

/**
 * The functions of `RemoteStorage`.
 * @typedef {import("./components.js").StorageFunctions & {
 *   tree(path: import("./path.js").Path, options?: import("./components.js").RequestOptions & {timeout?: number|null}): Promise<SampleTree>,
 *   accept(tree: SampleTree, path?: import("./path.js").Path, options?: {timeout?: number|null}): Promise<void>,
 *   delete(path: import("./path.js").Path, options?: import("./components.js").RequestOptions & {timeout?: number|null}): Promise<void>,
 * }} RemoteStorageFunctions
 */

/**
 * The functions of `RemoteObservable`.
 * @typedef {Object} RemoteObservableFunctions
 * @property {PathRules} rules A copy of the current subscription rules
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} include
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} exclude
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} deleteRules
 * @property {(path: import("./path.js").Path) => boolean} isSubscribed
 * @property {(tree: SampleTree, path?: import("./path.js").Path) => SampleTree|null} reduce
 * @property {(receiver: import("./components.js").Receiver|null) => void} setReceiver
 * @property {() => import("./components.js").Receiver|null} getReceiver
 * @property {(path: import("./path.js").Path, callback: (tree: SampleTree, path: import("./path.js").Path) => void, options?: {depth?: number|null}) => () => void} observe
 *   Get notified about new data at a path and below
 */

/**
 * The functions to watch single paths of `RemoteObservableStorage`.
 * @typedef {Object} WatchingFunctions
 * @property {(path: import("./path.js").Path, callback: (sample: import("./sample-tree.js").Sample|null) => void, options?: {onError?: (error: Error) => void}) => () => void} watch
 *   Get the current sample of a single path (or `null`), and all changes to it
 * @property {(path: import("./path.js").Path, callback: (samples: readonly import("./sample-tree.js").Sample[]) => void, options?: {duration?: number, limit?: number, onError?: (error: Error) => void}) => () => void} watchSamples
 *   Get the recent samples of a single path (oldest first), and all changes
 */

/**
 * Add reading, writing and deleting to a remote component.
 * @template {new (...args: any[]) => RemoteComponent} T
 * @param {T} Base
 * @returns {T & (new (...args: any[]) => RemoteStorageFunctions)}
 */
function withRemoteStorage(Base) {
    return class extends withStorageFunctions(Base) {

        /**
         * Read the data at a path and below, within an interval.
         *
         * If `from` is not set, or later than `to`, then `limit` selects the newest samples, otherwise the oldest.
         * The samples in the result are always sorted by time, with the oldest first.
         * With a `limit` of `0`, the result contains the existing nodes without samples.
         *
         * The data received after the `timeout` is returned, even if the response is incomplete.
         * Samples that were not requested (e.g. at other paths, or outside of the interval) are dropped.
         * @param {import("./path.js").Path} path
         * @param {Object} [options]
         * @param {import("./time.js").Timestamp} [options.from] The start of the interval (exclusive, default: beginning of time)
         * @param {import("./time.js").Timestamp} [options.to] The end of the interval (inclusive, default: end of time)
         * @param {number|null} [options.depth] The number of levels below the path to include (default: all)
         * @param {number} [options.limit] The maximum number of samples for each node
         * @param {number|null} [options.timeout] The number of seconds to wait for the response
         * @returns {Promise<SampleTree>}
         * @throws {SoilTimeoutError} if the request could not be sent in time
         * @throws {SoilConnectionError} if the connection was closed
         */
        async tree(path, { timeout, ...options } = {}) {
            const { from, to, depth, limit } = checkRequest(options);
            path = checkPath(path);
            return this[perform]((id) => Message.request(path, { from, to, depth, limit, id }), { timeout });
        }

        /**
         * Send data to the remote.
         *
         * SOIL has no acknowledgements, so the returned promise resolves once the data is sent, not when it's stored by the remote.
         * Read the data afterwards, or observe it, to confirm the change.
         * @param {SampleTree} tree
         * @param {import("./path.js").Path} [path]
         * @param {Object} [options]
         * @param {number|null} [options.timeout] The number of seconds to wait until the data is sent, including the time to connect
         * @returns {Promise<void>}
         * @throws {SoilTimeoutError} if the data could not be sent in time
         * @throws {SoilConnectionError} if the connection was closed
         */
        async accept(tree, path = [], { timeout } = {}) {
            if (!(tree instanceof SampleTree)) throw new TypeError("Expected a SampleTree");
            path = checkPath(path);
            await this[perform](() => Message.tree(tree, path), { timeout });
        }

        /**
         * Delete data at a path and below.
         *
         * The samples are selected in the same way as by `tree()`, e.g. a `limit` of `1` without interval deletes the newest sample of each node.
         * Observers are not notified about deleted data.
         * Deletions have no response, so the returned promise resolves once the deletion is sent, see `accept()`.
         * @param {import("./path.js").Path} path
         * @param {Object} [options] The options `from`, `to`, `depth` and `limit` (see `tree()`), and `timeout` (see `accept()`)
         * @returns {Promise<void>}
         */
        async delete(path, { timeout, ...options } = {}) {
            const { from, to, depth, limit } = checkRequest(options);
            path = checkPath(path);
            await this[perform](() => Message.delete(path, { from, to, depth, limit }), { timeout });
        }
    };
}

// MARK: Observable

/**
 * Add subscriptions to a remote component.
 * @template {new (...args: any[]) => RemoteComponent} T
 * @param {T} Base
 * @returns {T & (new (...args: any[]) => RemoteObservableFunctions)}
 */
function withRemoteObservable(Base) {
    return class extends Base {

        #unsubscribeDelay;

        /** The subscription rules, as sent to the remote */
        #rules = new PathRules();

        /** @type {import("./components.js").Receiver|null} */
        #receiver = null;

        /** The subscriptions of `observe()`, with their path as the key. @type {Map<string, Subscription>} */
        #subscriptions = new Map();

        /**
         * Indicate that rules were deleted while the connection was interrupted.
         * Restoring only sends the remaining rules, so the remote may still have the deleted ones,
         * if it keeps its state while the connection is interrupted (e.g. a `LocalConnection` or a stream).
         */
        #hasUnsentDeletions = false;

        /**
         * @param {MessageConnection} connection
         * @param {Object} [options] The options of `RemoteComponent`, and:
         * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription of `observe()` without observers (default: 1)
         */
        constructor(connection, options = {}) {
            super(connection, options);
            this.#unsubscribeDelay = options.unsubscribeDelay ?? 1;
        }

        /** A copy of the current subscription rules */
        get rules() {
            return this.#rules.copy();
        }

        // MARK: Rules

        /**
         * Include a path in the subscription, so that changes are sent to the receiver (see `setReceiver()`).
         *
         * The rules are restored after reconnecting.
         * @param {import("./path.js").Path} path
         * @param {number|null} [depth] The number of levels below the path (default: all)
         * @returns {Promise<void>} Resolves once the rule is sent, or immediately if not connected
         */
        async include(path, depth = null) {
            [path, depth] = checkRule(path, depth);
            this.#rules.include(path, depth);
            this[sendRule](Message.include(path, depth));
        }

        /**
         * Exclude a path from the subscription.
         * @param {import("./path.js").Path} path
         * @param {number|null} [depth] The number of levels below the path (default: all)
         * @returns {Promise<void>}
         */
        async exclude(path, depth = null) {
            [path, depth] = checkRule(path, depth);
            this.#rules.exclude(path, depth);
            this[sendRule](Message.exclude(path, depth));
        }

        /**
         * Delete the subscription rules at a path and below.
         *
         * This includes the rules created by `observe()`, which are not restored until the path is observed again.
         * @param {import("./path.js").Path} path
         * @param {number|null} [depth] The number of levels below the path (default: all)
         * @returns {Promise<void>}
         */
        async deleteRules(path, depth = null) {
            [path, depth] = checkRule(path, depth);
            this.#rules.deleteRules(path, depth);
            if (!this[sendRule](Message.deleteRules(path, depth))) this.#hasUnsentDeletions = true;
        }

        /**
         * Check if a path is included in the subscription.
         * @param {import("./path.js").Path} path
         */
        isSubscribed(path) {
            return this.#rules.isIncluded(path);
        }

        /**
         * Remove all parts of a tree that are not subscribed.
         * @param {SampleTree} tree
         * @param {import("./path.js").Path} [path]
         * @returns {SampleTree|null}
         */
        reduce(tree, path = []) {
            return this.#rules.reduce(tree, path);
        }

        /**
         * Set the receiver of all data matching the subscription rules.
         * @param {import("./components.js").Receiver|null} receiver
         */
        setReceiver(receiver) {
            this.#receiver = checkReceiver(receiver);
        }

        getReceiver() {
            return this.#receiver;
        }

        [restore]() {
            super[restore]();
            // Remove all rules at the remote first, so that deleted rules don't remain
            if (this.#hasUnsentDeletions && this[sendRule](Message.deleteRules([], null))) this.#hasUnsentDeletions = false;
            for (const { type, path, depth } of this.#rules.rules()) {
                this[sendRule](type === "include" ? Message.include(path, depth) : Message.exclude(path, depth));
            }
        }

        [didStop]() {
            super[didStop]();
            for (const subscription of this.#subscriptions.values()) {
                clearTimeout(subscription.removalTimer);
            }
            this.#subscriptions.clear();
        }

        [didReceiveData](message) {
            super[didReceiveData](message);
            // Remove the data that is not subscribed (e.g. after the rules were changed)
            const tree = this.#rules.reduce(message.data, message.path);
            if (!tree) return;
            if (this.#receiver) {
                Promise.resolve()
                    .then(() => this.#receiver?.accept(tree, message.path))
                    .catch((error) => this.logger.error("Error in receiver", error));
            }
            this.#distribute(tree, message.path);
        }

        // MARK: Observation

        /**
         * Get notified about new data at a path and below.
         *
         * Only data received after the call is provided, use `watch()` to include the current value.
         * The path is included in the subscription, and the rules at the path are deleted when the last observer is removed.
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
            if (this.status === "closed") throw this.closedError();

            const key = JSON.stringify(path);
            let subscription = this.#subscriptions.get(key);
            const isNew = !subscription;
            if (isNew) {
                subscription = { path, depth, observers: new Set(), removalTimer: null };
                this.#subscriptions.set(key, subscription);
            }
            clearTimeout(subscription.removalTimer);

            // A single rule is needed for a path, which must cover the depths of all observers
            const isWider = !isNew && subscription.depth !== null && (depth === null || depth > subscription.depth);
            if (isWider) subscription.depth = depth;
            if (isNew || isWider || !this.#rules.isIncluded(path)) this.include(path, subscription.depth);

            const observer = { callback, depth };
            subscription.observers.add(observer);
            return () => {
                if (!subscription.observers.delete(observer) || subscription.observers.size > 0) return;
                if (this.#subscriptions.get(key) !== subscription) return;
                // Keep the rule for a while, in case that the path is observed again (e.g. when views are replaced)
                subscription.removalTimer = setTimeout(() => {
                    this.#subscriptions.delete(key);
                    // Only delete the rules at the exact path
                    this.deleteRules(path, 0);
                }, this.#unsubscribeDelay * 1000);
            };
        }

        /** Forward received data to all matching observers */
        #distribute(tree, path) {
            for (const subscription of [...this.#subscriptions.values()]) {
                for (const observer of [...subscription.observers]) {
                    const match = select(tree, path, subscription.path, observer.depth);
                    // Check if the observer was removed by another callback
                    if (match && subscription.observers.has(observer)) notify(this.logger, observer.callback, match.tree, match.path);
                }
            }
        }
    };
}

/**
 * Select the part of a tree that matches an observed path.
 * @returns {{tree: SampleTree, path: string[]}|null}
 */
function select(tree, treePath, path, depth) {
    if (hasPrefix(path, treePath)) {
        // The observed path is part of the tree
        tree = tree.node(path.slice(treePath.length));
        treePath = path;
    } else if (!hasPrefix(treePath, path)) {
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

// MARK: Watching

/**
 * Add functions to read and observe the data of a single path.
 * @template {new (...args: any[]) => RemoteComponent & RemoteStorageFunctions & RemoteObservableFunctions} T
 * @param {T} Base A class with the functions of `withRemoteStorage` and `withRemoteObservable`
 * @returns {T & (new (...args: any[]) => WatchingFunctions)}
 */
function withWatching(Base) {
    return class extends Base {

        /**
         * Get the current value of a single path, and all changes to it.
         * @param {import("./path.js").Path} path
         * @param {(sample: import("./sample-tree.js").Sample|null) => void} callback Called with the current sample, or `null` if there is none.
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
         * @param {(samples: readonly import("./sample-tree.js").Sample[]) => void} callback Called with all samples (oldest first), initially and when new samples arrive
         * @param {Object} [options]
         * @param {number} [options.duration] The age of the oldest sample to include, in seconds (default: unlimited)
         * @param {number} [options.limit] The maximum number of samples (default: 1000)
         * @param {(error: Error) => void} [options.onError] Called when the initial samples can't be read (default: log the error)
         * @returns {() => void} A function to stop watching
         */
        watchSamples(path, callback, { duration = Infinity, limit = 1000, ...options } = {}) {
            /** The current samples, sorted with unique timestamps */
            let samples = [];
            let received = null; // Samples that arrive while loading
            /** Add samples. Later samples replace earlier ones with the same timestamp. */
            const add = (added) => {
                added = uniqueSamples(added);
                if (added.length === 0) return;
                // Most samples are newer than the existing ones, so sorting is only needed otherwise
                const last = samples.at(-1);
                samples = !last || last.time < added[0].time ? samples.concat(added) : uniqueSamples(samples.concat(added));
            };
            const update = () => {
                // Remove the samples that are too old, or exceed the limit
                const start = now() - duration;
                let first = Math.max(0, samples.length - limit);
                while (first < samples.length && samples[first].time <= start) first += 1;
                if (first > 0) samples = samples.slice(first);
                callback(Object.freeze([...samples]));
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
                    // Changes may already be part of the result, and replace the loaded samples otherwise
                    samples = [];
                    add([...loaded, ...received]);
                    received = null;
                    update();
                },
                didFail: () => {
                    add(received);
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
                    add(newSamples.map((sample) => sample.withTimeSet()));
                    update();
                },
            });
        }

        /**
         * Observe a single path, and load the existing data initially, and each time the connection is established.
         */
        #load(path, { willLoad, load, didLoad, didFail, didReceive, onError = (error) => logError(this.logger, error) }) {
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
                    if (isActive && current === attempt && this.status !== "closed") {
                        if (didFail) notify(this.logger, didFail);
                        notify(this.logger, onError, error);
                    }
                    return;
                }
                if (isActive && current === attempt) notify(this.logger, didLoad, result);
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
    };
}

// MARK: Components

/**
 * Access a remote storage (`HostedStorage`) to read, write and delete data.
 *
 * Requests are sent again after reconnecting, if the response was incomplete.
 */
export class RemoteStorage extends withRemoteStorage(RemoteComponent) {}

/**
 * Observe a remote component (`HostedObservable`) with subscription rules.
 *
 * Received data that matches the rules is forwarded to the receiver (see `setReceiver()`), and to the callbacks of `observe()`.
 * The rules are restored after reconnecting.
 */
export class RemoteObservable extends withRemoteObservable(RemoteComponent) {

    /**
     * @param {MessageConnection} connection The connection, which should not be opened yet
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] See `RemoteComponent`
     * @param {import("./log.js").Logger} [options.logger] See `RemoteComponent`
     * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription of `observe()` without observers (default: 1)
     */
    constructor(connection, options = {}) {
        super(connection, options);
    }
}

/**
 * Access a remote storage, and observe changes to the data.
 *
 * The remote component is expected to be a `HostedObservableStorage`.
 * When the connection is lost, all subscriptions are restored after reconnecting.
 */
export class RemoteObservableStorage extends withWatching(withRemoteObservable(withRemoteStorage(RemoteComponent))) {

    /**
     * @param {MessageConnection} connection The connection, which should not be opened yet
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] See `RemoteComponent`
     * @param {import("./log.js").Logger} [options.logger] See `RemoteComponent`
     * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription of `observe()` without observers (default: 1)
     */
    constructor(connection, options = {}) {
        super(connection, options);
    }
}

/**
 * Receive data from a remote component that sends data without being asked, e.g. a sensor.
 *
 * All data messages are forwarded to the receiver. Responses to requests (data messages with an `id`) are dropped.
 */
export class RemoteTransmitter extends RemoteComponent {

    /** @type {import("./components.js").Receiver|null} */
    #receiver;

    /**
     * @param {MessageConnection} connection
     * @param {import("./components.js").Receiver|null} [receiver]
     * @param {Object} [options] The options of `RemoteComponent`
     */
    constructor(connection, receiver = null, options = {}) {
        super(connection, options);
        this.#receiver = checkReceiver(receiver);
    }

    /** @param {import("./components.js").Receiver|null} receiver The receiver of all data sent by the remote */
    setReceiver(receiver) {
        this.#receiver = checkReceiver(receiver);
    }

    getReceiver() {
        return this.#receiver;
    }

    [didReceiveData](message) {
        super[didReceiveData](message);
        if (!this.#receiver) return;
        Promise.resolve()
            .then(() => this.#receiver?.accept(message.data, message.path))
            .catch((error) => this.logger.error("Error in receiver", error));
    }
}

/**
 * Exchange data with a remote component that sends data without being asked, and that can receive data.
 */
export class RemoteConnection extends RemoteTransmitter {

    /**
     * Send data to the remote.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @param {Object} [options]
     * @param {number|null} [options.timeout] The number of seconds to wait until the data is sent, including the time to connect
     * @returns {Promise<void>} Resolves once the data is sent
     */
    async accept(tree, path = [], { timeout } = {}) {
        if (!(tree instanceof SampleTree)) throw new TypeError("Expected a SampleTree");
        path = checkPath(path);
        await this[perform](() => Message.tree(tree, path), { timeout });
    }
}

// MARK: Requests

/** An operation waiting to be sent, or a request waiting for its response */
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

    /** The requested data (limited to the requested number of samples), or `undefined` if the operation is not a request */
    get result() {
        if (this.message.type !== MessageType.request) return undefined;
        const { count, time, end } = this.message;
        return count === null ? this.#tree : limitSamples(this.#tree, count, isDescending(time, end));
    }

    /**
     * Process a message of the response to a request.
     *
     * Messages at paths outside of the requested tree are ignored, and don't count towards the response.
     * @param {Message} response A data message with the id of the request
     * @returns {boolean} `true`, if the response is complete
     */
    update(response) {
        const part = requestedPart(response, this.message);
        if (!part) return false;
        this.#receivedMessages += 1;
        // The count may increase with later messages, if the responder can't determine it in advance.
        // A smaller count is ignored, since the messages may arrive in any order.
        if (response.count !== null) this.#expectedMessages = Math.max(response.count, this.#expectedMessages ?? 0);
        this.#tree.merge(part.tree, part.path);
        // Without a count, the response is only finished by the timeout
        return this.#expectedMessages !== null && this.#receivedMessages >= this.#expectedMessages;
    }
}

/**
 * Select the data of a response that was requested, and drop samples outside of the interval.
 *
 * The path of the response must be the requested path, or a path below it within the requested depth.
 * @param {Message} response
 * @param {Message} request
 * @returns {{tree: SampleTree, path: string[]}|null} The requested data, with the path relative to the requested path,
 *   or `null` if the response is at a path that was not requested
 */
function requestedPart(response, request) {
    const { path, depth, time: start, end } = request;
    if (!hasPrefix(response.path, path)) return null;
    const relativePath = response.path.slice(path.length);
    const remainingDepth = depth === null ? null : depth - relativePath.length;
    if (remainingDepth !== null && remainingDepth < 0) return null;
    const tree = filterSamples(response.data, remainingDepth, (time) => isInInterval(time, start, end));
    return { tree, path: relativePath };
}

/**
 * Create a tree with a limited depth, and only the samples with matching timestamps. Nodes without samples are kept.
 * @param {SampleTree} tree
 * @param {number|null} depth
 * @param {(time: number|null) => boolean} isIncluded
 */
function filterSamples(tree, depth, isIncluded) {
    const result = new SampleTree(tree.samples.filter(({ time }) => isIncluded(time)));
    if (depth === 0) return result;
    for (const [name, child] of tree.children) {
        result.children.set(name, filterSamples(child, depth === null ? null : depth - 1, isIncluded));
    }
    return result;
}

/**
 * Check if a timestamp is in the interval of a request.
 * A missing timestamp is treated as "end of time", so it's only included if there is no `end`.
 */
function isInInterval(time, start, end) {
    if (time === null) return end === null;
    if (start === null) return end === null || time <= end;
    if (end === null) return time > start;
    // The start is exclusive, and the end inclusive. There are no samples if both are equal.
    return start < end ? time > start && time <= end : time >= end && time < start;
}

/** Indicate if a request selects the newest samples first */
function isDescending(start, end) {
    return start === null || (end !== null && start > end);
}

/**
 * Keep the first samples of each node, in the order of the request.
 * @param {SampleTree} tree
 * @param {number} limit The maximum number of samples per node
 * @param {boolean} descending Keep the newest samples, otherwise the oldest
 */
function limitSamples(tree, limit, descending) {
    const samples = limit === 0 ? [] : descending ? tree.samples.slice(-limit) : tree.samples.slice(0, limit);
    const result = new SampleTree(samples);
    for (const [name, child] of tree.children) {
        result.children.set(name, limitSamples(child, limit, descending));
    }
    return result;
}

/**
 * Call a function provided by the user, without interrupting the library on errors.
 * @param {import("./log.js").Logger} logger
 * @param {Function} callback
 */
function notify(logger, callback, ...args) {
    try {
        callback(...args);
    } catch (error) {
        logger.error("Error in callback", error);
    }
}

/**
 * Log an error, with only the message of SOIL errors.
 * @param {import("./log.js").Logger} logger
 * @param {Error} error
 */
function logError(logger, error) {
    logger.error(error instanceof SoilError ? error.message : error);
}
