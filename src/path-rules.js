import { checkDepth, checkPath, compareCodePoints } from "./path.js";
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
export class PathRules {

    /** @type {Map<string, PathRules>} The nodes below this node */
    children = new Map();

    /** @type {(number|null)[]} The depths of the inclusions at this node, smallest first (`null` last) */
    #inclusions = [];

    /** @type {(number|null)[]} The depths of the exclusions at this node, smallest first (`null` last) */
    #exclusions = [];

    // MARK: Statistics

    /** Indicate if rules are present at this node */
    get hasRules() {
        return this.#inclusions.length > 0 || this.#exclusions.length > 0;
    }

    /** The number of rules at this node */
    get numberOfRules() {
        return this.#inclusions.length + this.#exclusions.length;
    }

    /** The number of rules of all nodes */
    get totalNumberOfRules() {
        let count = this.numberOfRules;
        for (const child of this.children.values()) count += child.totalNumberOfRules;
        return count;
    }

    /** Indicate if any rules are defined, at this node or below */
    get hasRulesInTree() {
        return this.hasRules || Array.from(this.children.values()).some((child) => child.hasRulesInTree);
    }

    /** Indicate that the node has no rules and no children (without checking the children) */
    get isEmpty() {
        return !this.hasRules && this.children.size === 0;
    }

    /** The number of nodes, including this node */
    get numberOfNodes() {
        let count = 1;
        for (const child of this.children.values()) count += child.numberOfNodes;
        return count;
    }

