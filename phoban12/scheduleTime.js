'use strict';

// All raid times are interpreted in Vietnam time (UTC+7), irrespective
// of the Render instance timezone. This module has no Discord dependencies.
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const CLOSE_EARLY_MS = 30 * 60 * 1000;
const REMIND_EARLY_MS = 15 * 60 * 1000;

function toVnParts(timestamp) {
  const date = new Date(timestamp + VN_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate()
  };
}

function vnTimestamp(year, month, day, hour, minute) {
  const time = Date.UTC(year, month - 1, day, hour, minute) - VN_OFFSET_MS;
  const p = toVnParts(time);
  const d = new Date(time + VN_OFFSET_MS);
  if (p.year !== year || p.month !== month || p.day !== day ||
      d.getUTCHours() !== hour || d.getUTCMinutes() !== minute) return null;
  return time;
}

function parseRaidTime(text, createdAt) {
  const raw = String(text || '').trim();
  // Examples: "20:00 ngày 01/12/2026", "20h30 01/12", "8h ngày 01/12".
  const clock = /^(\d{1,2})(?:(?::|h)(\d{1,2}))?\s*(?:h|giờ)?(?:\s|$)/i.exec(raw);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = clock[2] === undefined ? 0 : Number(clock[2]);
  if (hour > 23 || minute > 59) return null;

  const origin = new Date(createdAt || Date.now()).getTime();
  if (!Number.isFinite(origin)) return null;
  const parts = toVnParts(origin);
  const dateMatch = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/.exec(raw);
  if (dateMatch) {
    const day = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    let year = dateMatch[3] ? Number(dateMatch[3]) : parts.year;
    if (!dateMatch[3]) {
      // An old event created in December for January belongs to the next year.
      const possible = vnTimestamp(year, month, day, hour, minute);
      if (possible !== null && possible < origin - 24 * 60 * 60 * 1000) year += 1;
    }
    return vnTimestamp(year, month, day, hour, minute);
  }

  // Historical votes may only have a clock; anchor to the next 24h from creation.
  let start = vnTimestamp(parts.year, parts.month, parts.day, hour, minute);
  if (start === null) return null;
  if (start < origin) start += 24 * 60 * 60 * 1000;
  return start;
}

module.exports = {
  parseRaidTime,
  CLOSE_EARLY_MS,
  REMIND_EARLY_MS
};
