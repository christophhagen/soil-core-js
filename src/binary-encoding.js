import { SoilEncodingError } from "./errors.js";
import { MESSAGE_TYPES, VALUE_TYPES } from "./json-encoding.js";
import { Message, MessageType } from "./message.js";
import { compareCodePoints, normalizeName } from "./path.js";
import { Sample, SampleTree } from "./sample-tree.js";
import { Value } from "./value.js";

/** The maximum nesting depth of trees, lists and maps, to prevent stack overflows on malicious input */
const MAXIMUM_DEPTH = 512;

/** The marker for counts in a tree node header that are followed by the total count */
const EXTENDED_COUNT = 0b1111;

/** The flag in the first byte of a sample, indicating that a timestamp follows */
const SAMPLE_TIMESTAMP_FLAG = 0b1000_0000;

/** The bits of the message header byte */
const HEADER = Object.freeze({ typeShift: 5, id: 0b1_0000, count: 0b1000, depth: 0b100, time: 0b10, end: 0b1 });

const INT64_MAX = 2n ** 63n - 1n;
const UTF8_ENCODER = new TextEncoder();
/** Replaces invalid UTF-8 (as `String(decoding:as:)` used by soil-core-swift), and keeps a byte order mark */
const UTF8_DECODER = new TextDecoder("utf-8", { ignoreBOM: true });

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
export class BinaryEncoding {

    /**
     * @param {Message} message
     * @returns {Uint8Array}
     */
    encode(message) {
        try {
            const writer = new BinaryWriter();
            writer.writeMessage(message);
            return writer.bytes;
        } catch (error) {
            throw new SoilEncodingError(`Failed to encode message: ${error.message}`, { cause: error });
        }
    }

    /**
     * @param {ArrayBuffer|ArrayBufferView} data
     * @returns {Message}
     */
    decode(data) {
        try {
            const reader = new BinaryReader(data);
            const message = reader.readMessage();
            reader.expectEnd();
            return message;
        } catch (error) {
            throw new SoilEncodingError(`Failed to decode message: ${error.message}`, { cause: error });
        }
    }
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
export class BinaryValueEncoding {

    /**
     * Encode a value with its type.
     * @param {Value} value
     * @returns {Uint8Array}
     */
    encode(value) {
        return encodeValue((writer) => writer.writeTagged(Value.from(value)));
    }

    /**
     * Decode a value encoded with `encode()`.
     * @param {ArrayBuffer|ArrayBufferView} data
     * @returns {Value}
     */
    decode(data) {
        return decodeValue(data, (reader) => reader.readTagged());
    }

    /**
     * Encode the content of a value without its type.
     * @param {Value} value
     * @returns {Uint8Array}
     */
    encodeContent(value) {
        return encodeValue((writer) => writer.writeContent(Value.from(value)));
    }

    /**
     * Decode a value encoded with `encodeContent()`.
     * @param {ArrayBuffer|ArrayBufferView} data
     * @param {import("./value.js").ValueType} type
     * @returns {Value}
     */
    decodeContent(data, type) {
        if (!VALUE_TYPES.includes(type)) throw new TypeError(`Unknown value type '${type}'`);
        return decodeValue(data, (reader) => reader.readContent(type));
    }
}

function encodeValue(write) {
    try {
        const writer = new BinaryWriter();
        write(writer);
        return writer.bytes;
    } catch (error) {
        throw new SoilEncodingError(`Failed to encode value: ${error.message}`, { cause: error });
    }
}

function decodeValue(data, read) {
    try {
        const reader = new BinaryReader(data);
        const value = read(reader);
        reader.expectEnd();
        return value;
    } catch (error) {
        throw new SoilEncodingError(`Failed to decode value: ${error.message}`, { cause: error });
    }
}

// MARK: Writing

/** Writes values and messages in the binary format */
class BinaryWriter {

    #buffer = new Uint8Array(256);
    #view = new DataView(this.#buffer.buffer);
    #length = 0;

    /** The written bytes */
    get bytes() {
        return this.#buffer.slice(0, this.#length);
    }

