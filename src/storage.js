import { checkReceiver, checkRequest, checkRule, distribute, withStorageFunctions } from "./components.js";
import { getDefaultLogger } from "./log.js";
import { checkLimit, checkPath } from "./path.js";
import { PathRules } from "./path-rules.js";
import { Sample, SampleTree } from "./sample-tree.js";
import { endOfNow, toSeconds } from "./time.js";

// MARK: Storage operations on trees

/**
 * Determine the samples of a node selected by an interval.
 *
 * The samples must be sorted by time (oldest first), with at most one sample per timestamp.
 * @param {import("./sample-tree.js").Sample[]} samples
 * @param {number|null} start The start of the interval (exclusive)
 * @param {number|null} end The end of the interval (inclusive)
 * @returns {{lower: number, upper: number, descending: boolean}} The range of selected indices, and the sort order of the selection
 */
function selectRange(samples, start, end) {
    if (start === null) {
        // Newest first, up to the end (inclusive)
        return { lower: 0, upper: end === null ? samples.length : firstIndexAfter(samples, end), descending: true };
    }
    if (end === null) {
        return { lower: firstIndexAfter(samples, start), upper: samples.length, descending: false };
    }
    if (start >= end) {
        // Reversed interval: `end <= t < start`, newest first. No samples if both are equal.
        return { lower: firstIndexAtOrAfter(samples, end), upper: firstIndexAtOrAfter(samples, start), descending: true };
    }
    return { lower: firstIndexAfter(samples, start), upper: firstIndexAfter(samples, end), descending: false };
}

/** Apply a limit to a range in its sort order */
function limitRange({ lower, upper, descending }, limit) {
    if (limit === null || upper - lower <= limit) return { lower, upper };
    return descending ? { lower: upper - limit, upper } : { lower, upper: lower + limit };
}

/** The index of the first sample with a timestamp after a time (samples without timestamp are the newest) */
function firstIndexAfter(samples, time) {
    return partitioningIndex(samples, (sample) => sample.time === null || sample.time > time);
}

/** The index of the first sample with a timestamp at or after a time */
function firstIndexAtOrAfter(samples, time) {
    return partitioningIndex(samples, (sample) => sample.time === null || sample.time >= time);
}

/** Binary search for the first element matching a predicate, which must be `false` for all elements before it */
function partitioningIndex(array, predicate) {
    let low = 0;
    let high = array.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (predicate(array[middle])) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    return low;
}

/**
 * Select the samples of a node, as specified for `Provider.tree()` in soil-core-swift.
 * @param {import("./sample-tree.js").Sample[]} samples The samples, sorted by time (oldest first)
 * @param {number|null} start
 * @param {number|null} end
 * @param {number|null} limit
 * @returns {import("./sample-tree.js").Sample[]} The selected samples, oldest first
 */
export function selectSamples(samples, start, end, limit) {
    const { lower, upper } = limitRange(selectRange(samples, start, end), limit);
    return samples.slice(lower, upper);
}

/**
 * Store a tree at a node, setting the current time for samples without timestamp (see `currentTime()`).
 * @param {SampleTree} node The node of the storage, which is modified
 * @param {SampleTree} tree
 */
export function saveTree(node, tree) {
    for (const sample of tree.samples) {
        insertSample(node.samples, sample.time === null ? new Sample(sample.value, currentTime(node.samples)) : sample);
    }
    for (const [name, child] of tree.children) {
        saveTree(childNode(node, name), child);
    }
}

/**
 * The timestamp for a new sample without timestamp at a node.
 *
 * `Date.now()` only has millisecond precision (soil-core-swift uses microseconds), so samples stored
 * within the same millisecond would replace each other. A sample is therefore placed one microsecond
 * after the newest sample if that one is in the current millisecond. Microseconds are kept by soil-core-swift,
 * and the time stays within the current millisecond, so that `endOfNow()` includes it.
 * @param {import("./sample-tree.js").Sample[]} samples The samples of the node, sorted by time
 * @returns {number}
 */
function currentTime(samples) {
    const millisecond = Date.now();
    const time = millisecond / 1000;
    const newest = samples.at(-1)?.time;
    if (newest === undefined || newest < time) return time;
    const next = Math.round(newest * 1e6 + 1) / 1e6;
    // Newer samples (e.g. in the future, or more than 1000 in a millisecond) don't change the current time
    return next < (millisecond + 1) / 1000 ? next : time;
}

