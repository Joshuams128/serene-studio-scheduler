// Cleaning up what the form sends, and which month the studio is in.

import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizeSlots, toHHMM, toDayCode } from "../lib/availability";
import { currentMonthStart, nextMonthStart } from "../lib/period";

test("times in any common shape become HH:MM", () => {
  assert.equal(toHHMM("9:00"), "09:00");
  assert.equal(toHHMM("09:00:00"), "09:00");
  assert.equal(toHHMM("24:00"), "24:00");
  assert.equal(toHHMM("25:00"), null);
  assert.equal(toHHMM("9am"), null);
  assert.equal(toHHMM(""), null);
});

test("day names in any common shape become the short code", () => {
  assert.equal(toDayCode("Monday"), "Mon");
  assert.equal(toDayCode("tue"), "Tue");
  assert.equal(toDayCode("Someday"), null);
});

test("touching and overlapping windows on the same day are joined", () => {
  const { slots, dropped } = normalizeSlots([
    { day: "Tue", start: "18:00", end: "20:00" },
    { day: "Tue", start: "17:00", end: "18:00" },
    { day: "Tue", start: "19:00", end: "21:00" },
    { day: "Mon", start: "9:00", end: "12:00" },
  ]);
  assert.equal(dropped, 0);
  assert.deepEqual(slots, [
    { day: "Mon", start: "09:00", end: "12:00" },
    { day: "Tue", start: "17:00", end: "21:00" },
  ]);
});

test("every-week and one-week windows are kept apart", () => {
  const { slots } = normalizeSlots([
    { day: "Tue", start: "09:00", end: "12:00" },
    { day: "Tue", start: "12:00", end: "14:00", week: 2 },
  ]);
  assert.deepEqual(slots, [
    { day: "Tue", start: "09:00", end: "12:00" },
    { day: "Tue", start: "12:00", end: "14:00", week: 2 },
  ]);
});

test("windows that end before they start, or bad days or weeks, are dropped and counted", () => {
  const { slots, dropped } = normalizeSlots([
    { day: "Wed", start: "18:00", end: "09:00" },
    { day: "Funday", start: "09:00", end: "10:00" },
    { day: "Thu", start: "09:00", end: "10:00", week: 9 },
    { day: "Fri", start: "09:00", end: "10:00" },
    null,
  ]);
  assert.equal(dropped, 4);
  assert.deepEqual(slots, [{ day: "Fri", start: "09:00", end: "10:00" }]);
});

test("anything that isn't a list gives nothing", () => {
  assert.deepEqual(normalizeSlots(undefined), { slots: [], dropped: 0 });
  assert.deepEqual(normalizeSlots("Mon 9-5"), { slots: [], dropped: 0 });
});

test("the month follows Toronto, not the server's clock", () => {
  // 10 PM on Dec 31 in Toronto is already Jan 1 in UTC, where the server runs.
  const newYearsEve = new Date("2027-01-01T03:00:00Z");
  assert.equal(currentMonthStart(newYearsEve), "2026-12-01");
  assert.equal(nextMonthStart(newYearsEve), "2027-01-01");

  const midMonth = new Date("2027-03-15T16:00:00Z");
  assert.equal(nextMonthStart(midMonth), "2027-04-01");
});
