import Anthropic from "@anthropic-ai/sdk";
import type {
  AvailabilitySubmission,
  ClassRequirement,
  Instructor,
  ScheduleAssignment,
} from "./types";
import { isPerWeek } from "./types";
import { datesInMonth, dayOfDate, monthLabel, weekMap } from "./period";
import { studioHoursSummary, type StudioHours } from "./studio";
import { hhmm, overlaps, unavailableReason } from "./eligibility";
import { fillGaps, fillSummary } from "./fill";
import { CATEGORY_LABEL, toCategory, type Category } from "./categories";

type PlannedClass = {
  n: number; // compact index Claude refers back to
  requirementId: string;
  date: string;
  day: string;
  week: number; // 1-indexed week of the month, matched against availability
  start: string;
  end: string;
  format: string;
  category: Category; // display/filter tag only — never affects assignment
  room: string | null;
};

/**
 * Expand the studio's weekly template across every week of the month.
 * Deliberately done in code, not by the model: dates are arithmetic, and this
 * guarantees no class is ever dropped or invented.
 */
export function planMonth(
  periodStart: string,
  requirements: ClassRequirement[]
): PlannedClass[] {
  const active = requirements.filter((r) => r.active !== false);
  const weeks = weekMap(periodStart);
  const classes: PlannedClass[] = [];

  for (const date of datesInMonth(periodStart)) {
    const day = dayOfDate(date);
    for (const r of active.filter((r) => r.day_of_week === day)) {
      classes.push({
        n: classes.length,
        requirementId: r.id,
        date,
        day,
        week: weeks.get(date) ?? 0,
        category: toCategory(r.category),
        start: hhmm(r.start_time),
        end: hhmm(r.end_time),
        format: r.format,
        room: r.room,
      });
    }
  }

  return classes.sort((a, b) =>
    a.date === b.date ? a.start.localeCompare(b.start) : a.date.localeCompare(b.date)
  );
}

const SCHEDULE_TOOL = {
  name: "propose_schedule",
  description:
    "Return one entry for every class in the month, naming the instructor who should cover it.",
  input_schema: {
    type: "object" as const,
    properties: {
      assignments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            n: {
              type: "integer",
              description: "The class index, exactly as given in the class list",
            },
            instructorId: {
              type: ["string", "null"],
              description: "null if no available instructor can cover this class",
            },
            note: {
              type: "string",
              description:
                "Optional short note — why it's unfilled, or a preference traded off",
            },
          },
          required: ["n", "instructorId"],
        },
      },
      summary: {
        type: "string",
        description:
          "A note for the studio owner, who isn't a scheduling expert: 2-3 short sentences, plain everyday words only. Cover just the headline points — anyone with a noticeably heavy load, any preference that couldn't be honoured. Don't count or list empty classes: the app fills what it can afterwards and reports what's still empty itself. Skip anything that went fine. No jargon like 'availability window' or 'hard rule' — say what happened and who's affected, e.g. 'Maya asked for mornings, but Thursday 6pm reformer had nobody else' instead of 'a soft constraint was traded off'.",
      },
    },
    required: ["assignments", "summary"],
  },
};

/** Total time the AI step may take, retries included (route limit is 300s). */
const AI_DEADLINE_MS = 240_000;

