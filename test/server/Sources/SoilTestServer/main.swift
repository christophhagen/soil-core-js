import Foundation
import NIOSSL
import Soil
import SoilAuthentication
import SoilWebsocket

// Usage: SoilTestServer [port] [--demo] [--text] [--tls] [--token <token>] [--key <identity>:<base64 key>]
// --demo: Continuously write simulated data below `/demo`
// --text: Send text instead of binary websocket messages
// --tls: Use secure websockets (`wss://`) with the test certificates in `test/certificates`
// --token: Require token authentication
// --key: Require challenge-response authentication, with a single client identity and key

let arguments = Array(CommandLine.arguments.dropFirst())
let port = arguments.first.flatMap(Int.init) ?? 8080
let configuration = WebSocketConfiguration(messageType: arguments.contains("--text") ? .text : .binary)

/// The value following an option, e.g. `--token <value>`
func option(_ name: String) -> String? {
    arguments.firstIndex(of: name).flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
}

let authentication: Authentication = if let token = option("--token") {
    .token(token)
} else if let key = option("--key"), let separator = key.lastIndex(of: ":"),
          let data = Data(base64Encoded: String(key[key.index(after: separator)...])) {
    .key(identity: String(key[..<separator]), key: data)
} else {
    .none
}

enum Authentication {
    case none
    case token(String)
    case key(identity: String, key: Data)

    /// Apply the encoding to a connection, after authenticating the client
    func accept(_ connection: WebSocketConnection) async throws -> any MessageConnection {
        switch self {
        case .none:
            return await connection.apply(encoding: JsonMessageEncoding())
        case .token(let token):
            return try await connection.acceptAuthentication(using: TokenVerification(token: token), encoding: JsonMessageEncoding())
        case .key(let identity, let key):
            let verification = ChallengeResponseVerification(keys: { $0 == identity ? key : nil })
            return try await connection.acceptAuthentication(using: verification, encoding: JsonMessageEncoding())
        }
    }
}

/// The TLS configuration with the test certificates, which are valid for `localhost` and `127.0.0.1`
func testCertificates() throws -> TLSConfiguration {
    let folder = URL(fileURLWithPath: #filePath).appending(path: "../../../../certificates").standardized
    let certificates = try NIOSSLCertificate.fromPEMFile(folder.appending(path: "server.pem").path)
    let key = try NIOSSLPrivateKey(file: folder.appending(path: "server-key.pem").path, format: .pem)
    return .makeServerConfiguration(certificateChain: certificates.map { .certificate($0) }, privateKey: .privateKey(key))
}

let storage = InMemoryStorage()
/// Distributes the data to all connected clients, according to their subscriptions
let shared = SharedObservingStorage(wrapping: storage)

if arguments.contains("--demo") {
    Task {
        await storage.accept(.string("SOIL demo"), for: ["demo", "name"], at: .current()).wait()
        await storage.accept(.double(21), for: ["demo", "setpoint"], at: .current()).wait()
        await storage.accept(.integer(1), for: ["demo", "fan"], at: .current()).wait()
        func temperature(_ time: Double) -> Double {
            20 + 2 * sin(time / 20) + Double.random(in: -0.2...0.2)
        }
        let now = Date().timeIntervalSince1970
        for offset in stride(from: -120.0, to: 0, by: 1) {
            let time = now + offset
            await storage.accept(.double(temperature(time)), for: ["demo", "temperature"], at: .init(timeIntervalSince1970: time)).wait()
        }
        // Writes through a client, so that the data is distributed
        let writer = await shared.makeClient()
        var counter = 0
        while true {
            let time = Date()
            counter += 1
            let tree = SampleTree(samples: [], children: [
                "temperature": SampleTree(value: .double(temperature(time.timeIntervalSince1970)), timestamp: time),
                "counter": SampleTree(value: .integer(counter), timestamp: time),
            ])
            await writer.accept(tree, for: ["demo"]).wait()
            try? await Task.sleep(nanoseconds: 1_000_000_000)
        }
    }
}

let isSecure = arguments.contains("--tls")
let tlsConfiguration = isSecure ? try testCertificates() : nil
func startServer(host: String, port: Int) async throws -> WebSocketServer {
    try await WebSocketServer(host: host, port: port, path: "/soil", configuration: configuration, tlsConfiguration: tlsConfiguration)
}
// Listen on the loopback addresses of IPv4 and IPv6 (with the same port), since `localhost` may resolve to either one first
// (e.g. `::1` on Linux), and clients don't always try the other address.
let server = try await startServer(host: "127.0.0.1", port: port)
let servers: [WebSocketServer]
do {
    servers = [server, try await startServer(host: "::1", port: server.port ?? port)]
} catch {
    // IPv6 may be disabled
    FileHandle.standardError.write(Data("Not listening on IPv6 (::1): \(error)\n".utf8))
    servers = [server]
}
print("Listening on \(isSecure ? "wss" : "ws")://127.0.0.1:\(server.port ?? 0)/soil")
fflush(nil)  // Flushes all streams; `stdout` is a mutable global on Linux (Glibc), rejected by Swift 6

/// Host the storage for a client, until the connection closes
func handle(_ connection: WebSocketConnection) async {
    // The connection is closed if the authentication fails
    guard let messages = try? await authentication.accept(connection) else {
        return
    }
    // Removed from the shared storage when deallocated
    let client = await shared.makeClient()
    let hosted = await HostedObservableStorage(host: client, through: messages)
    // Keep the hosted storage alive until the connection closes
    await withCheckedContinuation { continuation in
        Task {
            await connection.onClose { continuation.resume() }
        }
    }
    withExtendedLifetime(hosted) { }
}

await withTaskGroup(of: Void.self) { group in
    for server in servers {
        group.addTask {
            for await connection in server.connections {
                Task { await handle(connection) }
            }
        }
    }
}
