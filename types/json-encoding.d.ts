import { Message } from "./message.js";
import { Value } from "./value.js";
/** The value types, in the order of their codes in the compact and binary encodings */
export declare const VALUE_TYPES: readonly string[];
/** The message types, in the order of their codes in the compact and binary encodings */
export declare const MESSAGE_TYPES: readonly ("clear" | "data" | "delete" | "exclude" | "include" | "read")[];
export type JsonFormat = {
    /**
     * The key of each field
     */
    keys: Record<string, string>;
    messageTag: (type: string) => string | number;
    /**
     * Throws for unknown tags
     */
    messageType: (tag: any) => string;
    valueTag: (type: import("./value.js").ValueType) => string | number;
    /**
     * Throws for unknown tags
     */
    valueType: (tag: any) => import("./value.js").ValueType;
};
/**
 * The SOIL JSON message encoding, compatible with `JsonMessageEncoding` of soil-core-swift.
 *
 * Received integers that don't fit into 64 bits are clamped, and doubles that are too large become infinity.
 * Integers which are not safe in JavaScript are preserved as `bigint`,
 * if the JavaScript engine provides the source text to `JSON.parse` (otherwise they lose precision).
 * `count`, `depth` and `id` are clamped in the same way, and converted to numbers. Negative counts and depths become zero.
 * Received binary messages are decoded as UTF-8, where invalid bytes are replaced (as by soil-core-swift).
 * Strings with unpaired surrogates (e.g. `"\ud83d"`) are rejected.
 * Base64 data is accepted with whitespace, without padding, and with the URL-safe alphabet.
 */
export declare class JsonEncoding {
    #private;
    /** @param {JsonFormat} [format] */
    constructor(format?: JsonFormat);
    /**
     * @param {Message} message
     * @returns {string}
     */
    encode(message: Message): string;
    /**
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @returns {Message}
     */
    decode(data: string | ArrayBuffer | ArrayBufferView): Message;
}
/**
 * The compact JSON message encoding, compatible with `CompactJsonMessageEncoding` of soil-core-swift.
 *
 * The format is the same as for `JsonEncoding`, but with single-letter keys and integer type codes.
 */
export declare class CompactJsonEncoding extends JsonEncoding {
    constructor();
}
/**
 * Encodes single values as JSON, in the same representation as values in messages of `JsonEncoding`
 * (`JSONValueEncoding` of soil-core-swift).
 *
 * A tagged value is an array of the type and the content, e.g. `["integer",5]`.
 * The content alone can be encoded as well, if the type is stored separately (e.g. in a database column).
 */
export declare class JsonValueEncoding {
    #private;
    /** @param {JsonFormat} [format] */
    constructor(format?: JsonFormat);
    /**
     * Encode a value with its type.
     * @param {Value} value
     * @returns {string}
     */
    encode(value: Value): string;
    /**
     * Decode a value encoded with `encode()`.
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @returns {Value}
     */
    decode(data: string | ArrayBuffer | ArrayBufferView): Value;
    /**
     * Encode the content of a value without its type.
     * @param {Value} value
     * @returns {string}
     */
    encodeContent(value: Value): string;
    /**
     * Decode a value encoded with `encodeContent()`.
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @param {import("./value.js").ValueType} type
     * @returns {Value}
     */
    decodeContent(data: string | ArrayBuffer | ArrayBufferView, type: import("./value.js").ValueType): Value;
}
/**
 * Encodes single values as compact JSON (`CompactJSONValueEncoding` of soil-core-swift),
 * where types are identified by integers, e.g. `[1,5]` for an integer.
 */
export declare class CompactJsonValueEncoding extends JsonValueEncoding {
    constructor();
}
