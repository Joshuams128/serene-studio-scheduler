// Gap-filling: every class someone is free for should end up with someone,
// and nobody is ever placed outside what they told the studio.
//
// Run with `npm test`. February 2027 is used because it starts on a Monday,
// so weeks are Feb 1-7, 8-14, 15-21 and 22-28.

import { test } from "node:test";
import assert from "node:assert/strict";

import type {
  AvailabilitySlot,
  AvailabilitySubmission,
  Instructor,
  ScheduleAssignment,
} from "../lib/types";
import { fillGaps, fillSummary } from "../lib/fill";
import { blockedReason, unavailableReason, overlaps } from "../lib/eligibility";
import { dayOfDate, weekMap } from "../lib/period";

const PERIOD = "2027-02-01";
const WEEKS = weekMap(PERIOD);

function person(id: string, formats: string[]): Instructor {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    email: null,
    invite_token: `t-${id}`,
    formats_taught: formats,
    active: true,
    created_at: "2027-01-01T00:00:00Z",
  };
}

function avail(
  id: string,
  slots: AvailabilitySlot[],
  limits: { min?: number; max?: number } = {}
): AvailabilitySubmission {
  return {
    id: `s-${id}`,
    instructor_id: id,
    period_start: PERIOD,
    available_slots: slots,
    preferences: "",
    min_per_week: limits.min ?? null,
    max_per_week: limits.max ?? null,
    submitted_at: "2027-01-20T00:00:00Z",
  };
}

function cls(
  req: string,
  date: string,
  start: string,
  end: string,
  format: string,
  who: Instructor | null = null
): ScheduleAssignment {
  return {
    requirementId: req,
    date,
    day: dayOfDate(date),
    start,
    end,
    format,
    category: "class",
    instructorId: who?.id ?? null,
    instructorName: who?.name ?? null,
  };
}

/** The hard rules, checked from scratch on the finished month. */
function assertRulesHold(
  assignments: ScheduleAssignment[],
  instructors: Instructor[],
  submissions: AvailabilitySubmission[]
) {
  for (const a of assignments) {
    if (!a.instructorId) continue;
    const i = instructors.find((x) => x.id === a.instructorId)!;
    const sub = submissions.find((s) => s.instructor_id === i.id);
    assert.equal(
      unavailableReason(i, sub, a, WEEKS.get(a.date)),
      null,
      `${i.name} placed on ${a.date} ${a.start} ${a.format} outside what they gave`
    );
    for (const b of assignments) {
      if (b !== a && b.instructorId === a.instructorId) {
        assert.ok(!overlaps(a, b), `${i.name} double-booked on ${a.date}`);
      }
    }
    const cap = sub?.max_per_week;
    if (cap != null) {
      const week = WEEKS.get(a.date);
      const n = assignments.filter(
        (b) => b.instructorId === i.id && WEEKS.get(b.date) === week
      ).length;
      assert.ok(n <= cap, `${i.name} has ${n} classes in week ${week}, limit ${cap}`);
    }
  }
}

test("windows given in two pieces still cover a class that spans the join", () => {
  const ana = person("ana", ["Reformer"]);
  const sub = avail("ana", [
    { day: "Tue", start: "17:00", end: "18:00" },
    { day: "Tue", start: "18:00", end: "20:00" },
  ]);
  const a = [cls("r1", "2027-02-02", "17:30", "18:30", "Reformer")];
  const result = fillGaps(a, [ana], [sub], WEEKS);
  assert.equal(a[0].instructorId, "ana");
  assert.equal(result.filled.length, 1);
  assert.equal(result.unfilled.length, 0);
});

