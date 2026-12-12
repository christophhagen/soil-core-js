import Crypto
import Foundation
import NIOSSL
import Soil
import SoilAuthentication
import SoilSecurity
import SoilWebsocket

// Usage: SoilTestServer [port] [--demo] [--text] [--tls <folder>] [--token <token>] [--key <identity>:<base64 key>]
//                       [--signature <identity>:<base64 public key>] [--server-key <base64 private key>]
// --demo: Continuously write simulated data below `/demo`
// --text: Send text instead of binary websocket messages
// --tls: Use secure websockets (`wss://`) with the certificate `server.pem` and the key `server-key.pem` in the folder,
//        created by `test/certificates.js` for the tests
// --token: Require token authentication
// --key: Require shared key authentication, with a single client identity and key. The server has the identity `server`.
// --signature: Require signature authentication, with a single client identity and Ed25519 public key (32 bytes)
// --server-key: Prove the identity `server` with an Ed25519 private key (32 bytes) in the signature authentication

let arguments = Array(CommandLine.arguments.dropFirst())
let port = arguments.first.flatMap(Int.init) ?? 8080
let configuration = WebSocketConfiguration(messageType: arguments.contains("--text") ? .text : .binary)

/// The value following an option, e.g. `--token <value>`
func option(_ name: String) -> String? {
    arguments.firstIndex(of: name).flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
}

/// An option with an identity and base64 data, e.g. `--key <identity>:<base64 key>`
func identityOption(_ name: String) -> (identity: String, data: Data)? {
    guard let value = option(name), let separator = value.lastIndex(of: ":"),
          let data = Data(base64Encoded: String(value[value.index(after: separator)...])) else {
        return nil
    }
    return (String(value[..<separator]), data)
}

/// The identity of the server in the shared key and signature authentication
let serverIdentity = "server"

let authentication: Authentication = if let token = option("--token") {
    .token(token)
} else if let (identity, key) = identityOption("--key") {
    .key(identity: identity, key: key)
} else if let (identity, key) = identityOption("--signature") {
    .signature(
        identity: identity,
        key: try Curve25519.Signing.PublicKey(rawRepresentation: key),
        serverKey: try option("--server-key").flatMap { Data(base64Encoded: $0) }.map(Curve25519.Signing.PrivateKey.init(rawRepresentation:))
    )
} else {
    .none
}

enum Authentication {
    case none
    case token(String)
    case key(identity: String, key: Data)
    case signature(identity: String, key: Curve25519.Signing.PublicKey, serverKey: Curve25519.Signing.PrivateKey?)

    /// Apply the encoding to a connection, after authenticating the client
    func accept(_ connection: WebSocketConnection) async throws -> any MessageConnection {
        let encoding = JsonMessageEncoding()
        switch self {
        case .none:
            return await connection.apply(encoding: encoding)
        case .token(let token):
            return try await connection.authenticate(using: TokenVerification(token: token, identity: "client"), encoding: encoding)
        case .key(let identity, let key):
            let method = SharedKeyAuthentication(identity: serverIdentity, key: key, remoteIdentity: identity)
            return try await connection.authenticate(using: method, encoding: encoding)
        case .signature(let identity, let key, let serverKey):
            let remoteKeys: SignatureAuthentication.KeyLookup = { $0 == identity ? key : nil }
            let method = if let serverKey {
                SignatureAuthentication(identity: serverIdentity, key: serverKey, remoteKeys: remoteKeys)
            } else {
                SignatureAuthentication(remoteKeys: remoteKeys)
            }
            return try await connection.authenticate(using: method, encoding: encoding)
        }
    }
}

/// The TLS configuration with the certificate and key in a folder
func loadTLSConfiguration(folder path: String) throws -> TLSConfiguration {
    let folder = URL(fileURLWithPath: path)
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

let tlsConfiguration = try option("--tls").map(loadTLSConfiguration(folder:))
let isSecure = tlsConfiguration != nil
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

/**
 Holds the received messages until released.

 `HostedObservableStorage` sets the receiver of the connection three times while it is created
 (its `HostedObservable`, its `HostedStorage`, and itself). `AuthenticatedConnection` forwards the messages held after the handshake
 to the first receiver, so messages that the client sends right after the handshake would reach the `HostedObservable`, which drops data and requests.
 */
final class HeldMessageConnection: MessageConnection, MessageReceiver, @unchecked Sendable {

    private let connection: any MessageConnection

    private let relay = HeldRelay<Message>()

    private let lock = NSLock()

    private weak var receiver: (any MessageReceiver)?

    init(wrapping connection: any MessageConnection) async {
        self.connection = connection
        await connection.setReceiver(self).wait()
    }

    /// Forward the held and all further messages to the current receiver
    func release() async {
        await relay.release { [weak self] message in
            self?.currentReceiver?.accept(message: message) ?? CompletedRequest()
        }.wait()
    }

    private var currentReceiver: (any MessageReceiver)? {
        lock.withLock { receiver }
    }

    func accept(message: Message) -> any Request {
        relay.push(message) ?? CompletedRequest()
    }

    func send(message: Message) -> any Request {
        connection.send(message: message)
    }

    func setReceiver(_ receiver: (any MessageReceiver)?) -> any Request {
        lock.withLock { self.receiver = receiver }
        return CompletedRequest()
    }

    func getReceiver() async -> (any MessageReceiver)? {
        currentReceiver
    }

    func isOpen() async -> Bool {
        await connection.isOpen()
    }

    func close() -> any Request {
        connection.close()
    }

    func onClose(perform block: @escaping @Sendable () -> Void) async {
        await connection.onClose(perform: block)
    }
}

/// Host the storage for a client, until the connection closes
func handle(_ connection: WebSocketConnection) async {
    // The connection is closed if the authentication fails
    guard let authenticated = try? await authentication.accept(connection) else {
        return
    }
    let messages = await HeldMessageConnection(wrapping: authenticated)
    // Removed from the shared storage when deallocated
    let client = await shared.makeClient()
    let hosted = await HostedObservableStorage(host: client, through: messages)
    await messages.release()
    // Keep the hosted storage alive until the connection closes
    await withCheckedContinuation { continuation in
        Task {
            await connection.onClose { continuation.resume() }
        }
    }
    withExtendedLifetime((hosted, messages, authenticated)) { }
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