    /**
     * All rules, as the messages to establish them at a remote (in no particular order).
     * @param {import("./path.js").Path} [path] The path of this node
     * @returns {Generator<{type: "include"|"exclude", path: import("./path.js").Path, depth: number|null}>}
     */
    *rules(path = []) {
        for (const depth of this.#inclusions) yield { type: "include", path: [...path], depth };
        for (const depth of this.#exclusions) yield { type: "exclude", path: [...path], depth };
        for (const [name, child] of this.children) yield* child.rules([...path, name]);
    }

    /** Create an independent copy of the rules */
    copy() {
        const result = new PathRules();
        result.#inclusions = [...this.#inclusions];
        result.#exclusions = [...this.#exclusions];
        for (const [name, child] of this.children) result.children.set(name, child.copy());
        return result;
    }

    // MARK: Modification

    /**
     * Include a path. Removes an exclusion with the same depth at the path.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path to include (`null` for the full sub-tree)
     */
    include(path, depth = null) {
        depth = clampDepth(depth);
        const node = this.#node(checkPath(path));
        node.#exclusions = node.#exclusions.filter((existing) => existing !== depth);
        insertSorted(node.#inclusions, depth);
    }

    /**
     * Exclude a path. Removes an inclusion with the same depth at the path.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path to exclude (`null` for the full sub-tree)
     */
    exclude(path, depth = null) {
        depth = clampDepth(depth);
        const node = this.#node(checkPath(path));
        node.#inclusions = node.#inclusions.filter((existing) => existing !== depth);
        insertSorted(node.#exclusions, depth);
    }

    /**
     * Delete the rules at a path and up to a depth below it. Nodes without rules are removed.
     * @param {import("./path.js").Path} path
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    deleteRules(path, depth = null) {
        this.#deleteRulesAt(checkPath(path), clampDepth(depth));
    }

    /** Delete all rules */
    deleteAllRules() {
        this.children = new Map();
        this.#inclusions = [];
        this.#exclusions = [];
    }

    #node(path) {
        let node = this;
        for (const name of path) {
            let child = node.children.get(name);
            if (!child) {
                child = new PathRules();
                node.children.set(name, child);
            }
            node = child;
        }
        return node;
    }

    #deleteRulesAt(path, depth) {
        if (path.length === 0) {
            this.#deleteRules(depth);
            return;
        }
        const [name, ...rest] = path;
        const child = this.children.get(name);
        if (!child) return;
        child.#deleteRulesAt(rest, depth);
        if (child.isEmpty) this.children.delete(name);
    }

    #deleteRules(depth) {
        this.#inclusions = [];
        this.#exclusions = [];
        if (depth !== null && depth <= 0) return;
        for (const [name, child] of this.children) {
            child.#deleteRules(depth === null ? null : depth - 1);
            if (child.isEmpty) this.children.delete(name);
        }
    }

    // MARK: Queries

    /**
     * Check if a path is included by the rules.
     * @param {import("./path.js").Path} path
     */
    isIncluded(path) {
        return this.#chain(checkPath(path)).isIncluded(0);
    }

    /**
     * Check if all paths in a region are included.
     *
     * The check is conservative: It may return `false` for some fully included regions.
     * @param {import("./path.js").Path} path The root of the region
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    includesAll(path, depth = null) {
        const chain = this.#chain(checkPath(path));
        depth = depth === null ? null : Math.max(0, depth);
        // Any exclusion inside the region may restrict the region
        if (chain.last.#containsRule(true, depth)) return false;
        // Inclusions inside the region can only add paths, so the region is covered if the rules above include every level
        if (depth === null) return chain.includesFullSubtree;
        for (let level = 0; level <= depth; level += 1) {
            if (!chain.isIncluded(level)) return false;
        }
        return true;
    }

    /**
     * Check if any path in a region may be included.
     *
     * The check is conservative: It may return `true` for regions without any included paths.
     * @param {import("./path.js").Path} path The root of the region
     * @param {number|null} [depth] The number of levels below the path (`null` for the full sub-tree)
     */
    includesAny(path, depth = null) {
        const chain = this.#chain(checkPath(path));
        depth = depth === null ? null : Math.max(0, depth);
        if (chain.last.#containsRule(false, depth)) return true;
        if (depth === null) return !chain.excludesFullSubtree;
        for (let level = 0; level <= depth; level += 1) {
            if (chain.isIncluded(level)) return true;
        }
        return false;
    }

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
    reduce(tree, path = [], { keepingEmptyNodes = false } = {}) {
        return this.reduceReportingRemovals(tree, path, { keepingEmptyNodes }).tree;
    }

    /**
     * Remove all parts of a tree that are not included (see `reduce()`), and report if anything was removed.
     * @returns {{tree: SampleTree|null, didRemove: boolean}}
     */
    reduceReportingRemovals(tree, path = [], { keepingEmptyNodes = false } = {}) {
        const state = { didRemove: false };
        const result = this.#chain(checkPath(path)).reduce(tree, keepingEmptyNodes, state);
        return { tree: result, didRemove: state.didRemove };
    }

    /**
     * Collect the paths of all included nodes of a tree, regardless of their samples.
     * @param {SampleTree} tree
     * @param {import("./path.js").Path} [path] The path of the tree
     * @returns {import("./path.js").Path[]}
     */
    includedNodes(tree, path = []) {
        path = checkPath(path);
        const result = [];
        this.#chain(path).collectIncludedNodes(tree, path, result);
        return result;
    }

    // MARK: Evaluation

    /** The rule nodes along a path, from the root to the node of the path (missing nodes are empty) */
    #chain(path) {
        const nodes = [this];
        for (const name of path) {
            nodes.push(nodes.at(-1).children.get(name) ?? EMPTY);
        }
        return new RuleChain(nodes);
    }

    /**
     * Check if the rules at this node decide about a path a number of levels below the node.
     * @param {number} depth
     * @returns {boolean|null} `true` if included, `false` if excluded, `null` if no rule applies
     */
    decision(depth) {
        // Smaller depths take precedence, so only the first applicable rules are relevant
        const inclusion = this.#inclusions.find((rule) => rule === null || rule >= depth);
        const exclusion = this.#exclusions.find((rule) => rule === null || rule >= depth);
        if (inclusion === undefined) return exclusion === undefined ? null : false;
        if (exclusion === undefined) return true;
        // Equal depths are prevented when adding rules
        return isLess(inclusion, exclusion);
    }

    /** Indicate if the rules at this node include every level below it */
    get includesFullSubtree() {
        return this.#exclusions.length === 0 && this.#inclusions.includes(null);
    }

    /** Indicate if the rules at this node exclude every level below it */
    get excludesFullSubtree() {
        return this.#inclusions.length === 0 && this.#exclusions.includes(null);
    }

    #containsRule(excluding, depth) {
        if ((excluding ? this.#exclusions : this.#inclusions).length > 0) return true;
        if (depth !== null && depth <= 0) return false;
        const childDepth = depth === null ? null : depth - 1;
        return Array.from(this.children.values()).some((child) => child.#containsRule(excluding, childDepth));
    }

    /** A short description for display */
    toString() {
        return `PathRules(${this.numberOfNodes} nodes, ${this.totalNumberOfRules} rules)`;
    }

    /**
     * Describe all rules as indented lines.
     * @param {string} [indent]
     * @returns {string[]}
     */
    describe(indent = "  ") {
        const lines = [];
        if (this.hasRules) {
            lines.push("rules");
            for (const depth of this.#inclusions) lines.push(`- include(${depth})`);
            for (const depth of this.#exclusions) lines.push(`- exclude(${depth})`);
        }
        if (this.children.size > 0) {
            lines.push("children");
            for (const name of Array.from(this.children.keys()).sort(compareCodePoints)) {
                lines.push(indent + name, ...this.children.get(name).describe(indent).map((line) => indent + indent + line));
            }
        }
        return lines;
    }
}

/** A shared empty node, used for missing nodes along a path (never modified) */
const EMPTY = new PathRules();

/** The rule nodes along a path, used to evaluate the rules for the path and the nodes below it */
class RuleChain {

    /** @param {PathRules[]} nodes */
    constructor(nodes) {
        this.nodes = nodes;
    }

    /** The node of the path */
    get last() {
        return this.nodes.at(-1);
    }

    /** Decide if a node at a depth below the path is included, traversing the nodes towards the root until a rule applies */
    isIncluded(depth) {
        for (let index = this.nodes.length - 1; index >= 0; index -= 1) {
            const decision = this.nodes[index].decision(depth);
            if (decision !== null) return decision;
            depth += 1;
        }
        return false;
    }

    /** Indicate if every level below the path is included, assuming no rules below the path */
    get includesFullSubtree() {
        return this.nodes.findLast((node) => node.hasRules)?.includesFullSubtree ?? false;
    }

    /** Indicate if every level below the path is excluded, assuming no rules below the path */
    get excludesFullSubtree() {
        return this.nodes.findLast((node) => node.hasRules)?.excludesFullSubtree ?? true;
    }

    child(name) {
        return new RuleChain([...this.nodes, this.last.children.get(name) ?? EMPTY]);
    }

    /**
     * @param {SampleTree} tree
     * @param {boolean} keepingEmptyNodes
     * @param {{didRemove: boolean}} state
     * @returns {SampleTree|null}
     */
    reduce(tree, keepingEmptyNodes, state) {
        const hasContent = (node) => node.samples.length > 0 || node.children.size > 0;
        // Without rules below, the rules above may decide about the complete sub-tree
        if (this.last.children.size === 0) {
            if (this.includesFullSubtree) {
                return !keepingEmptyNodes && !hasContent(tree) ? null : tree;
            }
            if (this.excludesFullSubtree) {
                if (hasContent(tree)) state.didRemove = true;
                return null;
            }
        }
        const children = new Map();
        for (const [name, child] of tree.children) {
            const reduced = this.child(name).reduce(child, keepingEmptyNodes, state);
            if (reduced) {
                children.set(name, reduced);
            } else if (hasContent(child) || keepingEmptyNodes) {
                state.didRemove = true;
            }
        }
        const isIncluded = this.isIncluded(0);
        if (!isIncluded && tree.samples.length > 0) state.didRemove = true;
        const samples = isIncluded ? tree.samples : [];
        if (children.size === 0 && samples.length === 0 && !(isIncluded && keepingEmptyNodes)) return null;
        return new SampleTree(samples, children);
    }

    collectIncludedNodes(tree, path, result) {
        if (this.isIncluded(0)) result.push(path);
        for (const [name, child] of tree.children) {
            this.child(name).collectIncludedNodes(child, [...path, name], result);
        }
    }
}

/** Compare optional depths, where `null` is larger than all numbers */
function isLess(a, b) {
    if (a === null) return false;
    return b === null || a < b;
}

/** Insert a depth into a sorted array, if it's not already present */
function insertSorted(depths, depth) {
    if (depths.includes(depth)) return;
    const index = depths.findIndex((existing) => isLess(depth, existing));
    depths.splice(index === -1 ? depths.length : index, 0, depth);
}

/** Accept any integer depth (negative depths are treated as zero), or `null` */
function clampDepth(depth) {
    if (depth === null || depth === undefined) return null;
    return checkDepth(Math.max(0, depth));
}
