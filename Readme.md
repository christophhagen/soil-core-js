# SOIL for JavaScript

A small client to read, write and observe the data of a [SOIL](https://github.com/DLR-RB/soil-core-swift) database from browsers and Node.js.
It connects over websockets (`ws://` and `wss://`) using the SOIL JSON encoding, and is compatible with [soil-websocket-swift](https://github.com/christophhagen/soil-websocket-swift).
Connections can be authenticated with the handshake of [soil-security-swift](https://github.com/DLR-RB/soil-security-swift).

The library consists of plain JavaScript modules, without dependencies or a build step.

```js
import { connect } from "./src/index.js";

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

The server may split its response into several messages.
If not all of them arrive within the `requestTimeout`, then the data received so far is returned.
Data that was not requested (other paths, or samples outside of the interval) is dropped.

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
await storage.writeTree(["room"], { light: true, sensor: { temperature: 21.5 } });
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

## Connection

```js
const storage = connect("wss://example.com/soil", { requestTimeout: 10 });
const stop = storage.onStatus((status, error) => { }); // "connecting", "connected" or "closed"
storage.close();
```

`error` (also available as `storage.error`) is the reason why the last connection attempt failed, e.g. a `SoilAuthenticationError`.

The connection is established again automatically when it's lost, and all subscriptions are restored.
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

Browsers can't set HTTP headers for websockets, so connections are authenticated with a handshake of SOIL messages at the start of the connection, as implemented by `SoilAuthentication` of [soil-security-swift](https://github.com/DLR-RB/soil-security-swift).
The handshake is performed each time the connection is established, before any other messages are sent.

```js
import { connect, ChallengeResponseAuthentication, TokenAuthentication } from "./src/index.js";

// The client sends a token, which the server checks
const storage = connect("wss://example.com/soil", { authentication: new TokenAuthentication("secret") });

// Client and server prove that they know a shared key (HMAC-SHA256), without sending it
const key = Uint8Array.from(atob("<base64 key>"), (character) => character.charCodeAt(0));
const other = connect("wss://example.com/soil", {
    authentication: new ChallengeResponseAuthentication(key, { identity: "sensor" }),
});
```

| Client | Server (Swift) |
| --- | --- |
| `TokenAuthentication(token, { allowInsecure })` | `TokenVerification(token:identity:)`, `TokenVerification(validate:)` |
| `ChallengeResponseAuthentication(key, { identity })` | `ChallengeResponseVerification(key:)`, `ChallengeResponseVerification(keys:)` |

If the authentication fails, the connection is closed and all operations fail with a `SoilAuthenticationError`.
Its `reason` is one of the cases of `AuthenticationError` in soil-security-swift:

| `reason` | Description | Connects again |
| --- | --- | --- |
| `rejected` | The server rejected the credentials | No |
| `serverNotAuthenticated` | The server couldn't prove that it knows the key (wrong key or unknown identity) | No |
| `insecureConnection` | A token would be sent unencrypted | No |
| `timedOut` | The handshake didn't complete within `authenticationTimeout` | Yes |
| `connectionClosed` | The connection was closed during the handshake | Yes |
| `invalidMessage` | The server sent an unexpected message, e.g. if it doesn't use the same method | Yes |

Errors that cause the client to connect again are reported through `onStatus()` with the status `connecting`.

- The token is sent as is, so `TokenAuthentication` only sends it over `wss://`, or to the local machine (`localhost`, `127.0.0.1`, `[::1]`). Use `{ allowInsecure: true }` to send it anyway.
- The handshake only authenticates the start of the connection. Use `wss://` to also protect the connection afterwards.
- `ChallengeResponseAuthentication` requires the Web Crypto API, which browsers only provide in secure contexts (`https://` pages, or `localhost`).
- The key is a binary key (`Uint8Array` or `ArrayBuffer`) with at least 32 random bytes. It's imported as a non-extractable `CryptoKey`.

Other methods can be provided as an object with an `async authenticate(handshake)` function.
It exchanges messages with `await handshake.send({ type: "...", ... })` and `await handshake.receive("expectedType")`, and the connection then waits for `type = "accepted"` from the server.

## Server

Host an observable storage for each connection, using `JsonMessageEncoding` (binary and text messages both work):

```swift
let server = try await WebSocketServer(port: 8080, path: "/soil")
for await connection in server.connections {
    let messages = await connection.apply(encoding: JsonMessageEncoding())
    let hosted = await HostedObservableStorage(host: storage, through: messages)
    // Keep `hosted` alive for as long as the connection is used
}
```

To authenticate clients, use `acceptAuthentication` instead of `apply(encoding:)`:

```swift
let messages = try await connection.acceptAuthentication(using: TokenVerification(token: "secret"), encoding: JsonMessageEncoding())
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
npm run build:server   # Requires soil-websocket-swift and soil-security-swift next to this repository
npm run server         # Start a server with simulated data on port 8080
npm run example        # Open http://localhost:8000
```

## Differences to the Swift implementation

The message types, the JSON format and the behavior of requests match soil-core-swift. The library doesn't include:

- Hosting of components and local storage
- Exclusions from subscriptions
- Other encodings (compact JSON), framing and transports

Encodings can be provided as an object with `encode(message)` and `decode(data)`.
`RemoteObservableStorage` works with any connection implementing `send(message)`, `setReceiver(receiver)` and `close()`.

## Testing

```sh
npm run build:server
npm test
```

Requires Node.js 22 or later. The tests against the Swift implementation are skipped if the server is not built.
The tests of secure websockets use the test certificates in [test/certificates](test/certificates), copied from soil-websocket-swift (for testing only, the private key is public).
