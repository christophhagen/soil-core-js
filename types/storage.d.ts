import { PathRules } from "./path-rules.js";
import { SampleTree } from "./sample-tree.js";
/**
 * Select the samples of a node, as specified for `Provider.tree()` in soil-core-swift.
 * @param {import("./sample-tree.js").Sample[]} samples The samples, sorted by time (oldest first)
 * @param {number|null} start
 * @param {number|null} end
 * @param {number|null} limit
 * @returns {import("./sample-tree.js").Sample[]} The selected samples, oldest first
 */
export declare function selectSamples(samples: import("./sample-tree.js").Sample[], start: number | null, end: number | null, limit: number | null): import("./sample-tree.js").Sample[];
/**
 * Store a tree at a node, setting the current time for samples without timestamp (see `currentTime()`).
 * @param {SampleTree} node The node of the storage, which is modified
 * @param {SampleTree} tree
 */
export declare function saveTree(node: SampleTree, tree: SampleTree): void;
/**
 * Select the data of a node and below.
 * @param {SampleTree} node
 * @param {{from: number|null, to: number|null, depth: number|null, limit: number|null}} request
 * @returns {SampleTree}
 */
export declare function selectTree(node: SampleTree, { from, to, depth, limit }: {
    from: number | null;
    to: number | null;
    depth: number | null;
    limit: number | null;
}): SampleTree;
/**
 * Delete the selected samples of a node and below, and remove nodes without samples and children.
 * @param {SampleTree} node
 * @param {{from: number|null, to: number|null, depth: number|null, limit: number|null}} request
 */
export declare function deleteFromTree(node: SampleTree, { from, to, depth, limit }: {
    from: number | null;
    to: number | null;
    depth: number | null;
    limit: number | null;
}): void;
declare const InMemoryStorage_base: ObjectConstructor & (new (...args: any[]) => import("./components.js").StorageFunctions);
/**
 * A storage that keeps all samples in memory, e.g. for testing, caching, or hosting a small amount of data.
 *
 * All operations are applied immediately, before the functions return (as for `SynchronousStorage` of soil-core-swift),
 * so the returned promises are already resolved. The synchronous functions (`treeSync()` etc.) provide direct access.
 * Samples without timestamp are stored with the current time.
 */
export declare class InMemoryStorage extends InMemoryStorage_base {
    #private;
    /**
     * @param {Object} [options]
     * @param {number|null} [options.historyLimit] The maximum number of samples to keep for each path (default: all).
     *   When a node has more samples, the oldest ones are removed.
     */
    constructor({ historyLimit }?: {
        historyLimit?: number | null;
    });
    /**
     * Store data.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>}
     */
    accept(tree: SampleTree, path?: import("./path.js").Path): Promise<void>;
    /**
     * Read data, see `RequestOptions` for the selection of samples.
     * @param {import("./path.js").Path} path
     * @param {import("./components.js").RequestOptions} [options]
     * @returns {Promise<SampleTree>}
     */
    tree(path: import("./path.js").Path, options?: import("./components.js").RequestOptions): Promise<SampleTree>;
    /**
     * Delete data, selected in the same way as for `tree()`.
     * @param {import("./path.js").Path} path
     * @param {import("./components.js").RequestOptions} [options]
     * @returns {Promise<void>}
     */
    delete(path: import("./path.js").Path, options?: import("./components.js").RequestOptions): Promise<void>;
    /** Store data, see `accept()` */
    acceptSync(tree: any, path?: any[]): void;
    /** Read data, see `tree()` */
    treeSync(path: any, options: any): SampleTree;
    /** Delete data, see `delete()` */
    deleteSync(path: any, options: any): void;
    /**
     * The newest sample of a path at a time.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.before] The time (inclusive, default: the current time)
     * @returns {import("./sample-tree.js").Sample|null}
     */
    sampleSync(path: import("./path.js").Path, { before }?: {
        before?: import("./time.js").Timestamp;
    }): import("./sample-tree.js").Sample | null;
    /**
     * The newest value of a path at a time.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] See `sampleSync()`
     * @returns {import("./value.js").Value|null}
     */
    valueSync(path: import("./path.js").Path, options?: any): import("./value.js").Value | null;
    /**
     * All samples of a path in an interval.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.from] The start of the interval (exclusive)
     * @param {import("./time.js").Timestamp} [options.to] The end of the interval (inclusive)
     * @returns {import("./sample-tree.js").Sample[]} The samples, oldest first
     */
    samplesSync(path: import("./path.js").Path, { from, to }?: {
        from?: import("./time.js").Timestamp;
        to?: import("./time.js").Timestamp;
    }): import("./sample-tree.js").Sample[];
    /**
     * The values of all direct children of a path at a time. Children without values are omitted.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] See `sampleSync()`
     * @returns {Map<string, import("./value.js").Value>}
     */
    childValues(path: import("./path.js").Path, { before }?: any): Map<string, import("./value.js").Value>;
}
declare const ObservingStorage_base: ObjectConstructor & (new (...args: any[]) => import("./components.js").StorageFunctions);
/**
 * Make a storage observable: Data received by this component is stored,
 * and then forwarded to the receiver if it matches the subscription rules.
 *
 * The component has a single receiver. Use `SharedObservingStorage` to serve multiple observers with different subscriptions.
 */
