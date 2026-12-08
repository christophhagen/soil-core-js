import { SoilEncodingError } from "./errors.js";
import { Message, MessageType } from "./message.js";
import { Sample, SampleTree } from "./sample-tree.js";
import { compareCodePoints, normalizeName } from "./path.js";
import { Value } from "./value.js";

/** The value types, in the order of their codes in the compact and binary encodings */
export const VALUE_TYPES = Object.freeze(["null", "integer", "double", "string", "data", "path", "list", "map"]);

/** The message types, in the order of their codes in the compact and binary encodings */
export const MESSAGE_TYPES = Object.freeze([
    MessageType.data, MessageType.request, MessageType.deletion, MessageType.include, MessageType.exclude, MessageType.deleteRules,
]);

/**
 * The properties in which the JSON formats differ (`JsonFormat` of soil-core-swift).
 * @typedef {Object} JsonFormat
 * @property {Record<string, string>} keys The key of each field
 * @property {(type: string) => string|number} messageTag
 * @property {(tag: *) => string} messageType Throws for unknown tags
 * @property {(type: import("./value.js").ValueType) => string|number} valueTag
 * @property {(tag: *) => import("./value.js").ValueType} valueType Throws for unknown tags
 */

/** @type {JsonFormat} The standard format, with descriptive keys and type names */
const STANDARD = {
    keys: fieldKeys(["message", "path", "value", "type", "samples", "count", "depth", "time", "end", "id", "children"]),
    messageTag: (type) => type,
    messageType: (tag) => checkTag(Object.values(MessageType), checkString(tag), "message type"),
    valueTag: (type) => type,
    valueType: (tag) => checkTag(VALUE_TYPES, checkString(tag), "value type"),
};

/** @type {JsonFormat} The compact format, with single-letter keys and integer type codes */
const COMPACT = {
    keys: fieldKeys(["m", "p", "v", "h", "s", "c", "d", "t", "e", "i", "n"]),
    messageTag: (type) => MESSAGE_TYPES.indexOf(type),
    messageType: (tag) => checkTag(MESSAGE_TYPES, MESSAGE_TYPES[checkTagCode(tag)], `message type ${tag}`),
    valueTag: (type) => VALUE_TYPES.indexOf(type),
    valueType: (tag) => checkTag(VALUE_TYPES, VALUE_TYPES[checkTagCode(tag)], `value type ${tag}`),
};

function fieldKeys(keys) {
    const names = ["message", "path", "value", "type", "samples", "count", "depth", "time", "end", "id", "children"];
    return Object.freeze(Object.fromEntries(names.map((name, index) => [name, keys[index]])));
}

function checkTag(known, tag, description) {
    if (!known.includes(tag)) throw new TypeError(`Unknown ${description}${typeof tag === "string" ? ` '${tag}'` : ""}`);
    return tag;
}

/** Type codes of the compact format are integers, which may be written with a fraction or exponent */
function checkTagCode(tag) {
    if (!Number.isInteger(tag)) throw new TypeError("Expected an integer type code");
    return tag;
}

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
export class JsonEncoding {

    /** @type {JsonFormat} */
    #format;

    /** @param {JsonFormat} [format] */
    constructor(format = STANDARD) {
        this.#format = format;
    }

