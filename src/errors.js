/** The base class of all errors thrown by this library (besides `TypeError` and `RangeError` for invalid arguments) */
export class SoilError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = new.target.name;
    }
}

/** A message could not be encoded or decoded */
export class SoilEncodingError extends SoilError {}

/**
 * The connection was closed before an operation completed, or a connection attempt failed.
 *
 * Errors of failed connection attempts (reported by `onStatus()`) also describe how the websocket was closed.
 */
export class SoilConnectionError extends SoilError {

    /** @type {number|null} The close code of the websocket, e.g. `1006` if it closed abnormally, if known */
    code;
    /** @type {string} The reason given by the server for closing, if any */
    closeReason;
    /** @type {number} The number of consecutive failed connection attempts, including this one (`0` if not known) */
    attempts;
    /** @type {boolean} Indicate that the connection was established before it closed */
    wasOpen;

    /**
     * @param {string} message
     * @param {Object} [options] The options of `Error` (e.g. `cause`), and:
     * @param {number|null} [options.code]
     * @param {string} [options.closeReason]
     * @param {number} [options.attempts]
     * @param {boolean} [options.wasOpen]
     */
    constructor(message, { code = null, closeReason = "", attempts = 0, wasOpen = false, ...options } = {}) {
        super(message, options);
        this.code = code;
        this.closeReason = closeReason;
        this.attempts = attempts;
        this.wasOpen = wasOpen;
    }
}

/** No (complete) response was received in time */
export class SoilTimeoutError extends SoilError {}

const AUTHENTICATION_FAILURES = {
    rejected: "The server rejected the credentials",
    invalidCredentials: "The server failed to authenticate (wrong key, unknown identity, or invalid signature)",
    rateLimited: "Too many authentication attempts",
    timedOut: "The authentication did not complete in time",
    connectionClosed: "The connection was closed during the authentication",
    invalidMessage: "The server sent a message that does not fit the authentication handshake",
    insecureConnection: "The token is only sent over secure connections (wss://) or to the local machine",
    authenticationRequired: "The server requires authentication",
};

/**
 * The authentication handshake failed.
 *
 * The `reason` matches the cases of `AuthenticationError` in soil-security-swift:
 * `rejected`, `invalidCredentials`, `rateLimited`, `timedOut`, `connectionClosed` or `invalidMessage`,
 * `insecureConnection` if a token would be sent unencrypted, and `authenticationRequired`
 * if a server that requires authentication was contacted by a client that is configured without authentication.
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
        return ["rateLimited", "timedOut", "connectionClosed", "invalidMessage"].includes(this.reason);
    }
}
