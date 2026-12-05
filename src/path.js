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
    if (depth === null || depth === undefined || depth === Infinity) return null;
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
    if (limit === null || limit === undefined || limit === Infinity) return null;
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
