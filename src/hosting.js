import { Message, MessageType } from "./message.js";
import { SoilConnectionError } from "./errors.js";
import { getDefaultLogger } from "./log.js";

/**
 * Make a storage accessible over a connection, e.g. for a client using `RemoteStorage`.
 *
 * Received data is stored, deletions are executed, and requests are answered with one message per node with samples.
 * Received messages are processed concurrently, so the order of execution is not guaranteed.
 */
export class HostedStorage {

    /** The hosted storage */
    storage;

    /** The connection to the client */
    connection;

    #logger;

    /**
     * @param {import("./components.js").Storage} storage
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(storage, connection, { logger = null } = {}) {
        this.storage = storage;
        this.connection = connection;
        this.#logger = logger;
        connection.setReceiver({ didReceive: (message) => this.acceptMessage(message) });
    }

    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>} Resolves once the message is processed (e.g. data was stored, or the response was sent)
     */
    async acceptMessage(message) {
        try {
            switch (message.type) {
                case MessageType.data:
                    // The `id` of data messages is not used, since SOIL has no acknowledgements
                    await this.storage.accept(message.data, message.path);
                    break;
                case MessageType.request:
                    await this.#respond(message);
                    break;
                case MessageType.deletion:
                    await this.storage.delete(message.path, requestOptions(message));
                    break;
            }
        } catch (error) {
            (this.#logger ?? getDefaultLogger()).error("Failed to process a message", error);
        }
    }

    async #respond(request) {
        const options = requestOptions(request);
        const tree = await this.storage.tree(request.path, options);
        // Requests without an id produce responses without an id
        const { id, path } = request;
        if (options.limit === 0) {
            // A count of zero requests the existing nodes without samples, which are sent in a single message
            await this.#send(Message.tree(tree, path, { id, count: 1 }));
            return;
        }
        const count = tree.numberOfNodesWithSamples;
        if (count === 0) {
            // Without data, a single empty message is sent
            await this.#send(Message.samples([], path, { id, count: 1 }));
            return;
        }
        // One message for each node with samples. The count is set in every message, also if the request has no id.
        const sends = [];
        for (const node of tree.nodes(path)) {
            sends.push(this.#send(Message.samples(node.samples, node.path, { id, count })));
        }
        await Promise.all(sends);
    }

    async #send(message) {
        try {
            await this.connection.send(message);
        } catch (error) {
            // The response is lost if the connection was closed, the client repeats the request
            if (!(error instanceof SoilConnectionError)) throw error;
        }
    }

    // Storage functions, which access the hosted storage directly

    accept(tree, path = []) {
        return this.storage.accept(tree, path);
    }

    tree(path, options) {
        return this.storage.tree(path, options);
    }

    delete(path, options) {
        return this.storage.delete(path, options);
    }
}

/**
 * The selection of a request or deletion message, as options for `tree()` and `delete()`.
 * @param {Message} message
 */
function requestOptions({ time, end, depth, count }) {
    // Negative counts and depths are treated as zero (they are already clamped by the encodings)
    return {
        from: time,
        to: end,
        depth: depth === null ? null : Math.max(0, depth),
        limit: count === null ? null : Math.max(0, count),
    };
}

/**
 * Make an observable accessible over a connection, e.g. for a client using `RemoteObservable`.
 *
 * Received subscription messages are applied to the observable, and the data it distributes is sent to the client.
 * The hosted component becomes the receiver of the observable.
 */
export class HostedObservable {

    /** The hosted observable */
    observable;

    /** The connection to the client */
    connection;

    #logger;

    /**
     * @param {import("./components.js").Observable} observable
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(observable, connection, { logger = null } = {}) {
        this.observable = observable;
        this.connection = connection;
        this.#logger = logger;
        connection.setReceiver({
            didReceive: (message) => this.acceptMessage(message),
            didClose: (willReconnect) => { if (!willReconnect) this.#stop(); },
        });
        observable.setReceiver(this);
    }

    /** Stop receiving data from the observable, after the connection was closed permanently */
    #stop() {
        if (this.observable.getReceiver?.() === this) this.observable.setReceiver(null);
    }

    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>}
     */
    async acceptMessage(message) {
        const { path, depth } = message;
        try {
            switch (message.type) {
                case MessageType.include:
                    await this.observable.include(path, depth);
                    break;
                case MessageType.exclude:
                    await this.observable.exclude(path, depth);
                    break;
                case MessageType.deleteRules:
                    await this.observable.deleteRules(path, depth);
                    break;
            }
        } catch (error) {
            (this.#logger ?? getDefaultLogger()).error("Failed to process a message", error);
        }
    }

    /**
     * Send data of the observable to the client. Called by the observable.
     * @param {import("./sample-tree.js").SampleTree} tree
     * @param {import("./path.js").Path} path
     */
    async accept(tree, path = []) {
        try {
            await this.connection.send(Message.tree(tree, path));
        } catch (error) {
            // Updates are lost while the connection is interrupted
            if (!(error instanceof SoilConnectionError)) throw error;
        }
    }
}

