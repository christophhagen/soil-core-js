// Tests against the Swift implementation, see `test/server` and `swift-server.js`.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { connect, Sample, SampleTree, Value } from "../src/index.js";
import { skipWithoutServer, startServer } from "./swift-server.js";

/** Collect values, and wait until a condition is fulfilled */
class Collector {
    items = [];
    #waiting = [];
    add = (...item) => {
        this.items.push(item.length === 1 ? item[0] : item);
        this.#waiting = this.#waiting.filter(({ condition, resolve }) => !condition(this.items) || resolve());
    };
    async until(condition) {
        if (condition(this.items)) return;
        let timer;
        await Promise.race([
            new Promise((resolve) => this.#waiting.push({ condition, resolve: () => { resolve(); return false; } })),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Condition not fulfilled in time")), 5000); }),
        ]);
        clearTimeout(timer);
    }
    count(count) { return this.until((items) => items.length >= count); }
}

/**
 * Read until a condition is fulfilled.
 *
 * SOIL has no acknowledgements, and the server may answer a request before it has stored the data of earlier messages.
 * @returns The first result that fulfills the condition
 */
async function eventually(read, condition = (result) => result) {
    const end = Date.now() + 5000;
    for (;;) {
        const result = await read();
        if (condition(result)) return result;
        if (Date.now() > end) throw new Error("Condition not fulfilled in time");
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

for (const mode of ["binary", "text"]) {
    describe(`Swift server (${mode} messages)`, { skip: skipWithoutServer }, () => {

        let server;
        let storage;
        let other;
        const options = { minReconnectDelay: 0.05, unsubscribeDelay: 0 };

        before(async () => {
            server = await startServer(0, ...(mode === "text" ? ["--text"] : []));
            storage = connect(server.url, options);
            other = connect(server.url, options);
        });

        after(async () => {
            storage.close();
            other.close();
            await server.stop();
        });

        test("All values", async () => {
            const values = [
                Value.null, Value.integer(5), Value.integer(2n ** 63n - 1n), Value.integer(-(2n ** 63n)), Value.double(5),
                Value.double(-0), Value.double(0.1 + 0.2), Value.double(NaN), Value.double(Infinity), Value.double(-Infinity),
                Value.double(1e300), Value.double(5e-324), Value.double(2 ** 60), Value.string(""), Value.string("ä😀\"\\\n\u0001 "),
                Value.data(new Uint8Array()), Value.data(Uint8Array.from({ length: 300_000 }, (_, index) => index * 7)),
                Value.path([]), Value.path(["a/b", "ü", ""]), Value.list([]), Value.map({}),
                Value.list([null, Value.double(NaN), Value.double(1), "nan", [1, [2]], { a: null }, Value.path(["x"]), 2n ** 60n]),
                Value.map({ "": Value.double(-Infinity), key: [1.5] }),
            ];
            await Promise.all(values.map((value, index) => storage.write(["values", `${index}`], value)));
            const tree = await eventually(() => other.currentTree(["values"]), (tree) => tree.children.size === values.length);
            for (const [index, value] of values.entries()) {
                const result = tree.node([`${index}`]).newestValue;
                assert.equal(result.type, value.type);
                assert.deepStrictEqual(result.content, value.content);
                assert.deepStrictEqual((await storage.currentValue(["values", `${index}`])).content, value.content);
            }
        });

        test("Parallel requests", async () => {
            const indices = Array.from({ length: 200 }, (_, index) => index);
            await Promise.all(indices.map((index) => storage.write(["parallel", `${index}`], index)));
            const values = await Promise.all(indices.map((index) => eventually(() => storage.currentValue(["parallel", `${index}`]))));
            assert.deepStrictEqual(values.map(({ content }) => content), indices);
        });

        test("History", async () => {
            const path = ["history"];
            await storage.writeSamples(path, [3, 1, 2, 5, 4].map((time) => new Sample(time, time)));
            const read = async (options) => (await storage.samples(path, options)).map(({ time }) => time);
            assert.deepStrictEqual(await eventually(read, (times) => times.length === 5), [1, 2, 3, 4, 5]);
            assert.deepStrictEqual(await read({ from: 1, to: 3 }), [2, 3]);
            assert.deepStrictEqual(await read({ from: 3, to: 1 }), [1, 2]);
            // Without interval, the newest samples are selected
            assert.deepStrictEqual(await read({ limit: 2 }), [4, 5]);
            assert.deepStrictEqual(await read({ from: 0, limit: 2 }), [1, 2]);
            assert.deepStrictEqual(await read({ to: 4, limit: 2 }), [3, 4]);
            assert.deepStrictEqual(await read({ from: 5, to: 2, limit: 2 }), [3, 4]);
            assert.equal((await storage.currentSample(path, { before: 2.5 })).time, 2);

            await storage.delete(path, { from: 1, to: 3 });
            assert.deepStrictEqual(await eventually(read, (times) => times.length < 5), [1, 4, 5]);
            await storage.delete(path);
            assert.deepStrictEqual(await eventually(read, (times) => times.length === 0), []);

            // Limited deletions select the samples in the same order as requests
            await storage.writeSamples(path, [1, 2, 3, 4].map((time) => new Sample(time, time)));
            await eventually(read, (times) => times.length === 4);
            await storage.delete(path, { limit: 1 });
            assert.deepStrictEqual(await eventually(read, (times) => times.length < 4), [1, 2, 3]);
            await storage.delete(path, { from: 0, limit: 1 });
            assert.deepStrictEqual(await eventually(read, (times) => times.length < 3), [2, 3]);
            assert.equal(await storage.currentValue(["missing", "path"]), null);
        });

        test("Timestamps", async () => {
            const time = 1_700_000_000.123456;
            await storage.write(["time"], 1, { time });
            assert.ok(Math.abs((await eventually(() => storage.currentSample(["time"]))).time - time) < 1e-6);
            const before = Date.now() / 1000;
            await storage.write(["time"], 2);
            const sample = await eventually(() => storage.currentSample(["time"]), (sample) => sample.value.content === 2);
            assert.ok(sample.time >= before && sample.time <= Date.now() / 1000 + 0.001);
        });

        test("Trees", async () => {
            await storage.writeTree(["tree"], { a: { b: 1, c: "x" }, d: 2 }, { time: 5 });
            assert.deepStrictEqual(
                Array.from((await eventually(() => other.tree(["tree"]), (tree) => !tree.isEmpty)).nodes(), ({ path, samples }) => [path.join("/"), samples[0].value.content]).sort(),
                [["a/b", 1], ["a/c", "x"], ["d", 2]],
            );
            assert.ok((await other.tree(["tree"], { depth: 0 })).isEmpty);
            assert.deepStrictEqual([...(await other.tree(["tree"], { depth: 1 })).nodes()].map(({ path }) => path), [["d"]]);
        });

        test("Observation", async () => {
            const [all, direct] = [new Collector(), new Collector()];
            const stop = [
                storage.observe(["observe"], (tree, path) => all.add([...tree.nodes(path)].map(({ path }) => path.join("/")).sort())),
                storage.observe(["observe", "a"], (tree) => direct.add(tree.newestValue.content), { depth: 0 }),
            ];
            // Read to ensure that the subscription is active
            await storage.tree(["observe"]);
            await other.write(["observe", "a"], 1);
            await other.write(["unrelated"], 1);
            await other.writeTree(["observe"], { a: 2, b: { c: 3 } });
            await other.writeTree([], { observe: { a: { x: 1 } }, unrelated: 5 });
            await all.count(3);
            assert.deepStrictEqual(all.items, [["observe/a"], ["observe/a", "observe/b/c"], ["observe/a/x"]]);
            await direct.count(2);
            assert.deepStrictEqual(direct.items, [1, 2]);

            // Removing one subscription keeps the other
            stop[0]();
            await new Promise((resolve) => setTimeout(resolve, 20));
            await storage.tree(["observe"]);
            await other.write(["observe", "b"], 3);
            await other.write(["observe", "a"], 4);
            await direct.count(3);
            assert.deepStrictEqual(direct.items, [1, 2, 4]);
            assert.equal(all.items.length, 3);

            // Own changes are received as well
            await storage.write(["observe", "a"], 5);
            await direct.count(4);
            stop[1]();
        });

        test("Watching", async () => {
            const values = new Collector();
            await other.write(["watch"], "initial");
            await eventually(() => storage.currentValue(["watch"]));
            const stop = storage.watch(["watch"], (sample) => values.add(sample?.value.content ?? null));
            await values.count(1);
            for (let index = 0; index < 50; index += 1) {
                other.write(["watch"], index);
            }
            await values.until((items) => items.at(-1) === 49);
            assert.deepStrictEqual(values.items, ["initial", ...Array.from({ length: 50 }, (_, index) => index)]);
            stop();
        });

        test("Watching samples", async () => {
            const updates = new Collector();
            const time = Date.now() / 1000;
            await other.writeSamples(["series"], [-100, -5, -4].map((offset) => new Sample(offset, time + offset)));
            await eventually(() => storage.samples(["series"]), (samples) => samples.length === 3);
            const stop = storage.watchSamples(["series"], (samples) => updates.add([...samples.map(({ value }) => value.content)]), { duration: 60 });
            await updates.count(1);
            await other.write(["series"], -3, { time: time - 3 });
            await updates.count(2);
            assert.deepStrictEqual(updates.items, [[-5, -4], [-5, -4, -3]]);
            stop();
        });
    });
}

test("Reconnection", { skip: skipWithoutServer }, async () => {
    let server = await startServer(0);
    const port = new URL(server.url).port;
    const storage = connect(server.url, { minReconnectDelay: 0.05, maxReconnectDelay: 0.1 });
    const values = new Collector();
    const observed = new Collector();
    const statuses = new Collector();
    storage.onStatus((status) => statuses.add(status));
    storage.watch(["a"], (sample) => values.add(sample?.value.content ?? null));
    storage.observe(["b"], (tree) => observed.add(tree.newestValue.content));
    await storage.write(["a"], 1);
    await values.until((items) => items.at(-1) === 1);

    await server.stop();
    await statuses.until((items) => items.at(-1) === "connecting");
    // Waits until connected
    const write = storage.write(["a"], 2);

    server = await startServer(port);
    await write;
    await values.until((items) => items.at(-1) === 2);
    await storage.write(["b"], 3);
    await observed.count(1);
    assert.deepStrictEqual(observed.items, [3]);

    storage.close();
    assert.equal(storage.status, "closed");
    await server.stop();
});

test("Connection to an unavailable server", async () => {
    const storage = connect("ws://127.0.0.1:1/soil", { minReconnectDelay: 0.01, requestTimeout: 0.1 });
    await assert.rejects(storage.currentValue(["a"]), /could not be sent in time/);
    assert.equal(storage.status, "connecting");
    storage.close();
    assert.throws(() => connect("not a url"), { name: "SyntaxError" });

    const once = connect("ws://127.0.0.1:1/soil", { reconnect: false });
    await assert.rejects(once.currentValue(["a"]), { name: "SoilConnectionError", message: /Unable to connect/, wasOpen: false });
    assert.equal(once.status, "closed");
    assert.equal(once.error.code, 1006);
});

test("Failed connection attempts are reported, and can be retried immediately", async () => {
    // A long delay, so that only `retry()` connects again in time
    const storage = connect("ws://127.0.0.1:1/soil", { minReconnectDelay: 60 });
    const errors = [];
    storage.onStatus((status, error) => { if (error) errors.push([status, error]); });
    while (errors.length < 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(errors[0][0], "connecting");
    assert.equal(errors[0][1].name, "SoilConnectionError");
    assert.equal(errors[0][1].attempts, 1);
    assert.equal(storage.connection.failedAttempts, 1);
    storage.retry();
    while (errors.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(errors[1][1].attempts, 2);
    storage.close();
});
