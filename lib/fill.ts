// Making sure no class is left empty while someone who could take it is free.
//
// Runs after the AI draft on the server, and again from the dashboard's
// "Fill empty classes" button, so it must stay free of server imports.
//
// Two passes:
//  1. Greedy: give each empty class to the best person who is free, covers the
//     format, isn't already working then, and is under their weekly limit.
//     The most constrained classes (fewest possible people) go first.
//  2. Repair: for anything still empty, look for a short chain of swaps. If
//     the only person who can take Tuesday 6pm is already on Tuesday 6pm Mat,
//     and someone else can take that Mat class, move the Mat class and put
//     them on the empty one. Same when someone is at their weekly limit: move
//     one of their other classes that week to somebody else.
//
// The hard rules are never relaxed: someone is only placed in a class inside
// the windows they gave, for a format they cover, without overlaps, and
// within their weekly maximum.

import type { AvailabilitySubmission, Instructor, ScheduleAssignment } from "./types";
import { formatTime, formatDate } from "./period";
import { overlaps, teaches, unavailableReason } from "./eligibility";

export type FillResult = {
  /** Classes that were empty and now have someone. */
  filled: ScheduleAssignment[];
  /** Classes that already had someone and were handed to another person to make room. */
  moved: { assignment: ScheduleAssignment; from: string }[];
  /** Classes that are still empty, with a plain reason. */
  unfilled: { assignment: ScheduleAssignment; reason: string }[];
};

export type FillOptions = {
  /** How long a chain of swaps to try. 0 turns the repair pass off. */
  maxDepth?: number;
  /** Note written on a class this fills. */
  filledNote?: string;
  /** Note written on a class this moves to someone else. */
  movedNote?: string;
};

const DEFAULT_FILLED_NOTE = "Auto-filled: free and teaches this";
const DEFAULT_MOVED_NOTE = "Moved so an empty class could be covered";

/** Upper bound on swap attempts per empty class, so a huge month can't hang. */
const STEP_BUDGET = 4000;

