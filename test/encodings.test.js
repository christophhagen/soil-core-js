import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    BinaryEncoding, BinaryValueEncoding, CompactJsonEncoding, CompactJsonValueEncoding, JsonEncoding, JsonValueEncoding,
    Message, MessageType, Sample, SampleTree, SoilEncodingError, Value,
} from "../src/index.js";

const TIME = 1_700_000_000.125;
/** The big endian bytes of `TIME` */
const TIME_BYTES = [0x41, 0xD9, 0x54, 0xFC, 0x40, 0x08, 0x00, 0x00];

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" ");

/** Messages with all fields and value types */
const MESSAGES = [
    Message.value(Value.integer(42), []),
    new Message({ path: ["room", "light"], data: SampleTree.value(Value.double(0.75), TIME), id: 4 }),
    new Message({
        path: ["a"], time: TIME, count: 2,
        data: new SampleTree([
            new Sample(1, TIME), new Sample(new Uint8Array([1, 2, 3]), TIME + 1), new Sample(Value.double(Infinity)),
        ], {
            b: new SampleTree([new Sample(Value.list(["x", Value.map({ k: 2 })]), TIME)], { "ü": SampleTree.value(Value.path(["a", "b"])) }),
        }),
    }),
    Message.value(Value.integer(-(2n ** 63n)), []),
    Message.value(Value.double(-0), ["d"]),
    Message.value(Value.double(NaN), ["n"], { time: -1.5 }),
    new Message({ type: MessageType.request, path: ["sensor"], depth: 3, count: 1, time: TIME, end: 5, id: -1 }),
    Message.delete(["s"], { from: 1, to: 2, depth: 0, limit: 5 }),
    Message.include(["a", "b"], 2), Message.exclude([]), Message.deleteRules(["😀"]),
    Message.tree(SampleTree.from({ a: null, b: "text", c: { d: Value.map({}) } }), ["root"]),
];

