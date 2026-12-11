// The type declarations in `types` are created from the JSDoc comments with `npm run build:types`.
// This test fails if they don't match the sources, e.g. after changing a function without running the script.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const compiler = join(root, "node_modules/typescript/bin/tsc");

test("The type declarations are up to date", { skip: existsSync(compiler) ? false : "TypeScript is not installed (npm install)" }, async () => {
    const folder = await mkdtemp(join(tmpdir(), "soil-types-"));
    try {
        await promisify(execFile)(process.execPath, [compiler, "-p", root, "--outDir", folder]);
        const files = (await readdir(folder)).sort();
        assert.deepStrictEqual(files, (await readdir(join(root, "types"))).sort(), "Run `npm run build:types`");
        for (const file of files) {
            const expected = await readFile(join(folder, file), "utf8");
            assert.equal(await readFile(join(root, "types", file), "utf8"), expected, `${file} is outdated, run \`npm run build:types\``);
        }
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});
