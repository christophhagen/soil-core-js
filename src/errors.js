/** The base class of all errors thrown by this library (besides `TypeError` and `RangeError` for invalid arguments) */
export class SoilError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = new.target.name;
    }
}

/** A message could not be encoded or decoded */
export class SoilEncodingError extends SoilError {}

/** The connection was closed before an operation completed */
export class SoilConnectionError extends SoilError {}

/** No (complete) response was received in time */
export class SoilTimeoutError extends SoilError {}

const AUTHENTICATION_FAILURES = {
    rejected: "The server rejected the credentials",
    serverNotAuthenticated: "The server could not prove that it knows the shared key",
    timedOut: "The authentication did not complete in time",
    connectionClosed: "The connection was closed during the authentication",
    invalidMessage: "The server sent a message that does not fit the authentication handshake",
    insecureConnection: "The token is only sent over secure connections (wss://) or to the local machine",
};

/**
 * The authentication handshake failed.
 *
 * The `reason` matches the cases of `AuthenticationError` in soil-security-swift:
 * `rejected`, `serverNotAuthenticated`, `timedOut`, `connectionClosed` or `invalidMessage`,
 * and `insecureConnection` if a token would be sent unencrypted.
 */
export class SoilAuthenticationError extends SoilError {

    /** @type {string} */
    reason;

    /**
     * @param {string} reason
     * @param {string} [message] A description, if not one of the known reasons
     */
    constructor(reason, message = AUTHENTICATION_FAILURES[reason] ?? `The authentication failed (${reason})`, options) {
        super(message, options);
        this.reason = reason;
    }

    /** Indicate that the failure may be temporary, so that connecting again may succeed */
    get isTemporary() {
        return this.reason === "timedOut" || this.reason === "connectionClosed" || this.reason === "invalidMessage";
    }
}
