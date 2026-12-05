import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { JsonEncoding, Message, MessageType, Sample, SampleTree, SoilEncodingError, Value } from "../src/index.js";

const encoding = new JsonEncoding();
const TIME = 1_700_000_000.125;

/** The same fixtures as in `JsonWireFormatTests` of soil-core-swift */
const FIXTURES = [
    [
        new Message({ path: ["room", "light"], data: SampleTree.value(Value.double(0.75), TIME), id: 4 }),
        '{"id":4,"value":0.75,"path":["room","light"],"time":1700000000.125}',
    ],
    [
        new Message({
            path: ["a"],
            data: new SampleTree([
                new Sample(Value.integer(1), TIME),
                new Sample(Value.data(new Uint8Array([1, 2, 3])), TIME + 1),
            ], { b: SampleTree.value(Value.list(["x", { k: 2 }]), TIME) }),
            count: 2,
        }),
        '{"path":["a"],"count":2,"samples":[{"type":"integer","time":1700000000.125,"value":1},{"type":"data","time":1700000001.125,"value":"AQID"}],"children":{"b":{"type":"list","value":["string","x","map",["k","integer",2]],"time":1700000000.125}}}',
    ],
    [
        new Message({ type: MessageType.request, path: ["sensor"], time: TIME, depth: 2, end: TIME + 60, id: 7 }),
        '{"message":"read","path":["sensor"],"id":7,"depth":2,"time":1700000000.125,"end":1700000060.125}',
    ],
    [
        new Message({
            path: ["link"],
            data: new SampleTree([new Sample(Value.path(["room", "light"]))], {
                list: SampleTree.value(Value.list([Value.path(["a", "b"]), Value.path([])])),
            }),
        }),
        '{"path":["link"],"value":["room","light"],"children":{"list":{"type":"list","value":["path",["a","b"],"path",[]]}}}',
    ],
];

const value = (json) => encoding.decode(json).data.newestValue;
const roundTrip = (value) => encoding.decode(encoding.encode(new Message({ data: SampleTree.value(value) }))).data.newestValue;

function assertValue(actual, expected) {
    assert.ok(actual?.type === expected.type, `${actual?.type} != ${expected.type}`);
    assert.deepStrictEqual(actual.content, expected.content);
}

