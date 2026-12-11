"use client";

import { useMemo, useState } from "react";
import type { AvailabilitySubmission, AvailabilitySlot } from "@/lib/types";
import { isPerWeek } from "@/lib/types";
import {
  DAYS,
  DAY_LABELS,
  dayOfDate,
  formatDateShort,
  formatTime,
  monthLabel,
  weeksInMonth,
  type Day,
} from "@/lib/period";
import { studioHoursLabel, type StudioHours } from "@/lib/studio";
import {
  CATEGORIES,
  CATEGORY_PLURAL,
  categoryOf,
  categoryMap,
  type Category,
} from "@/lib/categories";
import { addRange, covers, subtractRange } from "@/lib/availability";
import { formatKey } from "@/lib/eligibility";
import SiteHeader from "@/components/SiteHeader";
import {
  Badge,
  Button,
  Card,
  Input,
  Logo,
  Note,
  SectionHeader,
  Textarea,
} from "@/components/ui";

type Range = { start: string; end: string };
/** One class on the studio's weekly timetable. */
type TimetableClass = { day: string; start: string; end: string; format: string };
type DayMap = Record<Day, Range[]>;

/** A window that ends at or before it starts (or is half empty) can't be used. */
function isBadRange(r: Range): boolean {
  return !r.start || !r.end || r.end <= r.start;
}

function countBadRanges(map: DayMap): number {
  return DAYS.reduce((n, d) => n + map[d].filter(isBadRange).length, 0);
}

/** Turning a day on offers the studio's full opening hours for it. */
function studioRanges(studioHours: StudioHours, day: Day): Range[] {
  return [{ ...studioHours[day] }];
}

/** Every day of the week, filled with the studio's open hours. */
function fullStudioWeek(days: Day[], studioHours: StudioHours): DayMap {
  const map = emptyDayMap();
  for (const day of days) map[day] = studioRanges(studioHours, day);
  return map;
}

function emptyDayMap(): DayMap {
  return Object.fromEntries(DAYS.map((d) => [d, [] as Range[]])) as DayMap;
}

function cloneDayMap(map: DayMap): DayMap {
  return Object.fromEntries(
    DAYS.map((d) => [d, map[d].map((r) => ({ ...r }))])
  ) as DayMap;
}

function countRanges(map: DayMap): number {
  return DAYS.reduce((n, d) => n + map[d].length, 0);
}

/** Slots for one week (or the repeating pattern) → per-weekday buckets. */
function toDayMap(slots: AvailabilitySlot[]): DayMap {
  const map = emptyDayMap();
  for (const slot of slots) {
    if (map[slot.day]) {
      map[slot.day].push({
        start: slot.start.slice(0, 5),
        end: slot.end.slice(0, 5),
      });
    }
  }
  return map;
}

/* ---------------------------------------------------------------------------
   One week's (or the repeating pattern's) seven day rows.
--------------------------------------------------------------------------- */

