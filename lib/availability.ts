// Pure helpers for time ranges ("09:00"–"12:00") on a single day. Used by the
// intake form, so picking a class from the timetable and editing exact hours
// are two views of the same data.

import type { AvailabilitySlot } from "./types";

export type Range = { start: string; end: string };

/** True when the range fully contains [start, end]. */
export function covers(range: Range, start: string, end: string): boolean {
  return range.start <= start && range.end >= end;
}

/** Add [start, end] to a day's ranges, merging anything that overlaps or touches. */
export function addRange(ranges: Range[], start: string, end: string): Range[] {
  let merged: Range = { start, end };
  const rest: Range[] = [];
  for (const r of ranges) {
    if (r.end < merged.start || r.start > merged.end) rest.push(r);
    else
      merged = {
        start: r.start < merged.start ? r.start : merged.start,
        end: r.end > merged.end ? r.end : merged.end,
      };
  }
  return [...rest, merged].sort((a, b) => a.start.localeCompare(b.start));
}

/** Remove [start, end] from a day's ranges, splitting a range that spans it. */
export function subtractRange(ranges: Range[], start: string, end: string): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    if (r.end <= start || r.start >= end) {
      out.push(r);
      continue;
    }
    if (r.start < start) out.push({ start: r.start, end: start });
    if (r.end > end) out.push({ start: end, end: r.end });
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Cleaning what instructors send. Everything that decides "is this person free
   for that class" compares "HH:MM" strings, so a stray "9:00" or "09:00:00"
   would quietly make someone look unavailable. These helpers put every slot
   into one shape before it is saved or checked.
--------------------------------------------------------------------------- */


const DAY_CODES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
type DayCode = (typeof DAY_CODES)[number];

/** "9:00", "09:00", "09:00:00" -> "09:00". Null when it isn't a time of day. */
export function toHHMM(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  // 24:00 is a legitimate "end of day".
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** "Mon", "mon", "Monday" -> "Mon". Null for anything else. */
export function toDayCode(value: unknown): DayCode | null {
  if (typeof value !== "string") return null;
  const key = value.trim().slice(0, 3).toLowerCase();
  return DAY_CODES.find((d) => d.toLowerCase() === key) ?? null;
}

/**
 * Turn whatever the form (or an old row) holds into clean, merged slots:
 * valid days and times only, end after start, overlapping or touching windows
 * on the same day and week joined into one. Week numbers outside 1-6 are
 * dropped rather than guessed. Returns the slots plus how many were thrown
 * away, so the caller can tell the person instead of losing them silently.
 */
export function normalizeSlots(raw: unknown): {
  slots: AvailabilitySlot[];
  dropped: number;
} {
  const list = Array.isArray(raw) ? raw : [];
  const buckets = new Map<string, { day: DayCode; week: number | null; ranges: Range[] }>();
  let dropped = 0;

  for (const item of list) {
    const s = (item ?? {}) as Record<string, unknown>;
    const day = toDayCode(s.day);
    const start = toHHMM(s.start);
    const end = toHHMM(s.end);
    const weekNum = s.week == null || s.week === "" ? null : Number(s.week);
    const week =
      weekNum != null && Number.isInteger(weekNum) && weekNum >= 1 && weekNum <= 6
        ? weekNum
        : null;
    const badWeek = weekNum != null && week == null;
    if (!day || !start || !end || end <= start || badWeek) {
      dropped++;
      continue;
    }
    const key = `${day}|${week ?? "all"}`;
    const bucket = buckets.get(key) ?? { day, week, ranges: [] };
    bucket.ranges = addRange(bucket.ranges, start, end);
    buckets.set(key, bucket);
  }

  const slots: AvailabilitySlot[] = [];
  for (const b of buckets.values()) {
    for (const r of b.ranges) {
      slots.push(
        b.week == null
          ? { day: b.day, start: r.start, end: r.end }
          : { day: b.day, start: r.start, end: r.end, week: b.week }
      );
    }
  }
  slots.sort(
    (a, b) =>
      (a.week ?? 0) - (b.week ?? 0) ||
      DAY_CODES.indexOf(a.day) - DAY_CODES.indexOf(b.day) ||
      a.start.localeCompare(b.start)
  );
  return { slots, dropped };
}
