/**
 * Paths are represented as arrays of strings, e.g. `["room", "temperature"]`.
 * @typedef {string[]} Path
 */

/**
 * Check that a value is a path, and create a normalized copy of it (see `normalizeName()`).
 * @param {Path} path
 * @returns {Path}
 */
export function checkPath(path) {
    if (!Array.isArray(path) || !path.every((component) => typeof component === "string")) {
        throw new TypeError("A SOIL path must be an array of strings");
    }
    return path.map(normalizeName);
}

/**
 * Normalize a name (a path component, child name or map key).
 *
 * SOIL treats names that are canonically equivalent in Unicode (e.g. a precomposed `é`, and `e` followed by a combining accent) as the same name.
 * All names are therefore stored in normalization form C, so that equivalent names are equal.
 * @param {string} name
 * @returns {string}
 */
export function normalizeName(name) {
    return name.normalize("NFC");
}

/**
 * Check that a depth is `null` (unlimited) or a non-negative integer.
 * @param {number|null|undefined} depth
 * @returns {number|null}
 */
export function checkDepth(depth) {
    // Larger depths (e.g. decoded from messages) are not distinguishable from an unlimited depth
    if (depth === null || depth === undefined || depth === Infinity || depth > Number.MAX_SAFE_INTEGER) return null;
    if (!Number.isSafeInteger(depth) || depth < 0) {
        throw new TypeError("A depth must be a non-negative integer, or null for an unlimited depth");
    }
    return depth;
}

/**
 * Check that a limit is `null` (unlimited) or a non-negative integer.
 * @param {number|null|undefined} limit
 * @returns {number|null}
 */
export function checkLimit(limit) {
    if (limit === null || limit === undefined || limit === Infinity || limit > Number.MAX_SAFE_INTEGER) return null;
    if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new TypeError("A limit must be a non-negative integer, or null for no limit");
    }
    return limit;
}

/** Indicate if a path starts with another path */
export function hasPrefix(path, prefix) {
    return prefix.length <= path.length && prefix.every((component, index) => path[index] === component);
}

/**
 * Create a path from a string with components separated by `/`, e.g. `/room/temperature`.
 *
 * Only use this for convenience (e.g. HTML attributes), since path components may contain `/`.
 * Use `formatEscapedPath()` and `parseEscapedPath()` for a reversible conversion.
 * Leading, trailing and repeated separators are ignored.
 * @param {string} string
 * @returns {Path}
 */
export function parsePath(string) {
    return string.split("/").filter((component) => component !== "");
}

/**
 * Create a string from a path, with components separated by `/`.
 * @param {Path} path
 * @returns {string}
 */
export function formatPath(path) {
    return "/" + path.join("/");
}

/**
 * Create a string from a path, which `parseEscapedPath()` converts back to the same path, e.g. to show and edit paths as text.
 *
 * Components are separated by `/`, as by `formatPath()`. `/` and `\` in components are escaped with `\`,
 * and empty components are written as `\e`. Paths without these characters are formatted as by `formatPath()`.
 * @param {Path} path
 * @returns {string}
 */
export function formatEscapedPath(path) {
    return "/" + path.map((component) => (component === "" ? "\\e" : component.replace(/[\\/]/g, "\\$&"))).join("/");
}

/**
 * Create a path from a string created by `formatEscapedPath()`.
 *
 * Leading, trailing and repeated separators are ignored, as well as whitespace around the string.
 * @param {string} string
 * @returns {Path}
 */
export function parseEscapedPath(string) {
    const path = [];
    let current = "";
    let isEmptyComponent = false;
    const finish = () => {
        if (current !== "" || isEmptyComponent) path.push(current);
        current = "";
        isEmptyComponent = false;
    };
    const text = string.trim();
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (character === "\\" && index + 1 < text.length) {
            index += 1;
            if (text[index] === "e" && current === "") isEmptyComponent = true;
            else current += text[index];
        } else if (character === "/") {
            finish();
        } else {
            current += character;
        }
    }
    finish();
    return path;
}

/**
 * Remove a prefix from a path.
 * @param {Path} path
 * @param {Path} prefix
 * @returns {Path} The remaining path, or a copy of the path if it doesn't start with the prefix
 */
export function removePrefix(path, prefix) {
    return hasPrefix(path, prefix) ? path.slice(prefix.length) : [...path];
}

/**
 * The longest prefix shared by two paths.
 * @param {Path} path
 * @param {Path} other
 * @returns {Path}
 */
export function commonPrefix(path, other) {
    const result = [];
    for (let index = 0; index < Math.min(path.length, other.length) && path[index] === other[index]; index += 1) {
        result.push(path[index]);
    }
    return result;
}

/**
 * Compare paths component by component, where shorter paths are sorted before longer paths with the same start,
 * e.g. `["a", "b"] < ["a", "c"] < ["b"]`. Components are compared by their Unicode code points.
 * @param {Path} a
 * @param {Path} b
 * @returns {number} A negative number if `a` is sorted first, a positive number if `b` is sorted first, otherwise `0`
 */
export function comparePaths(a, b) {
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
        const difference = compareCodePoints(a[index], b[index]);
        if (difference !== 0) return difference;
    }
    return a.length - b.length;
}

/**
 * Compare strings by their Unicode code points, as Swift does for (normalized) strings.
 * JavaScript compares strings by UTF-16 code units, which sorts some characters differently.
 * @param {string} a
 * @param {string} b
 */
export function compareCodePoints(a, b) {
    if (a === b) return 0;
    const first = a[Symbol.iterator]();
    const second = b[Symbol.iterator]();
    for (;;) {
        const x = first.next();
        const y = second.next();
        if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
        const difference = x.value.codePointAt(0) - y.value.codePointAt(0);
        if (difference !== 0) return difference;
    }
}
