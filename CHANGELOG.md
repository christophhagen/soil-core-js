# CHANGELOG

## 1.0.0

The first release of SOIL for JavaScript, for browsers and Node.js, without dependencies or a build step.

### Data

- `Value`, `Sample` and `SampleTree` with the SOIL value types, and conversion from and to JavaScript values
- Paths, path rules for subscriptions, and timestamps in seconds since 1970

### Storage

- A remote storage to read, write, delete and observe the data of a SOIL server, with automatic reconnection and restored subscriptions
- `watch`, `watchSamples` and `observe` to follow the current values, recent samples and changes of paths
- Local in-memory and observing storages, and hosting of components for other clients

### Connections and encodings

- Websocket connections (`ws://` and `wss://`), compatible with [soil-websocket-swift](https://github.com/christophhagen/soil-websocket-swift)
- Local connections, and stream connections with length framing
- JSON (also in a compact form) and binary encodings of messages and values
- Authentication with tokens, shared keys and Ed25519 signatures, compatible with [soil-security-swift](https://github.com/christophhagen/soil-security-swift)

### Tools

- Logging, and printing of received data and messages for debugging
- TypeScript type declarations generated from the JSDoc comments
- An example dashboard, and integration tests against the Swift implementation

Compatible with [soil-core-swift](https://github.com/DLR-RB/soil-core-swift) 1.0.0 or later.

Requires Node.js 22 or later, or a current browser.
