// Creates certificates for the tests of secure websockets with `openssl`, so that no private keys are stored in the repository.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** `false` if `openssl` is available, otherwise the reason to skip the tests */
export const skipWithoutOpenSSL = (() => {
    try {
        execFileSync("openssl", ["version"], { stdio: "ignore" });
        return false;
    } catch {
        return "Requires openssl";
    }
})();

/**
 * Create a certificate authority, and a certificate issued by it for `localhost` and `127.0.0.1`, in a temporary folder.
 * The folder contains `ca.pem`, `server.pem` and `server-key.pem`, as expected by the `--tls` option of the test server.
 * @returns {{ folder: string, authority: string, remove: () => void }} The folder, the certificate of the authority (PEM),
 * and a function to delete the folder
 */
export function createTestCertificates() {
    const folder = mkdtempSync(join(tmpdir(), "soil-certificates-"));
    const file = (name) => join(folder, name);
    const openssl = (...args) => execFileSync("openssl", args, { stdio: ["ignore", "ignore", "pipe"] });
    const key = (name) => openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", file(name));

    key("ca-key.pem");
    openssl("req", "-x509", "-new", "-key", file("ca-key.pem"), "-subj", "/CN=SOIL Test CA", "-days", "2", "-out", file("ca.pem"));

    key("server-key.pem");
    openssl("req", "-new", "-key", file("server-key.pem"), "-subj", "/CN=localhost", "-out", file("server.csr"));
    writeFileSync(file("server.ext"), [
        "basicConstraints = CA:FALSE",
        "keyUsage = digitalSignature",
        "extendedKeyUsage = serverAuth",
        "subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1",
    ].join("\n"));
    openssl("x509", "-req", "-in", file("server.csr"), "-CA", file("ca.pem"), "-CAkey", file("ca-key.pem"), "-CAcreateserial",
        "-days", "2", "-extfile", file("server.ext"), "-out", file("server.pem"));

    return {
        folder,
        authority: readFileSync(file("ca.pem"), "utf8"),
        remove: () => rmSync(folder, { recursive: true, force: true }),
    };
}
