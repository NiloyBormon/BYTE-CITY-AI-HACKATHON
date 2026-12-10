/**
 * Timestamps and dates, checked the way the spec says they are written.
 *
 * Problem Statement §7.2: "Timestamps are always sent as
 * YYYY-MM-DDTHH:MM:SS+06:00: whole seconds, Bangladesh time."
 *
 * §7.6: counterparty.first_seen is a date "YYYY-MM-DD", or null.
 *
 * The two checks are deliberately strict. `Date.parse` accepts a long list of
 * formats JavaScript was never asked to support, and it silently rolls an
 * impossible date over: "2026-11-31" becomes 1 December 2026. The spec calls
 * an impossible value an INVALID_FIELD, so the calendar date has to be
 * checked against the month it is in, leap years included.
 */

/**
 * The one timestamp shape the spec allows.
 *
 * YYYY-MM-DDTHH:MM:SS+06:00, with a four digit year, a two digit month,
 * day, hour, minute and second, and exactly the +06:00 offset.
 */
const TIMESTAMP_SHAPE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True when the year is a leap year in the Gregorian calendar. */
function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** The number of days in a month, or 0 when the month does not exist. */
function daysInMonth(year, month) {
  const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12) return 0;
  if (month === 2 && isLeapYear(year)) return 29;
  return lengths[month - 1];
}

/**
 * True when the calendar date exists.
 *
 * 31 February and 30 April do not exist, whatever the day of the week.
 */
function isRealDate(year, month, day) {
  if (month < 1 || month > 12) return false;
  if (day < 1) return false;
  return day <= daysInMonth(year, month);
}

/**
 * True when the value is a timestamp the spec allows.
 *
 * The shape must match exactly, the calendar date must exist, and the clock
 * must be a real clock: hours 00-23, minutes 00-59, seconds 00-59.
 */
export function isValidTimestamp(value) {
  if (typeof value !== 'string') return false;

  const match = TIMESTAMP_SHAPE.exec(value);
  if (match === null) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (!isRealDate(year, month, day)) return false;
  if (hour > 23) return false;
  if (minute > 59) return false;
  if (second > 59) return false;

  return true;
}

/**
 * True when the value is a date the spec allows: YYYY-MM-DD on a day that
 * exists.
 */
export function isValidDate(value) {
  if (typeof value !== 'string') return false;

  const match = DATE_SHAPE.exec(value);
  if (match === null) return false;

  return isRealDate(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  );
}

export { isRealDate, isLeapYear, daysInMonth };