    /**
     * @param {Message} message
     * @returns {string}
     */
    encode(message) {
        try {
            return encodeMessage(message, this.#format);
        } catch (error) {
            throw new SoilEncodingError(`Failed to encode message: ${error.message}`, { cause: error });
        }
    }

    /**
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @returns {Message}
     */
    decode(data) {
        try {
            return decodeMessage(parse(text(data)), this.#format);
        } catch (error) {
            throw new SoilEncodingError(`Failed to decode message: ${error.message}`, { cause: error });
        }
    }
}

/**
 * The compact JSON message encoding, compatible with `CompactJsonMessageEncoding` of soil-core-swift.
 *
 * The format is the same as for `JsonEncoding`, but with single-letter keys and integer type codes.
 */
export class CompactJsonEncoding extends JsonEncoding {
    constructor() {
        super(COMPACT);
    }
}

/**
 * Encodes single values as JSON, in the same representation as values in messages of `JsonEncoding`
 * (`JSONValueEncoding` of soil-core-swift).
 *
 * A tagged value is an array of the type and the content, e.g. `["integer",5]`.
 * The content alone can be encoded as well, if the type is stored separately (e.g. in a database column).
 */
export class JsonValueEncoding {

    /** @type {JsonFormat} */
    #format;

    /** @param {JsonFormat} [format] */
    constructor(format = STANDARD) {
        this.#format = format;
    }

    /**
     * Encode a value with its type.
     * @param {Value} value
     * @returns {string}
     */
    encode(value) {
        return wrapEncoding(() => array([taggedValue(Value.from(value), this.#format)]));
    }

    /**
     * Decode a value encoded with `encode()`.
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @returns {Value}
     */
    decode(data) {
        return wrapDecoding(() => {
            const json = checkArray(parse(text(data)));
            if (json.length !== 2) throw new TypeError("Expected the type and content of a value");
            return decodeValue(json[1], this.#format.valueType(json[0]), this.#format);
        });
    }

    /**
     * Encode the content of a value without its type.
     * @param {Value} value
     * @returns {string}
     */
    encodeContent(value) {
        return wrapEncoding(() => valueContent(Value.from(value), this.#format));
    }

    /**
     * Decode a value encoded with `encodeContent()`.
     * @param {string|ArrayBuffer|ArrayBufferView} data
     * @param {import("./value.js").ValueType} type
     * @returns {Value}
     */
    decodeContent(data, type) {
        return wrapDecoding(() => decodeValue(parse(text(data)), checkTag(VALUE_TYPES, type, "value type"), this.#format));
    }
}

/**
 * Encodes single values as compact JSON (`CompactJSONValueEncoding` of soil-core-swift),
 * where types are identified by integers, e.g. `[1,5]` for an integer.
 */
export class CompactJsonValueEncoding extends JsonValueEncoding {
    constructor() {
        super(COMPACT);
    }
}

function wrapEncoding(body) {
    try {
        return body();
    } catch (error) {
        throw new SoilEncodingError(`Failed to encode value: ${error.message}`, { cause: error });
    }
}

function wrapDecoding(body) {
    try {
        return body();
    } catch (error) {
        throw new SoilEncodingError(`Failed to decode value: ${error.message}`, { cause: error });
    }
}

/** Get the text of a message, decoding binary data as UTF-8 */
function text(data) {
    return typeof data === "string" ? data : UTF8.decode(data);
}

/**
 * Replaces invalid UTF-8 with U+FFFD, like `String(decoding:as:)` used by soil-core-swift.
 * A byte order mark is kept, so that it's rejected by the parser.
 */
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** Matches unpaired surrogates (with the `u` flag, pairs are matched as a single code point) */
const LONE_SURROGATE = /\p{Cs}/u;

// MARK: Encoding
//
// The JSON is assembled manually, because `JSON.stringify` doesn't support `bigint`,
// and doesn't preserve the sign of `-0`.

function encodeMessage(message, format) {
    const { keys } = format;
    const fields = [];
    const isData = message.type === MessageType.data;
    if (!isData) fields.push(field(keys.message, tag(format.messageTag(message.type))));
    if (message.path.length > 0) fields.push(field(keys.path, path(message.path)));
    // Only data messages contain data.
    // The `time` field is used for the sample, unless it's already used by the message.
    if (isData) pushTree(message.data, fields, format, message.time === null);
    if (message.time !== null) fields.push(field(keys.time, number(message.time)));
    if (message.count !== null) fields.push(field(keys.count, integer(message.count)));
    if (message.depth !== null) fields.push(field(keys.depth, integer(message.depth)));
    if (message.end !== null) fields.push(field(keys.end, number(message.end)));
    if (message.id !== null) fields.push(field(keys.id, integer(message.id)));
    return object(fields);
}

function pushTree(tree, fields, format, canUseRoot = true) {
    if (tree.samples.length === 1 && canUseRoot) {
        pushSample(tree.samples[0], fields, format);
    } else if (tree.samples.length > 0) {
        const samples = tree.samples.map((sample) => {
            const sampleFields = [];
            pushSample(sample, sampleFields, format);
            return object(sampleFields);
        });
        fields.push(field(format.keys.samples, array(samples)));
    }
    if (tree.children.size > 0) {
        const children = Array.from(tree.children, ([name, child]) => {
            const childFields = [];
            pushTree(child, childFields, format);
            return field(name, object(childFields));
        });
        fields.push(field(format.keys.children, object(children)));
    }
}

function pushSample(sample, fields, format) {
    const { type, content } = sample.value;
    // Only add the type if the value is ambiguous
    const needsType = type === "data" || type === "integer" || type === "list" || type === "map"
        || (type === "double" && !Number.isFinite(content));
    if (needsType) fields.push(field(format.keys.type, tag(format.valueTag(type))));
    fields.push(field(format.keys.value, valueContent(sample.value, format)));
    if (sample.time !== null) fields.push(field(format.keys.time, number(sample.time)));
}

function valueContent({ type, content }, format) {
    switch (type) {
        case "null": return "null";
        case "integer": return String(content);
        case "double": return double(content);
        case "string": return string(content);
        case "data": return string(toBase64(content));
        case "path": return path(content);
        case "list": return array(content.map((element) => taggedValue(element, format)));
        case "map":
            // Sorted keys, for a deterministic encoding
            return array(Array.from(content.keys()).sort(compareCodePoints)
                .map((key) => `${string(key)},${taggedValue(content.get(key), format)}`));
        default: throw new TypeError(`Unknown value type ${type}`);
    }
}

/** A value preceded by its type, as used in lists and maps */
function taggedValue(value, format) {
    return `${tag(format.valueTag(value.type))},${valueContent(value, format)}`;
}

/** A type name or type code */
function tag(value) {
    return typeof value === "string" ? string(value) : String(value);
}

function double(value) {
    if (Number.isNaN(value)) return '"nan"';
    if (value === Infinity) return '"inf"';
    if (value === -Infinity) return '"-inf"';
    return number(value);
}

function number(value) {
    if (!Number.isFinite(value)) throw new TypeError(`Unable to encode ${value} in JSON`);
    return Object.is(value, -0) ? "-0" : String(value);
}

/** Encode `count`, `depth` or `id`, limited to the range of a signed 64 bit integer */
function integer(value) {
    if (!Number.isInteger(value)) throw new TypeError(`Not an integer: ${value}`);
    return String(Value.clampedInteger(value).content);
}

function string(value) {
    // Unpaired surrogates are not valid Unicode, and rejected by the receiver
    return JSON.stringify(value.isWellFormed?.() === false ? value.toWellFormed() : value);
}

const path = (components) => array(components.map(string));
const field = (key, value) => `${string(key)}:${value}`;
const object = (fields) => `{${fields.join(",")}}`;
const array = (elements) => `[${elements.join(",")}]`;

function toBase64(bytes) {
    let binary = "";
    // Convert in chunks, since the number of function arguments is limited
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

// MARK: Decoding

function parse(text) {
    // Only use the (slow) reviver if the text may contain integers that are not safe
    const json = /\d{16}/.test(text) ? JSON.parse(text, preserveIntegers) : JSON.parse(text);
    // Only check all strings if the text may contain unpaired surrogates
    if (/\\u[dD][89a-fA-F]/.test(text) || LONE_SURROGATE.test(text)) checkWellFormed(json);
    return json;
}

/**
 * Reject unpaired surrogates in all strings and keys, including in fields that are otherwise ignored,
 * since they are not valid Unicode (and rejected by soil-core-swift).
 */
function checkWellFormed(json) {
    const pending = [json];
    while (pending.length > 0) {
        const element = pending.pop();
        if (typeof element === "string") {
            if (LONE_SURROGATE.test(element)) throw new TypeError("Unpaired surrogate in string");
        } else if (Array.isArray(element)) {
            pending.push(...element);
        } else if (typeof element === "object" && element !== null) {
            for (const [key, value] of Object.entries(element)) {
                pending.push(key, value);
            }
        }
    }
}

function preserveIntegers(_key, value, context) {
    if (typeof value !== "number" || Number.isSafeInteger(value)) return value;
    const source = context?.source;
    // Longer integers don't fit into 64 bits, and are clamped later
    return source !== undefined && source.length <= 20 && /^-?\d+$/.test(source) ? BigInt(source) : value;
}

function decodeMessage(json, format) {
    const { keys } = format;
    const fields = checkObject(json);
    const type = keys.message in fields ? format.messageType(fields[keys.message]) : MessageType.data;
    const isData = type === MessageType.data;
    return new Message({
        type,
        path: keys.path in fields ? decodePath(fields[keys.path]) : [],
        // Data fields are ignored in other messages
        data: isData ? decodeTree(fields, format) : new SampleTree(),
        // Negative counts and depths are treated as zero
        count: decodeInteger(fields, keys.count, { isCount: true }),
        depth: decodeInteger(fields, keys.depth, { isCount: true }),
        // If a sample is present, then the time belongs to the sample
        time: isData && hasSample(fields, format) ? null : decodeTime(fields, keys.time),
        end: decodeTime(fields, keys.end),
        id: decodeInteger(fields, keys.id),
    });
}

function decodeTree(json, format) {
    const { keys } = format;
    const fields = checkObject(json);
    const samples = [];
    // The `value` is the first sample of the node, so that an entry of `samples` with the same timestamp replaces it
    if (hasSample(fields, format)) samples.push(decodeSample(fields, format));
    if (keys.samples in fields) {
        for (const sample of checkArray(fields[keys.samples])) {
            // Objects without a sample are ignored
            if (hasSample(checkObject(sample), format)) samples.push(decodeSample(sample, format));
        }
    }
    const children = new Map();
    if (keys.children in fields) {
        // Equivalent names are normalized by the tree, so that the last one is used
        for (const [name, child] of Object.entries(checkObject(fields[keys.children]))) {
            children.set(normalizeName(name), decodeTree(child, format));
        }
    }
    return new SampleTree(samples, children);
}

/** An object contains a sample if it has a value, or the type `null` */
function hasSample(fields, { keys, valueType }) {
    if (keys.value in fields) return true;
    if (!(keys.type in fields)) return false;
    if (valueType(fields[keys.type]) !== "null") throw new TypeError("Missing value for the type");
    return true;
}

function decodeSample(fields, format) {
    const { keys } = format;
    const type = keys.type in fields ? format.valueType(fields[keys.type]) : undefined;
    // A missing value is `null`, which is only allowed with the type `null`
    const value = decodeValue(keys.value in fields ? fields[keys.value] : null, type, format);
    return new Sample(value, decodeTime(fields, keys.time));
}

/**
 * Decode the content of a value.
 * @param {*} json
 * @param {import("./value.js").ValueType|undefined} type The type, or `undefined` to determine it from the JSON
 * @param {JsonFormat} format
 */
function decodeValue(json, type, format) {
    switch (type) {
        case undefined:
            if (json === null) return Value.null;
            if (typeof json === "boolean") return Value.integer(json ? 1 : 0);
            if (typeof json === "number" || typeof json === "bigint") return Value.double(Number(json));
            if (typeof json === "string") return Value.string(json);
            // Lists and maps always have a type, so an untyped array is a path
            if (Array.isArray(json)) return Value.path(json.map(checkString));
            throw new TypeError("Invalid value");
        case "null":
            if (json !== null) throw new TypeError("Invalid value for the type null");
            return Value.null;
        case "integer":
            if (typeof json === "boolean") return Value.integer(json ? 1 : 0);
            return Value.clampedInteger(checkInteger(json));
        case "double": return Value.double(decodeDouble(json));
        case "string": return Value.string(checkString(json));
        case "data": return Value.data(fromBase64(checkString(json)));
        case "path": return Value.path(decodePath(json));
        case "list": return decodeList(checkArray(json), format);
        case "map": return decodeMap(checkArray(json), format);
        default: throw new TypeError(`Unknown value type '${type}'`);
    }
}

function decodeDouble(json) {
    switch (json) {
        case "nan": return NaN;
        case "inf": return Infinity;
        case "-inf": return -Infinity;
    }
    if (typeof json !== "number" && typeof json !== "bigint") throw new TypeError("Invalid double");
    return Number(json);
}

function decodeList(json, format) {
    if (json.length % 2 !== 0) throw new TypeError("Missing value after type");
    const values = [];
    for (let index = 0; index < json.length; index += 2) {
        values.push(decodeValue(json[index + 1], format.valueType(json[index]), format));
    }
    return Value.list(values);
}

function decodeMap(json, format) {
    if (json.length % 3 !== 0) throw new TypeError("Missing value after map key");
    const values = new Map();
    for (let index = 0; index < json.length; index += 3) {
        values.set(checkString(json[index]), decodeValue(json[index + 2], format.valueType(json[index + 1]), format));
    }
    return Value.map(values);
}

/** Accept integers, including numbers that are too large for 64 bits (which are clamped later) */
function checkInteger(json) {
    if (typeof json !== "bigint" && !Number.isInteger(json) && json !== Infinity && json !== -Infinity) {
        throw new TypeError("Invalid integer");
    }
    return json;
}

/**
 * Decode `id`, `count` or `depth`, which are clamped to the range of a signed 64 bit integer.
 * Large values may lose precision, since they are converted to numbers.
 * @param {boolean} [options.isCount] Treat negative values as zero
 */
function decodeInteger(fields, key, { isCount = false } = {}) {
    if (!(key in fields)) return null;
    const value = Number(Value.clampedInteger(checkInteger(fields[key])).content);
    // Also replaces `-0`
    return isCount && value <= 0 ? 0 : value + 0;
}

function decodeTime(fields, key) {
    if (!(key in fields)) return null;
    const value = fields[key];
    const time = typeof value === "bigint" ? Number(value) : value;
    if (!Number.isFinite(time)) throw new TypeError(`Invalid number for '${key}'`);
    return time;
}

/** Decode a path, which is an array of strings, or a single string for a path with one component */
function decodePath(json) {
    const components = typeof json === "string" ? [json] : checkArray(json);
    return components.map((component) => normalizeName(checkString(component)));
}

function checkObject(json) {
    if (typeof json !== "object" || json === null || Array.isArray(json)) throw new TypeError("Expected an object");
    return json;
}

function checkArray(json) {
    if (!Array.isArray(json)) throw new TypeError("Expected an array");
    return json;
}

function checkString(json) {
    if (typeof json !== "string") throw new TypeError("Expected a string");
    return json;
}

/**
 * Decode base64 data.
 *
 * The specification requires padded base64 with the standard alphabet and without whitespace,
 * but other variants are accepted as well: Whitespace is ignored, padding is optional,
 * and the URL-safe alphabet (`-` and `_`) is accepted.
 */
function fromBase64(text) {
    const stripped = text.replace(/[\t\n\f\r ]/g, "").replace(/={1,2}$/, "");
    if (!/^[A-Za-z0-9+/_-]*$/.test(stripped) || stripped.length % 4 === 1) throw new TypeError("Invalid base64 data");
    const standard = stripped.replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")), (character) => character.charCodeAt(0));
}