describe("Message encodings", () => {

    for (const encoding of [new JsonEncoding(), new CompactJsonEncoding(), new BinaryEncoding()]) {
        test(`Round trip (${encoding.constructor.name})`, () => {
            for (const message of MESSAGES) {
                const decoded = encoding.decode(encoding.encode(message));
                assert.ok(decoded.equals(message) || Number.isNaN(message.data.newestValue?.content),
                    `${message}\n---\n${decoded}`);
            }
        });
    }

    test("Binary wire format (examples of soil-core-swift)", () => {
        const encoding = new BinaryEncoding();
        const check = (message, expected) => {
            assert.equal(hex(encoding.encode(message)), hex(expected));
            assert.ok(encoding.decode(new Uint8Array(expected)).equals(message));
        };
        check(Message.value(Value.integer(42), []), [0x00, 0x00, 0x01, 0x01, 0x54]);
        check(Message.value("x", ["a"], { time: TIME, id: 3, count: 2 }), [0x18, 0x03, 0x02, 0x01, 0x01, 0x61, 0x01, 0x83, ...TIME_BYTES, 0x01, 0x78]);
        check(new Message({ path: ["a"], time: TIME, id: 5 }), [0x12, 0x05, ...TIME_BYTES, 0x01, 0x01, 0x61, 0x00]);
        check(Message.tree(new SampleTree([], { b: SampleTree.value(null), a: SampleTree.value(Value.double(1)) }), []),
            [0x00, 0x00, 0x20, 0x01, 0x61, 0x01, 0x02, 0x3F, 0xF0, 0, 0, 0, 0, 0, 0, 0x01, 0x62, 0x01, 0x00]);
        check(Message.request(["s"], { from: TIME, to: TIME, limit: 4, depth: 1, id: 7 }), [0x3F, 0x07, 0x04, 0x01, ...TIME_BYTES, ...TIME_BYTES, 0x01, 0x01, 0x73]);
        check(Message.delete(["s"], { depth: 0 }), [0x44, 0x00, 0x01, 0x01, 0x73]);
        check(Message.include([]), [0x60, 0x00]);
        check(Message.exclude(["a", "b"], 2), [0x84, 0x02, 0x02, 0x01, 0x61, 0x01, 0x62]);
        check(Message.deleteRules([]), [0xA0, 0x00]);
        check(Message.value(1.5, ["a"], { time: TIME }), [0x00, 0x01, 0x01, 0x61, 0x01, 0x82, ...TIME_BYTES, 0x3F, 0xF8, 0, 0, 0, 0, 0, 0]);
        check(Message.request(["sensor"], { depth: 2, id: 7 }), [0x34, 0x07, 0x02, 0x01, 0x06, 0x73, 0x65, 0x6E, 0x73, 0x6F, 0x72]);
        // Data is only encoded in data messages
        assert.equal(hex(encoding.encode(new Message({ type: MessageType.include, path: ["a"], data: SampleTree.value(1) }))), "60 01 01 61");
        // Negative counts and depths are encoded as zero
        const decoded = encoding.decode(encoding.encode(new Message({ type: MessageType.request, count: -3, depth: -1 })));
        assert.deepStrictEqual([decoded.count, decoded.depth], [0, 0]);
    });

    test("Extended counts in tree nodes", () => {
        const encoding = new BinaryEncoding();
        const samples = Array.from({ length: 15 }, (_, index) => new Sample(index, index));
        const children = new Map(Array.from({ length: 20 }, (_, index) => [String(index), new SampleTree()]));
        const message = Message.tree(new SampleTree(samples, children), []);
        const encoded = encoding.encode(message);
        assert.deepStrictEqual(Array.from(encoded.subarray(0, 5)), [0x00, 0x00, 0xFF, 20, 15]);
        assert.ok(encoding.decode(encoded).equals(message));
    });

    test("Invalid binary messages", () => {
        const encoding = new BinaryEncoding();
        for (const bytes of [
            [], [0xC0, 0x00], [0x00], [0x00, 0x00], [0x00, 0x00, 0x01, 0x08], [0x00, 0x00, 0x01, 0x81, 0x00],
            [0x00, 0x00, 0x10], [0x00, 0x00, 0x00, 0x00], [0x10, 0x80, 0x00], [0x00, 0x00, 0xF0, 0xFF, 0xFF],
            [0x22, 0x7F, 0xF0, 0, 0, 0, 0, 0, 0, 0x00],
            [0x00, 0x00, ...Array(600).fill([0x10, 0x00]).flat(), 0x00],
        ]) {
            assert.throws(() => encoding.decode(new Uint8Array(bytes)), SoilEncodingError, hex(bytes.slice(0, 10)));
        }
        assert.throws(() => encoding.encode(new Message({ type: MessageType.request, time: Infinity })), SoilEncodingError);
        // Only binary data can be decoded
        for (const data of ["text", null, [0x00, 0x00]]) {
            assert.throws(() => encoding.decode(data), { name: "SoilEncodingError", message: /ArrayBuffer/ });
        }
        assert.ok(encoding.decode(new Uint8Array([0x00, 0x00, 0x00]).buffer).equals(new Message({})));
    });

    test("Large binary messages", () => {
        const encoding = new BinaryEncoding();
        // Lengths and counts with multi-byte varints, and messages larger than the initial buffer
        const children = new Map(Array.from({ length: 300 }, (_, index) => [`n${index}`, SampleTree.value("x".repeat(index), index)]));
        for (const message of [
            new Message({ path: ["a"], data: new SampleTree([], children), count: 1000, id: 2 ** 40 }),
            Message.value(new Uint8Array(100_000).fill(7), ["blob"]),
            new Message({ type: MessageType.request, path: Array(200).fill("p"), depth: 2 ** 31, count: 2 ** 31 - 1 }),
        ]) {
            const bytes = encoding.encode(message);
            assert.ok(encoding.decode(bytes).equals(message));
        }
        // Lengths of 128 and more use two bytes: 300 = 0b10_0101100 → AC 02
        const data = new BinaryValueEncoding().encode(new Uint8Array(300));
        assert.equal(hex(data.subarray(0, 3)), "04 ac 02");
        assert.equal(data.length, 303);
    });

    test("Compact JSON format", () => {
        const encoding = new CompactJsonEncoding();
        assert.equal(encoding.encode(Message.value(Value.integer(5), ["a"], { time: 2 })), '{"p":["a"],"h":1,"v":5,"t":2}');
        assert.equal(encoding.encode(Message.request(["a"], { depth: 1, limit: 2, id: 3 })), '{"m":1,"p":["a"],"c":2,"d":1,"i":3}');
        assert.equal(encoding.encode(Message.tree(new SampleTree([new Sample("x", 1), new Sample("y", 2)], { c: SampleTree.value(null) }), [])),
            '{"s":[{"v":"x","t":1},{"v":"y","t":2}],"n":{"c":{"v":null}}}');
        assert.equal(encoding.decode('{"m":5.0,"p":"a"}').type, MessageType.deleteRules);
        assert.ok(encoding.decode('{"h":7,"v":["k",6,[1,2]]}').data.newestValue.equals(Value.map({ k: [2] })));
        for (const json of ['{"m":6}', '{"m":"read"}', '{"h":"integer","v":1}', '{"h":8,"v":1}', '{"h":1.5,"v":1}']) {
            assert.throws(() => encoding.decode(json), SoilEncodingError, json);
        }
        // Keys of the standard format are unknown fields
        assert.ok(encoding.decode('{"message":"read","value":1}').data.isEmpty);
    });
});

