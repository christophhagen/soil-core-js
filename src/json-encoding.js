import { SoilEncodingError } from "./errors.js";
import { Message, MessageType } from "./message.js";
import { Sample, SampleTree } from "./sample-tree.js";
import { now } from "./time.js";
import { Value } from "./value.js";

const MESSAGE_TYPES = new Set(Object.values(MessageType));

/**
 * The SOIL JSON message encoding, compatible with `JsonEncoding` of soil-core-swift.
 *
 * Received integers that don't fit into 64 bits are clamped, and doubles that are too large become infinity.
 * Integers which are not safe in JavaScript are preserved as `bigint`,
 * if the JavaScript engine provides the source text to `JSON.parse` (otherwise they lose precision).
 */
export class JsonEncoding {

    /**
     * @param {Message} message
     * @returns {string}
     */
    encode(message) {
        try {
            return encodeMessage(message);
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
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            return decodeMessage(parse(text));
        } catch (error) {
            throw new SoilEncodingError(`Failed to decode message: ${error.message}`, { cause: error });
        }
    }
}

// MARK: Encoding
//
// The JSON is assembled manually, because `JSON.stringify` doesn't support `bigint`,
// and doesn't preserve the sign of `-0`.

function encodeMessage(message) {
    const fields = [];
    if (message.type !== MessageType.data) fields.push(field("message", string(message.type)));
    if (message.path.length > 0) fields.push(field("path", path(message.path)));
    // The `time` field is used for the sample, unless it's already used by the message
    pushTree(message.data, fields, message.time === null);
    if (message.count !== null) fields.push(field("count", integer(message.count)));
    if (message.depth !== null) fields.push(field("depth", integer(message.depth)));
    if (message.time !== null) fields.push(field("time", number(message.time)));
    if (message.end !== null) fields.push(field("end", number(message.end)));
    if (message.id !== null) fields.push(field("id", integer(message.id)));
    return object(fields);
}

function pushTree(tree, fields, canUseRoot = true) {
    if (tree.samples.length === 1 && canUseRoot) {
        pushSample(tree.samples[0], fields);
    } else if (tree.samples.length > 0) {
        const samples = tree.samples.map((sample) => {
            const sampleFields = [];
            // The time is required for samples in a list
            pushSample(sample.withTimeSet(), sampleFields);
            return object(sampleFields);
        });
        fields.push(field("samples", array(samples)));
    }
    if (tree.children.size > 0) {
        const children = Array.from(tree.children, ([name, child]) => {
            const childFields = [];
            pushTree(child, childFields);
            return field(name, object(childFields));
        });
        fields.push(field("children", object(children)));
    }
}

function pushSample(sample, fields) {
    const { type, content } = sample.value;
    // Only add the type if the value is ambiguous
    const needsType = type === "data" || type === "integer" || type === "list" || type === "map"
        || (type === "double" && !Number.isFinite(content));
    if (needsType) fields.push(field("type", string(type)));
    fields.push(field("value", valueContent(sample.value)));
    if (sample.time !== null) fields.push(field("time", number(sample.time)));
}

function valueContent({ type, content }) {
    switch (type) {
        case "null": return "null";
        case "integer": return String(content);
        case "double": return double(content);
        case "string": return string(content);
        case "data": return string(toBase64(content));
        case "path": return path(content);
        case "list": return array(content.map(taggedValue));
        case "map":
            return array(Array.from(content, ([key, value]) => `${string(key)},${taggedValue(value)}`));
        default: throw new TypeError(`Unknown value type ${type}`);
    }
}