export async function generateSchedule({
  periodStart,
  instructors,
  submissions,
  requirements,
  studioHours,
}: {
  periodStart: string;
  instructors: Instructor[];
  submissions: AvailabilitySubmission[];
  requirements: ClassRequirement[];
  studioHours: StudioHours;
}): Promise<{ assignments: ScheduleAssignment[]; summary: string }> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("Missing ANTHROPIC_API_KEY environment variable");

  const classes = planMonth(periodStart, requirements);
  if (classes.length === 0) {
    return {
      assignments: [],
      summary: `No classes fall in ${monthLabel(periodStart)} — add your weekly timetable first.`,
    };
  }

  // One deadline for the whole AI step, retries included, kept well inside the
  // route's 300-second limit: if the AI is slow or down, the draft is still
  // built from availability alone rather than the request being cut off.
  const client = new Anthropic({ apiKey, timeout: AI_DEADLINE_MS, maxRetries: 1 });

  const instructorData = instructors.map((i) => {
    const sub = submissions.find((s) => s.instructor_id === i.id);
    const slots = sub?.available_slots ?? [];
    const perWeek = isPerWeek(slots);

    return {
      id: i.id,
      name: i.name,
      formatsTaught: i.formats_taught,
      availability: {
        // Instructors either keep the same days all month, or set each week
        // separately when some weeks differ.
        mode: perWeek ? "varies by week" : "same every week",
        windows: slots.map((s) => ({
          week: typeof s.week === "number" ? s.week : "all",
          day: s.day,
          start: hhmm(s.start),
          end: hhmm(s.end),
        })),
      },
      minClassesPerWeek: sub?.min_per_week ?? null,
      maxClassesPerWeek: sub?.max_per_week ?? null,
      preferences: sub?.preferences ?? "",
      hasSubmitted: Boolean(sub),
    };
  });

  let picks = new Map<number, { instructorId: string | null; note?: string }>();
  let aiSummary = "";
  let aiFailed = false;

  try {
    const message = await client.messages.create({
      model: "claude-sonnet-5",
      // A month of classes means one entry per class in the response — 4k would
      // truncate the tool call partway through a busy timetable.
      max_tokens: 16000,
      system:
        "You are a scheduling assistant for Serene Pilates, a pilates studio. You " +
        "are given every class that runs in one calendar month, each with a real " +
        "date and week number, plus each instructor's availability, the formats " +
        "they teach, and their written preferences. Assign an instructor to " +
        "every class.\n\n" +
        "Availability windows carry a `week` field. `\"all\"` means the window " +
        "applies to every week of the month. A number means it applies only to " +
        "that week — instructors whose availability varies week to week set each " +
        "week separately, so a window for week 2 says nothing about week 3.\n\n" +
        "Entries are of two kinds. A \"Class\" is taught on the timetable; a " +
        "\"Shift\" is non-teaching cover such as concierge or front desk. They " +
        "are scheduled by exactly the same rules and from the same people — one " +
        "person can do both, and their classes and shifts must never overlap " +
        "each other. Treat the whole month as one combined workload per person.\n\n" +
        "The studio's usual opening hours, for background only — the "
        + "timetable below is authoritative and may fall outside them:\n" +
        studioHoursSummary(studioHours)
          .map((h) => `- ${h.days}: ${h.hours}`)
          .join("\n") +
        "\n\n" +
        "Hard rules you must never break:\n" +
        "1. Only assign an instructor to a class that falls inside their " +
        "availability for that weekday AND that week (class start and end must " +
        "both sit inside it; back-to-back or overlapping windows on the same " +
        "day count as one continuous stretch).\n" +
        "2. Never assign an instructor to a format they don't teach.\n" +
        "3. Never double-book an instructor into two classes that overlap in time " +
        "on the same date.\n" +
        "4. An instructor with hasSubmitted: false must not be assigned anywhere.\n" +
        "5. Return exactly one entry per class index, covering every index given.\n" +
        "6. Never give an instructor more than their maxClassesPerWeek classes " +
        "and shifts in any one week (null means no cap).\n\n" +
        "Soft goals — trade off sensibly when they conflict:\n" +
        "- Honour written preferences, including one-off dates. Preferences are " +
        "free text and may mention specific dates or weeks off; read them " +
        "carefully and respect them for those dates only.\n" +
        "- Try to give each instructor at least their minClassesPerWeek in each " +
        "week they are available enough to reach it (null means no minimum). " +
        "Use everyone's availability: do not leave someone under their minimum " +
        "while a class they could teach goes to a person with a heavier load.\n" +
        "- Spread classes fairly across instructors over the whole month, and keep " +
        "each instructor's week reasonably consistent.\n" +
        "- Prefer giving the same instructor the same recurring class each week, " +
        "so members see a familiar face.\n" +
        "- Leave a class unassigned (instructorId: null) rather than break a hard " +
        "rule. The app tries again for every empty class afterwards and tells " +
        "the owner about anything still empty, so don't list them yourself.\n\n" +
        "Always respond by calling the propose_schedule tool.",
      tools: [SCHEDULE_TOOL],
      tool_choice: { type: "tool", name: "propose_schedule" },
      messages: [
        {
          role: "user",
          content:
            `Month: ${monthLabel(periodStart)} (starts ${periodStart})\n` +
            `Each class carries the weekday and week number to match against ` +
            `availability windows.\n\n` +
            `Instructors:\n${JSON.stringify(instructorData, null, 2)}\n\n` +
            `Classes to fill (${classes.length}):\n${JSON.stringify(
              classes.map(({ n, date, day, week, start, end, format, category, room }) => ({
                n,
                date,
                day,
                week,
                start,
                end,
                format,
                kind: CATEGORY_LABEL[category],
                room,
              })),
              null,
              2
            )}`,
        },
      ],
    }, { signal: AbortSignal.timeout(AI_DEADLINE_MS) });

    const toolUse = message.content.find(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
    );
    if (!toolUse) throw new Error("no propose_schedule tool call in the response");

    const parsed = readProposal(toolUse.input, instructors);
    picks = parsed.picks;
    aiSummary = parsed.summary;
  } catch (err) {
    // Never lose the draft to an AI hiccup — the rule-based pass below fills
    // every class it can from availability alone.
    console.error("[generate-schedule] AI draft failed, using rules only:", err);
    aiFailed = true;
  }

  const assignments = classes.map((c) => {
    const pick = picks.get(c.n);
    const instructor = pick?.instructorId
      ? instructors.find((i) => i.id === pick.instructorId)
      : undefined;

    return {
      requirementId: c.requirementId,
      date: c.date,
      day: c.day,
      start: c.start,
      end: c.end,
      format: c.format,
      category: c.category,
      room: c.room,
      instructorId: instructor?.id ?? null,
      instructorName: instructor?.name ?? null,
      note: pick?.note,
    } satisfies ScheduleAssignment;
  });

  const weeks = weekMap(periodStart);
  const violations = enforceHardRules(assignments, instructors, submissions, weeks);

  // The model is good at preferences but not at exhaustively checking who is
  // free, so a class it left empty may still have a qualified, available
  // instructor. Fill those in code, swapping people around if that's the only
  // way to cover a class.
  const fill = fillGaps(assignments, instructors, submissions, weeks);

  const parts: string[] = [];
  if (aiFailed) {
    parts.push(
      "The AI drafting step didn't respond this time, so this draft was built from everyone's availability alone. " +
        "It follows the same rules, but people's written notes weren't read — skim it with those in mind, or press Re-draft to try again."
    );
  } else if (aiSummary) {
    parts.push(aiSummary);
  }
  if (violations.length) {
    parts.push(`Taken off the first draft because they broke a rule — ${violations.join("; ")}.`);
  }
  parts.push(fillSummary(fill));

  return { assignments, summary: parts.join("\n\n") };
}

