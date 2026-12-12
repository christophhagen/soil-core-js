/** The base class of all errors thrown by this library (besides `TypeError` and `RangeError` for invalid arguments) */
export declare class SoilError extends Error {
    constructor(message: any, options: any);
}
/** A message could not be encoded or decoded */
export declare class SoilEncodingError extends SoilError {
}
/**
 * The connection was closed before an operation completed, or a connection attempt failed.
 *
 * Errors of failed connection attempts (reported by `onStatus()`) also describe how the websocket was closed.
 */
export declare class SoilConnectionError extends SoilError {
    /** @type {number|null} The close code of the websocket, e.g. `1006` if it closed abnormally, if known */
    code: number | null;
    /** @type {string} The reason given by the server for closing, if any */
    closeReason: string;
    /** @type {number} The number of consecutive failed connection attempts, including this one (`0` if not known) */
    attempts: number;
    /** @type {boolean} Indicate that the connection was established before it closed */
    wasOpen: boolean;
    /**
     * @param {string} message
     * @param {Object} [options] The options of `Error` (e.g. `cause`), and:
     * @param {number|null} [options.code]
     * @param {string} [options.closeReason]
     * @param {number} [options.attempts]
     * @param {boolean} [options.wasOpen]
     */
    constructor(message: string, { code, closeReason, attempts, wasOpen, ...options }?: {
        code?: number | null;
        closeReason?: string;
        attempts?: number;
        wasOpen?: boolean;
    });
}
/** No (complete) response was received in time */
export declare class SoilTimeoutError extends SoilError {
}
/**
 * The authentication handshake failed.
 *
 * The `reason` matches the cases of `AuthenticationError` in soil-security-swift:
 * `rejected`, `invalidCredentials`, `rateLimited`, `timedOut`, `connectionClosed` or `invalidMessage`,
 * `insecureConnection` if a token would be sent unencrypted, and `authenticationRequired`
 * if a server that requires authentication was contacted by a client that is configured without authentication.
 */
export declare class SoilAuthenticationError extends SoilError {
    /** @type {string} */
    reason: string;
    /**
     * @param {string} reason
     * @param {string} [message] A description, if not one of the known reasons
     */
    constructor(reason: string, message?: string, options: any);
    /** Indicate that the failure may be temporary, so that connecting again may succeed */
    get isTemporary(): boolean;
}