/**
 * Make an observable storage accessible over a connection, e.g. for a client using `RemoteObservableStorage`.
 *
 * To serve multiple connections with the same data, host a client of a `SharedObservingStorage` for each connection.
 * Data received from a client is also sent back to it, if it is subscribed to the data.
 */
export class HostedObservableStorage {

    /** The hosted observable storage */
    storage;

    /** The connection to the client */
    connection;

    #observable;
    #storage;

    /**
     * @param {import("./components.js").ObservableStorage} storage
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(storage, connection, options = {}) {
        this.storage = storage;
        this.connection = connection;
        this.#observable = new HostedObservable(storage, connection, options);
        this.#storage = new HostedStorage(storage, connection, options);
        connection.setReceiver({
            didReceive: (message) => this.acceptMessage(message),
            didClose: (willReconnect) => {
                if (!willReconnect && storage.getReceiver?.() === this.#observable) storage.setReceiver(null);
            },
        });
    }

    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>}
     */
    acceptMessage(message) {
        switch (message.type) {
            case MessageType.data:
            case MessageType.request:
            case MessageType.deletion:
                return this.#storage.acceptMessage(message);
            default:
                return this.#observable.acceptMessage(message);
        }
    }

    // Storage functions, which access the hosted storage directly

    accept(tree, path = []) {
        return this.storage.accept(tree, path);
    }

    tree(path, options) {
        return this.storage.tree(path, options);
    }

    delete(path, options) {
        return this.storage.delete(path, options);
    }
}

/**
 * Wrap a connection to send responses to requests as messages with a single value each,
 * e.g. for receivers that can only process simple messages (`DataMessageSplitter` of soil-core-swift).
 *
 * The messages of a response are collected until all of them are available,
 * and then sent as single value messages with the new total `count`.
 * Other messages are forwarded unchanged.
 */
export class DataMessageSplitter {

    #connection;
    /** The responses being collected, by the id of the request. @type {Map<number, ResponseSequence>} */
    #responses = new Map();

    /** @param {import("./remote.js").MessageConnection} connection The connection to send the messages */
    constructor(connection) {
        this.#connection = connection;
    }

    /** Indicate that messages can be sent */
    get isOpen() {
        return this.#connection.isOpen;
    }

    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver) {
        this.#connection.setReceiver({
            didOpen: () => receiver.didOpen?.(),
            didClose: (willReconnect, error) => {
                // Incomplete responses are not completed after the connection was interrupted
                this.#responses.clear();
                receiver.didClose?.(willReconnect, error);
            },
            didReceive: (message) => receiver.didReceive?.(message),
        });
    }

    /** Open the wrapped connection, if it provides `open()` */
    open() {
        this.#connection.open?.();
    }

    close() {
        this.#responses.clear();
        this.#connection.close();
    }

    /**
     * Send a message. Messages of responses are sent once all messages of the response are available.
     * @param {Message} message
     */
    async send(message) {
        if (message.type !== MessageType.data || message.id === null) {
            await this.#connection.send(message);
            return;
        }
        let sequence = this.#responses.get(message.id);
        if (!sequence) {
            sequence = new ResponseSequence();
            this.#responses.set(message.id, sequence);
        }
        sequence.add(message);
        if (!sequence.isComplete) return;
        this.#responses.delete(message.id);
        const id = message.id;
        if (sequence.samples.length === 0) {
            // A response without data still consists of a single message
            await this.#connection.send(Message.samples([], sequence.path, { id, count: 1 }));
            return;
        }
        const count = sequence.samples.length;
        for (const { path, sample } of sequence.samples) {
            await this.#connection.send(Message.value(sample.value, path, { time: sample.time, id, count }));
        }
    }
}

/** The messages of a response, collected until all messages are available */
class ResponseSequence {

    /** @type {{path: string[], sample: import("./sample-tree.js").Sample}[]} */
    samples = [];
    /** The path of the first message, used if the response contains no samples */
    path = null;
    received = 0;
    total = 0;

    /** @param {Message} message */
    add(message) {
        this.path ??= message.path;
        if (message.count !== null && message.count > this.total) this.total = message.count;
        for (const { path, samples } of message.data.nodes(message.path)) {
            for (const sample of samples) this.samples.push({ path, sample });
        }
        this.received += 1;
        // The response is complete if more messages are received than expected
        if (this.received > this.total) this.total = this.received;
    }

    get isComplete() {
        return this.received === this.total;
    }
}
