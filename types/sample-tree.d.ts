import { Value } from "./value.js";
/** A value with a timestamp */
export declare class Sample {
    /** @type {Value} */
    value: Value;
    /** @type {number|null} The time in seconds since 1970, or `null` for the current time */
    time: number | null;
    /**
     * @param {*} value The value, converted using `Value.from()`
     * @param {import("./time.js").Timestamp|null} [time] The timestamp, `null` indicates the current time
     */
    constructor(value: any, time?: import("./time.js").Timestamp | null);
    /** The timestamp as a `Date`, or the current date if the sample has no timestamp */
    get date(): Date;
    /** Set the timestamp to the current time, if it's not set already */
    withTimeSet(): Sample;
    /**
     * Compare two samples.
     * @param {Sample} other
     * @param {Object} [options]
     * @param {number} [options.timeTolerance] The maximum difference between the timestamps, in seconds (default: 0),
     *   e.g. for samples that passed through an encoding with a lower precision
     */
    equals(other: Sample, { timeTolerance }?: {
        timeTolerance?: number;
    }): any;
    /** A description for display, e.g. `21.5 (2024-01-01T12:00:00.000Z)` */
    toString(): string;
    /** Compare samples by time, where samples without a timestamp are the newest */
    static compare(a: any, b: any): number;
}
/**
 * Sort samples by time, and keep only one sample for each timestamp.
 *
 * Of several samples with the same timestamp (including samples without timestamp), the last one in the input is kept.
 * @param {Iterable<Sample>} samples
 * @returns {Sample[]} The samples, oldest first
 */
export declare function uniqueSamples(samples: Iterable<Sample>): Sample[];
/**
 * A tree of samples.
 *
 * A node holds at most one sample for each timestamp, and child names are normalized (see `normalizeName()`).
 * Nodes may exist without samples, e.g. in the response to a request with a limit of `0`.
 */
export declare class SampleTree {
    #private;
    /** @type {Sample[]} The samples at this node, oldest first */
    samples: Sample[];
    /** @type {Map<string, SampleTree>} The nodes below this node */
    children: Map<string, SampleTree>;
    /**
     * @param {Iterable<Sample>} [samples] The samples. Of several samples with the same timestamp, the last one is used.
     * @param {Map<string, SampleTree>|Object<string, SampleTree>} [children] The child nodes. Of equivalent names, the last one is used.
     */
    constructor(samples?: Iterable<Sample>, children?: Map<string, SampleTree> | Record<string, SampleTree>);
    /** Create a tree with a single value */
    static value(value: any, time?: any): SampleTree;
    /**
     * Create a tree from nested objects.
     *
     * Plain objects and `Map` become nodes with children, everything else is converted using `Value.from()`.
     * @param {*} object
     * @param {import("./time.js").Timestamp|null} [time] The timestamp of all samples that don't have one
     *   (including the samples of a `SampleTree` or `Sample`)
     */
    static from(object: any, time?: import("./time.js").Timestamp | null): any;
    /**
     * Create a copy of the tree, where all samples without a timestamp have the given timestamp.
     * @param {import("./time.js").Timestamp|null} time
     */
    withTime(time: import("./time.js").Timestamp | null): any;
    /** Indicate that the tree contains no samples, including in child nodes */
    get isEmpty(): boolean;
    /** The newest sample at this node, or `null` */
    get newestSample(): Sample;
    /** The value of the newest sample at this node, or `null` */
    get newestValue(): Value;
    /**
     * The sample at this node that is valid at the current time, or `null`.
     *
     * This is the newest sample that is not in the future, or a sample without timestamp (which represents the current time).
     * Samples within the current millisecond are not in the future, since they may have been stored with a higher precision.
     * @returns {Sample|null}
     */
    get currentSample(): Sample | null;
    /** The value of `currentSample`, or `null` */
    get currentValue(): Value;
    /** The number of nodes in the tree that contain samples (including this node) */
    get numberOfNodesWithSamples(): number;
    /** The number of samples in the tree (including this node) */
    get totalNumberOfSamples(): number;
    /**
     * The tree combined into a single value: Nodes with samples are represented by their current value (see `currentValue`),
     * and other nodes by a map of their children. This is the reverse of `SampleTree.from()`.
     * @returns {Value}
     */
    get mergedValue(): Value;
    /**
     * Convert the tree to nested JavaScript objects, using `mergedValue` and `Value.toJS()`.
     * @returns {*}
     */
    toJS(): any;
    /**
     * Find the first node that has samples, or not exactly one child.
     *
     * Used to send only the relevant part of a tree, e.g. when parts were removed by subscription rules.
     * @returns {{path: import("./path.js").Path, tree: SampleTree}} The path of the node relative to this node, and the node
     */
    containedTree(): {
        path: import("./path.js").Path;
        tree: SampleTree;
    };
    /**
     * Compare two trees, including the samples and children of all nodes.
     * @param {SampleTree} other
     * @param {Object} [options]
     * @param {number} [options.timeTolerance] The maximum difference between the timestamps of samples, in seconds (default: 0)
     */
    equals(other: SampleTree, options?: {
        timeTolerance?: number;
    }): boolean;
    /** A multi-line description for display */
    toString(): string;
    /**
     * Describe the tree as indented lines.
     * @param {string} [indent]
     * @returns {string[]}
     */
    describe(indent?: string): string[];
    /**
     * Get the node at a path below this node.
     * @param {import("./path.js").Path} path
     * @returns {SampleTree|null}
     */
    node(path: import("./path.js").Path): SampleTree | null;
    /**
     * Get all nodes that contain samples.
     * @param {import("./path.js").Path} [path] The path of this node, used as the prefix for the resulting paths
     * @returns {Generator<{path: import("./path.js").Path, samples: Sample[]}>}
     */
    nodes(path?: import("./path.js").Path): Generator<{
        path: import("./path.js").Path;
        samples: Sample[];
    }>;
    /**
     * Create a tree that only contains a number of levels below this node.
     * @param {number|null} depth The number of levels to include, `null` includes all
     */
    limited(depth: number | null): SampleTree;
    /**
     * Add all samples and nodes of another tree to this tree.
     *
     * Samples of the other tree replace the samples of this tree with the same timestamp.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} path The path of the other tree, relative to this node
     */
    merge(tree: SampleTree, path?: import("./path.js").Path): void;
}