/**
 * Read the model's tool call defensively. Indexes can come back as strings,
 * and an instructor can come back by name instead of id; anything that can't
 * be matched is treated as "no pick" and filled by the rules afterwards.
 */
export function readProposal(
  input: unknown,
  instructors: Instructor[]
): { picks: Map<number, { instructorId: string | null; note?: string }>; summary: string } {
  const raw = (input ?? {}) as { assignments?: unknown; summary?: unknown };
  const picks = new Map<number, { instructorId: string | null; note?: string }>();
  const list = Array.isArray(raw.assignments) ? raw.assignments : [];
  for (const item of list) {
    const a = (item ?? {}) as { n?: unknown; instructorId?: unknown; note?: unknown };
    const n = Number(a.n);
    if (!Number.isInteger(n)) continue;
    let instructorId: string | null = null;
    if (typeof a.instructorId === "string" && a.instructorId.trim()) {
      const key = a.instructorId.trim();
      const match =
        instructors.find((i) => i.id === key) ??
        instructors.find((i) => i.name.trim().toLowerCase() === key.toLowerCase());
      instructorId = match?.id ?? null;
    }
    picks.set(n, {
      instructorId,
      note: typeof a.note === "string" && a.note.trim() ? a.note.trim() : undefined,
    });
  }
  return { picks, summary: typeof raw.summary === "string" ? raw.summary.trim() : "" };
}

/**
 * Belt-and-braces pass over the model's output. The hard rules are the ones an
 * owner would notice immediately and lose trust over — a wrong assignment is
 * worse than an empty one, so anything that breaks a rule is cleared and
 * flagged in the summary rather than quietly shipped.
 */
export function enforceHardRules(
  assignments: ScheduleAssignment[],
  instructors: Instructor[],
  submissions: AvailabilitySubmission[],
  weeks: Map<string, number>
): string[] {
  const problems: string[] = [];
  const kept: ScheduleAssignment[] = [];
  const perWeek = new Map<string, number>(); // `${instructorId}|${week}`

  const clear = (a: ScheduleAssignment, why: string) => {
    problems.push(`${a.instructorName} on ${a.date} (${why})`);
    a.instructorId = null;
    a.instructorName = null;
    a.note = why;
  };

  for (const a of assignments) {
    if (!a.instructorId) continue;

    const instructor = instructors.find((i) => i.id === a.instructorId);
    const submission = submissions.find((s) => s.instructor_id === a.instructorId);
    const week = weeks.get(a.date);

    if (!instructor || !submission) {
      clear(a, "hadn't filled out their availability");
      continue;
    }

    // Same check the dashboard and the gap filler use: formats compared
    // loosely, and windows merged across "every week" and this week.
    const why = unavailableReason(instructor, submission, a, week);
    if (why) {
      clear(a, why === "not available then" ? "wasn't available at that time" : why);
      continue;
    }

    if (kept.some((o) => o.instructorId === a.instructorId && overlaps(o, a))) {
      clear(a, "double-booked");
      continue;
    }

    const cap = submission.max_per_week;
    const weekKey = `${a.instructorId}|${week}`;
    if (cap != null && (perWeek.get(weekKey) ?? 0) >= cap) {
      clear(a, `over their ${cap}-a-week limit`);
      continue;
    }
    perWeek.set(weekKey, (perWeek.get(weekKey) ?? 0) + 1);
    kept.push(a);
  }

  return problems;
}