export function fillGaps(
  assignments: ScheduleAssignment[],
  instructors: Instructor[],
  submissions: AvailabilitySubmission[],
  weeks: Map<string, number>,
  options: FillOptions = {}
): FillResult {
  const maxDepth = options.maxDepth ?? 3;
  const filledNote = options.filledNote ?? DEFAULT_FILLED_NOTE;
  const movedNote = options.movedNote ?? DEFAULT_MOVED_NOTE;

  const subs = new Map(submissions.map((s) => [s.instructor_id, s] as const));
  const byId = new Map(instructors.map((i) => [i.id, i] as const));
  const weekOf = (a: ScheduleAssignment) => weeks.get(a.date);

  // Who each class started with, so we can report fills and moves at the end.
  const original = new Map(
    assignments.map((a) => [a, { id: a.instructorId, name: a.instructorName, note: a.note }] as const)
  );

  // Who *could* take each class at all, ignoring what else they're doing.
  // Computed once; it doesn't change as people are moved around.
  const qualified = new Map<ScheduleAssignment, Instructor[]>();
  const qualifiedFor = (a: ScheduleAssignment) => {
    let list = qualified.get(a);
    if (!list) {
      list = instructors.filter(
        (i) => unavailableReason(i, subs.get(i.id), a, weekOf(a)) === null
      );
      qualified.set(a, list);
    }
    return list;
  };

  const mine = (id: string) => assignments.filter((o) => o.instructorId === id);
  const weekLoad = (id: string, week: number | undefined) =>
    assignments.filter((o) => o.instructorId === id && weekOf(o) === week).length;
  const totalLoad = (id: string) => assignments.filter((o) => o.instructorId === id).length;
  const capOf = (id: string) => subs.get(id)?.max_per_week ?? null;
  const minOf = (id: string) => subs.get(id)?.min_per_week ?? 0;

  /** Best first: under their weekly minimum, then already on this recurring
   *  class another week (a familiar face), then lightest month, then name. */
  function rank(a: ScheduleAssignment, people: Instructor[]): Instructor[] {
    const week = weekOf(a);
    const score = (i: Instructor) => ({
      short: weekLoad(i.id, week) < minOf(i.id) ? 0 : 1,
      familiar: assignments.some(
        (o) => o !== a && o.instructorId === i.id && o.requirementId === a.requirementId
      )
        ? 0
        : 1,
      load: totalLoad(i.id),
    });
    return people
      .map((i) => ({ i, s: score(i) }))
      .sort(
        (x, y) =>
          x.s.short - y.s.short ||
          x.s.familiar - y.s.familiar ||
          x.s.load - y.s.load ||
          x.i.name.localeCompare(y.i.name)
      )
      .map((x) => x.i);
  }

  const set = (a: ScheduleAssignment, i: Instructor | null) => {
    a.instructorId = i?.id ?? null;
    a.instructorName = i?.name ?? null;
  };

  /** Can this person take the class right now with no changes elsewhere? */
  function fitsNow(a: ScheduleAssignment, i: Instructor): boolean {
    if (mine(i.id).some((o) => o !== a && overlaps(o, a))) return false;
    const cap = capOf(i.id);
    return cap == null || weekLoad(i.id, weekOf(a)) < cap;
  }

  /* --- Pass 1: greedy, most constrained first ----------------------------- */

  const empty = () => assignments.filter((a) => !a.instructorId);

  const greedyOrder = empty().sort(
    (a, b) =>
      qualifiedFor(a).length - qualifiedFor(b).length ||
      a.date.localeCompare(b.date) ||
      a.start.localeCompare(b.start)
  );
  for (const a of greedyOrder) {
    const pick = rank(a, qualifiedFor(a)).find((i) => fitsNow(a, i));
    if (pick) set(a, pick);
  }

  /* --- Pass 2: repair with short chains of swaps -------------------------- */

  if (maxDepth > 0) {
    for (const a of empty()) {
      let steps = 0;
      const snapshot = () => assignments.map((o) => [o, o.instructorId, o.instructorName] as const);
      const restore = (snap: ReturnType<typeof snapshot>) => {
        for (const [o, id, name] of snap) {
          o.instructorId = id;
          o.instructorName = name;
        }
      };

      const place = (target: ScheduleAssignment, depth: number, path: Set<ScheduleAssignment>): boolean => {
        if (++steps > STEP_BUDGET) return false;
        path.add(target);
        const week = weekOf(target);

        for (const i of rank(target, qualifiedFor(target))) {
          const clashes = mine(i.id).filter((o) => o !== target && overlaps(o, target));
          const cap = capOf(i.id);
          const clashesThisWeek = clashes.filter((c) => weekOf(c) === week).length;
          const overCap = cap != null && weekLoad(i.id, week) - clashesThisWeek >= cap;

          if (clashes.length === 0 && !overCap) {
            set(target, i);
            return true;
          }
          if (depth === 0 || clashes.some((c) => path.has(c))) continue;

          // If they're at their limit even after giving up the clashes, one
          // more of their classes that week has to go to someone else too.
          const extras: (ScheduleAssignment | null)[] = overCap
            ? mine(i.id).filter(
                (o) => o !== target && weekOf(o) === week && !clashes.includes(o) && !path.has(o)
              )
            : [null];

          for (const extra of extras) {
            const toMove = extra ? [...clashes, extra] : clashes;
            const snap = snapshot();
            // A fresh copy per attempt, so a half-finished chain that gets
            // rolled back doesn't block the next attempt.
            const attempt = new Set(path);
            for (const c of toMove) set(c, null);
            set(target, i);
            let ok = true;
            for (const c of toMove) {
              if (!place(c, depth - 1, attempt)) {
                ok = false;
                break;
              }
            }
            if (ok) return true;
            restore(snap);
          }
        }

        path.delete(target);
        return false;
      };

      place(a, maxDepth, new Set());
    }
  }

  /* --- Report -------------------------------------------------------------- */

  const result: FillResult = { filled: [], moved: [], unfilled: [] };
  for (const a of assignments) {
    const before = original.get(a)!;
    if (!a.instructorId) {
      result.unfilled.push({ assignment: a, reason: whyEmpty(a) });
      continue;
    }
    if (!before.id) {
      a.note = filledNote;
      result.filled.push(a);
    } else if (before.id !== a.instructorId) {
      a.note = movedNote;
      result.moved.push({ assignment: a, from: before.name ?? "someone" });
    }
  }
  return result;

  /** Plain-language reason a class is still empty. */
  function whyEmpty(a: ScheduleAssignment): string {
    const covers = instructors.filter((i) => teaches(i, a.format) && subs.has(i.id));
    if (covers.length === 0) {
      return `nobody who has sent availability covers ${a.format}`;
    }
    const free = qualifiedFor(a);
    if (free.length === 0) {
      return `nobody who covers ${a.format} said they're free then`;
    }
    const names = free.map((i) => byId.get(i.id)?.name.split(" ")[0] ?? i.name).join(", ");
    return `everyone free then (${names}) is already working or at their weekly limit`;
  }
}

/** "Tue, Dec 8, 6:00 PM Reformer" — for summaries and messages. */
export function describeClass(a: Pick<ScheduleAssignment, "date" | "start" | "format">): string {
  return `${formatDate(a.date)}, ${formatTime(a.start)} ${a.format}`;
}

/**
 * A short, plain summary of what a fill did, for the owner. Lists every class
 * still empty with the reason (up to `limit`), so nothing needing cover is a
 * surprise when the schedule goes out.
 */
export function fillSummary(result: FillResult, limit = 8): string {
  const parts: string[] = [];
  const n = result.filled.length;
  if (n > 0) {
    parts.push(
      `${n} class${n === 1 ? " was" : "es were"} filled with someone who said they're free and covers it — those are marked "Auto-filled".`
    );
  }
  const m = result.moved.length;
  if (m > 0) {
    parts.push(
      `To make room, ${m} class${m === 1 ? " was" : "es were"} handed to someone else: ` +
        result.moved
          .slice(0, limit)
          .map((x) => `${describeClass(x.assignment)} from ${x.from} to ${x.assignment.instructorName}`)
          .join("; ") +
        (m > limit ? `; and ${m - limit} more` : "") +
        "."
    );
  }
  const u = result.unfilled.length;
  if (u === 0) {
    parts.push("Every class has someone.");
  } else {
    parts.push(
      `${u} still need${u === 1 ? "s" : ""} cover: ` +
        result.unfilled
          .slice(0, limit)
          .map((x) => `${describeClass(x.assignment)} (${x.reason})`)
          .join("; ") +
        (u > limit ? `; and ${u - limit} more` : "") +
        "."
    );
  }
  return parts.join(" ");
}
