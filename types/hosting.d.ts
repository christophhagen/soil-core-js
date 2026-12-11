import { Message } from "./message.js";
/**
 * Make a storage accessible over a connection, e.g. for a client using `RemoteStorage`.
 *
 * Received data is stored, deletions are executed, and requests are answered with one message per node with samples.
 * Received messages are processed concurrently, so the order of execution is not guaranteed.
 */
export declare class HostedStorage {
    #private;
    /** The hosted storage */
    storage: any;
    /** The connection to the client */
    connection: any;
    /**
     * @param {import("./components.js").Storage} storage
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(storage: import("./components.js").Storage, connection: import("./remote.js").MessageConnection, { logger }?: {
        logger?: import("./log.js").Logger;
    });
    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>} Resolves once the message is processed (e.g. data was stored, or the response was sent)
     */
    acceptMessage(message: Message): Promise<void>;
    accept(tree: any, path?: any[]): any;
    tree(path: any, options: any): any;
    delete(path: any, options: any): any;
}
/**
 * Make an observable accessible over a connection, e.g. for a client using `RemoteObservable`.
 *
 * Received subscription messages are applied to the observable, and the data it distributes is sent to the client.
 * The hosted component becomes the receiver of the observable.
 */
export declare class HostedObservable {
    #private;
    /** The hosted observable */
    observable: any;
    /** The connection to the client */
    connection: any;
    /**
     * @param {import("./components.js").Observable} observable
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(observable: import("./components.js").Observable, connection: import("./remote.js").MessageConnection, { logger }?: {
        logger?: import("./log.js").Logger;
    });
    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>}
     */
    acceptMessage(message: Message): Promise<void>;
    /**
     * Send data of the observable to the client. Called by the observable.
     * @param {import("./sample-tree.js").SampleTree} tree
     * @param {import("./path.js").Path} path
     */
    accept(tree: import("./sample-tree.js").SampleTree, path?: import("./path.js").Path): Promise<void>;
}
/**
 * Make an observable storage accessible over a connection, e.g. for a client using `RemoteObservableStorage`.
 *
 * To serve multiple connections with the same data, host a client of a `SharedObservingStorage` for each connection.
 * Data received from a client is also sent back to it, if it is subscribed to the data.
 */
export declare class HostedObservableStorage {
    #private;
    /** The hosted observable storage */
    storage: any;
    /** The connection to the client */
    connection: any;
    /**
     * @param {import("./components.js").ObservableStorage} storage
     * @param {import("./remote.js").MessageConnection} connection
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for failed operations (default: the default logger)
     */
    constructor(storage: import("./components.js").ObservableStorage, connection: import("./remote.js").MessageConnection, options?: {
        logger?: import("./log.js").Logger;
    });
    /**
     * Process a received message. Called by the connection.
     * @param {Message} message
     * @returns {Promise<void>}
     */
    acceptMessage(message: Message): Promise<void>;
    accept(tree: any, path?: any[]): any;
    tree(path: any, options: any): any;
    delete(path: any, options: any): any;
}
/**
 * Wrap a connection to send responses to requests as messages with a single value each,
 * e.g. for receivers that can only process simple messages (`DataMessageSplitter` of soil-core-swift).
 *
 * The messages of a response are collected until all of them are available,
 * and then sent as single value messages with the new total `count`.
 * Other messages are forwarded unchanged.
 */
export declare class DataMessageSplitter {
    #private;
    /** @param {import("./remote.js").MessageConnection} connection The connection to send the messages */
    constructor(connection: import("./remote.js").MessageConnection);
    /** Indicate that messages can be sent */
    get isOpen(): any;
    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver: import("./websocket-connection.js").ConnectionReceiver): void;
    /** Open the wrapped connection, if it provides `open()` */
    open(): void;
    close(): void;
    /**
     * Send a message. Messages of responses are sent once all messages of the response are available.
     * @param {Message} message
     */
    send(message: Message): Promise<void>;
}
