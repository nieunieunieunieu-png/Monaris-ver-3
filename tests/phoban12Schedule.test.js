'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRaidTime, CLOSE_EARLY_MS, REMIND_EARLY_MS } = require('../phoban12/scheduleTime');

test('20:00 Vietnam time 01/12/2026 closes at 19:30 and reminds at 19:45', () => {
  const start = parseRaidTime('20:00 ngày 01/12/2026', '2026-12-01T05:00:00.000Z');
  assert.equal(new Date(start).toISOString(), '2026-12-01T13:00:00.000Z');
  assert.equal(new Date(start - CLOSE_EARLY_MS).toISOString(), '2026-12-01T12:30:00.000Z');
  assert.equal(new Date(start - REMIND_EARLY_MS).toISOString(), '2026-12-01T12:45:00.000Z');
});

test('supports legacy 20h30 and without-year date format', () => {
  assert.equal(
    parseRaidTime('20h30 ngày 02/12', '2026-12-01T11:00:00.000Z'),
    Date.parse('2026-12-02T13:30:00.000Z')
  );
});

test('supports next-day time-only historical votes', () => {
  assert.equal(
    parseRaidTime('8h', '2026-12-01T15:00:00.000Z'),
    Date.parse('2026-12-02T01:00:00.000Z')
  );
});

test('rolls an omitted year forward for January events created in December', () => {
  assert.equal(
    parseRaidTime('20:00 ngày 01/01', '2026-12-30T08:00:00.000Z'),
    Date.parse('2027-01-01T13:00:00.000Z')
  );
});

test('rejects invalid dates, times and missing clock', () => {
  assert.equal(parseRaidTime('25:00 ngày 01/12/2026', '2026-12-01T00:00:00Z'), null);
  assert.equal(parseRaidTime('20:00 ngày 31/02/2026', '2026-01-01T00:00:00Z'), null);
  assert.equal(parseRaidTime('ngày 01/12/2026', '2026-12-01T00:00:00Z'), null);
});
