import { checkDepth, checkLimit, checkPath } from "./path.js";
import { SampleTree } from "./sample-tree.js";
import { toSeconds } from "./time.js";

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
export function withStorageFunctions(Base) {
    return class extends Base {

        /**
         * Read the current (newest) values at a path and below.
         * @param {import("./path.js").Path} path
         * @param {Object} [options] The option `depth`, and the options of `tree()`
         * @returns {Promise<SampleTree>}
         */
        async currentTree(path, { depth, ...options } = {}) {
            return this.tree(path, { ...options, from: null, to: null, limit: 1, depth });
        }

        /**
         * Read the samples of a single path.
         * @param {import("./path.js").Path} path
         * @param {Object} [options] The options `from`, `to` and `limit`, and the options of `tree()`
         * @returns {Promise<import("./sample-tree.js").Sample[]>} The samples, oldest first
         */
        async samples(path, { from, to, limit, ...options } = {}) {
            return (await this.tree(path, { ...options, from, to, limit, depth: 0 })).samples;
        }

        /**
         * Read the newest sample of a single path.
         * @param {import("./path.js").Path} path
         * @param {Object} [options]
         * @param {import("./time.js").Timestamp} [options.before] Read the sample at or before this time (default: the newest sample)
         * @returns {Promise<import("./sample-tree.js").Sample|null>}
         */
        async currentSample(path, { before, ...options } = {}) {
            const tree = await this.tree(path, { ...options, from: null, to: before, limit: 1, depth: 0 });
            return tree.newestSample;
        }

        /**
         * Read the newest value of a single path.
         * @param {import("./path.js").Path} path
         * @param {Object} [options] See `currentSample()`
         * @returns {Promise<import("./value.js").Value|null>}
         */
        async currentValue(path, options) {
            return (await this.currentSample(path, options))?.value ?? null;
        }

        /**
         * Write a value.
         * @param {import("./path.js").Path} path
         * @param {*} value The value, converted using `Value.from()`
         * @param {Object} [options]
         * @param {import("./time.js").Timestamp} [options.time] The timestamp of the value (default: set by the storage)
         * @returns {Promise<void>}
         */
        async write(path, value, { time, ...options } = {}) {
            await this.writeTree(path, SampleTree.value(value, time), options);
        }

        /**
         * Write multiple samples to a single path.
         * @param {import("./path.js").Path} path
         * @param {Iterable<import("./sample-tree.js").Sample>} samples The samples. Of several samples with the same timestamp, the last one is used.
         * @param {Object} [options] The options of `accept()`
         * @returns {Promise<void>}
         */
        async writeSamples(path, samples, options) {
            await this.writeTree(path, new SampleTree(samples), options);
        }

        /**
         * Write data to a path and below.
         * @param {import("./path.js").Path} path
         * @param {SampleTree|Object} tree The data, converted using `SampleTree.from()`
         * @param {Object} [options] The option `time` for all samples without timestamp, and the options of `accept()`
         * @returns {Promise<void>}
         */
        async writeTree(path, tree, { time, ...options } = {}) {
            await this.accept(SampleTree.from(tree, toSeconds(time)), path, options);
        }
    };
}

/**
 * Check and normalize the options of a request or deletion.
 * @param {RequestOptions} [options]
 * @returns {{from: number|null, to: number|null, depth: number|null, limit: number|null}}
 */
export function checkRequest({ from, to, depth, limit } = {}) {
    return { from: toSeconds(from), to: toSeconds(to), depth: checkDepth(depth), limit: checkLimit(limit) };
}

/**
 * Check a receiver, which must be `null` or provide `accept()`.
 * @param {Receiver|null|undefined} receiver
 * @returns {Receiver|null}
 */
export function checkReceiver(receiver) {
    if (receiver === null || receiver === undefined) return null;
    if (typeof receiver.accept !== "function") throw new TypeError("A receiver must provide `accept(tree, path)`");
    return receiver;
}

/**
 * Forward data to a receiver, after removing the parts that are not subscribed (as by `Observable.distribute` in Swift).
 *
 * Only the smallest sub-tree containing the remaining data is forwarded.
 * @param {Receiver|null} receiver
 * @param {import("./path-rules.js").PathRules} rules
 * @param {SampleTree} tree
 * @param {import("./path.js").Path} path
 */
export async function distribute(receiver, rules, tree, path) {
    if (!receiver) return;
    const reduced = rules.reduce(tree, path);
    if (!reduced) return;
    const contained = reduced.containedTree();
    await receiver.accept(contained.tree, [...path, ...contained.path]);
}

/**
 * Check a path and an optional subscription depth.
 * @returns {[import("./path.js").Path, number|null]}
 */
export function checkRule(path, depth) {
    return [checkPath(path), depth === null || depth === undefined ? null : checkDepth(Math.max(0, depth))];
}
