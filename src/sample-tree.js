import { checkPath, normalizeName } from "./path.js";
import { endOfNow, now, toSeconds } from "./time.js";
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

    /**
     * Compare two samples.
     * @param {Sample} other
     * @param {Object} [options]
     * @param {number} [options.timeTolerance] The maximum difference between the timestamps, in seconds (default: 0),
     *   e.g. for samples that passed through an encoding with a lower precision
     */
    equals(other, { timeTolerance = 0 } = {}) {
        return timesAreEqual(this.time, other.time, timeTolerance) && this.value.equals(other.value);
    }

    /** A description for display, e.g. `21.5 (2024-01-01T12:00:00.000Z)` */
    toString() {
        return `${this.value} (${this.time === null ? "now" : this.date.toISOString()})`;
    }

    /** Compare samples by time, where samples without a timestamp are the newest */
    static compare(a, b) {
        if (a.time === b.time) return 0;
        if (a.time === null) return 1;
        if (b.time === null) return -1;
        return a.time - b.time;
    }
}

/** Indicate that a sample with time `a` is sorted before a sample with a different time `b`. Samples without time are sorted last. */
function isBefore(a, b) {
    return a !== null && (b === null || a < b);
}

/** Compare optional timestamps with a tolerance */
function timesAreEqual(a, b, tolerance) {
    if (a === null || b === null) return a === b;
    return Math.abs(a - b) <= tolerance;
}

/**
 * Sort samples by time, and keep only one sample for each timestamp.
 *
 * Of several samples with the same timestamp (including samples without timestamp), the last one in the input is kept.
 * @param {Iterable<Sample>} samples
 * @returns {Sample[]} The samples, oldest first
 */
export function uniqueSamples(samples) {
    const array = Array.from(samples);
    // Most samples are already sorted, with unique timestamps
    if (array.every((sample, index) => index === 0 || isBefore(array[index - 1].time, sample.time))) return array;
    // The sort is stable, so the order of samples with the same timestamp is kept
    const sorted = array.sort(Sample.compare);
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
     * @param {import("./time.js").Timestamp|null} [time] The timestamp of all samples that don't have one
     *   (including the samples of a `SampleTree` or `Sample`)
     */
    static from(object, time = null) {
        if (object instanceof SampleTree) return time === null ? object : object.withTime(time);
        if (object instanceof Sample) return new SampleTree([object]).withTime(time);
        if (!isMapLike(object)) return SampleTree.value(object, time);
        const entries = object instanceof Map ? object : Object.entries(object);
        return new SampleTree([], new Map(Array.from(entries, ([key, child]) => [key, SampleTree.from(child, time)])));
    }

    /**
     * Create a copy of the tree, where all samples without a timestamp have the given timestamp.
     * @param {import("./time.js").Timestamp|null} time
     */
    withTime(time) {
        time = toSeconds(time);
        if (time === null) return this;
        const samples = this.samples.map((sample) => sample.time === null ? new Sample(sample.value, time) : sample);
        return new SampleTree(samples, new Map(Array.from(this.children, ([name, child]) => [name, child.withTime(time)])));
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
     * The sample at this node that is valid at the current time, or `null`.
     *
     * This is the newest sample that is not in the future, or a sample without timestamp (which represents the current time).
     * Samples within the current millisecond are not in the future, since they may have been stored with a higher precision.
     * @returns {Sample|null}
     */
    get currentSample() {
        const time = endOfNow();
        let result = null;
        for (const sample of this.samples) {
            if (sample.time === null) return sample;
            if (sample.time <= time) result = sample;
        }
        return result;
    }

    /** The value of `currentSample`, or `null` */
    get currentValue() {
        return this.currentSample?.value ?? null;
    }

    /** The number of nodes in the tree that contain samples (including this node) */
    get numberOfNodesWithSamples() {
        let count = this.samples.length > 0 ? 1 : 0;
        for (const child of this.children.values()) count += child.numberOfNodesWithSamples;
        return count;
    }

    /** The number of samples in the tree (including this node) */
    get totalNumberOfSamples() {
        let count = this.samples.length;
        for (const child of this.children.values()) count += child.totalNumberOfSamples;
        return count;
    }

    /**
     * The tree combined into a single value: Nodes with samples are represented by their current value (see `currentValue`),
     * and other nodes by a map of their children. This is the reverse of `SampleTree.from()`.
     * @returns {Value}
     */
    get mergedValue() {
        const value = this.currentValue;
        if (value !== null) return value;
        return Value.map(new Map(Array.from(this.children, ([name, child]) => [name, child.mergedValue])));
    }

    /**
     * Convert the tree to nested JavaScript objects, using `mergedValue` and `Value.toJS()`.
     * @returns {*}
     */
    toJS() {
        return this.mergedValue.toJS();
    }

    /**
     * Find the first node that has samples, or not exactly one child.
     *
     * Used to send only the relevant part of a tree, e.g. when parts were removed by subscription rules.
     * @returns {{path: import("./path.js").Path, tree: SampleTree}} The path of the node relative to this node, and the node
     */
    containedTree() {
        const path = [];
        let tree = this;
        while (tree.samples.length === 0 && tree.children.size === 1) {
            const [[name, child]] = tree.children;
            path.push(name);
            tree = child;
        }
        return { path, tree };
    }

    /**
     * Compare two trees, including the samples and children of all nodes.
     * @param {SampleTree} other
     * @param {Object} [options]
     * @param {number} [options.timeTolerance] The maximum difference between the timestamps of samples, in seconds (default: 0)
     */
    equals(other, options) {
        if (!(other instanceof SampleTree) || this.samples.length !== other.samples.length) return false;
        if (!this.samples.every((sample, index) => sample.equals(other.samples[index], options))) return false;
        if (this.children.size !== other.children.size) return false;
        for (const [name, child] of this.children) {
            const otherChild = other.children.get(name);
            if (!otherChild || !child.equals(otherChild, options)) return false;
        }
        return true;
    }

    /** A multi-line description for display */
    toString() {
        return this.describe().join("\n");
    }

    /**
     * Describe the tree as indented lines.
     * @param {string} [indent]
     * @returns {string[]}
     */
    describe(indent = "  ") {
        const lines = [];
        if (this.samples.length > 0) {
            lines.push("samples:", ...this.samples.map((sample) => indent + sample));
        }
        if (this.children.size > 0) {
            lines.push("children:");
            for (const [name, child] of this.children) {
                lines.push(`${indent}${name}:`, ...child.describe(indent).map((line) => indent + indent + line));
            }
        }
        return lines;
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
