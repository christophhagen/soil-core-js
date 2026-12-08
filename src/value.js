import { checkPath, normalizeName } from "./path.js";

const INT64_MAX = 2n ** 63n - 1n;
const INT64_MIN = -(2n ** 63n);

/**
 * @typedef {"null"|"integer"|"double"|"string"|"data"|"path"|"list"|"map"} ValueType
 */

/**
 * A primitive SOIL value.
 *
 * The type is stored explicitly, because JavaScript can't distinguish integers and doubles.
 * The content depends on the type:
 *
 * | type      | content                                                             |
 * | --------- | ------------------------------------------------------------------- |
 * | `null`    | `null`                                                              |
 * | `integer` | `number`, or `bigint` if it's not a safe integer                    |
 * | `double`  | `number`                                                            |
 * | `string`  | `string`                                                            |
 * | `data`    | `Uint8Array`                                                        |
 * | `path`    | `string[]`                                                          |
 * | `list`    | `Value[]`                                                           |
 * | `map`     | `Map<string, Value>`                                                |
 */
export class Value {

    /** @type {ValueType} */
    type;

    content;

    /** @private Use the static functions to create values */
    constructor(type, content) {
        this.type = type;
        this.content = content;
        Object.freeze(this);
    }

    static null = new Value("null", null);

    /**
     * @param {number|bigint} value An integer in the range of a signed 64 bit integer
     */
    static integer(value) {
        if (typeof value === "number" ? !Number.isInteger(value) : typeof value !== "bigint") {
            throw new TypeError(`Not an integer: ${String(value)}`);
        }
        const integer = BigInt(value);
        if (integer < INT64_MIN || integer > INT64_MAX) {
            throw new RangeError(`Integer out of range: ${integer}`);
        }
        return new Value("integer", compactInteger(integer));
    }

    /** Create an integer, limited to the range of a signed 64 bit integer. Used while decoding. */
    static clampedInteger(value) {
        if (value === Infinity) return Value.integer(INT64_MAX);
        if (value === -Infinity) return Value.integer(INT64_MIN);
        const integer = BigInt(value);
        return Value.integer(integer > INT64_MAX ? INT64_MAX : integer < INT64_MIN ? INT64_MIN : integer);
    }

    /** @param {number} value */
    static double(value) {
        if (typeof value !== "number") throw new TypeError(`Not a number: ${String(value)}`);
        return new Value("double", value);
    }

    /** @param {string} value */
    static string(value) {
        if (typeof value !== "string") throw new TypeError("Not a string");
        return new Value("string", value);
    }