export declare class ObservingStorage extends ObservingStorage_base {
    #private;
    /** The wrapped storage */
    storage: any;
    /** @param {import("./components.js").Storage} storage The storage of the data */
    constructor(storage: import("./components.js").Storage);
    /** The subscription rules */
    get rules(): PathRules;
    /**
     * Store data, and forward it to the receiver if subscribed.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>} Resolves after the data was stored and accepted by the receiver
     */
    accept(tree: SampleTree, path?: import("./path.js").Path): Promise<void>;
    /** @see InMemoryStorage#tree */
    tree(path: any, options: any): any;
    /** @see InMemoryStorage#delete */
    delete(path: any, options: any): any;
    /** @param {import("./components.js").Receiver|null} receiver The receiver of the subscribed data */
    setReceiver(receiver: import("./components.js").Receiver | null): void;
    getReceiver(): import("./components.js").Receiver;
    /** Include a path (and `depth` levels below it, default: all) in the subscription */
    include(path: any, depth?: any): Promise<void>;
    /** Exclude a path (and `depth` levels below it, default: all) from the subscription */
    exclude(path: any, depth?: any): Promise<void>;
    /** Delete the subscription rules at a path, and `depth` levels below it (default: all) */
    deleteRules(path: any, depth?: any): Promise<void>;
    /** Check if a path is included in the subscription */
    isSubscribed(path: any): boolean;
    /** Remove all parts of a tree that are not subscribed, see `PathRules.reduce()` */
    reduce(tree: any, path?: any[]): SampleTree;
}
/**
 * Share a single storage between multiple observers with their own subscriptions, e.g. one for each connection of a server.
 *
 * Data written through any client is stored once, and then forwarded to all clients (including the writer) whose subscriptions match.
 * Each client delivers its data in order, without waiting for other clients.
 *
 * Clients are only weakly referenced, and are removed when they are garbage collected, or when they are closed.
 */
export declare class SharedObservingStorage {
    #private;
    /** The storage of the data */
    storage: any;
    /**
     * @param {import("./components.js").Storage} storage
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for errors of receivers (default: the default logger)
     */
    constructor(storage: import("./components.js").Storage, { logger }?: {
        logger?: import("./log.js").Logger;
    });
    /** The logger for errors of receivers */
    get logger(): any;
    /**
     * Create a client with its own receiver and subscriptions.
     * @returns {SharedObservingStorageClient}
     */
    makeClient(): SharedObservingStorageClient;
    /** The number of active clients */
    get clientCount(): number;
    /**
     * Store data, and queue it for distribution to all clients.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} path
     */
    store(tree: SampleTree, path: import("./path.js").Path): Promise<void>;
}
declare const SharedObservingStorageClient_base: ObjectConstructor & (new (...args: any[]) => import("./components.js").StorageFunctions);
/**
 * The view of a single client on a `SharedObservingStorage`, which is an observable storage.
 *
 * Data accepted by the client is stored in the shared storage, and then distributed to all matching clients.
 * Reading and deleting are forwarded to the shared storage.
 */
export declare class SharedObservingStorageClient extends SharedObservingStorageClient_base {
    #private;
    /** @private Use `SharedObservingStorage.makeClient()` */
    private constructor();
    /** Stop receiving data from the shared storage */
    close(): void;
    /** @private Queue data for delivery to the receiver */
    private enqueue;
    /**
     * Store data in the shared storage, and distribute it to all clients.
     * @returns {Promise<void>} Resolves when the data is stored and queued for all clients, but not necessarily delivered
     */
    accept(tree: any, path?: any[]): Promise<void>;
    tree(path: any, options: any): any;
    delete(path: any, options: any): any;
    /** The subscription rules */
    get rules(): PathRules;
    setReceiver(receiver: any): void;
    getReceiver(): import("./components.js").Receiver;
    include(path: any, depth?: any): Promise<void>;
    exclude(path: any, depth?: any): Promise<void>;
    deleteRules(path: any, depth?: any): Promise<void>;
    isSubscribed(path: any): boolean;
    reduce(tree: any, path?: any[]): SampleTree;
}
export {};