describe("JSON encoding", () => {

    test("Wire format", () => {
        for (const [message, json] of FIXTURES) {
            assert.deepStrictEqual(JSON.parse(encoding.encode(message)), JSON.parse(json));
            assert.deepStrictEqual(encoding.decode(json), message);
            assert.deepStrictEqual(encoding.decode(new TextEncoder().encode(json).buffer), message);
        }
    });

    test("Message types", () => {
        for (const type of Object.values(MessageType)) {
            assert.equal(encoding.decode(encoding.encode(new Message({ type }))).type, type);
        }
        assert.equal(encoding.encode(new Message({})), "{}");
        assert.equal(encoding.encode(Message.include(["a"], 0)), '{"message":"include","path":["a"],"depth":0}');
    });

    test("Values", () => {
        for (const value of [
            Value.null, Value.integer(0), Value.integer(-5), Value.integer(2n ** 63n - 1n), Value.integer(-(2n ** 63n)),
            Value.integer(2n ** 53n), Value.double(2), Value.double(0), Value.double(-0), Value.double(0.1 + 0.2), Value.double(1e20),
            Value.double(Number.MIN_VALUE), Value.double(-Number.MAX_VALUE), Value.double(NaN),
            Value.double(Infinity), Value.double(-Infinity), Value.double(9007199254740993),
            Value.string(""), Value.string('Emoji 😀, "quotes", back\\slash, \n\t\u0001'), Value.string("nan"),
            Value.data(new Uint8Array()), Value.data(Uint8Array.from({ length: 100_000 }, (_, index) => index)),
            Value.path([]), Value.path(["ü/ñ", ""]),
            Value.list([]), Value.map({}),
            Value.list([Value.null, Value.double(NaN), Value.double(-0), "nan", [1, [2]], { a: null }, Value.path(["x"]), 2n ** 60n]),
            Value.map({ "": Value.double(Infinity), key: [1.5], ["__proto__"]: 1 }),
        ]) {
            assertValue(roundTrip(value), value);
        }
    });

    test("Unpaired surrogates are replaced", () => {
        assert.equal(encoding.encode(new Message({ data: SampleTree.value("\ud83d") })), '{"value":"�"}');
    });

    test("Samples without time in a list use the current time", () => {
        const before = Date.now() / 1000;
        const tree = new SampleTree([new Sample(1), new Sample(2, 5)]);
        const { samples } = encoding.decode(encoding.encode(new Message({ data: tree }))).data;
        assert.equal(samples[0].time, 5);
        assert.ok(samples[1].time >= before);
    });

    test("Message time together with a sample", () => {
        const message = new Message({ path: ["a"], time: TIME, data: SampleTree.value(1, TIME) });
        assert.deepStrictEqual(encoding.decode(encoding.encode(message)), message);
    });

    test("Foreign JSON", () => {
        assertValue(value('{"value": ["k", "integer", 1], "type": "map", "unknown": [true, {}]}'), Value.map({ k: 1 }));
        assertValue(value('{"value": ["a", "b"]}'), Value.path(["a", "b"]));
        assertValue(value('{"value": 5}'), Value.double(5));
        assertValue(value('{"value": null, "type": "null"}'), Value.null);
        assertValue(value('{"value": 3.0, "type": "integer"}'), Value.integer(3));
        assertValue(value('{"value": 1e400}'), Value.double(Infinity));
        assertValue(value('{"value": 12345678901234567890}'), Value.double(12345678901234567890));
    });

    test("Integers are clamped", () => {
        for (const number of ["9223372036854775808", "99999999999999999999999999", "9.3e18", "1e400", "9223372036854775807"]) {
            assertValue(value(`{"type": "integer", "value": ${number}}`), Value.integer(2n ** 63n - 1n));
            assertValue(value(`{"type": "integer", "value": -${number}}`), Value.integer(number.endsWith("7") ? -(2n ** 63n) + 1n : -(2n ** 63n)));
        }
    });

    test("Invalid messages", () => {
        for (const json of [
            "", "{", "[]", "null", '{"value": true}', '{"value": {}}', '{"value": 1, "type": "unknown"}', '{"message": "unknown"}',
            '{"samples": [{"value": 1}]}', '{"samples": [{"time": 1}]}', '{"path": [1]}', '{"path": null}', '{"value": ["integer"], "type": "list"}',
            '{"value": ["integer", 1]}', '{"value": 3.5, "type": "integer"}', '{"value": "1.5", "type": "double"}', '{"value": "%", "type": "data"}',
            '{"count": 9223372036854775808}', '{"id": 1.5}', '{"time": 1e400}', '{"time": null}', '{"children": []}', '{"children": {"a": 1}}',
            `{"type": "list", "value": ${'["list",'.repeat(100_000)}[]${"]".repeat(100_000)}}`,
        ]) {
            assert.throws(() => encoding.decode(json), SoilEncodingError, json.slice(0, 100));
        }
    });

    test("Invalid numbers in messages", () => {
        assert.throws(() => encoding.encode(new Message({ time: NaN })), SoilEncodingError);
        assert.throws(() => encoding.encode(new Message({ id: 1.5 })), SoilEncodingError);
    });

    test("Special names in trees", () => {
        const tree = SampleTree.from({ constructor: 1, ["__proto__"]: { toString: 2 } });
        const decoded = encoding.decode(encoding.encode(new Message({ data: tree }))).data;
        assert.deepStrictEqual(Array.from(decoded.nodes(), ({ path }) => path), [["constructor"], ["__proto__", "toString"]]);
    });
});