    /** @param {ArrayBuffer|ArrayBufferView} value */
    static data(value) {
        if (value instanceof ArrayBuffer) return new Value("data", new Uint8Array(value.slice(0)));
        if (ArrayBuffer.isView(value)) {
            return new Value("data", new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
        }
        throw new TypeError("Binary data must be an ArrayBuffer or a view on it");
    }

    /** @param {string[]} path */
    static path(path) {
        return new Value("path", checkPath(path));
    }

    /** @param {Iterable<*>} values The elements, converted using `Value.from()` */
    static list(values) {
        return new Value("list", Array.from(values, (element) => Value.from(element)));
    }

    /**
     * Create a map. Equivalent keys (see `normalizeName()`) are the same key, and the last occurrence is used.
     * @param {Map<string, *>|Object<string, *>} values The elements, converted using `Value.from()`
     */
    static map(values) {
        const entries = values instanceof Map ? values : Object.entries(values);
        const result = new Map();
        for (const [key, value] of entries) {
            if (typeof key !== "string") throw new TypeError("The keys of a map must be strings");
            result.set(normalizeName(key), Value.from(value));
        }
        return new Value("map", result);
    }

    /**
     * Convert a JavaScript value.
     *
     * - `null` and `undefined` become `null`
     * - booleans become the integers `0` and `1`
     * - safe integers and `bigint` become integers, all other numbers become doubles.
     *   Use `Value.double()` for doubles that may be whole numbers.
     * - dates become doubles (seconds since 1970)
     * - binary data (`ArrayBuffer`, typed arrays) becomes data
     * - arrays become lists, use `Value.path()` for paths
     * - `Map` and plain objects become maps
     */
    static from(value) {
        if (value instanceof Value) return value;
        switch (typeof value) {
            case "undefined": return Value.null;
            case "boolean": return Value.integer(value ? 1 : 0);
            case "bigint": return Value.integer(value);
            case "number":
                return Number.isSafeInteger(value) && !Object.is(value, -0) ? Value.integer(value) : Value.double(value);
            case "string": return Value.string(value);
            case "object":
                if (value === null) return Value.null;
                if (Array.isArray(value)) return Value.list(value);
                if (value instanceof Date) return Value.double(value.getTime() / 1000);
                if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return Value.data(value);
                if (isMapLike(value)) return Value.map(value);
        }
        throw new TypeError(`Unable to convert to a SOIL value: ${Object.prototype.toString.call(value)}`);
    }

    /**
     * Convert to a JavaScript value.
     *
     * Integers and doubles are both converted to numbers (or `bigint` for integers that are not safe),
     * lists and paths to arrays, and maps to objects.
     */
    toJS() {
        switch (this.type) {
            case "list": return this.content.map((element) => element.toJS());
            case "map": return Object.fromEntries(Array.from(this.content, ([key, value]) => [key, value.toJS()]));
            case "path": return [...this.content];
            default: return this.content;
        }
    }

    /** The number represented by an integer or double, otherwise `null` */
    get number() {
        return this.type === "integer" || this.type === "double" ? Number(this.content) : null;
    }

    // Typed accessors, which provide the content if the value has the type, otherwise `null`

    /** @returns {number|bigint|null} */
    get integerValue() { return this.type === "integer" ? this.content : null; }

    /** @returns {number|null} */
    get doubleValue() { return this.type === "double" ? this.content : null; }

    /** @returns {string|null} */
    get stringValue() { return this.type === "string" ? this.content : null; }

    /** @returns {Uint8Array|null} */
    get dataValue() { return this.type === "data" ? this.content : null; }

    /** @returns {string[]|null} */
    get pathValue() { return this.type === "path" ? this.content : null; }

    /** @returns {Value[]|null} */
    get listValue() { return this.type === "list" ? this.content : null; }

    /** @returns {Map<string, Value>|null} */
    get mapValue() { return this.type === "map" ? this.content : null; }

    /**
     * The value of an integer as a boolean (`0` is `false`, all other integers are `true`), otherwise `null`
     * @returns {boolean|null}
     */
    get booleanValue() {
        return this.type === "integer" ? this.content != 0 : null;
    }

    /**
     * The date represented by an integer or finite double (seconds since 1970), otherwise `null`
     * @returns {Date|null}
     */
    get dateValue() {
        const seconds = this.number;
        return seconds !== null && Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
    }

    /** @param {Value} other */
    equals(other) {
        if (!(other instanceof Value) || this.type !== other.type) return false;
        const a = this.content;
        const b = other.content;
        switch (this.type) {
            case "data":
            case "path":
                return a.length === b.length && a.every((element, index) => element === b[index]);
            case "list":
                return a.length === b.length && a.every((element, index) => element.equals(b[index]));
            case "map":
                return a.size === b.size && Array.from(a).every(([key, value]) => b.has(key) && value.equals(b.get(key)));
            default:
                return a === b;
        }
    }

    /** A short description for display */
    toString() {
        switch (this.type) {
            case "data": return Array.from(this.content, (byte) => byte.toString(16).padStart(2, "0")).join("");
            case "path": return "/" + this.content.join("/");
            case "list": return this.content.join(", ");
            case "map": return Array.from(this.content, ([key, value]) => `${key} = ${value}`).join(", ");
            case "double": return Object.is(this.content, -0) ? "-0" : String(this.content);
            default: return String(this.content);
        }
    }
}

function compactInteger(integer) {
    const number = Number(integer);
    return Number.isSafeInteger(number) ? number : integer;
}

/** Indicate that a value is a `Map` or a plain object */
export function isMapLike(value) {
    if (typeof value !== "object" || value === null) return false;
    if (value instanceof Map) return true;
    const prototype = Object.getPrototypeOf(value);
    // Objects from other realms (e.g. iframes) have a different `Object.prototype`
    return prototype === null || Object.getPrototypeOf(prototype) === null;
}