    #reserve(count) {
        if (this.#length + count <= this.#buffer.length) return;
        const buffer = new Uint8Array(Math.max(this.#buffer.length * 2, this.#length + count));
        buffer.set(this.#buffer.subarray(0, this.#length));
        this.#buffer = buffer;
        this.#view = new DataView(buffer.buffer);
    }

    writeByte(byte) {
        this.#reserve(1);
        this.#buffer[this.#length] = byte;
        this.#length += 1;
    }

    writeBytes(bytes) {
        this.#reserve(bytes.length);
        this.#buffer.set(bytes, this.#length);
        this.#length += bytes.length;
    }

    writeDouble(value) {
        this.#reserve(8);
        this.#view.setFloat64(this.#length, value, false);
        this.#length += 8;
    }

    /** @param {number|bigint} value An unsigned integer below 2^64 */
    writeVarint(value) {
        if (typeof value === "number" && value < 0x8000_0000) {
            while (value >= 0x80) {
                this.writeByte((value & 0x7f) | 0x80);
                value >>>= 7;
            }
            this.writeByte(value);
            return;
        }
        let big = BigInt(value);
        // The first 8 bytes contain 7 bits each, with the high bit indicating that more bytes follow
        for (let index = 0; index < 8; index += 1) {
            if (big < 0x80n) {
                this.writeByte(Number(big));
                return;
            }
            this.writeByte(Number(big & 0x7fn) | 0x80);
            big >>= 7n;
        }
        // The 9th byte contains the remaining 8 bits
        this.writeByte(Number(big));
    }

    writeString(string) {
        const bytes = UTF8_ENCODER.encode(string);
        this.writeVarint(bytes.length);
        this.writeBytes(bytes);
    }

    writePath(path) {
        this.writeVarint(path.length);
        for (const component of path) this.writeString(component);
    }

    writeTagged(value) {
        this.writeByte(VALUE_TYPES.indexOf(value.type));
        this.writeContent(value);
    }

    writeContent({ type, content }) {
        switch (type) {
            case "null":
                break;
            case "integer": {
                // Zig-zag encoding keeps small negative numbers short
                const value = BigInt(content);
                this.writeVarint(BigInt.asUintN(64, (value << 1n) ^ (value >> 63n)));
                break;
            }
            case "double":
                this.writeDouble(content);
                break;
            case "string":
                this.writeString(content);
                break;
            case "data":
                this.writeVarint(content.length);
                this.writeBytes(content);
                break;
            case "path":
                this.writePath(content);
                break;
            case "list":
                this.writeVarint(content.length);
                for (const element of content) this.writeTagged(element);
                break;
            case "map":
                this.writeVarint(content.size);
                // Sorted keys, for a deterministic encoding
                for (const key of Array.from(content.keys()).sort(compareCodePoints)) {
                    this.writeString(key);
                    this.writeTagged(content.get(key));
                }
                break;
            default:
                throw new TypeError(`Unknown value type ${type}`);
        }
    }

    /** @param {Message} message */
    writeMessage(message) {
        const code = MESSAGE_TYPES.indexOf(message.type);
        if (code < 0) throw new TypeError(`Unknown message type ${message.type}`);
        let header = code << HEADER.typeShift;
        if (message.id !== null) header |= HEADER.id;
        if (message.count !== null) header |= HEADER.count;
        if (message.depth !== null) header |= HEADER.depth;
        if (message.time !== null) header |= HEADER.time;
        if (message.end !== null) header |= HEADER.end;
        this.writeByte(header);
        if (message.id !== null) {
            // The bit pattern of a signed 64 bit integer
            const id = Value.clampedInteger(checkInteger(message.id, "id")).content;
            this.writeVarint(BigInt.asUintN(64, BigInt(id)));
        }
        // Negative values are treated as zero
        if (message.count !== null) this.writeVarint(Math.max(0, checkInteger(message.count, "count")));
        if (message.depth !== null) this.writeVarint(Math.max(0, checkInteger(message.depth, "depth")));
        if (message.time !== null) this.#writeTimestamp(message.time);
        if (message.end !== null) this.#writeTimestamp(message.end);
        this.writePath(message.path);
        // Only data messages contain data
        if (message.type === MessageType.data) this.#writeTree(message.data);
    }

    #writeTimestamp(time) {
        if (!Number.isFinite(time)) throw new TypeError(`Unable to encode non-finite timestamp ${time}`);
        this.writeDouble(time);
    }

    /** @param {SampleTree} tree */
    #writeTree(tree) {
        const { samples, children } = tree;
        const childCount = Math.min(children.size, EXTENDED_COUNT);
        const sampleCount = Math.min(samples.length, EXTENDED_COUNT);
        this.writeByte(childCount << 4 | sampleCount);
        if (childCount === EXTENDED_COUNT) this.writeVarint(children.size);
        if (sampleCount === EXTENDED_COUNT) this.writeVarint(samples.length);
        for (const sample of samples) {
            const type = VALUE_TYPES.indexOf(sample.value.type);
            if (sample.time === null) {
                this.writeByte(type);
            } else {
                this.writeByte(SAMPLE_TIMESTAMP_FLAG | type);
                this.#writeTimestamp(sample.time);
            }
            this.writeContent(sample.value);
        }
        // Sorted names, for a deterministic encoding
        for (const name of Array.from(children.keys()).sort(compareCodePoints)) {
            this.writeString(name);
            this.#writeTree(children.get(name));
        }
    }
}

/** Check that a field of a message is an integer */
function checkInteger(value, field) {
    if (!Number.isInteger(value)) throw new TypeError(`The ${field} is not an integer: ${value}`);
    return value;
}

// MARK: Reading

/** Reads values and messages in the binary format */
class BinaryReader {

