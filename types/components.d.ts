import { SampleTree } from "./sample-tree.js";
export type Receiver = {
    /**
     *   Receive a tree for a path. The promise resolves once the data is processed (e.g. stored or sent).
     */
    accept: (tree: SampleTree, path: import("./path.js").Path) => (Promise<void> | void);
};
export type Provider = {
    /**
     *   Read the data at a path and below.
     */
    tree: (path: import("./path.js").Path, options?: RequestOptions) => Promise<SampleTree>;
};
export type RequestOptions = {
    /**
     * The start of the interval (exclusive, default: beginning of time)
     */
    from?: import("./time.js").Timestamp | null;
    /**
     * The end of the interval (inclusive, default: end of time)
     */
    to?: import("./time.js").Timestamp | null;
    /**
     * The number of levels below the path (default: all)
     */
    depth?: number | null;
    /**
     * The maximum number of samples per node (default: all)
     *
     * The samples are selected (and limited) in the order:
     * - descending (newest first), if `from` is not set
     * - ascending (oldest first), if `from` is set and `to` is not set, or if `from < to`
     * - descending, if `from > to`
     * - no samples, if `from == to`
     *
     * Unlike in Swift, the samples of results are always sorted with the oldest sample first.
     */
    limit?: number | null;
};
export type Storage = Receiver & Provider & {
    delete: (path: import("./path.js").Path, options?: RequestOptions) => Promise<void>;
};
export type Distributor = {
    /**
     * Set the receiver of the data
     */
    setReceiver: (receiver: Receiver | null) => void;
    getReceiver: () => Receiver | null;
};
export type ObservableFunctions = {
    /**
     * Include a path in the subscription
     */
    include: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    /**
     * Exclude a path from the subscription
     */
    exclude: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    /**
     * Delete the subscription rules at a path and below
     */
    deleteRules: (path: import("./path.js").Path, depth?: number | null) => Promise<void>;
    /**
     * Check if a path is included in the subscription
     */
    isSubscribed: (path: import("./path.js").Path) => boolean;
    /**
     * Remove all parts of a tree that are not subscribed
     */
    reduce: (tree: SampleTree, path: import("./path.js").Path) => SampleTree | null;
};
export type Observable = Distributor & ObservableFunctions;
export type ObservableStorage = Observable & Storage;
export type StorageFunctions = {
    /**
     *   Read the current (newest) values at a path and below
     */
    currentTree: (path: import("./path.js").Path, options?: {
        depth?: number | null;
        [option: string]: any;
    }) => Promise<SampleTree>;
    /**
     *   Read the samples of a single path, oldest first
     */
    samples: (path: import("./path.js").Path, options?: RequestOptions & {
        [option: string]: any;
    }) => Promise<import("./sample-tree.js").Sample[]>;
    /**
     *   Read the newest sample of a single path
     */
    currentSample: (path: import("./path.js").Path, options?: {
        before?: import("./time.js").Timestamp;
        [option: string]: any;
    }) => Promise<import("./sample-tree.js").Sample | null>;
    /**
     *   Read the newest value of a single path
     */
    currentValue: (path: import("./path.js").Path, options?: {
        before?: import("./time.js").Timestamp;
        [option: string]: any;
    }) => Promise<import("./value.js").Value | null>;
    /**
     *   Write a value, converted using `Value.from()`
     */
    write: (path: import("./path.js").Path, value: any, options?: {
        time?: import("./time.js").Timestamp;
        [option: string]: any;
    }) => Promise<void>;
    /**
     *   Write multiple samples to a single path
     */
    writeSamples: (path: import("./path.js").Path, samples: Iterable<import("./sample-tree.js").Sample>, options?: any) => Promise<void>;
    /**
     *   Write data to a path and below, converted using `SampleTree.from()`
     */
    writeTree: (path: import("./path.js").Path, tree: SampleTree | any, options?: {
        time?: import("./time.js").Timestamp;
        [option: string]: any;
    }) => Promise<void>;
};
/**
 * The interfaces of SOIL components, as defined by soil-core-swift.
 *
 * Components are plain objects implementing some of these functions, so they can be combined freely.
 * Operations that may take time return promises, which correspond to the `Request` of soil-core-swift.
 *
 * @typedef {Object} Receiver A component that receives data
 * @property {(tree: SampleTree, path: import("./path.js").Path) => (Promise<void>|void)} accept
 *   Receive a tree for a path. The promise resolves once the data is processed (e.g. stored or sent).
 *
 * @typedef {Object} Provider A component that provides data on request
 * @property {(path: import("./path.js").Path, options?: RequestOptions) => Promise<SampleTree>} tree
 *   Read the data at a path and below.
 *
 * @typedef {Object} RequestOptions The selection of samples for reading and deleting
 * @property {import("./time.js").Timestamp|null} [from] The start of the interval (exclusive, default: beginning of time)
 * @property {import("./time.js").Timestamp|null} [to] The end of the interval (inclusive, default: end of time)
 * @property {number|null} [depth] The number of levels below the path (default: all)
 * @property {number|null} [limit] The maximum number of samples per node (default: all)
 *
 * The samples are selected (and limited) in the order:
 * - descending (newest first), if `from` is not set
 * - ascending (oldest first), if `from` is set and `to` is not set, or if `from < to`
 * - descending, if `from > to`
 * - no samples, if `from == to`
 *
 * Unlike in Swift, the samples of results are always sorted with the oldest sample first.
 *
 * @typedef {Receiver & Provider & {delete: (path: import("./path.js").Path, options?: RequestOptions) => Promise<void>}} Storage
 *   A component that stores data. `delete` selects the samples to delete in the same way as `tree`.
 *
 * @typedef {Object} Distributor A component that sends data without being asked
 * @property {(receiver: Receiver|null) => void} setReceiver Set the receiver of the data
 * @property {() => Receiver|null} getReceiver
 *
 * @typedef {Object} ObservableFunctions
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} include Include a path in the subscription
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} exclude Exclude a path from the subscription
 * @property {(path: import("./path.js").Path, depth?: number|null) => Promise<void>} deleteRules Delete the subscription rules at a path and below
 * @property {(path: import("./path.js").Path) => boolean} isSubscribed Check if a path is included in the subscription
 * @property {(tree: SampleTree, path: import("./path.js").Path) => SampleTree|null} reduce Remove all parts of a tree that are not subscribed
 *
 * @typedef {Distributor & ObservableFunctions} Observable A component that sends the data matching a subscription to its receiver
 * @typedef {Observable & Storage} ObservableStorage
 */