/** Insert a sample into the sorted samples of a node, replacing a sample with the same timestamp */
function insertSample(samples, sample) {
    // Most samples are expected to be newer than the existing ones
    const last = samples.at(-1);
    if (!last || last.time < sample.time) {
        samples.push(sample);
        return;
    }
    const index = firstIndexAtOrAfter(samples, sample.time);
    samples.splice(index, samples[index]?.time === sample.time ? 1 : 0, sample);
}

function childNode(node, name) {
    let child = node.children.get(name);
    if (!child) {
        child = new SampleTree();
        node.children.set(name, child);
    }
    return child;
}

/** Remove the oldest samples of the nodes that received data, if they exceed the limit */
function trimHistory(node, tree, limit) {
    if (node.samples.length > limit) node.samples.splice(0, node.samples.length - limit);
    for (const [name, child] of tree.children) trimHistory(node.children.get(name), child, limit);
}

/**
 * Select the data of a node and below.
 * @param {SampleTree} node
 * @param {{from: number|null, to: number|null, depth: number|null, limit: number|null}} request
 * @returns {SampleTree}
 */
export function selectTree(node, { from, to, depth, limit }) {
    const result = new SampleTree(selectSamples(node.samples, from, to, limit));
    if (depth !== null && depth <= 0) return result;
    for (const [name, child] of node.children) {
        result.children.set(name, selectTree(child, { from, to, depth: depth === null ? null : depth - 1, limit }));
    }
    return result;
}

/**
 * Delete the selected samples of a node and below, and remove nodes without samples and children.
 * @param {SampleTree} node
 * @param {{from: number|null, to: number|null, depth: number|null, limit: number|null}} request
 */
export function deleteFromTree(node, { from, to, depth, limit }) {
    const { lower, upper } = limitRange(selectRange(node.samples, from, to), limit);
    node.samples.splice(lower, upper - lower);
    if (depth !== null && depth <= 0) return;
    for (const [name, child] of node.children) {
        deleteFromTree(child, { from, to, depth: depth === null ? null : depth - 1, limit });
        if (child.samples.length === 0 && child.children.size === 0) node.children.delete(name);
    }
}

// MARK: In-memory storage

/**
 * A storage that keeps all samples in memory, e.g. for testing, caching, or hosting a small amount of data.
 *
 * All operations are applied immediately, before the functions return (as for `SynchronousStorage` of soil-core-swift),
 * so the returned promises are already resolved. The synchronous functions (`treeSync()` etc.) provide direct access.
 * Samples without timestamp are stored with the current time.
 */
export class InMemoryStorage extends withStorageFunctions(Object) {

    /** The root node of the data */
    #root = new SampleTree();
    /** The maximum number of samples per node, or `null` */
    #historyLimit;

