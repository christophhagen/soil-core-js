/**
 * Timestamps are represented as seconds since 1970 (as in SOIL messages),
 * which preserves a higher precision than the milliseconds of `Date`.
 * All functions also accept `Date` objects.
 * @typedef {number|Date} Timestamp
 */
export type Timestamp = number | Date;
/**
 * Convert a timestamp to seconds since 1970.
 * @param {Timestamp|null|undefined} time
 * @returns {number|null}
 */
export declare function toSeconds(time: Timestamp | null | undefined): number | null;
/** The current time in seconds since 1970 */
export declare function now(): number;
/**
 * The end of the current millisecond.
 *
 * Used to request current values, because `now()` is truncated to milliseconds
 * and would exclude samples that were just stored with a higher precision.
 */
export declare function endOfNow(): number;
