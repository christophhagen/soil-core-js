import { Message } from "./message.js";
import { Value } from "./value.js";
/**
 * The binary message encoding, compatible with `BinaryMessageEncoding` of soil-core-swift.
 *
 * All messages use the layout `HEADER | [ID] | [COUNT] | [DEPTH] | [TIME] | [END] | PATH | [TREE]`.
 * Values, strings and varints are encoded as described for `BinaryValueEncoding`.
 *
 * - Negative counts and depths are encoded as zero. Decoded counts, depths and ids are converted to numbers,
 *   which may lose precision for values above 2^53.
 * - Children and map entries are sorted by name (by Unicode code points), and varints use the shortest form.
 *   The decoder also accepts non-minimal varints, and extended counts below 15.
 * - Messages with more than 512 nested trees, lists and maps are rejected.
 * - Decoded strings with invalid UTF-8 contain replacement characters.
 * - Unlike soil-core-swift, decoded timestamps are not rounded to microseconds.
 */
export declare class BinaryEncoding {
    /**
     * @param {Message} message
     * @returns {Uint8Array}
     */
    encode(message: Message): Uint8Array;
    /**
     * @param {ArrayBuffer|ArrayBufferView} data
     * @returns {Message}
     */
    decode(data: ArrayBuffer | ArrayBufferView): Message;
}
/**
 * Encodes single values in a compact binary format (`BinaryValueEncoding` of soil-core-swift).
 *
 * A tagged value consists of the type code (one byte), followed by the content of the value:
 *
 * | Type      | Code | Content                                                                    |
 * | --------- | ---- | -------------------------------------------------------------------------- |
 * | `null`    | 0    | nothing                                                                    |
 * | `integer` | 1    | zig-zag encoded varint                                                     |
 * | `double`  | 2    | the 8 bytes of the IEEE 754 bit pattern (big endian)                       |
 * | `string`  | 3    | varint byte count, followed by the UTF-8 bytes                             |
 * | `data`    | 4    | varint byte count, followed by the bytes                                   |
 * | `path`    | 5    | varint component count, followed by each component as a string           |
 * | `list`    | 6    | varint element count, followed by the elements as tagged values           |
 * | `map`     | 7    | varint entry count, followed by the key (a string) and tagged value of each entry, sorted by key |
 *
 * Varints use 7 bits per byte (least significant group first), with the high bit indicating that more bytes follow.
 * A varint has at most 9 bytes: The 9th byte has no continuation bit, and contains the 8 most significant bits.
 */
export declare class BinaryValueEncoding {
    /**
     * Encode a value with its type.
     * @param {Value} value
     * @returns {Uint8Array}
     */
    encode(value: Value): Uint8Array;
    /**
     * Decode a value encoded with `encode()`.
     * @param {ArrayBuffer|ArrayBufferView} data
     * @returns {Value}
     */
    decode(data: ArrayBuffer | ArrayBufferView): Value;
    /**
     * Encode the content of a value without its type.
     * @param {Value} value
     * @returns {Uint8Array}
     */
    encodeContent(value: Value): Uint8Array;
    /**
     * Decode a value encoded with `encodeContent()`.
     * @param {ArrayBuffer|ArrayBufferView} data
     * @param {import("./value.js").ValueType} type
     * @returns {Value}
     */
    decodeContent(data: ArrayBuffer | ArrayBufferView, type: import("./value.js").ValueType): Value;
}
