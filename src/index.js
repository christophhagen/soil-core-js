// Primitives
export { SoilError, SoilEncodingError, SoilConnectionError, SoilTimeoutError, SoilAuthenticationError } from "./errors.js";
export { Value } from "./value.js";
export { Sample, SampleTree } from "./sample-tree.js";
export { MessageType, Message } from "./message.js";
export { formatPath, parsePath, formatEscapedPath, parseEscapedPath, hasPrefix, removePrefix, commonPrefix, comparePaths } from "./path.js";
export { toSeconds, now } from "./time.js";
export { PathRules } from "./path-rules.js";
export { withStorageFunctions } from "./components.js";

// Logging and debugging
export {
    LogLevel, DEFAULT_LOG_LEVEL, isLogLevel, compareLogLevels, formatLogMessage,
    Logger, NoLogger, ConsoleLogger, SimpleLogger, HierarchicalLogger, getDefaultLogger, setDefaultLogger,
} from "./log.js";
export { separatedPathFormatter, shortDateFormatter, PrintReceiver, PrintingMessageConnection } from "./debug.js";

// Encodings
export { JsonEncoding, CompactJsonEncoding, JsonValueEncoding, CompactJsonValueEncoding } from "./json-encoding.js";
export { BinaryEncoding, BinaryValueEncoding } from "./binary-encoding.js";

// Connections
export { WebSocketConnection, isSecure } from "./websocket-connection.js";
export { LocalConnection } from "./local-connection.js";
export { ByteRingBuffer, SyncByteLengthFraming, StreamConnection } from "./framing.js";
export {
    AuthenticationHandshake, TokenAuthentication, SharedKeyAuthentication, SignatureAuthentication, canonicalEncoding,
} from "./authentication.js";

// Components
export {
    RemoteComponent, RemoteStorage, RemoteObservable, RemoteObservableStorage, RemoteTransmitter, RemoteConnection, connect,
} from "./remote.js";
export { InMemoryStorage, ObservingStorage, SharedObservingStorage, SharedObservingStorageClient } from "./storage.js";
export { HostedStorage, HostedObservable, HostedObservableStorage, DataMessageSplitter } from "./hosting.js";