/** A value preceded by its type, as used in lists and maps */
function taggedValue(value) {
    return `${string(value.type)},${valueContent(value)}`;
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

function integer(value) {
    if (!Number.isSafeInteger(value)) throw new TypeError(`Not a safe integer: ${value}`);
    return String(value);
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
    return /\d{16}/.test(text) ? JSON.parse(text, preserveIntegers) : JSON.parse(text);
}

function preserveIntegers(_key, value, context) {
    if (typeof value !== "number" || Number.isSafeInteger(value)) return value;
    const source = context?.source;
    // Longer integers don't fit into 64 bits, and are clamped later
    return source !== undefined && source.length <= 20 && /^-?\d+$/.test(source) ? BigInt(source) : value;
}

function decodeMessage(json) {
    const fields = checkObject(json);
    const type = "message" in fields ? checkString(fields.message) : MessageType.data;
    if (!MESSAGE_TYPES.has(type)) throw new TypeError(`Unknown message type '${type}'`);
    return new Message({
        type,
        path: "path" in fields ? decodePath(fields.path) : [],
        data: decodeTree(fields),
        count: decodeInteger(fields, "count"),
        depth: decodeInteger(fields, "depth"),
        // If a value is present, then the time belongs to the sample
        time: "value" in fields ? null : decodeTime(fields, "time"),
        end: decodeTime(fields, "end"),
        id: decodeInteger(fields, "id"),
    });
}

function decodeTree(json) {
    const fields = checkObject(json);
    const samples = "samples" in fields ? checkArray(fields.samples).map(decodeListedSample) : [];
    if ("value" in fields) samples.push(decodeSample(fields));
    const children = new Map();
    if ("children" in fields) {
        for (const [name, child] of Object.entries(checkObject(fields.children))) {
            children.set(name, decodeTree(child));
        }
    }
    return new SampleTree(samples, children);
}

function decodeListedSample(json) {
    const fields = checkObject(json);
    if (!("value" in fields)) throw new TypeError("Missing value in sample");
    if (!("time" in fields)) throw new TypeError("Missing time in sample");
    return decodeSample(fields);
}

function decodeSample(fields) {
    const type = "type" in fields ? checkString(fields.type) : undefined;
    return new Sample(decodeValue(fields.value, type), decodeTime(fields, "time"));
}

function decodeValue(json, type) {
    switch (type) {
        case undefined:
            if (json === null) return Value.null;
            if (typeof json === "number" || typeof json === "bigint") return Value.double(Number(json));
            if (typeof json === "string") return Value.string(json);
            // Lists and maps always have a type, so an untyped array is a path
            if (Array.isArray(json)) return Value.path(json);
            throw new TypeError("Invalid value");
        case "null": return Value.null;
        case "integer":
            if (typeof json !== "bigint" && !Number.isInteger(json) && json !== Infinity && json !== -Infinity) {
                throw new TypeError("Invalid integer");
            }
            return Value.clampedInteger(json);
        case "double": return Value.double(decodeDouble(json));
        case "string": return Value.string(json);
        case "data": return Value.data(fromBase64(checkString(json)));
        case "path": return Value.path(json);
        case "list": return decodeList(checkArray(json));
        case "map": return decodeMap(checkArray(json));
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

function decodeList(json) {
    if (json.length % 2 !== 0) throw new TypeError("Missing value after type");
    const values = [];
    for (let index = 0; index < json.length; index += 2) {
        values.push(decodeValue(json[index + 1], checkString(json[index])));
    }
    return Value.list(values);
}

function decodeMap(json) {
    if (json.length % 3 !== 0) throw new TypeError("Missing value after map key");
    const values = new Map();
    for (let index = 0; index < json.length; index += 3) {
        values.set(checkString(json[index]), decodeValue(json[index + 2], checkString(json[index + 1])));
    }
    return Value.map(values);
}

function decodeInteger(fields, key) {
    if (!(key in fields)) return null;
    if (!Number.isSafeInteger(fields[key])) throw new TypeError(`Invalid integer for '${key}'`);
    return fields[key];
}

function decodeTime(fields, key) {
    if (!(key in fields)) return null;
    const value = fields[key];
    const time = typeof value === "bigint" ? Number(value) : value;
    if (!Number.isFinite(time)) throw new TypeError(`Invalid number for '${key}'`);
    return time;
}

function decodePath(json) {
    return checkArray(json).map(checkString);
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

function fromBase64(text) {
    return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