    #bytes;
    #view;
    #offset = 0;
    /** The current nesting depth */
    #depth = 0;

    /** @param {ArrayBuffer|ArrayBufferView} data */
    constructor(data) {
        if (data instanceof ArrayBuffer) {
            this.#bytes = new Uint8Array(data);
        } else if (ArrayBuffer.isView(data)) {
            this.#bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        } else {
            throw new TypeError("Binary data must be an ArrayBuffer or a view on it");
        }
        this.#view = new DataView(this.#bytes.buffer, this.#bytes.byteOffset, this.#bytes.byteLength);
    }

    #error(description) {
        return new TypeError(`${description} (at offset ${this.#offset})`);
    }

    expectEnd() {
        if (this.#offset !== this.#bytes.length) throw this.#error("Unexpected bytes after the encoded data");
    }

    #enterNested() {
        this.#depth += 1;
        if (this.#depth > MAXIMUM_DEPTH) throw this.#error("Maximum nesting depth exceeded");
    }

    #leaveNested() {
        this.#depth -= 1;
    }

    readByte() {
        if (this.#offset >= this.#bytes.length) throw this.#error("Unexpected end of data");
        const byte = this.#bytes[this.#offset];
        this.#offset += 1;
        return byte;
    }

    #readBytes(count) {
        if (count > this.#bytes.length - this.#offset) throw this.#error("Unexpected end of data");
        const bytes = this.#bytes.subarray(this.#offset, this.#offset + count);
        this.#offset += count;
        return bytes;
    }

    readDouble() {
        if (8 > this.#bytes.length - this.#offset) throw this.#error("Unexpected end of data");
        const value = this.#view.getFloat64(this.#offset, false);
        this.#offset += 8;
        return value;
    }

    /** @returns {bigint} */
    readVarint() {
        let result = 0n;
        // The first 8 bytes contain 7 bits each, with the high bit indicating that more bytes follow
        for (let shift = 0n; shift < 56n; shift += 7n) {
            const byte = this.readByte();
            result |= BigInt(byte & 0x7f) << shift;
            if (byte < 0x80) return result;
        }
        // The 9th byte contains the remaining 8 bits
        return result | (BigInt(this.readByte()) << 56n);
    }

    /** Read the number of elements of a collection, which can't be larger than the remaining bytes */
    readCount() {
        const count = this.readVarint();
        if (count > BigInt(this.#bytes.length - this.#offset)) throw this.#error(`Invalid count ${count}`);
        return Number(count);
    }

    readString() {
        return UTF8_DECODER.decode(this.#readBytes(this.readCount()));
    }

    readPath() {
        const count = this.readCount();
        const path = [];
        for (let index = 0; index < count; index += 1) path.push(normalizeName(this.readString()));
        return path;
    }

    #readType(code) {
        const type = VALUE_TYPES[code];
        if (type === undefined) throw this.#error(`Unknown value type ${code}`);
        return type;
    }

    readTagged() {
        return this.readContent(this.#readType(this.readByte()));
    }

    /** @param {import("./value.js").ValueType} type */
    readContent(type) {
        switch (type) {
            case "null":
                return Value.null;
            case "integer": {
                const raw = this.readVarint();
                return Value.integer(BigInt.asIntN(64, (raw >> 1n) ^ -(raw & 1n)));
            }
            case "double":
                return Value.double(this.readDouble());
            case "string":
                return Value.string(this.readString());
            case "data":
                return Value.data(this.#readBytes(this.readCount()));
            case "path":
                return Value.path(this.readPath());
            case "list": {
                this.#enterNested();
                const count = this.readCount();
                const values = [];
                for (let index = 0; index < count; index += 1) values.push(this.readTagged());
                this.#leaveNested();
                return Value.list(values);
            }
            case "map": {
                this.#enterNested();
                const count = this.readCount();
                const values = new Map();
                for (let index = 0; index < count; index += 1) {
                    const key = this.readString();
                    values.set(key, this.readTagged());
                }
                this.#leaveNested();
                // Equivalent keys are normalized, so that the last one is used
                return Value.map(values);
            }
            default:
                throw new TypeError(`Unknown value type ${type}`);
        }
    }

    readMessage() {
        const header = this.readByte();
        const code = header >> HEADER.typeShift;
        const type = MESSAGE_TYPES[code];
        if (type === undefined) throw this.#error(`Unknown message type ${code}`);
        const id = header & HEADER.id ? Number(BigInt.asIntN(64, this.readVarint())) : null;
        const count = header & HEADER.count ? this.#readClampedCount() : null;
        const depth = header & HEADER.depth ? this.#readClampedCount() : null;
        const time = header & HEADER.time ? this.#readTimestamp() : null;
        const end = header & HEADER.end ? this.#readTimestamp() : null;
        const path = this.readPath();
        const data = type === MessageType.data ? this.#readTree() : new SampleTree();
        return new Message({ type, path, data, count, depth, time, end, id });
    }

    /** Read a count or depth, where values outside of the range of a signed 64 bit integer are clamped */
    #readClampedCount() {
        const value = this.readVarint();
        return Number(value > INT64_MAX ? INT64_MAX : value);
    }

    #readTimestamp() {
        const value = this.readDouble();
        if (!Number.isFinite(value)) throw this.#error(`Invalid timestamp ${value}`);
        return value;
    }

    #readTree() {
        this.#enterNested();
        const header = this.readByte();
        let childCount = header >> 4;
        let sampleCount = header & 0b1111;
        if (childCount === EXTENDED_COUNT) childCount = this.readCount();
        if (sampleCount === EXTENDED_COUNT) sampleCount = this.readCount();
        const samples = [];
        for (let index = 0; index < sampleCount; index += 1) {
            const sampleHeader = this.readByte();
            const type = this.#readType(sampleHeader & ~SAMPLE_TIMESTAMP_FLAG);
            const time = sampleHeader & SAMPLE_TIMESTAMP_FLAG ? this.#readTimestamp() : null;
            samples.push(new Sample(this.readContent(type), time));
        }
        const children = new Map();
        for (let index = 0; index < childCount; index += 1) {
            // If a name appears multiple times, then the last child is used
            const name = normalizeName(this.readString());
            children.set(name, this.#readTree());
        }
        this.#leaveNested();
        return new SampleTree(samples, children);
    }
}
