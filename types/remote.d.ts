import { SoilConnectionError } from "./errors.js";
import { Message } from "./message.js";
import { PathRules } from "./path-rules.js";
import { SampleTree } from "./sample-tree.js";
/**
 * Connect to an observable storage over a websocket.
 *
 * The function returns immediately. Operations wait until the connection is established.
 * @param {string|URL} url The websocket URL of the server, e.g. `ws://localhost:8080/soil`
 * @param {Object} [options] The options of `WebSocketConnection` and `RemoteObservableStorage`
 * @returns {RemoteObservableStorage}
 */
export declare function connect(url: string | URL, options?: any): RemoteObservableStorage;
export type ConnectionStatus = "connecting" | "connected" | "closed";
export type MessageConnection = {
    /**
     * Send a message.
     * Throws (or rejects with) a `SoilConnectionError` if the connection is not open.
     */
    send: (message: Message) => (void | Promise<void>);
    /**
     * Set the handler of received messages and status changes
     */
    setReceiver: (receiver: import("./websocket-connection.js").ConnectionReceiver) => void;
    /**
     * Close the connection permanently
     */
    close: () => void;
    /**
     * Indicate that messages can be sent
     */
    isOpen?: boolean;
    /**
     * Connect immediately, instead of waiting for the next attempt after a failure
     */
    retry?: () => void;
};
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
declare const perform: unique symbol;
declare const restore: unique symbol;
declare const didReceiveData: unique symbol;
declare const didStop: unique symbol;
declare const sendRule: unique symbol;
/**
 * The base of all components that access a remote component over a connection.
 *
 * Operations wait until the connection is established, and are sent again after reconnecting if they were not completed.
 * Data messages without `id` are processed by the subclass. Responses to requests (with an `id`) are matched to the requests.
 */
export declare class RemoteComponent {
    #private;
    /** The connection to the remote */
    connection: any;
    /**
     * Use a connection to access a remote component.
     * @param {MessageConnection} connection The connection, which should not be opened yet.
     *   It reports errors (e.g. of the authentication) as the second argument of `didClose`.
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] The number of seconds to wait for each operation, including the time to connect (default: 30, `null`: no limit).
     *   Requests deliver the data received so far once the time is up, other operations fail if they could not be sent.
     * @param {import("./log.js").Logger} [options.logger] The logger for errors in callbacks and receivers (default: the default logger)
     */
    constructor(connection: MessageConnection, { requestTimeout, logger }?: {
        requestTimeout?: number | null;
        logger?: import("./log.js").Logger;
    });
    /** The logger for errors in callbacks and receivers */
    get logger(): import("./log.js").Logger;
    /** @returns {ConnectionStatus} */
    get status(): ConnectionStatus;
    /**
     * The reason why the last connection attempt failed, or `null`:
     * a `SoilAuthenticationError`, or a `SoilConnectionError` that describes how the websocket was closed.
     * @returns {Error|null}
     */
    get error(): Error | null;
    /**
     * Get notified about the current status, and all changes to it.
     * @param {(status: ConnectionStatus, error: Error|null) => void} callback
     *   Called with the status, and the reason why the last connection attempt failed (see `error`).
     *   Also called for each failed attempt with an error, e.g. when the server is unreachable, or the authentication timed out.
     * @returns {() => void} A function to stop notifications
     */
    onStatus(callback: (status: ConnectionStatus, error: Error | null) => void): () => void;
    /**
     * Connect immediately, instead of waiting for the next attempt after a failure (e.g. when the user asks to retry).
     * Only has an effect for connections that support it, like `WebSocketConnection`.
     */
    retry(): void;
    /** Close the connection. All pending operations fail, and observers receive no further updates. */
    close(): void;
    /** The error for operations after the connection was closed, with the reason for closing as the cause */
    closedError(): SoilConnectionError;
    /** Restore the state of the remote after connecting, before other operations are sent */
    [restore](): void;
    /** Process a data message that is not a response */
    [didReceiveData](_message: any): void;
    /** The connection was closed permanently */
    [didStop](): void;
    /**
     * Send a subscription message, which is restored after reconnecting if it can't be sent.
     * @returns {boolean} `true` if the message was passed to the connection
     */
    [sendRule](message: any): boolean;
    /**
     * Send a message once connected, and wait for the response of a request.
     * @param {(id: number) => Message} createMessage Creates the message (again) when it is sent.
     *   Only requests use the id, all other messages have no response.
     * @param {Object} [options]
     * @returns {Promise<SampleTree|undefined>}
     */
    [perform](createMessage: (id: number) => Message, { timeout }?: any): Promise<SampleTree | undefined>;
}
export type RemoteStorageFunctions = import("./components.js").StorageFunctions & {
    tree(path: import("./path.js").Path, options?: import("./components.js").RequestOptions & {
        timeout?: number | null;
    }): Promise<SampleTree>;
    accept(tree: SampleTree, path?: import("./path.js").Path, options?: {
        timeout?: number | null;
    }): Promise<void>;
    delete(path: import("./path.js").Path, options?: import("./components.js").RequestOptions & {
        timeout?: number | null;
    }): Promise<void>;
};
export type RemoteObservableFunctions = {
    /**
     * A copy of the current subscription rules
     */
    rules: PathRules;
    include: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    exclude: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    deleteRules: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    isSubscribed: (path: import("./path.js").Path) => boolean;
    reduce: (tree: SampleTree, path?: import("./path.js").Path) => SampleTree | null;
    setReceiver: (receiver: import("./components.js").Receiver | null) => void;
    getReceiver: () => import("./components.js").Receiver | null;
    /**
     *   Get notified about new data at a path and below
     */
    observe: (path: import("./path.js").Path, callback: (tree: SampleTree, path: import("./path.js").Path) => void, options?: {
        depth?: number | null;
    }) => () => void;
};
export type WatchingFunctions = {
    /**
     *   Get the current sample of a single path (or `null`), and all changes to it
     */
    watch: (path: import("./path.js").Path, callback: (sample: import("./sample-tree.js").Sample | null) => void, options?: {
        onError?: (error: Error) => void;
    }) => () => void;
    /**
     *   Get the recent samples of a single path (oldest first), and all changes
     */
    watchSamples: (path: import("./path.js").Path, callback: (samples: readonly import("./sample-tree.js").Sample[]) => void, options?: {
        duration?: number;
        limit?: number;
        onError?: (error: Error) => void;
    }) => () => void;
};
export type Subscription = {
    path: string[];
    /**
     * The depth of the rule
     */
    depth: number | null;
    observers: Set<{
        callback: Function;
        depth: number | null;
    }>;
    removalTimer: any;
};
declare const RemoteStorage_base: typeof RemoteComponent & (new (...args: any[]) => RemoteStorageFunctions);
/**
 * Access a remote storage (`HostedStorage`) to read, write and delete data.
 *
 * Requests are sent again after reconnecting, if the response was incomplete.
 */