test("an every-week window and a one-week extra combine for that week only", () => {
  const bo = person("bo", ["Mat"]);
  const sub = avail("bo", [
    { day: "Tue", start: "09:00", end: "12:00" },
    { day: "Tue", start: "12:00", end: "14:00", week: 2 },
  ]);
  const week1 = cls("m1", "2027-02-02", "11:00", "13:00", "Mat");
  const week2 = cls("m1", "2027-02-09", "11:00", "13:00", "Mat");
  const result = fillGaps([week1, week2], [bo], [sub], WEEKS);
  assert.equal(week2.instructorId, "bo", "free 9 to 2 in week 2");
  assert.equal(week1.instructorId, null, "only free until 12 in week 1");
  assert.match(result.unfilled[0].reason, /said they're free then/);
});

test("format names match whatever the capitals and spaces", () => {
  const cy = person("cy", [" reformer  jumpboard "]);
  const sub = avail("cy", [{ day: "Wed", start: "06:00", end: "10:00" }]);
  const a = [cls("j1", "2027-02-03", "07:00", "07:50", "Reformer Jumpboard")];
  fillGaps(a, [cy], [sub], WEEKS);
  assert.equal(a[0].instructorId, "cy");
});

test("times saved as HH:MM:SS from the database still match", () => {
  const di = person("di", ["Barre"]);
  const sub = avail("di", [{ day: "Thu", start: "18:00:00", end: "20:00:00" }]);
  const a = [cls("b1", "2027-02-04", "18:00:00", "18:45:00", "Barre")];
  fillGaps(a, [di], [sub], WEEKS);
  assert.equal(a[0].instructorId, "di");
});

test("someone is moved off a class when that's the only way to cover an empty one", () => {
  // Ana is the only one who covers Reformer, but the draft put her on Mat at
  // the same time. Bo covers Mat. Swap: Bo takes Mat, Ana takes Reformer.
  const ana = person("ana", ["Reformer", "Mat"]);
  const bo = person("bo", ["Mat"]);
  const subs = [
    avail("ana", [{ day: "Tue", start: "18:00", end: "19:00" }]),
    avail("bo", [{ day: "Tue", start: "18:00", end: "19:00" }]),
  ];
  const mat = cls("mat", "2027-02-02", "18:00", "18:50", "Mat", ana);
  const reformer = cls("ref", "2027-02-02", "18:00", "18:50", "Reformer");
  const all = [mat, reformer];
  const result = fillGaps(all, [ana, bo], subs, WEEKS);
  assert.equal(reformer.instructorId, "ana");
  assert.equal(mat.instructorId, "bo");
  assert.equal(result.moved.length, 1);
  assert.equal(result.moved[0].from, "Ana");
  assertRulesHold(all, [ana, bo], subs);
});

test("a weekly limit is respected by moving one of their other classes", () => {
  // Ana takes at most 1 a week and the draft gave her Monday Mat. Only she
  // can do Tuesday Reformer; Bo can do Monday Mat.
  const ana = person("ana", ["Reformer", "Mat"]);
  const bo = person("bo", ["Mat"]);
  const subs = [
    avail(
      "ana",
      [
        { day: "Mon", start: "09:00", end: "10:00" },
        { day: "Tue", start: "09:00", end: "10:00" },
      ],
      { max: 1 }
    ),
    avail("bo", [{ day: "Mon", start: "09:00", end: "10:00" }]),
  ];
  const monMat = cls("mat", "2027-02-08", "09:00", "09:50", "Mat", ana);
  const tueRef = cls("ref", "2027-02-09", "09:00", "09:50", "Reformer");
  const all = [monMat, tueRef];
  fillGaps(all, [ana, bo], subs, WEEKS);
  assert.equal(tueRef.instructorId, "ana");
  assert.equal(monMat.instructorId, "bo");
  assertRulesHold(all, [ana, bo], subs);
});

test("a two-step chain of swaps is found", () => {
  // Empty Reformer: only Ana covers it, but she's on Barre. Only Bo can take
  // Barre, but he's on Mat. Cy can take Mat. Result: Cy Mat, Bo Barre, Ana Reformer.
  const ana = person("ana", ["Reformer", "Barre"]);
  const bo = person("bo", ["Barre", "Mat"]);
  const cy = person("cy", ["Mat"]);
  const slot = [{ day: "Sat" as const, start: "10:00", end: "11:00" }];
  const subs = [avail("ana", slot), avail("bo", slot), avail("cy", slot)];
  const barre = cls("barre", "2027-02-06", "10:00", "10:50", "Barre", ana);
  const mat = cls("mat", "2027-02-06", "10:00", "10:50", "Mat", bo);
  const reformer = cls("ref", "2027-02-06", "10:00", "10:50", "Reformer");
  const all = [barre, mat, reformer];
  const result = fillGaps(all, [ana, bo, cy], subs, WEEKS);
  assert.equal(reformer.instructorId, "ana");
  assert.equal(barre.instructorId, "bo");
  assert.equal(mat.instructorId, "cy");
  assert.equal(result.unfilled.length, 0);
  assertRulesHold(all, [ana, bo, cy], subs);
});

test("the empty class with fewest options is filled first", () => {
  // Ana can take either class; Bo only the 9am. Greedy in time order would
  // give Ana the 9am and strand the 10am. Most-constrained-first fills both.
  const ana = person("ana", ["Mat"]);
  const bo = person("bo", ["Mat"]);
  const subs = [
    avail("ana", [{ day: "Fri", start: "09:00", end: "11:00" }]),
    avail("bo", [{ day: "Fri", start: "09:00", end: "10:00" }]),
  ];
  const nine = cls("m9", "2027-02-05", "09:00", "09:50", "Mat");
  const ten = cls("m10", "2027-02-05", "10:00", "10:50", "Mat");
  const all = [nine, ten];
  fillGaps(all, [ana, bo], subs, WEEKS);
  assert.equal(nine.instructorId, "bo");
  assert.equal(ten.instructorId, "ana");
});

test("people under their weekly minimum are preferred", () => {
  const ana = person("ana", ["Mat"]);
  const bo = person("bo", ["Mat"]);
  const slot = [{ day: "Mon" as const, start: "09:00", end: "12:00" }];
  const subs = [avail("ana", slot), avail("bo", slot, { min: 1 })];
  const a = [cls("m1", "2027-02-01", "09:00", "09:50", "Mat")];
  fillGaps(a, [ana, bo], subs, WEEKS);
  assert.equal(a[0].instructorId, "bo");
});

test("classes that already have someone are left alone when nothing needs to move", () => {
  const ana = person("ana", ["Mat"]);
  const bo = person("bo", ["Mat"]);
  const slot = [{ day: "Mon" as const, start: "09:00", end: "12:00" }];
  const subs = [avail("ana", slot), avail("bo", slot)];
  const kept = cls("m1", "2027-02-01", "09:00", "09:50", "Mat", bo);
  const result = fillGaps([kept], [ana, bo], subs, WEEKS);
  assert.equal(kept.instructorId, "bo");
  assert.equal(result.moved.length, 0);
  assert.equal(result.filled.length, 0);
});

test("still-empty classes come back with a plain reason", () => {
  const ana = person("ana", ["Mat"]);
  const bo = person("bo", ["Reformer"]);
  const subs = [
    avail("ana", [{ day: "Mon", start: "09:00", end: "10:00" }], { max: 1 }),
    avail("bo", [{ day: "Wed", start: "09:00", end: "10:00" }]),
  ];
  const nobodyTeaches = cls("x", "2027-02-01", "09:00", "09:50", "Aerial");
  const nobodyFree = cls("r", "2027-02-02", "09:00", "09:50", "Reformer");
  const taken = cls("m1", "2027-02-01", "09:00", "09:50", "Mat", ana);
  const alsoMat = cls("m2", "2027-02-01", "09:00", "09:50", "Mat");
  const all = [nobodyTeaches, nobodyFree, taken, alsoMat];
  const result = fillGaps(all, [ana, bo], subs, WEEKS);
  const reasons = new Map(result.unfilled.map((u) => [u.assignment, u.reason]));
  assert.match(reasons.get(nobodyTeaches)!, /covers Aerial/);
  assert.match(reasons.get(nobodyFree)!, /said they're free then/);
  assert.match(reasons.get(alsoMat)!, /already working or at their weekly limit/);

  const summary = fillSummary(result);
  assert.match(summary, /3 still need cover/);
  assert.match(summary, /Aerial/);
});

test("nobody without availability is ever placed", () => {
  const ana = person("ana", ["Mat"]);
  const a = [cls("m1", "2027-02-01", "09:00", "09:50", "Mat")];
  const result = fillGaps(a, [ana], [], WEEKS);
  assert.equal(a[0].instructorId, null);
  assert.match(result.unfilled[0].reason, /nobody who has sent availability/);
});

/* --- A realistic month, and a lot of random ones -------------------------- */

/** Small seeded generator so a failing case can be replayed. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 32;
  };
}

const TEMPLATE: [string, string, string, string][] = [
  // day, start, end, format — a studio week much like Serene's.
  ["Mon", "07:00", "07:50", "Reformer"],
  ["Mon", "09:30", "10:20", "Mat"],
  ["Mon", "18:00", "18:50", "Reformer"],
  ["Tue", "07:00", "07:50", "Reformer Jumpboard"],
  ["Tue", "12:00", "12:50", "Barre"],
  ["Tue", "18:00", "18:50", "Reformer"],
  ["Tue", "18:00", "18:50", "Mat"],
  ["Wed", "07:00", "07:50", "Reformer"],
  ["Wed", "19:00", "19:50", "Reformer"],
  ["Thu", "09:30", "10:20", "Barre"],
  ["Thu", "18:00", "18:50", "Reformer Jumpboard"],
  ["Fri", "07:00", "07:50", "Reformer"],
  ["Fri", "17:30", "18:20", "Mat"],
  ["Sat", "09:00", "09:50", "Reformer"],
  ["Sat", "10:00", "10:50", "Reformer"],
  ["Sun", "10:00", "10:50", "Mat"],
];
const FORMATS = ["Reformer", "Mat", "Barre", "Reformer Jumpboard"];
const DAY_LIST = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function monthOfClasses(): ScheduleAssignment[] {
  const out: ScheduleAssignment[] = [];
  for (const date of WEEKS.keys()) {
    const day = dayOfDate(date);
    TEMPLATE.forEach(([d, start, end, format], i) => {
      if (d === day) out.push(cls(`req${i}`, date, start, end, format));
    });
  }
  return out;
}

function randomStudio(rand: () => number) {
  const count = 3 + Math.floor(rand() * 6);
  const instructors: Instructor[] = [];
  const submissions: AvailabilitySubmission[] = [];
  for (let n = 0; n < count; n++) {
    const id = `p${n}`;
    const formats = FORMATS.filter(() => rand() < 0.55);
    // Odd capitals now and then, as people type them.
    instructors.push(person(id, formats.map((f) => (rand() < 0.2 ? f.toLowerCase() : f))));
    if (rand() < 0.1) continue; // never sent the form
    const slots: AvailabilitySlot[] = [];
    for (const day of DAY_LIST) {
      if (rand() < 0.45) continue;
      const startH = 6 + Math.floor(rand() * 10);
      const len = 1 + Math.floor(rand() * 6);
      const week = rand() < 0.25 ? 1 + Math.floor(rand() * 4) : undefined;
      // Sometimes split one window into two touching pieces.
      if (rand() < 0.3 && len > 1) {
        const mid = startH + 1;
        slots.push({ day, start: `${String(startH).padStart(2, "0")}:00`, end: `${String(mid).padStart(2, "0")}:00`, week });
        slots.push({ day, start: `${String(mid).padStart(2, "0")}:00`, end: `${String(Math.min(startH + len, 22)).padStart(2, "0")}:00`, week });
      } else {
        slots.push({ day, start: `${String(startH).padStart(2, "0")}:00`, end: `${String(Math.min(startH + len, 22)).padStart(2, "0")}:00`, week });
      }
    }
    const max = rand() < 0.4 ? 1 + Math.floor(rand() * 4) : undefined;
    submissions.push(avail(id, slots, { max }));
  }
  return { instructors, submissions };
}

test("random months: rules always hold, and no empty class has a free taker left", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const rand = rng(seed);
    const { instructors, submissions } = randomStudio(rand);
    const all = monthOfClasses();

    // Start from a messy draft: some classes already given to someone who
    // really is free for them, as the AI would.
    for (const a of all) {
      if (rand() < 0.3) {
        const ok = instructors.filter(
          (i) =>
            blockedReason(
              i,
              submissions.find((s) => s.instructor_id === i.id),
              a,
              all,
              WEEKS
            ) === null
        );
        if (ok.length) {
          const pick = ok[Math.floor(rand() * ok.length)];
          a.instructorId = pick.id;
          a.instructorName = pick.name;
        }
      }
    }
    const before = all.filter((a) => a.instructorId).length;

    const result = fillGaps(all, instructors, submissions, WEEKS);

    assertRulesHold(all, instructors, submissions);
    const after = all.filter((a) => a.instructorId).length;
    assert.ok(after >= before, `seed ${seed}: fill emptied classes`);
    assert.equal(
      all.filter((a) => !a.instructorId).length,
      result.unfilled.length,
      `seed ${seed}: report doesn't match`
    );

    // The promise to the owner: if a class is still empty, nobody who is
    // free, covers it, isn't already working then and is under their limit
    // was left sitting idle.
    for (const { assignment } of result.unfilled) {
      for (const i of instructors) {
        const sub = submissions.find((s) => s.instructor_id === i.id);
        assert.notEqual(
          blockedReason(i, sub, assignment, all, WEEKS),
          null,
          `seed ${seed}: ${i.name} could have taken ${assignment.date} ${assignment.start} ${assignment.format}`
        );
      }
    }
  }
});
