import { checkPath, normalizeName } from "./path.js";
import { now, toSeconds } from "./time.js";
import { isMapLike, Value } from "./value.js";

/** A value with a timestamp */
export class Sample {

    /** @type {Value} */
    value;

    /** @type {number|null} The time in seconds since 1970, or `null` for the current time */
    time;

    /**
     * @param {*} value The value, converted using `Value.from()`
     * @param {import("./time.js").Timestamp|null} [time] The timestamp, `null` indicates the current time
     */
    constructor(value, time = null) {
        this.value = Value.from(value);
        this.time = toSeconds(time);
        Object.freeze(this);
    }

    /** The timestamp as a `Date`, or the current date if the sample has no timestamp */
    get date() {
        return this.time === null ? new Date() : new Date(this.time * 1000);
    }

    /** Set the timestamp to the current time, if it's not set already */
    withTimeSet() {
        return this.time === null ? new Sample(this.value, now()) : this;
    }

    /** @param {Sample} other */
    equals(other) {
        return this.time === other.time && this.value.equals(other.value);
    }

    /** Compare samples by time, where samples without a timestamp are the newest */
    static compare(a, b) {
        if (a.time === b.time) return 0;
        if (a.time === null) return 1;
        if (b.time === null) return -1;
        return a.time - b.time;
    }
}

/**
 * Sort samples by time, and keep only one sample for each timestamp.
 *
 * Of several samples with the same timestamp (including samples without timestamp), the last one in the input is kept.
 * @param {Iterable<Sample>} samples
 * @returns {Sample[]} The samples, oldest first
 */
export function uniqueSamples(samples) {
    // The sort is stable, so the order of samples with the same timestamp is kept
    const sorted = Array.from(samples).sort(Sample.compare);
    return sorted.filter((sample, index) => index + 1 === sorted.length || sample.time !== sorted[index + 1].time);
}

/**
 * A tree of samples.
 *
 * A node holds at most one sample for each timestamp, and child names are normalized (see `normalizeName()`).
 * Nodes may exist without samples, e.g. in the response to a request with a limit of `0`.
 */
export class SampleTree {

    /** @type {Sample[]} The samples at this node, oldest first */
    samples;

    /** @type {Map<string, SampleTree>} The nodes below this node */
    children;

    /**
     * @param {Iterable<Sample>} [samples] The samples. Of several samples with the same timestamp, the last one is used.
     * @param {Map<string, SampleTree>|Object<string, SampleTree>} [children] The child nodes. Of equivalent names, the last one is used.
     */
    constructor(samples = [], children = new Map()) {
        this.samples = uniqueSamples(samples);
        const entries = children instanceof Map ? children : Object.entries(children);
        this.children = new Map(Array.from(entries, ([name, child]) => [normalizeName(name), child]));
    }

    /** Create a tree with a single value */
    static value(value, time = null) {
        return new SampleTree([new Sample(value, time)]);
    }

    /**
     * Create a tree from nested objects.
     *
     * Plain objects and `Map` become nodes with children, everything else is converted using `Value.from()`.
     * @param {*} object
     * @param {import("./time.js").Timestamp|null} [time] The timestamp of all samples
     */
    static from(object, time = null) {
        if (object instanceof SampleTree) return object;
        if (object instanceof Sample) return new SampleTree([object]);
        if (!isMapLike(object)) return SampleTree.value(object, time);
        const entries = object instanceof Map ? object : Object.entries(object);
        return new SampleTree([], new Map(Array.from(entries, ([key, child]) => [key, SampleTree.from(child, time)])));
    }

    /** Indicate that the tree contains no samples, including in child nodes */
    get isEmpty() {
        return this.samples.length === 0 && Array.from(this.children.values()).every((child) => child.isEmpty);
    }

    /** The newest sample at this node, or `null` */
    get newestSample() {
        return this.samples.at(-1) ?? null;
    }

    /** The value of the newest sample at this node, or `null` */
    get newestValue() {
        return this.newestSample?.value ?? null;
    }

    /**
     * Get the node at a path below this node.
     * @param {import("./path.js").Path} path
     * @returns {SampleTree|null}
     */
    node(path) {
        let node = this;
        for (const name of checkPath(path)) {
            node = node.children.get(name);
            if (!node) return null;
        }
        return node;
    }

    /**
     * Get all nodes that contain samples.
     * @param {import("./path.js").Path} [path] The path of this node, used as the prefix for the resulting paths
     * @returns {Generator<{path: import("./path.js").Path, samples: Sample[]}>}
     */
    *nodes(path = []) {
        if (this.samples.length > 0) yield { path: [...path], samples: this.samples };
        for (const [name, child] of this.children) {
            yield* child.nodes([...path, name]);
        }
    }

    /**
     * Create a tree that only contains a number of levels below this node.
     * @param {number|null} depth The number of levels to include, `null` includes all
     */
    limited(depth) {
        if (depth === null) return this;
        const result = new SampleTree(this.samples);
        if (depth > 0) {
            for (const [name, child] of this.children) {
                result.children.set(name, child.limited(depth - 1));
            }
        }
        return result;
    }

    /**
     * Add all samples and nodes of another tree to this tree.
     *
     * Samples of the other tree replace the samples of this tree with the same timestamp.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} path The path of the other tree, relative to this node
     */
    merge(tree, path = []) {
        let node = this;
        for (const name of path) {
            node = node.#child(name);
        }
        node.samples = uniqueSamples(node.samples.concat(tree.samples));
        for (const [name, child] of tree.children) {
            node.#child(name).merge(child);
        }
    }

    #child(name) {
        name = normalizeName(name);
        let child = this.children.get(name);
        if (!child) {
            child = new SampleTree();
            this.children.set(name, child);
        }
        return child;
    }
}
