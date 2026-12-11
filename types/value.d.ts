export type ValueType = "null" | "integer" | "double" | "string" | "data" | "path" | "list" | "map";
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
export declare class Value {
    /** @type {ValueType} */
    type: ValueType;
    content: any;
    /** @private Use the static functions to create values */
    private constructor();
    static null: Value;
    /**
     * @param {number|bigint} value An integer in the range of a signed 64 bit integer
     */
    static integer(value: number | bigint): Value;
    /** Create an integer, limited to the range of a signed 64 bit integer. Used while decoding. */
    static clampedInteger(value: any): Value;
    /** @param {number} value */
    static double(value: number): Value;
    /** @param {string} value */
    static string(value: string): Value;
    /** @param {ArrayBuffer|ArrayBufferView} value */
    static data(value: ArrayBuffer | ArrayBufferView): Value;
    /** @param {string[]} path */
    static path(path: string[]): Value;
    /** @param {Iterable<*>} values The elements, converted using `Value.from()` */
    static list(values: Iterable<any>): any;
    /**
     * Create a map. Equivalent keys (see `normalizeName()`) are the same key, and the last occurrence is used.
     * @param {Map<string, *>|Object<string, *>} values The elements, converted using `Value.from()`
     */
    static map(values: Map<string, any> | Record<string, any>): Value;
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
    static from(value: any): any;
    /**
     * Convert to a JavaScript value.
     *
     * Integers and doubles are both converted to numbers (or `bigint` for integers that are not safe),
     * lists and paths to arrays, and maps to objects.
     */
    toJS(): any;
    /** The number represented by an integer or double, otherwise `null` */
    get number(): number;
    /** @returns {number|bigint|null} */
    get integerValue(): number | bigint | null;
    /** @returns {number|null} */
    get doubleValue(): number | null;
    /** @returns {string|null} */
    get stringValue(): string | null;
    /** @returns {Uint8Array|null} */
    get dataValue(): Uint8Array | null;
    /** @returns {string[]|null} */
    get pathValue(): string[] | null;
    /** @returns {Value[]|null} */
    get listValue(): Value[] | null;
    /** @returns {Map<string, Value>|null} */
    get mapValue(): Map<string, Value> | null;
    /**
     * The value of an integer as a boolean (`0` is `false`, all other integers are `true`), otherwise `null`
     * @returns {boolean|null}
     */
    get booleanValue(): boolean | null;
    /**
     * The date represented by an integer or finite double (seconds since 1970), otherwise `null`
     * @returns {Date|null}
     */
    get dateValue(): Date | null;
    /** @param {Value} other */
    equals(other: Value): any;
    /** A short description for display */
    toString(): any;
}
/** Indicate that a value is a `Map` or a plain object */
export declare function isMapLike(value: any): boolean;
