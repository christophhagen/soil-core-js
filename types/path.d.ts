/**
 * Paths are represented as arrays of strings, e.g. `["room", "temperature"]`.
 * @typedef {string[]} Path
 */
export type Path = string[];
/**
 * Check that a value is a path, and create a normalized copy of it (see `normalizeName()`).
 * @param {Path} path
 * @returns {Path}
 */
export declare function checkPath(path: Path): Path;
/**
 * Normalize a name (a path component, child name or map key).
 *
 * SOIL treats names that are canonically equivalent in Unicode (e.g. a precomposed `é`, and `e` followed by a combining accent) as the same name.
 * All names are therefore stored in normalization form C, so that equivalent names are equal.
 * @param {string} name
 * @returns {string}
 */
export declare function normalizeName(name: string): string;
/**
 * Check that a depth is `null` (unlimited) or a non-negative integer.
 * @param {number|null|undefined} depth
 * @returns {number|null}
 */
export declare function checkDepth(depth: number | null | undefined): number | null;
/**
 * Check that a limit is `null` (unlimited) or a non-negative integer.
 * @param {number|null|undefined} limit
 * @returns {number|null}
 */
export declare function checkLimit(limit: number | null | undefined): number | null;
/** Indicate if a path starts with another path */
export declare function hasPrefix(path: any, prefix: any): any;
/**
 * Create a path from a string with components separated by `/`, e.g. `/room/temperature`.
 *
 * Only use this for convenience (e.g. HTML attributes), since path components may contain `/`.
 * Use `formatEscapedPath()` and `parseEscapedPath()` for a reversible conversion.
 * Leading, trailing and repeated separators are ignored.
 * @param {string} string
 * @returns {Path}
 */
export declare function parsePath(string: string): Path;
/**
 * Create a string from a path, with components separated by `/`.
 * @param {Path} path
 * @returns {string}
 */
export declare function formatPath(path: Path): string;
/**
 * Create a string from a path, which `parseEscapedPath()` converts back to the same path, e.g. to show and edit paths as text.
 *
 * Components are separated by `/`, as by `formatPath()`. `/` and `\` in components are escaped with `\`,
 * and empty components are written as `\e`. Paths without these characters are formatted as by `formatPath()`.
 * @param {Path} path
 * @returns {string}
 */
export declare function formatEscapedPath(path: Path): string;
/**
 * Create a path from a string created by `formatEscapedPath()`.
 *
 * Leading, trailing and repeated separators are ignored, as well as whitespace around the string.
 * @param {string} string
 * @returns {Path}
 */
export declare function parseEscapedPath(string: string): Path;
/**
 * Remove a prefix from a path.
 * @param {Path} path
 * @param {Path} prefix
 * @returns {Path} The remaining path, or a copy of the path if it doesn't start with the prefix
 */
export declare function removePrefix(path: Path, prefix: Path): Path;
/**
 * The longest prefix shared by two paths.
 * @param {Path} path
 * @param {Path} other
 * @returns {Path}
 */
export declare function commonPrefix(path: Path, other: Path): Path;
/**
 * Compare paths component by component, where shorter paths are sorted before longer paths with the same start,
 * e.g. `["a", "b"] < ["a", "c"] < ["b"]`. Components are compared by their Unicode code points.
 * @param {Path} a
 * @param {Path} b
 * @returns {number} A negative number if `a` is sorted first, a positive number if `b` is sorted first, otherwise `0`
 */
export declare function comparePaths(a: Path, b: Path): number;
/**
 * Compare strings by their Unicode code points, as Swift does for (normalized) strings.
 * JavaScript compares strings by UTF-16 code units, which sorts some characters differently.
 * @param {string} a
 * @param {string} b
 */
export declare function compareCodePoints(a: string, b: string): number;