    /**
     * @param {Object} [options]
     * @param {number|null} [options.historyLimit] The maximum number of samples to keep for each path (default: all).
     *   When a node has more samples, the oldest ones are removed.
     */
    constructor({ historyLimit = null } = {}) {
        super();
        this.#historyLimit = checkLimit(historyLimit);
        if (this.#historyLimit === 0) throw new RangeError("The history limit must be at least 1");
    }

    /**
     * Store data.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>}
     */
    accept(tree, path = []) {
        this.acceptSync(tree, path);
        return Promise.resolve();
    }

    /**
     * Read data, see `RequestOptions` for the selection of samples.
     * @param {import("./path.js").Path} path
     * @param {import("./components.js").RequestOptions} [options]
     * @returns {Promise<SampleTree>}
     */
    async tree(path, options) {
        return this.treeSync(path, options);
    }

    /**
     * Delete data, selected in the same way as for `tree()`.
     * @param {import("./path.js").Path} path
     * @param {import("./components.js").RequestOptions} [options]
     * @returns {Promise<void>}
     */
    delete(path, options) {
        this.deleteSync(path, options);
        return Promise.resolve();
    }

    // MARK: Synchronous access

    /** Store data, see `accept()` */
    acceptSync(tree, path = []) {
        if (!(tree instanceof SampleTree)) throw new TypeError("Expected a SampleTree");
        let node = this.#root;
        for (const name of checkPath(path)) node = childNode(node, name);
        saveTree(node, tree);
        if (this.#historyLimit !== null) trimHistory(node, tree, this.#historyLimit);
    }

    /** Read data, see `tree()` */
    treeSync(path, options) {
        const request = checkRequest(options);
        const node = this.#root.node(checkPath(path));
        return node ? selectTree(node, request) : new SampleTree();
    }

    /** Delete data, see `delete()` */
    deleteSync(path, options) {
        const request = checkRequest(options);
        const node = this.#root.node(checkPath(path));
        // As in soil-core-swift, only empty nodes below the path are removed, the node at the path is kept
        if (node) deleteFromTree(node, request);
    }

    /**
     * The newest sample of a path at a time.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.before] The time (inclusive, default: the current time)
     * @returns {import("./sample-tree.js").Sample|null}
     */
    sampleSync(path, { before } = {}) {
        return this.treeSync(path, { to: toSeconds(before) ?? endOfNow(), limit: 1, depth: 0 }).newestSample;
    }

    /**
     * The newest value of a path at a time.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] See `sampleSync()`
     * @returns {import("./value.js").Value|null}
     */
    valueSync(path, options) {
        return this.sampleSync(path, options)?.value ?? null;
    }

    /**
     * All samples of a path in an interval.
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {import("./time.js").Timestamp} [options.from] The start of the interval (exclusive)
     * @param {import("./time.js").Timestamp} [options.to] The end of the interval (inclusive)
     * @returns {import("./sample-tree.js").Sample[]} The samples, oldest first
     */
    samplesSync(path, { from, to } = {}) {
        const node = this.#root.node(checkPath(path));
        // An interval from the beginning to the end of time, to select in ascending order
        return node ? selectSamples(node.samples, toSeconds(from) ?? -Infinity, toSeconds(to) ?? Infinity, null) : [];
    }

    /**
     * The values of all direct children of a path at a time. Children without values are omitted.
     * @param {import("./path.js").Path} path
     * @param {Object} [options] See `sampleSync()`
     * @returns {Map<string, import("./value.js").Value>}
     */
    childValues(path, { before } = {}) {
        const tree = this.treeSync(path, { to: toSeconds(before) ?? endOfNow(), limit: 1, depth: 1 });
        const result = new Map();
        for (const [name, child] of tree.children) {
            if (child.newestValue) result.set(name, child.newestValue);
        }
        return result;
    }
}

// MARK: Observing storage

/** Tracks the subscription rules and the receiver of an observable */
class Subscriptions {

    rules = new PathRules();
    /** @type {import("./components.js").Receiver|null} */
    receiver = null;

    setReceiver(receiver) {
        this.receiver = checkReceiver(receiver);
    }

    include(path, depth) {
        this.rules.include(...checkRule(path, depth));
        return Promise.resolve();
    }

    exclude(path, depth) {
        this.rules.exclude(...checkRule(path, depth));
        return Promise.resolve();
    }

    deleteRules(path, depth) {
        this.rules.deleteRules(...checkRule(path, depth));
        return Promise.resolve();
    }

    distribute(tree, path) {
        return distribute(this.receiver, this.rules, tree, path);
    }
}

/**
 * Make a storage observable: Data received by this component is stored,
 * and then forwarded to the receiver if it matches the subscription rules.
 *
 * The component has a single receiver. Use `SharedObservingStorage` to serve multiple observers with different subscriptions.
 */
export class ObservingStorage extends withStorageFunctions(Object) {

    /** The wrapped storage */
    storage;

    #subscriptions = new Subscriptions();

    /** @param {import("./components.js").Storage} storage The storage of the data */
    constructor(storage) {
        super();
        this.storage = storage;
    }

    /** The subscription rules */
    get rules() {
        return this.#subscriptions.rules;
    }

    /**
     * Store data, and forward it to the receiver if subscribed.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>} Resolves after the data was stored and accepted by the receiver
     */
    async accept(tree, path = []) {
        path = checkPath(path);
        if (tree.isEmpty) return;
        await this.storage.accept(tree, path);
        await this.#subscriptions.distribute(tree, path);
    }

    /** @see InMemoryStorage#tree */
    tree(path, options) {
        return this.storage.tree(path, options);
    }

    /** @see InMemoryStorage#delete */
    delete(path, options) {
        return this.storage.delete(path, options);
    }

    /** @param {import("./components.js").Receiver|null} receiver The receiver of the subscribed data */
    setReceiver(receiver) {
        this.#subscriptions.setReceiver(receiver);
    }

    getReceiver() {
        return this.#subscriptions.receiver;
    }

    /** Include a path (and `depth` levels below it, default: all) in the subscription */
    include(path, depth = null) {
        return this.#subscriptions.include(path, depth);
    }

    /** Exclude a path (and `depth` levels below it, default: all) from the subscription */
    exclude(path, depth = null) {
        return this.#subscriptions.exclude(path, depth);
    }

    /** Delete the subscription rules at a path, and `depth` levels below it (default: all) */
    deleteRules(path, depth = null) {
        return this.#subscriptions.deleteRules(path, depth);
    }

    /** Check if a path is included in the subscription */
    isSubscribed(path) {
        return this.rules.isIncluded(path);
    }

    /** Remove all parts of a tree that are not subscribed, see `PathRules.reduce()` */
    reduce(tree, path = []) {
        return this.rules.reduce(tree, path);
    }
}

/**
 * Share a single storage between multiple observers with their own subscriptions, e.g. one for each connection of a server.
 *
 * Data written through any client is stored once, and then forwarded to all clients (including the writer) whose subscriptions match.
 * Each client delivers its data in order, without waiting for other clients.
 *
 * Clients are only weakly referenced, and are removed when they are garbage collected, or when they are closed.
 */
export class SharedObservingStorage {

    /** The storage of the data */
    storage;

    /** @type {Map<number, WeakRef<SharedObservingStorageClient>>} */
    #clients = new Map();
    #nextId = 0;
    #logger;

    /**
     * @param {import("./components.js").Storage} storage
     * @param {Object} [options]
     * @param {import("./log.js").Logger} [options.logger] The logger for errors of receivers (default: the default logger)
     */
    constructor(storage, { logger = null } = {}) {
        this.storage = storage;
        this.#logger = logger;
    }

    /** The logger for errors of receivers */
    get logger() {
        return this.#logger ?? getDefaultLogger();
    }

    /**
     * Create a client with its own receiver and subscriptions.
     * @returns {SharedObservingStorageClient}
     */
    makeClient() {
        const id = this.#nextId;
        this.#nextId += 1;
        const client = new SharedObservingStorageClient(this, () => this.#clients.delete(id));
        this.#clients.set(id, new WeakRef(client));
        return client;
    }

    /** The number of active clients */
    get clientCount() {
        return Array.from(this.#clients.values()).filter((reference) => reference.deref()).length;
    }

    /**
     * Store data, and queue it for distribution to all clients.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} path
     */
    async store(tree, path) {
        if (tree.isEmpty) return;
        await this.storage.accept(tree, path);
        for (const [id, reference] of this.#clients) {
            const client = reference.deref();
            if (client) {
                client.enqueue(tree, path);
            } else {
                this.#clients.delete(id);
            }
        }
    }
}

/**
 * The view of a single client on a `SharedObservingStorage`, which is an observable storage.
 *
 * Data accepted by the client is stored in the shared storage, and then distributed to all matching clients.
 * Reading and deleting are forwarded to the shared storage.
 */
export class SharedObservingStorageClient extends withStorageFunctions(Object) {

    #shared;
    #remove;
    #subscriptions = new Subscriptions();
    /** The delivery of queued data, which is processed in order */
    #queue = Promise.resolve();

    /** @private Use `SharedObservingStorage.makeClient()` */
    constructor(shared, remove) {
        super();
        this.#shared = shared;
        this.#remove = remove;
    }

    /** Stop receiving data from the shared storage */
    close() {
        this.#remove();
        this.#subscriptions.setReceiver(null);
    }

    /** @private Queue data for delivery to the receiver */
    enqueue(tree, path) {
        this.#queue = this.#queue
            .then(() => this.#subscriptions.distribute(tree, path))
            .catch((error) => this.#shared.logger.error("Failed to deliver data", error));
    }

    /**
     * Store data in the shared storage, and distribute it to all clients.
     * @returns {Promise<void>} Resolves when the data is stored and queued for all clients, but not necessarily delivered
     */
    accept(tree, path = []) {
        return this.#shared.store(tree, checkPath(path));
    }

    tree(path, options) {
        return this.#shared.storage.tree(path, options);
    }

    delete(path, options) {
        return this.#shared.storage.delete(path, options);
    }

    /** The subscription rules */
    get rules() {
        return this.#subscriptions.rules;
    }

    setReceiver(receiver) {
        this.#subscriptions.setReceiver(receiver);
    }

    getReceiver() {
        return this.#subscriptions.receiver;
    }

    include(path, depth = null) {
        return this.#subscriptions.include(path, depth);
    }

    exclude(path, depth = null) {
        return this.#subscriptions.exclude(path, depth);
    }

    deleteRules(path, depth = null) {
        return this.#subscriptions.deleteRules(path, depth);
    }

    isSubscribed(path) {
        return this.rules.isIncluded(path);
    }

    reduce(tree, path = []) {
        return this.rules.reduce(tree, path);
    }
}
