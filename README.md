# SOIL for JavaScript

[![CI](https://github.com/christophhagen/soil-core-js/actions/workflows/ci.yml/badge.svg)](https://github.com/christophhagen/soil-core-js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/soil-core)](https://www.npmjs.com/package/soil-core)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE.txt)

[SOIL](https://github.com/DLR-RB/soil-documentation) (States/Outputs/Inputs/Logic) is a general-purpose concept for data distribution and management:
Data is represented as a tree of paths with timestamped values (samples), and exchanged with simple operations like write, read, delete and subscribe.
A system is a collection of components (storages, observers, remote connections) that create and receive these trees through the same interfaces,
so data is accessed the same way whether it is local or on a remote server.
The reference implementation is [soil-core-swift](https://github.com/DLR-RB/soil-core-swift).

This repository is a JavaScript implementation of SOIL for browsers and Node.js:
Read, write and observe the data of a SOIL database, store data locally, and host components for other clients.
Clients connect over websockets (`ws://` and `wss://`), compatible with [soil-websocket-swift](https://github.com/christophhagen/soil-websocket-swift), or over any other connection.
Connections can be authenticated with the handshake of [soil-security-swift](https://github.com/christophhagen/soil-security-swift).

The library consists of plain JavaScript modules, without dependencies or a build step.

## Installation

```sh
npm install soil-core
```

Browsers can load the modules directly, e.g. from a CDN, without a bundler:

```js
import { connect } from "https://cdn.jsdelivr.net/npm/soil-core@1/src/index.js";
```

Or copy the [src](src) folder into your project, and import `src/index.js`.

## Usage

```js
import { connect } from "soil-core";

const storage = connect("ws://localhost:8080/soil");

await storage.write(["room", "temperature"], 21.5);
const value = await storage.currentValue(["room", "temperature"]);
console.log(value.toJS()); // 21.5

const stop = storage.watch(["room", "temperature"], (sample) => {
    element.textContent = sample ? `${sample.value} at ${sample.date}` : "No data";
});
```

## Reading

| Function | Result |
| --- | --- |
| `currentValue(path)` | The newest `Value`, or `null` |
| `currentSample(path, { before })` | The newest `Sample` (a value with a timestamp), or `null` |
| `currentTree(path, { depth })` | A `SampleTree` with the newest values of a path and all paths below |
| `samples(path, { from, to, limit })` | The samples of a single path |
| `tree(path, { from, to, depth, limit })` | The samples of a path and all paths below |

Paths are arrays of strings. `from` is exclusive, `to` is inclusive.
`limit` selects the newest samples if `from` is not set, or if `from` is later than `to`. Otherwise it selects the oldest.
Results are always sorted with the oldest samples first.
With `limit: 0`, the result contains the existing nodes (`tree.children`) without samples.

The server may split its response into several messages, and indicates their total number with the `count` of each message.
If not all of them arrive within the `requestTimeout` (or if the messages contain no `count`), then the data received so far is returned.
Messages at paths outside of the requested tree are ignored, and samples outside of the interval are dropped.

```js
const now = Date.now() / 1000;

// The newest 100 samples of the last hour
const samples = await storage.samples(["room", "temperature"], { from: now, to: now - 3600, limit: 100 });

const tree = await storage.currentTree(["room"]);
tree.node(["temperature"])?.newestValue;
for (const { path, samples } of tree.nodes(["room"])) { /* All nodes with data */ }
```

Timestamps are numbers in **seconds** since 1970 (not milliseconds, as used by `Date.now()`). `Date` objects are accepted as well.

## Writing

```js
await storage.write(["room", "light"], true);
await storage.write(["room", "temperature"], 21.5, { time: new Date() });
await storage.writeTree(["room"], { light: true, sensor: { temperature: 21.5 } }, { time: new Date() }); // `time` applies to samples without one
await storage.writeSamples(["room", "temperature"], [new Sample(20, 1700000000), new Sample(21, 1700000060)]);
await storage.delete(["room", "temperature"], { to: new Date(2020, 0) });
await storage.delete(["room", "temperature"], { limit: 1 }); // The newest sample
```

SOIL has no acknowledgements, so the returned promises resolve once the message is sent, not when the server has stored the data.
A read that follows a write may not include the change yet. Read the data again, or observe it, to confirm a change.
Without a `time`, the server determines the timestamp.
A path holds one sample per timestamp: Writing a sample with an existing timestamp replaces the previous one.

### Values

SOIL values have an explicit type, which is represented by `Value`.
JavaScript values are converted automatically when writing:

| JavaScript | SOIL |
| --- | --- |
| `null`, `undefined` | null |
| `boolean` | integer (`0` or `1`) |
| `number` (safe integer), `bigint` | integer |
| `number` (others) | double |
| `string` | string |
| `ArrayBuffer`, typed arrays | data |
| `Date` | double (seconds since 1970) |
| `Array` | list |
| `Map`, plain objects | map |

JavaScript doesn't distinguish `2` and `2.0`, so use `Value.double(2)` to ensure that a value is always written as a double.
Use `Value.path(["a", "b"])` to write a path.

Received values provide their `type`, the `content`, and a conversion with `value.toJS()`.
`value.number` is the number of integers and doubles, or `null` for other types.
The typed accessors (`integerValue`, `doubleValue`, `stringValue`, `dataValue`, `pathValue`, `listValue`, `mapValue`) provide the content if the value has the type, otherwise `null`.
`booleanValue` converts integers, and `dateValue` converts numbers (seconds since 1970).
Integers that can't be represented exactly as a `number` are provided as `bigint`.
This requires a JavaScript engine where `JSON.parse` provides the source text. Others round these integers.

## Observing

```js
// The current value of a single path, and all changes
const stop = storage.watch(["room", "temperature"], (sample) => { });

// The recent samples of a single path, e.g. for charts
storage.watchSamples(["room", "temperature"], (samples) => { }, { duration: 600, limit: 1000 });

// All changes at a path and below, without the current values
storage.observe(["room"], (tree, path) => {
    for (const node of tree.nodes(path)) { }
}, { depth: 2 });

stop();
```

`watch` and `watchSamples` load the data again after the connection was interrupted.
Changes are also received for data written by the same client, if the server distributes them.

- The server doesn't notify about deletions.
- `watchSamples` doesn't provide samples with timestamps in the future.

### Subscription rules

`observe()` manages the subscription for you. The rules can also be set directly, and all subscribed data is then passed to a receiver:

```js
storage.setReceiver({ accept: (tree, path) => { } });
await storage.include(["room"]);             // The path and all paths below
await storage.exclude(["room", "camera"], 0); // Only the path itself
await storage.deleteRules(["room"]);         // The rules at the path and below
storage.isSubscribed(["room", "light"]);
```

A rule with a `depth` applies to the path and up to `depth` levels below it (`null` for all).
For a path, the deepest node with an applicable rule decides, and at a node, the rule with the smaller depth wins.
The rules are tracked locally with `PathRules`, and restored after reconnecting.
`observe()` includes the observed path, and deletes the rules at the path when the last observer is removed.

### Trees

`SampleTree` provides `newestSample`, `currentSample` (the newest sample that is not in the future), `node(path)`, `nodes()`,
`numberOfNodesWithSamples`, `totalNumberOfSamples`, `equals(other, { timeTolerance })`, and conversion to objects with `toJS()` (the reverse of `SampleTree.from()`).

### Paths

Paths are arrays of strings, e.g. `["room", "temperature"]`. `hasPrefix()`, `removePrefix()`, `commonPrefix()` and `comparePaths()` work with them.
`formatPath()` and `parsePath()` convert them to text like `/room/temperature`, which is convenient but loses components that contain `/` or are empty.
`formatEscapedPath()` and `parseEscapedPath()` escape these (`\/`, `\\`, and `\e` for an empty component), so that all paths are converted back unchanged, e.g. to edit paths as text.

`isSecure(url)` checks whether a websocket address is encrypted or local (as required to send tokens), and `now()` and `toSeconds(time)` convert timestamps to seconds.

## Connection

```js
const storage = connect("wss://example.com/soil", { requestTimeout: 10 });
const stop = storage.onStatus((status, error) => { }); // "connecting", "connected" or "closed"
storage.close();
```

`error` (also available as `storage.error`) is the reason why the last connection attempt failed: a `SoilAuthenticationError`,
or a `SoilConnectionError` that describes how the websocket was closed. The status `connecting` is reported again with an error for each failed attempt.

| Property | Description |
| --- | --- |
| `code`, `closeReason` | The close code of the websocket (e.g. `1006` if it couldn't connect) and the reason sent by the server, if any |
| `attempts` | The number of consecutive failed attempts, including this one |
| `wasOpen` | Indicates that the connection was established before it was lost |

Browsers don't reveal why a websocket couldn't be opened (e.g. an unreachable server, or an untrusted certificate), so the code is `1006` in all these cases.

The connection is established again automatically when it's lost, and all subscriptions are restored.
The delay between attempts increases up to `maxReconnectDelay`. `storage.retry()` connects immediately instead, e.g. when the user asks for it.
While not connected, operations wait until they are sent, or fail when the `requestTimeout` is up (`SoilTimeoutError`).
If the connection is lost while waiting for a response, then reading is repeated. Writes and deletions that were already sent are not repeated.

| Option | Default | Description |
| --- | --- | --- |
| `requestTimeout` | `30` | Seconds to wait for operations to be sent, and for the responses to requests |
| `authentication` | | Authenticate each connection, see [Authentication](#authentication) |
| `authenticationTimeout` | `10` | Seconds to wait for the authentication handshake |
| `unsubscribeDelay` | `1` | Seconds to keep subscriptions without observers |
| `reconnect` | `true` | Reconnect automatically |
| `minReconnectDelay`, `maxReconnectDelay` | `0.5`, `10` | Seconds between attempts to connect |
| `protocols` | | Websocket subprotocols |
| `encoding` | `JsonEncoding` | The message encoding |
| `WebSocket` | global | The websocket implementation |

## Secure websockets

Use a `wss://` URL to encrypt the connection. The server certificate is verified like for any other websocket:
Browsers only connect to servers with a certificate they trust. For local development, create a locally trusted certificate, e.g. with [mkcert](https://github.com/FiloSottile/mkcert).

Node.js uses its bundled certificate authorities. To trust another authority, e.g. for a self-signed certificate:

```sh
NODE_EXTRA_CA_CERTS=ca.pem node app.js   # Or `--use-system-ca` to use the certificates of the system
```

```js
import tls from "node:tls";
// Node.js 22.19 or later, before connecting
tls.setDefaultCACertificates([...tls.getCACertificates("default"), readFileSync("ca.pem", "utf8")]);
```

Other options of the connection (e.g. client certificates) require a different implementation, provided with the `WebSocket` option.

## Authentication

Browsers can't set HTTP headers for websockets, so connections are authenticated with a handshake of SOIL messages at the start of the connection, as specified by `SoilAuthentication` of [soil-security-swift](https://github.com/christophhagen/soil-security-swift) (`docs/Authentication.md`).
The handshake is performed each time the connection is established: The method exchanges its messages, and then both sides confirm the result (`type = "accepted"`) before any other messages are sent.

```js
import { connect, SharedKeyAuthentication, SignatureAuthentication, TokenAuthentication } from "soil-core";

// The client sends a token, which the server checks
const storage = connect("wss://example.com/soil", { authentication: new TokenAuthentication("secret") });

// Client and server prove that they know a shared key (HMAC-SHA256), without sending it
const key = Uint8Array.from(atob("<base64 key>"), (character) => character.charCodeAt(0));
const other = connect("wss://example.com/soil", {
    authentication: new SharedKeyAuthentication({ identity: "sensor", key, remoteIdentity: "server" }),
});

// The client signs with its private key, and verifies the signature of the server (Web Crypto keys)
const signed = connect("wss://example.com/soil", {
    authentication: new SignatureAuthentication({
        identity: "sensor", key: privateKey, remoteKeys: (identity) => identity === "server" ? serverPublicKey : null,
    }),
});
```

| Client | Server (Swift) |
| --- | --- |
| `TokenAuthentication(token, { allowInsecure })` | `TokenVerification(token:identity:)`, `TokenVerification(validate:)` |
| `SharedKeyAuthentication({ identity, key, remoteIdentity })`, `SharedKeyAuthentication({ identity, keys })` | `SharedKeyAuthentication(identity:keys:)`, `SharedKeyAuthentication(identity:key:remoteIdentity:)` |
| `SignatureAuthentication({ identity, key, remoteKeys })` | `SignatureAuthentication(identity:key:remoteKeys:)`, `SignatureAuthentication(remoteKeys:)` |

`SignatureAuthentication` uses `CryptoKey`s: Ed25519, ECDSA P-256 (SHA-256) or HMAC-SHA256, matching `Curve25519.Signing`, `P256.Signing` and `HMACKey` in Swift.
P-256 is deprecated in soil-security-swift, and only supported for existing deployments: Use Ed25519 for new ones.
It can prove the identity of the client (`identity` and `key`), verify the server (`remoteKeys`), or both, as long as the server is configured to match.
Methods that authenticate the server report its identity as `remoteIdentity` of the `WebSocketConnection`.

If the authentication fails, the connection is closed and all operations fail with a `SoilAuthenticationError`.
Its `reason` is one of the cases of `AuthenticationError` in soil-security-swift:

| `reason` | Description | Connects again |
| --- | --- | --- |
| `rejected` | The server rejected the credentials (or the client is rate limited) | No |
| `invalidCredentials` | The server failed to authenticate (wrong key, unknown identity, or invalid signature). The client sends `type = "rejected"` | No |
| `rateLimited` | Too many attempts (only reported by custom methods) | Yes |
| `insecureConnection` | A token would be sent unencrypted | No |
| `timedOut` | The handshake didn't complete within `authenticationTimeout` | Yes |
| `connectionClosed` | The connection was closed during the handshake | Yes |
| `invalidMessage` | The server sent an unexpected message, e.g. if it doesn't use the same method | Yes |
| `authenticationRequired` | The client has no `authentication`, but the server requires it | No |

Errors that cause the client to connect again are reported through `onStatus()` with the status `connecting`.

A client without `authentication` recognizes a server that starts the handshake (e.g. with the `hello` of the shared key and signature methods)
if it's the first message after connecting, and closes with the reason `authenticationRequired`, instead of connecting again.
A server that waits for a token only closes the connection, which the client can't distinguish from other connection failures.

- The token is sent as is, so `TokenAuthentication` only sends it over `wss://`, or to the local machine (`localhost`, `127.0.0.1`, `[::1]`). Use `{ allowInsecure: true }` to send it anyway.
- The handshake only authenticates the start of the connection. Use `wss://` to also protect the connection afterwards.
  The frame encryption of `SoilEncryption` (with its channel binding and authenticated close) is not implemented, so the Swift server must accept TLS (or local) connections without it.
  TLS detects truncated connections itself (with `close_notify`).
- `SharedKeyAuthentication` and `SignatureAuthentication` require the Web Crypto API, which browsers only provide in secure contexts (`https://` pages, or `localhost`). Ed25519 keys require a recent browser.
- Shared keys are binary (`Uint8Array` or `ArrayBuffer`) with at least 32 random bytes. They're imported as non-extractable `CryptoKey`s.

Other methods can be provided as an object with an `async authenticate(handshake)` function, which returns the identity of the server (or nothing).
It exchanges messages with `await handshake.send({ type: "...", ... })` and `await handshake.receive("expectedType")`, and computes proofs over `handshake.proofData(label, ...values)` (the canonical encoding of soil-security-swift, also available as `canonicalEncoding(value)`).
Throw a `SoilAuthenticationError` with the reason `invalidCredentials` to reject the server. The connection then confirms the result with the server.

## Components

The library contains the components of soil-core-swift, which implement the interfaces `Receiver` (`accept(tree, path)`),
`Provider` (`tree(path, options)`), `Storage` (both, and `delete(path, options)`), and `Observable` (`setReceiver()`, `include()`, `exclude()`, `deleteRules()`, `isSubscribed()`, `reduce()`).
Operations return promises, which correspond to the requests of the Swift implementation.

| Component | Description |
| --- | --- |
| `RemoteObservableStorage` | Access a remote observable storage (`connect()` creates one for a websocket) |
| `RemoteStorage`, `RemoteObservable` | Access a remote storage, or a remote observable |
| `RemoteTransmitter`, `RemoteConnection` | Receive data that a remote sends without being asked, and send data to it |
| `InMemoryStorage` | Keep data in memory. Changes are applied immediately, and `treeSync()`, `samplesSync()` etc. provide synchronous access. `{ historyLimit }` keeps only the newest samples of each path |
| `ObservingStorage` | Make a storage observable |
| `SharedObservingStorage` | Share a storage between observers with their own subscriptions (`makeClient()`) |
| `HostedStorage`, `HostedObservable`, `HostedObservableStorage` | Make a component accessible over a connection |
| `DataMessageSplitter` | Send responses as messages with single values |

The remote components work with any connection implementing `send(message)`, `setReceiver(receiver)` and `close()`, see `WebSocketConnection`.
`LocalConnection.pair()` connects two components in the same process, e.g. for testing:

```js
const [client, server] = LocalConnection.pair({ encoding: new BinaryEncoding() }); // The encoding is optional
const shared = new SharedObservingStorage(new InMemoryStorage());
new HostedObservableStorage(shared.makeClient(), server);
const storage = new RemoteObservableStorage(client);
client.open();
```

To host components for remote clients in Node.js, create a `HostedObservableStorage` for each connection of a websocket server (not part of this library),
with an adapter that implements the connection interface. Call `close()` on the client of a `SharedObservingStorage` when the connection is closed.

## Encodings

| Messages | Values | Format |
| --- | --- | --- |
| `JsonEncoding` | `JsonValueEncoding` | JSON with descriptive keys (default for websockets) |
| `CompactJsonEncoding` | `CompactJsonValueEncoding` | JSON with single-letter keys and type codes |
| `BinaryEncoding` | `BinaryValueEncoding` | Compact binary format |

Value encodings provide `encode(value)` and `decode(data)` for values with their type, and `encodeContent(value)` and `decodeContent(data, type)` for the content alone (e.g. when the type is stored in a separate database column).

The JSON encodings accept a few variants of received messages, which other implementations may produce:
`count`, `depth` and `id` are clamped to the range of 64 bit integers, and base64 data may contain whitespace, omit the padding, or use the URL-safe alphabet.

## Streams

Byte streams (TCP sockets, serial ports with the Web Serial API) need framing to separate the messages.
`StreamConnection` combines a `SyncByteLengthFraming` (sync bytes and a 2-byte length) and an encoding (default: `BinaryEncoding`):

```js
import net from "node:net";

const socket = net.connect(4000, "localhost");
const connection = new StreamConnection({ write: (bytes) => socket.write(bytes), close: () => socket.end() });
socket.on("connect", () => connection.didOpen());
socket.on("data", (bytes) => connection.receive(bytes));
socket.on("close", () => connection.didClose());
const storage = new RemoteObservableStorage(connection);
```

## Logging

Components of the library report problems (e.g. invalid messages, errors in callbacks) to a logger,
which is the `ConsoleLogger` by default. Pass a `logger` option to a component, or replace the default logger:

```js
setDefaultLogger(new ConsoleLogger({ level: LogLevel.info }));
const storage = new RemoteObservableStorage(connection, { logger: new NoLogger() });
```

The levels are `trace`, `debug`, `info`, `warning` (the default) and `error`.
Messages consist of parts joined with spaces, and parts that are functions are only evaluated if the message passes the level:

```js
const log = logger.child("sensor");      // Writes below the path of the parent
log.debug("Received", () => tree.describe());
log.error("Failed to read", error);
```

Loggers can also write the messages into SOIL, as string values at the path of the logger and the level (e.g. `["app", "sensor", "error"]`):

| Logger | Description |
|---|---|
| `ConsoleLogger` | Writes to the console, children use the level of their parent unless set |
| `SimpleLogger(path, receiver, { level })` | Sends messages to a receiver, children start with the level of the parent |
| `HierarchicalLogger(storage, path)` | Writes to a storage, and also stores the level at `path + ["level"]`, so it can be changed remotely. Loggers without a stored level use the level of their parent |
| `NoLogger` | Ignores all messages |

Custom loggers extend `Logger`, and implement `logLevel()`, `setLevel(level)`, `write(level, parts)` and `makeChild(component)`.

## Debugging

`PrintReceiver` prints each received sample as `path: value (time)`, e.g. to watch an observable,
and `PrintingMessageConnection` wraps a connection to print all sent and received messages:

```js
const connection = new PrintingMessageConnection(new WebSocketConnection(url));
const storage = new RemoteObservableStorage(connection);
storage.setReceiver(new PrintReceiver({ prefix: "[update] " }));
```

Both accept a `print` function to replace `console.log`. `PrintReceiver` also accepts a `pathFormatter` (default: `separatedPathFormatter(".")`) and a `dateFormatter`.
Trees, messages and rules provide `toString()` and `describe()` for display.

## Swift server

Host an observable storage for each connection, using `JsonMessageEncoding` (binary and text messages both work):

```swift
let server = try await WebSocketServer(port: 8080, path: "/soil")
for await connection in server.connections {
    let messages = await connection.apply(encoding: JsonMessageEncoding())
    let hosted = await HostedObservableStorage(host: storage, through: messages)
    // Keep `hosted` alive for as long as the connection is used
}
```

To authenticate clients, use `authenticate(using:encoding:)` of `SoilAuthentication` instead of `apply(encoding:)`:

```swift
let messages = try await connection.authenticate(using: TokenVerification(token: "secret", identity: "client"), encoding: JsonMessageEncoding())
print(messages.remoteIdentity)  // The identity of the client
```

For secure websockets, pass a `tlsConfiguration` to `WebSocketServer`, see [soil-websocket-swift](https://github.com/christophhagen/soil-websocket-swift#secure-websockets).

An `ObservingStorage` only has a single receiver, so it can't be shared by multiple connections (only the last one would be notified).
To let multiple clients observe the same storage, host a client of a `SharedObservingStorage` for each connection:

```swift
let shared = SharedObservingStorage(wrapping: storage)
// For each connection
let hosted = await HostedObservableStorage(host: await shared.makeClient(), through: messages)
```

## Example

[examples/dashboard](examples/dashboard) is a dashboard with a few widgets, implemented as custom elements.

```sh
npm run build:server   # Requires Swift 6.2 or later
npm run server         # Start a server with simulated data on port 8080
npm run example        # Open http://localhost:8000
```

## Differences to the Swift implementation

The message types, the encodings and the behavior of the components match soil-core-swift, with these differences:

- Trees hold one sample per timestamp, and the samples of results are always sorted with the oldest sample first
  (the selection with a `limit` follows the Swift implementation). Results of remote requests are limited to the requested number of samples per node.
- Names are normalized (NFC), since JavaScript compares strings by their code units.
- Received timestamps are not rounded to microseconds, and the nesting depth of JSON messages is not limited (binary messages are limited to 512 levels).
- Received `id`s that don't fit into 64 bits are clamped (as required by the specification), and received base64 data is accepted in more variants.
- Large counts, depths and ids lose precision, since they are converted to numbers.
- `PathRules` are mutable objects (use `copy()`), and `isSubscribed()` and `reduce()` are synchronous.
- Clients of a `SharedObservingStorage` can be closed explicitly, in addition to being removed when they are garbage collected.
- The remote components reconnect automatically, and restore their subscriptions.
- Log messages consist of parts (functions are evaluated lazily) instead of format strings, and receive increasing timestamps so that messages of the same millisecond are kept.
  Components report problems to the `ConsoleLogger` unless a logger is set.
- `PrintingMessageConnection` prints received messages as `In:` (Swift prints `Out:` for both directions), and also prints when the connection opens and closes.

The library doesn't include a websocket server or file storage.
Encodings can be provided as an object with `encode(message)` and `decode(data)`.

## Types

The modules are plain JavaScript with JSDoc comments. Type declarations for TypeScript and editors are in [types](types), and are used automatically when importing the package.
After changing the sources, update them with `npm run build:types` (a test checks that they are up to date).

## Testing

```sh
npm install            # TypeScript, to check the type declarations
npm run build:server   # Optional: the Swift server for the integration tests
npm test
```

Requires Node.js 22 or later, and Swift 6.2 for the server. The tests against the Swift implementation are skipped if the server is not built.
The tests of secure websockets create a temporary certificate authority and server certificate with `openssl` (see [test/certificates.js](test/certificates.js)), and are skipped if it is not available.

## Contributing

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately, as described in [SECURITY.md](SECURITY.md).
Changes are listed in the [CHANGELOG](CHANGELOG.md).

## License

soil-core is available under the [MIT License](LICENSE.txt).
