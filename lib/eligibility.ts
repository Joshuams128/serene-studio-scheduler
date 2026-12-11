// Who could take a given class? Shared by the schedule generator (server) and
// the draft grid (client), so the dashboard's suggestions always agree with
// the rules the generator enforces. Keep this file free of server imports.

import type {
  AvailabilitySubmission,
  Instructor,
  ScheduleAssignment,
} from "./types";
import { addRange, toDayCode, toHHMM, type Range } from "./availability";

/** Postgres `time` comes back as "09:00:00", people type "9:00"; compare "09:00". */
export function hhmm(time: string): string {
  return toHHMM(time) ?? time.slice(0, 5);
}

/** "Reformer", " reformer ", "REFORMER" are the same format. */
export function formatKey(format: string): string {
  return format.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Does this person cover the format? An empty list means "anything". */
export function teaches(instructor: Instructor, format: string): boolean {
  const taught = instructor.formats_taught ?? [];
  if (taught.length === 0) return true;
  const want = formatKey(format);
  return taught.some((f) => formatKey(f) === want);
}

/**
 * The windows this person is free on a weekday in a given week, merged. A
 * window with no `week` repeats all month; a numbered one is for that week
 * only. Merging matters: "9–10" plus "10–12", or an every-week "6–9" plus a
 * week-2-only "9–12", together cover a 9:30–10:30 class even though no single
 * window does.
 */
export function freeWindows(
  submission: AvailabilitySubmission,
  day: string,
  week: number | undefined
): Range[] {
  const wantDay = toDayCode(day);
  let ranges: Range[] = [];
  for (const slot of submission.available_slots ?? []) {
    if (toDayCode(slot.day) !== wantDay) continue;
    if (slot.week != null && slot.week !== week) continue;
    const start = toHHMM(slot.start);
    const end = toHHMM(slot.end);
    if (!start || !end || end <= start) continue;
    ranges = addRange(ranges, start, end);
  }
  return ranges;
}

/** Is the whole of [start, end] inside one of this person's free windows? */
export function isFreeFor(
  submission: AvailabilitySubmission,
  a: Pick<ScheduleAssignment, "day" | "start" | "end">,
  week: number | undefined
): boolean {
  const start = hhmm(a.start);
  const end = hhmm(a.end);
  return freeWindows(submission, a.day, week).some(
    (r) => r.start <= start && r.end >= end
  );
}

/**
 * Why this person can't teach the class based on what they told us, or null
 * if they can. Doesn't look at what else they're already teaching.
 */
export function unavailableReason(
  instructor: Instructor,
  submission: AvailabilitySubmission | undefined,
  a: Pick<ScheduleAssignment, "day" | "start" | "end" | "format">,
  week: number | undefined
): string | null {
  if (!submission) return "hasn't sent availability";
  if (!teaches(instructor, a.format)) return `doesn't teach ${a.format}`;
  return isFreeFor(submission, a, week) ? null : "not available then";
}

/** Two entries on the same date whose times run into each other. */
export function overlaps(
  a: Pick<ScheduleAssignment, "date" | "start" | "end">,
  b: Pick<ScheduleAssignment, "date" | "start" | "end">
): boolean {
  return (
    a.date === b.date && hhmm(a.start) < hhmm(b.end) && hhmm(b.start) < hhmm(a.end)
  );
}

/** Everything that stops this person taking the class, or null if nothing does. */
export function blockedReason(
  instructor: Instructor,
  submission: AvailabilitySubmission | undefined,
  target: ScheduleAssignment,
  all: ScheduleAssignment[],
  weeks: Map<string, number>
): string | null {
  const week = weeks.get(target.date);
  const basic = unavailableReason(instructor, submission, target, week);
  if (basic) return basic;

  const others = all.filter((o) => o !== target && o.instructorId === instructor.id);
  if (others.some((o) => overlaps(o, target))) {
    return "teaching at that time";
  }
  const cap = submission?.max_per_week;
  if (cap != null && others.filter((o) => weeks.get(o.date) === week).length >= cap) {
    return `at their ${cap}-a-week limit`;
  }
  return null;
}