/**
 * The functions added by `withStorageFunctions()`.
 * @typedef {Object} StorageFunctions
 * @property {(path: import("./path.js").Path, options?: {depth?: number|null, [option: string]: any}) => Promise<SampleTree>} currentTree
 *   Read the current (newest) values at a path and below
 * @property {(path: import("./path.js").Path, options?: RequestOptions & {[option: string]: any}) => Promise<import("./sample-tree.js").Sample[]>} samples
 *   Read the samples of a single path, oldest first
 * @property {(path: import("./path.js").Path, options?: {before?: import("./time.js").Timestamp, [option: string]: any}) => Promise<import("./sample-tree.js").Sample|null>} currentSample
 *   Read the newest sample of a single path
 * @property {(path: import("./path.js").Path, options?: {before?: import("./time.js").Timestamp, [option: string]: any}) => Promise<import("./value.js").Value|null>} currentValue
 *   Read the newest value of a single path
 * @property {(path: import("./path.js").Path, value: any, options?: {time?: import("./time.js").Timestamp, [option: string]: any}) => Promise<void>} write
 *   Write a value, converted using `Value.from()`
 * @property {(path: import("./path.js").Path, samples: Iterable<import("./sample-tree.js").Sample>, options?: Object) => Promise<void>} writeSamples
 *   Write multiple samples to a single path
 * @property {(path: import("./path.js").Path, tree: SampleTree|Object, options?: {time?: import("./time.js").Timestamp, [option: string]: any}) => Promise<void>} writeTree
 *   Write data to a path and below, converted using `SampleTree.from()`
 */
/**
 * Add the convenience functions for reading and writing to a class with `tree(path, options)` and `accept(tree, path, options)`.
 *
 * Additional options (e.g. a `timeout`) are passed on to `tree()` and `accept()`.
 * @template {new (...args: any[]) => any} T
 * @param {T} Base
 * @returns {T & (new (...args: any[]) => StorageFunctions)}
 */
export declare function withStorageFunctions<T extends new (...args: any[]) => any>(Base: T): T & (new (...args: any[]) => StorageFunctions);
/**
 * Check and normalize the options of a request or deletion.
 * @param {RequestOptions} [options]
 * @returns {{from: number|null, to: number|null, depth: number|null, limit: number|null}}
 */
export declare function checkRequest({ from, to, depth, limit }?: RequestOptions): {
    from: number | null;
    to: number | null;
    depth: number | null;
    limit: number | null;
};
/**
 * Check a receiver, which must be `null` or provide `accept()`.
 * @param {Receiver|null|undefined} receiver
 * @returns {Receiver|null}
 */
export declare function checkReceiver(receiver: Receiver | null | undefined): Receiver | null;
/**
 * Forward data to a receiver, after removing the parts that are not subscribed (as by `Observable.distribute` in Swift).
 *
 * Only the smallest sub-tree containing the remaining data is forwarded.
 * @param {Receiver|null} receiver
 * @param {import("./path-rules.js").PathRules} rules
 * @param {SampleTree} tree
 * @param {import("./path.js").Path} path
 */
export declare function distribute(receiver: Receiver | null, rules: import("./path-rules.js").PathRules, tree: SampleTree, path: import("./path.js").Path): Promise<void>;
/**
 * Check a path and an optional subscription depth.
 * @returns {[import("./path.js").Path, number|null]}
 */
export declare function checkRule(path: any, depth: any): [import("./path.js").Path, number | null];