export declare class RemoteStorage extends RemoteStorage_base {
}
declare const RemoteObservable_base: typeof RemoteComponent & (new (...args: any[]) => RemoteObservableFunctions);
/**
 * Observe a remote component (`HostedObservable`) with subscription rules.
 *
 * Received data that matches the rules is forwarded to the receiver (see `setReceiver()`), and to the callbacks of `observe()`.
 * The rules are restored after reconnecting.
 */
export declare class RemoteObservable extends RemoteObservable_base {
    /**
     * @param {MessageConnection} connection The connection, which should not be opened yet
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] See `RemoteComponent`
     * @param {import("./log.js").Logger} [options.logger] See `RemoteComponent`
     * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription of `observe()` without observers (default: 1)
     */
    constructor(connection: MessageConnection, options?: {
        requestTimeout?: number | null;
        logger?: import("./log.js").Logger;
        unsubscribeDelay?: number;
    });
}
declare const RemoteObservableStorage_base: typeof RemoteComponent & (new (...args: any[]) => RemoteStorageFunctions) & (new (...args: any[]) => RemoteObservableFunctions) & (new (...args: any[]) => WatchingFunctions);
/**
 * Access a remote storage, and observe changes to the data.
 *
 * The remote component is expected to be a `HostedObservableStorage`.
 * When the connection is lost, all subscriptions are restored after reconnecting.
 */
export declare class RemoteObservableStorage extends RemoteObservableStorage_base {
    /**
     * @param {MessageConnection} connection The connection, which should not be opened yet
     * @param {Object} [options]
     * @param {number|null} [options.requestTimeout] See `RemoteComponent`
     * @param {import("./log.js").Logger} [options.logger] See `RemoteComponent`
     * @param {number} [options.unsubscribeDelay] The number of seconds to keep a subscription of `observe()` without observers (default: 1)
     */
    constructor(connection: MessageConnection, options?: {
        requestTimeout?: number | null;
        logger?: import("./log.js").Logger;
        unsubscribeDelay?: number;
    });
}
/**
 * Receive data from a remote component that sends data without being asked, e.g. a sensor.
 *
 * All data messages are forwarded to the receiver. Responses to requests (data messages with an `id`) are dropped.
 */
export declare class RemoteTransmitter extends RemoteComponent {
    #private;
    /**
     * @param {MessageConnection} connection
     * @param {import("./components.js").Receiver|null} [receiver]
     * @param {Object} [options] The options of `RemoteComponent`
     */
    constructor(connection: MessageConnection, receiver?: import("./components.js").Receiver | null, options?: any);
    /** @param {import("./components.js").Receiver|null} receiver The receiver of all data sent by the remote */
    setReceiver(receiver: import("./components.js").Receiver | null): void;
    getReceiver(): import("./components.js").Receiver;
    [didReceiveData](message: any): void;
}
/**
 * Exchange data with a remote component that sends data without being asked, and that can receive data.
 */
export declare class RemoteConnection extends RemoteTransmitter {
    /**
     * Send data to the remote.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @param {Object} [options]
     * @param {number|null} [options.timeout] The number of seconds to wait until the data is sent, including the time to connect
     * @returns {Promise<void>} Resolves once the data is sent
     */
    accept(tree: SampleTree, path?: import("./path.js").Path, { timeout }?: {
        timeout?: number | null;
    }): Promise<void>;
}
export {};