describe("Value encodings", () => {

    const VALUES = [
        Value.null, Value.integer(0), Value.integer(-1), Value.integer(2n ** 63n - 1n), Value.integer(-(2n ** 63n)),
        Value.double(3.14), Value.double(-0), Value.double(Infinity), Value.double(-Infinity),
        Value.string(""), Value.string("Hello 🌍"), Value.data(new Uint8Array()), Value.data(new Uint8Array([0, 1, 2, 255])),
        Value.path([]), Value.path(["a", "b/c"]),
        Value.list([]), Value.list([-3, "x", null, [Value.double(2)], new Uint8Array([1])]),
        Value.map({}), Value.map({ a: Value.path(["x"]), b: new Uint8Array([1]), c: { d: 300 } }),
    ];

    for (const encoding of [new JsonValueEncoding(), new CompactJsonValueEncoding(), new BinaryValueEncoding()]) {
        test(`Round trip (${encoding.constructor.name})`, () => {
            for (const value of VALUES) {
                assert.ok(encoding.decode(encoding.encode(value)).equals(value), `${value.type} ${value}`);
                assert.ok(encoding.decodeContent(encoding.encodeContent(value), value.type).equals(value), `${value.type} ${value}`);
            }
            assert.ok(Number.isNaN(encoding.decode(encoding.encode(Value.double(NaN))).content));
        });
    }

    test("Binary format", () => {
        const encoding = new BinaryValueEncoding();
        const content = (value) => hex(encoding.encodeContent(value));
        assert.equal(content(Value.null), "");
        assert.equal(content(Value.integer(-1)), "01");
        assert.equal(content(Value.integer(300)), "d8 04");
        assert.equal(content(Value.string("x")), "01 78");
        assert.equal(content(Value.path(["a", "bc"])), "02 01 61 02 62 63");
        assert.equal(content(Value.list([-1, "x", Value.path([]), null])), "04 01 01 03 01 78 05 00 00");
        assert.equal(content(Value.map({ b: 300, a: Value.double(1) })), "02 01 61 02 3f f0 00 00 00 00 00 00 01 62 01 d8 04");
        assert.equal(hex(encoding.encode(Value.integer(-1))), "01 01");
        assert.equal(content(Value.double(3.14)), "40 09 1e b8 51 eb 85 1f");
        assert.equal(content(Value.integer(2n ** 63n - 1n)), "fe " + Array(8).fill("ff").join(" "));
        assert.equal(content(Value.integer(-(2n ** 63n))), Array(9).fill("ff").join(" "));
        for (const [bytes, type] of [
            [[], undefined], [[8], undefined], [[1, 1, 0], undefined], [[3, 5, 0x61], undefined], [[6, 2, 1, 1], undefined],
            [[...Array(9).fill(0xFF), 0x01], "integer"], [[0x80], "integer"], [[...Array(600).fill([6, 1]).flat(), 0], undefined],
            [[0, 0, 0], "double"], [[0], "null"],
        ]) {
            const data = new Uint8Array(bytes);
            assert.throws(() => type ? encoding.decodeContent(data, type) : encoding.decode(data), SoilEncodingError, hex(bytes.slice(0, 10)));
        }
        // Values that can't be converted fail to encode
        assert.throws(() => encoding.encode(() => {}), SoilEncodingError);
        assert.throws(() => encoding.encodeContent(Symbol("x")), SoilEncodingError);
        assert.throws(() => encoding.decodeContent(new Uint8Array(), "unknown"), TypeError);
    });

    test("JSON formats", () => {
        const json = new JsonValueEncoding();
        assert.equal(json.encode(Value.integer(5)), '["integer",5]');
        assert.equal(json.encode(Value.null), '["null",null]');
        assert.equal(json.encodeContent(Value.double(2)), "2");
        assert.equal(json.encodeContent(Value.path(["a", "b/c"])), '["a","b/c"]');
        assert.equal(json.encodeContent(Value.list([1, "x"])), '["integer",1,"string","x"]');
        assert.equal(json.encodeContent(Value.map({ k: Value.double(NaN), a: null })), '["a","null",null,"k","double","nan"]');
        const compact = new CompactJsonValueEncoding();
        assert.equal(compact.encode(Value.integer(5)), "[1,5]");
        assert.equal(compact.encode(Value.null), "[0,null]");
        assert.equal(compact.encodeContent(Value.list([1, "x"])), '[1,1,3,"x"]');
        assert.equal(compact.encodeContent(Value.map({ b: new Uint8Array([1]), a: Value.path(["x"]) })), '["a",5,["x"],"b",4,"AQ=="]');
        for (const [text, type] of [["", undefined], ["[]", undefined], ['["unknown",1]', undefined], ['["integer"]', undefined],
            ['["integer",1,2]', undefined], ['["integer",1] 2', undefined], ["1 2", "integer"], ['"x"', "list"]]) {
            assert.throws(() => type ? json.decodeContent(text, type) : json.decode(text), SoilEncodingError, text);
        }
        assert.throws(() => json.encode(() => {}), SoilEncodingError);
        assert.throws(() => compact.encodeContent(new WeakMap()), SoilEncodingError);
        // The content matches the message encoding
        const value = Value.map({ a: [1, Value.double(Infinity)], b: new Uint8Array([1]) });
        assert.ok(new JsonEncoding().encode(Message.value(value, [])).includes(`"value":${json.encodeContent(value)}`));
    });
});
