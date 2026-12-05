/**
 * Timestamps are represented as seconds since 1970 (as in SOIL messages),
 * which preserves a higher precision than the milliseconds of `Date`.
 * All functions also accept `Date` objects.
 * @typedef {number|Date} Timestamp
 */

/**
 * Convert a timestamp to seconds since 1970.
 * @param {Timestamp|null|undefined} time
 * @returns {number|null}
 */
export function toSeconds(time) {
    if (time === null || time === undefined) return null;
    const seconds = time instanceof Date ? time.getTime() / 1000 : time;
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) {
        throw new TypeError("A timestamp must be a valid Date, or a finite number of seconds since 1970");
    }
    return seconds;
}

/** The current time in seconds since 1970 */
export function now() {
    return Date.now() / 1000;
}

/**
 * The end of the current millisecond.
 *
 * Used to request current values, because `now()` is truncated to milliseconds
 * and would exclude samples that were just stored with a higher precision.
 */
export function endOfNow() {
    return (Date.now() + 1) / 1000;
}
