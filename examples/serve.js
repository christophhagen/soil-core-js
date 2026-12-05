// A minimal static file server for the examples, since browsers don't load modules from `file://` URLs.
// Usage: node examples/serve.js [port]

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const folders = ["src", "examples"].map((name) => root + name + sep);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const port = Number(process.argv[2] ?? 8000);

createServer(async (request, response) => {
    try {
        const { pathname } = new URL(request.url, "http://localhost");
        if (pathname === "/") {
            response.writeHead(302, { Location: "/examples/dashboard/index.html" }).end();
            return;
        }
        const file = fileURLToPath(new URL("." + pathname, new URL("..", import.meta.url)));
        const type = types[extname(file)];
        if (!type || !folders.some((folder) => file.startsWith(folder)) || !(await stat(file)).isFile()) throw new Error();
        response.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-cache" });
        createReadStream(file).pipe(response);
    } catch {
        response.writeHead(404).end("Not found");
    }
}).listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}`));
