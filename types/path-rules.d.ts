import { SampleTree } from "./sample-tree.js";
/**
 * A set of inclusion and exclusion rules for paths, as used by subscriptions (`PathRules` of soil-core-swift).
 *
 * A rule at a path with a depth `d` applies to the path and all paths up to `d` levels below it,
 * where a depth of `null` covers the full sub-tree, and negative depths are treated as zero.
 *
 * To decide if a path is included, the nodes along the path are traversed from the deepest one towards the root,
 * and the first node with an applicable rule decides.
 * Within a node, the rule with the smaller depth takes precedence.
 * If no rule applies, the path is not included.
 *
 * Multiple inclusions and exclusions can be specified for the same path, e.g. `include(depth: 3)`, `exclude(depth: 2)`, `include(depth: 1)`.
 * Adding a rule removes the opposite rule with the same depth at the path.
 *
 * Unlike in Swift, the rules are mutable objects. Use `copy()` to share them.
 */
export declare class PathRules {
    #private;
    /** @type {Map<string, PathRules>} The nodes below this node */
    children: Map<string, PathRules>;
    /** Indicate if rules are present at this node */
    get hasRules(): boolean;
    /** The number of rules at this node */
    get numberOfRules(): number;
    /** The number of rules of all nodes */
    get totalNumberOfRules(): number;
    /** Indicate if any rules are defined, at this node or below */
    get hasRulesInTree(): boolean;
    /** Indicate that the node has no rules and no children (without checking the children) */
    get isEmpty(): boolean;
    /** The number of nodes, including this node */
    get numberOfNodes(): number;
    /**
     * All rules, as the messages to establish them at a remote (in no particular order).
     * @param {import("./path.js").Path} [path] The path of this node
     * @returns {Generator<{type: "include"|"exclude", path: import("./path.js").Path, depth: number|null}>}
     */
    rules(path?: import("./path.js").Path): Generator<{
        type: "include" | "exclude";
        path: import("./path.js").Path;
        depth: number | null;
    }>;
    /** Create an independent copy of the rules */
    copy(): PathRules;
    /**
     * Include a path. Removes an exclusion with the same depth at the path.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path to include (`null` for the full sub-tree)
     */
    include(path: import("./path.js").Path, depth?: number | null): void;
    /**
     * Exclude a path. Removes an inclusion with the same depth at the path.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path to exclude (`null` for the full sub-tree)
     */
    exclude(path: import("./path.js").Path, depth?: number | null): void;
    /**
     * Delete the rules at a path and up to a depth below it. Nodes without rules are removed.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    deleteRules(path: import("./path.js").Path, depth?: number | null): void;
    /** Delete all rules */
    deleteAllRules(): void;
    /**
     * Check if a path is included by the rules.
     * @param {import("./path.js").Path} path
     */
    isIncluded(path: import("./path.js").Path): boolean;
    /**
     * Check if all paths in a region are included.
     *
     * The check is conservative: It may return `false` for some fully included regions.
     * @param {import("./path.js").Path} path The root of the region
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    includesAll(path: import("./path.js").Path, depth?: number | null): boolean;
    /**
     * Check if any path in a region may be included.
     *
     * The check is conservative: It may return `true` for regions without any included paths.
     * @param {import("./path.js").Path} path The root of the region
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    includesAny(path: import("./path.js").Path, depth?: number | null): boolean;
    /**
     * Remove all parts of a tree that are not included.
     *
     * Samples are only kept for included nodes.
     * A node that is not included is kept without samples, if any of its descendants are kept.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path] The path of the tree
     * @param {Object} [options]
     * @param {boolean} [options.keepingEmptyNodes] Keep included nodes without samples, e.g. for trees containing only the structure of the data
     * @returns {SampleTree|null} The reduced tree, or `null` if no part of the tree remains
     */
    reduce(tree: SampleTree, path?: import("./path.js").Path, { keepingEmptyNodes }?: {
        keepingEmptyNodes?: boolean;
    }): SampleTree | null;
    /**
     * Remove all parts of a tree that are not included (see `reduce()`), and report if anything was removed.
     * @returns {{tree: SampleTree|null, didRemove: boolean}}
     */
    reduceReportingRemovals(tree: any, path?: any[], { keepingEmptyNodes }?: {
        keepingEmptyNodes?: boolean;
    }): {
        tree: SampleTree | null;
        didRemove: boolean;
    };
    /**
     * Collect the paths of all included nodes of a tree, regardless of their samples.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path] The path of the tree
     * @returns {import("./path.js").Path[]}
     */
    includedNodes(tree: SampleTree, path?: import("./path.js").Path): import("./path.js").Path[];
    /**
     * Check if the rules at this node decide about a path a number of levels below the node.
     * @param {number} depth
     * @returns {boolean|null} `true` if included, `false` if excluded, `null` if no rule applies
     */
    decision(depth: number): boolean | null;
    /** Indicate if the rules at this node include every level below it */
    get includesFullSubtree(): boolean;
    /** Indicate if the rules at this node exclude every level below it */
    get excludesFullSubtree(): boolean;
    /** A short description for display */
    toString(): string;
    /**
     * Describe all rules as indented lines.
     * @param {string} [indent]
     * @returns {string[]}
     */
    describe(indent?: string): string[];
}