function DayScheduleEditor({
  value,
  onChange,
  days,
  dateFor,
  studioHours,
  timetable,
  exact,
}: {
  value: DayMap;
  onChange: (next: DayMap) => void;
  /** Which weekdays to show — a partial week doesn't have all seven. */
  days: Day[];
  /** Optional real date to show beside each day, in per-week mode. */
  dateFor?: (day: Day) => string | undefined;
  studioHours: StudioHours;
  /** Classes to offer as one-tap chips (already limited to what they cover). */
  timetable: TimetableClass[];
  /** Show the raw time-range editor instead of class chips. */
  exact: boolean;
}) {
  function setRanges(day: Day, ranges: Range[]) {
    onChange({ ...value, [day]: ranges });
  }

  return (
    <div className="divide-y divide-mist/30">
      {days.map((day) => {
        const ranges = value[day];
        const on = ranges.length > 0;
        const date = dateFor?.(day);
        const dayClasses = timetable.filter((c) => c.day === day);

        if (!exact) {
          return (
            <div key={day} className="px-6 py-4">
              <span className="text-sm font-medium text-ink">
                {DAY_LABELS[day]}
                {date && (
                  <span className="ml-2 text-xs font-light text-sage">{date}</span>
                )}
              </span>
              {dayClasses.length === 0 ? (
                <p className="mt-1 text-xs font-light text-sage">
                  No classes this day.
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {dayClasses.length > 1 && (() => {
                    const all = dayClasses.every((c) =>
                      ranges.some((r) => covers(r, c.start, c.end))
                    );
                    return (
                      <button
                        type="button"
                        aria-pressed={all}
                        onClick={() =>
                          setRanges(
                            day,
                            all
                              ? []
                              : dayClasses.reduce(
                                  (acc, c) => addRange(acc, c.start, c.end),
                                  ranges
                                )
                          )
                        }
                        className={`min-h-[2.5rem] rounded-full border border-dashed px-4 py-2 text-sm transition-all duration-200 ${
                          all
                            ? "border-clay text-clay"
                            : "border-mist bg-white text-sage hover:border-sage hover:text-ink"
                        }`}
                      >
                        {all ? "Clear day" : "All day"}
                      </button>
                    );
                  })()}
                  {dayClasses.map((c) => {
                    const picked = ranges.some((r) => covers(r, c.start, c.end));
                    return (
                      <button
                        key={`${c.start}-${c.end}-${c.format}`}
                        type="button"
                        aria-pressed={picked}
                        onClick={() =>
                          setRanges(
                            day,
                            picked
                              ? subtractRange(ranges, c.start, c.end)
                              : addRange(ranges, c.start, c.end)
                          )
                        }
                        className={`min-h-[2.5rem] rounded-full border px-4 py-2 text-sm transition-all duration-200 ${
                          picked
                            ? "border-clay bg-clay text-shell shadow-sm"
                            : "border-mist bg-white text-fern hover:border-sage hover:text-ink"
                        }`}
                      >
                        {formatTime(c.start)} {c.format}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        return (
          <div key={day} className="px-6 py-4">
            <div className="flex items-center justify-between gap-4">
              <span
                className={`text-sm font-medium transition-colors ${
                  on ? "text-ink" : "text-sage"
                }`}
              >
                {DAY_LABELS[day]}
                {date && (
                  <span className="ml-2 text-xs font-light text-sage">
                    {date}
                  </span>
                )}
                <span className="mt-0.5 block text-xs font-light text-sage">
                  Studio open {studioHoursLabel(studioHours, day)}
                </span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={`Available on ${DAY_LABELS[day]}${date ? ` ${date}` : ""}`}
                onClick={() => setRanges(day, on ? [] : studioRanges(studioHours, day))}
                className="-m-2 flex h-10 shrink-0 items-center justify-center p-2"
              >
                <span
                  className={`relative block h-6 w-11 rounded-full transition-colors duration-200 ${
                    on ? "bg-sage" : "bg-mist/60"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                      on ? "translate-x-[1.375rem]" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>
            </div>

            {on && (
              <div className="mt-3 space-y-2">
                {ranges.map((range, i) => (
                  <div key={i}>
                    <div className="flex items-center gap-2">
                      <Input
                        type="time"
                        value={range.start}
                        onChange={(e) =>
                          setRanges(
                            day,
                            ranges.map((r, idx) =>
                              idx === i ? { ...r, start: e.target.value } : r
                            )
                          )
                        }
                        className="min-w-0 flex-1 py-2 sm:w-32 sm:flex-none"
                        aria-label={`${DAY_LABELS[day]} start time`}
                      />
                      <span className="text-sm font-light text-sage">to</span>
                      <Input
                        type="time"
                        value={range.end}
                        onChange={(e) =>
                          setRanges(
                            day,
                            ranges.map((r, idx) =>
                              idx === i ? { ...r, end: e.target.value } : r
                            )
                          )
                        }
                        className="min-w-0 flex-1 py-2 sm:w-32 sm:flex-none"
                        aria-label={`${DAY_LABELS[day]} end time`}
                        aria-invalid={isBadRange(range)}
                      />
                      {ranges.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setRanges(day, ranges.filter((_, idx) => idx !== i))
                          }
                          aria-label="Remove this time range"
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-sage transition-colors hover:text-[#a4442c]"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    {isBadRange(range) && (
                      <p className="mt-1 text-xs text-[#a4442c]">
                        {!range.start || !range.end
                          ? "Add both a start and an end time."
                          : "This ends before it starts — check the times."}
                      </p>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setRanges(day, [...ranges, { ...studioHours[day] }])
                  }
                  className="py-2 text-sm font-medium text-clay transition-opacity hover:opacity-70"
                >
                  + Add another window
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------------- */

export default function IntakeForm({
  token,
  periodStart,
  name,
  formatsTaught,
  studioFormats,
  timetable,
  existing,
  studioHours,
}: {
  token: string;
  periodStart: string;
  name: string;
  formatsTaught: string[];
  /** What the studio runs, with the category each format belongs to. */
  studioFormats: { format: string; category: string }[];
  /** The weekly timetable, offered as tappable classes. */
  timetable: TimetableClass[];
  existing: AvailabilitySubmission | null;
  studioHours: StudioHours;
}) {
  const weeks = useMemo(() => weeksInMonth(periodStart), [periodStart]);

  const existingSlots = existing?.available_slots ?? [];
  const startedPerWeek = isPerWeek(existingSlots);

  // Two independent drafts, so ticking the box back and forth never destroys
  // work: the repeating pattern and the per-week one both stay in state.
  const [repeatsWeekly, setRepeatsWeekly] = useState(!startedPerWeek);
  const [weekly, setWeekly] = useState<DayMap>(() =>
    startedPerWeek ? emptyDayMap() : toDayMap(existingSlots)
  );
  const [byWeek, setByWeek] = useState<DayMap[]>(() =>
    weeks.map((_, i) =>
      startedPerWeek
        ? toDayMap(existingSlots.filter((s) => s.week === i + 1))
        : emptyDayMap()
    )
  );
  const [activeWeek, setActiveWeek] = useState(0);

  // Tapping classes is the default. Anyone whose saved hours don't line up
  // with the timetable (or who just wants control) gets the raw hours editor.
  const [exact, setExact] = useState(() => {
    if (timetable.length === 0) return true;
    const saved = existingSlots.map((s) => ({
      ...s,
      start: s.start.slice(0, 5),
      end: s.end.slice(0, 5),
    }));
    return saved.some(
      (s) =>
        !timetable.some(
          (c) => c.day === s.day && s.start <= c.start && s.end >= c.end
        )
    );
  });

  const [formats, setFormats] = useState<string[]>(formatsTaught);
  const [customFormat, setCustomFormat] = useState("");
  const [minPerWeek, setMinPerWeek] = useState(
    existing?.min_per_week != null ? String(existing.min_per_week) : ""
  );
  const [maxPerWeek, setMaxPerWeek] = useState(
    existing?.max_per_week != null ? String(existing.max_per_week) : ""
  );
  const [preferences, setPreferences] = useState(existing?.preferences ?? "");
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">(
    "idle"
  );
  const [error, setError] = useState("");

  // Everything the studio runs, plus anything already on this person's profile,
  // grouped by category. One person, one list — the categories are only here to
  // make a long mixed list easier to read.
  const formatCategories = categoryMap(studioFormats);
  const allOptions = [
    ...new Set([...studioFormats.map((f) => f.format), ...formats]),
  ].sort();
  const grouped = CATEGORIES.map((c) => ({
    category: c,
    options: allOptions.filter((f) => categoryOf(formatCategories, f) === c),
  })).filter((g) => g.options.length > 0);
  const showGroupHeadings = grouped.length > 1;

  /** Switching to per-week seeds every week from the repeating pattern, so
   *  they only have to change the week that's actually different. */
  function setMode(weekly_: boolean) {
    if (!weekly_ && byWeek.every((w) => countRanges(w) === 0)) {
      setByWeek(weeks.map(() => cloneDayMap(weekly)));
    }
    setRepeatsWeekly(weekly_);
  }

  function copyWeekToAll(from: number) {
    setByWeek((prev) => prev.map(() => cloneDayMap(prev[from])));
  }

  function toggleFormat(format: string) {
    setFormats((prev) =>
      prev.includes(format) ? prev.filter((f) => f !== format) : [...prev, format]
    );
  }

  function addCustomFormat() {
    const typed = customFormat.trim().replace(/\s+/g, " ");
    if (!typed) return;
    // "reformer" should tick the studio's own "Reformer", not add a second one.
    const value = allOptions.find((f) => formatKey(f) === formatKey(typed)) ?? typed;
    if (!formats.some((f) => formatKey(f) === formatKey(value))) {
      setFormats((prev) => [...prev, value]);
    }
    setCustomFormat("");
  }

  // Chips only offer what this person says they cover; with nothing ticked
  // yet, show everything rather than an empty list.
  const offered =
    formats.length > 0
      ? timetable.filter((c) =>
          formats.some((f) => formatKey(f) === formatKey(c.format))
        )
      : timetable;

  const totalRanges = repeatsWeekly
    ? countRanges(weekly)
    : byWeek.reduce((n, w) => n + countRanges(w), 0);
  const badRanges = repeatsWeekly
    ? countBadRanges(weekly)
    : byWeek.reduce((n, w) => n + countBadRanges(w), 0);
  // In class-tapping mode, count classes rather than merged time windows.
  const pickedIn = (map: DayMap, days: Day[]) =>
    offered.filter(
      (c) =>
        days.includes(c.day as Day) &&
        map[c.day as Day]?.some((r) => covers(r, c.start, c.end))
    ).length;
  const pickedClasses = repeatsWeekly
    ? pickedIn(weekly, DAYS.slice())
    : byWeek.reduce(
        (n, w, i) => n + pickedIn(w, [...new Set(weeks[i].dates.map(dayOfDate))]),
        0
      );
  const limitsClash =
    minPerWeek !== "" && maxPerWeek !== "" && Number(minPerWeek) > Number(maxPerWeek);
  const blocker =
    totalRanges === 0
      ? exact
        ? "Turn on at least one day first."
        : "Pick at least one class first."
      : badRanges > 0
        ? `Fix the time${badRanges === 1 ? "" : "s"} marked in red first.`
        : limitsClash
          ? "Your fewest classes a week is more than your most."
          : "";

  async function submit() {
    setStatus("saving");
    setError("");

    const availableSlots: AvailabilitySlot[] = repeatsWeekly
      ? DAYS.flatMap((day) =>
          weekly[day].map((r) => ({ day, start: r.start, end: r.end }))
        )
      : byWeek.flatMap((map, i) =>
          DAYS.flatMap((day) =>
            map[day].map((r) => ({
              day,
              start: r.start,
              end: r.end,
              week: i + 1,
            }))
          )
        );

    try {
      const res = await fetch("/api/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          periodStart,
          availableSlots,
          preferences,
          formatsTaught: formats,
          minPerWeek,
          maxPerWeek,
        }),
      });

      if (res.ok) {
        setStatus("done");
        window.scrollTo({ top: 0 });
        return;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Something went wrong — please try again.");
    } catch {
      // Dropped signal on a phone, usually. Nothing they entered is lost.
      setError(
        "Couldn't reach the studio's site — check your connection and press Submit again. Your answers are still here."
      );
    }
    setStatus("error");
  }

  /* --- Thank-you state --------------------------------------------------- */

  if (status === "done") {
    return (
      <>
        <SiteHeader href={null} subtitle="Availability" />
        <main className="mx-auto max-w-xl px-4 py-20 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-mist/30 text-3xl text-fern">
            ✓
          </div>
          <h1 className="mt-6 text-3xl font-light tracking-tight text-ink">
            Thanks, {name.split(" ")[0]}
          </h1>
          <p className="mt-3 text-base font-light leading-relaxed text-fern">
            Your availability for {monthLabel(periodStart)} is in. The studio
            will build the schedule and let you know once it&apos;s set.
          </p>
          <Button
            variant="secondary"
            className="mt-8"
            onClick={() => setStatus("idle")}
          >
            Change my answers
          </Button>
        </main>
      </>
    );
  }

  /* --- Form -------------------------------------------------------------- */

  const week = weeks[activeWeek];
  const weekDays = week ? [...new Set(week.dates.map(dayOfDate))] : DAYS.slice();

  return (
    <>
      <SiteHeader href={null} subtitle="Availability" />

      <div className="bg-[radial-gradient(120%_140%_at_50%_-40%,#FEFAE0_0%,#FAF8F3_60%)]">
        <div className="mx-auto max-w-2xl px-4 py-12 text-center sm:px-6">
          <Logo size={64} withWordmark={false} />
          <p className="eyebrow mt-5 text-sand">{monthLabel(periodStart)}</p>
          <h1 className="mt-2 text-3xl font-light tracking-tight text-ink md:text-4xl">
            Hi {name.split(" ")[0]}
          </h1>
          <p className="mx-auto mt-3 max-w-md text-base font-light leading-relaxed text-fern">
            Tell us when you&apos;re free in {monthLabel(periodStart)} and anything we should keep
            in mind. It takes about a minute — you can come back and change it
            any time before the schedule goes out.
          </p>
        </div>
      </div>

      <main className="mx-auto max-w-2xl space-y-6 px-4 pb-16 sm:px-6">
        {existing && (
          <Note tone="sage">
            You already sent availability for {monthLabel(periodStart)} — this
            form is pre-filled with it. Submitting again replaces it.
          </Note>
        )}

        {/* --- What they teach --- */}
        <Card>
          <SectionHeader
            title="What do you cover?"
            description="Tap every class and shift you're happy to take."
          />
          <div className="px-6 py-5">
            <div className="space-y-4">
              {grouped.map(({ category, options }) => (
                <div key={category}>
                  {showGroupHeadings && (
                    <p className="eyebrow mb-2 text-sage">
                      {CATEGORY_PLURAL[category as Category]}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {options.map((format) => {
                      const on = formats.includes(format);
                      return (
                        <button
                          key={format}
                          type="button"
                          onClick={() => toggleFormat(format)}
                          aria-pressed={on}
                          className={`min-h-[2.5rem] rounded-full border px-4 py-2 text-sm transition-all duration-200 ${
                            on
                              ? "border-clay bg-clay text-shell shadow-sm"
                              : "border-mist bg-white text-fern hover:border-sage hover:text-ink"
                          }`}
                        >
                          {format}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {grouped.length === 0 && (
                <p className="text-sm font-light text-sage">
                  The studio hasn&apos;t listed what it runs yet — add yours
                  below.
                </p>
              )}
            </div>

            <div className="mt-4 flex gap-2">
              <Input
                value={customFormat}
                onChange={(e) => setCustomFormat(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomFormat();
                  }
                }}
                placeholder="Something else you cover"
              />
              <Button
                variant="secondary"
                onClick={addCustomFormat}
                disabled={!customFormat.trim()}
              >
                Add
              </Button>
            </div>
          </div>
        </Card>

        {/* --- Availability --- */}
        <Card>
          <SectionHeader
            title="When are you free?"
            description="Turn on the days you can work and set the hours you're around."
          />

          {/* The shortcut: most people keep the same days all month. */}
          <label className="flex cursor-pointer items-start gap-3 border-b border-mist/40 bg-paper/60 px-6 py-4">
            <input
              type="checkbox"
              checked={repeatsWeekly}
              onChange={(e) => setMode(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer rounded border-mist accent-[#BC6C24]"
            />
            <span>
              <span className="block text-sm font-medium text-ink">
                My days are the same every week
              </span>
              <span className="mt-0.5 block text-xs font-light leading-relaxed text-fern">
                Fill it in once and we&apos;ll use it for all{" "}
                {weeks.length} weeks of {monthLabel(periodStart)}. Untick if some
                weeks are different.
              </span>
            </span>
          </label>

          {timetable.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist/40 px-6 py-3">
              <span className="text-sm font-light text-fern">
                {exact
                  ? "Setting exact hours."
                  : "Tap every class you can take."}
              </span>
              <button
                type="button"
                onClick={() => setExact((v) => !v)}
                className="py-1.5 text-sm font-medium text-clay transition-opacity hover:opacity-70"
              >
                {exact ? "Pick from the class list" : "Set exact hours instead"}
              </button>
            </div>
          )}

          {repeatsWeekly ? (
            <>
              <div className="flex justify-end px-6 pt-4">
                <button
                  type="button"
                  onClick={() => setWeekly(fullStudioWeek(DAYS.slice(), studioHours))}
                  className="py-2 text-sm font-medium text-clay transition-opacity hover:opacity-70"
                >
                  I&apos;m free whenever the studio is open
                </button>
              </div>
              <DayScheduleEditor
                value={weekly}
                onChange={setWeekly}
                days={DAYS.slice()}
                studioHours={studioHours}
                timetable={offered}
                exact={exact}
              />
            </>
          ) : (
            <>
              {/* Week picker — the count shows which weeks still need filling. */}
              <div className="flex gap-2 overflow-x-auto border-b border-mist/40 px-6 py-4">
                {weeks.map((w, i) => {
                  const filled = countRanges(byWeek[i]);
                  const active = i === activeWeek;
                  return (
                    <button
                      key={w.index}
                      type="button"
                      onClick={() => setActiveWeek(i)}
                      aria-current={active}
                      className={`shrink-0 rounded-xl border px-3.5 py-2 text-left transition-all duration-200 ${
                        active
                          ? "border-clay bg-clay/8 text-ink"
                          : "border-mist/60 bg-white text-fern hover:border-sage"
                      }`}
                    >
                      <span className="block text-sm font-medium">
                        Week {i + 1}
                      </span>
                      <span className="mt-0.5 block text-xs font-light text-sage">
                        {formatDateShort(w.dates[0])}–
                        {formatDateShort(w.dates[w.dates.length - 1])}
                      </span>
                      <span
                        className={`mt-1 block text-[0.6875rem] font-medium ${
                          filled > 0 ? "text-sage" : "text-sand"
                        }`}
                      >
                        {filled > 0 ? `${filled} window${filled === 1 ? "" : "s"}` : "Not set"}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 pt-4">
                <Badge tone="mist">
                  Editing week {activeWeek + 1} of {weeks.length}
                </Badge>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <button
                    type="button"
                    onClick={() =>
                      setByWeek((prev) =>
                        prev.map((w, i) =>
                          i === activeWeek ? fullStudioWeek(weekDays, studioHours) : w
                        )
                      )
                    }
                    className="py-1.5 text-sm font-medium text-clay transition-opacity hover:opacity-70"
                  >
                    Free all open hours
                  </button>
                  <button
                    type="button"
                    onClick={() => copyWeekToAll(activeWeek)}
                    className="py-1.5 text-sm font-medium text-clay transition-opacity hover:opacity-70"
                  >
                    Copy to all {weeks.length} weeks
                  </button>
                </div>
              </div>

              <DayScheduleEditor
                value={byWeek[activeWeek]}
                onChange={(next) =>
                  setByWeek((prev) =>
                    prev.map((w, i) => (i === activeWeek ? next : w))
                  )
                }
                days={weekDays}
                dateFor={(day) => {
                  const date = week?.dates.find((d) => dayOfDate(d) === day);
                  return date ? formatDateShort(date) : undefined;
                }}
                studioHours={studioHours}
                timetable={offered}
                exact={exact}
              />
            </>
          )}
        </Card>

        {/* --- How much they want to work --- */}
        <Card>
          <SectionHeader
            title="How much would you like to work?"
            description="Optional. Per week, across classes and shifts. Leave blank for no preference."
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3 px-6 py-5">
            <span className="text-sm font-light text-fern">I&apos;d like at least</span>
            <Input
              type="number"
              min={0}
              max={40}
              inputMode="numeric"
              value={minPerWeek}
              onChange={(e) => setMinPerWeek(e.target.value)}
              className="w-20 py-2"
              aria-label="Fewest classes per week"
              placeholder="any"
            />
            <span className="text-sm font-light text-fern">and no more than</span>
            <Input
              type="number"
              min={0}
              max={40}
              inputMode="numeric"
              value={maxPerWeek}
              onChange={(e) => setMaxPerWeek(e.target.value)}
              className="w-20 py-2"
              aria-label="Most classes per week"
              placeholder="any"
            />
            <span className="text-sm font-light text-fern">a week.</span>
          </div>
        </Card>

        {/* --- Preferences --- */}
        <Card>
          <SectionHeader
            title="Anything else we should know?"
            description="Preferences go here — it's read alongside your availability when the schedule is drafted."
          />
          <div className="px-6 py-5">
            <Textarea
              rows={4}
              placeholder="e.g. I'd rather not do back-to-back classes, and mornings suit me best."
              value={preferences}
              onChange={(e) => setPreferences(e.target.value)}
            />
          </div>
        </Card>

        {error && <Note tone="alert">{error}</Note>}

        {/* Stays in reach at the bottom of a phone screen while scrolling. */}
        <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-mist/40 bg-shell/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
          <Button
            variant="primary"
            size="lg"
            onClick={submit}
            disabled={status === "saving" || blocker !== ""}
          >
            {status === "saving" ? "Sending…" : "Submit my availability"}
          </Button>
          <span className="text-sm font-light text-sage">
            {blocker ||
              (exact
                ? `${totalRanges} time window${totalRanges === 1 ? "" : "s"} picked`
                : `${pickedClasses} class${pickedClasses === 1 ? "" : "es"} picked${repeatsWeekly ? " each week" : " this month"}`)}
          </span>
        </div>
      </main>
    </>
  );
}
