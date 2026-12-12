// Starts the Swift server in `test/server` for the integration tests.
// Build it with `npm run build:server`, otherwise the tests are skipped.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("server/.build/release/SoilTestServer", import.meta.url));

/** `false` if the server is built, otherwise the reason to skip the tests */
export const skipWithoutServer = existsSync(SERVER) ? false : "Server not built";

/**
 * Start a server.
 * @param {number|string} port The port, `0` selects a free port
 * @param {...string} args The options of the server, see `test/server/Sources/SoilTestServer/main.swift`
 */
export async function startServer(port, ...args) {
    const process = spawn(SERVER, [String(port), ...args], { stdio: ["ignore", "pipe", "inherit"] });
    const [line] = await once(createInterface({ input: process.stdout }), "line");
    return {
        url: line.split(" ").at(-1),
        /** Stop the server, if it's still running */
        stop: async () => {
            if (process.exitCode !== null || process.signalCode !== null) return;
            const exited = once(process, "exit");
            process.kill();
            await exited;
        },
    };
}
