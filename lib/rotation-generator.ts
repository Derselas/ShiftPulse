import { holidayMapWithNextYear, isWorkday, monthDays } from "./holidays.ts";
import { HOLIDAY_Z_HOURS } from "./overtime.ts";
import { restConflicts, staffShiftReader } from "./rest-rules.ts";
import {
  absoluteDay,
  absoluteWeek,
  personPattern,
  positiveMod,
  rotationMode,
  type PersonPattern,
} from "./rotation.ts";
import { shiftKey, type Preferences, type Rules, type Schedule, type StaffMember } from "./types.ts";

/** Reguli de repaus pentru modelele fixe: Z consecutive (Z Z) și nopți consecutive (T3). */
export const PATTERN_REST_OPTIONS = {
  allowConsecutiveDays: true,
  allowConsecutiveNights: true,
} as const;

export interface PatternPlacement {
  year: number;
  month: number;
  staff: StaffMember[];
  prefs: Preferences;
  rules: Rules;
  previous: Schedule;
  following: Schedule;
  /** Programul în construcție; modelele se scriu aici. */
  out: Schedule;
}

/** Modelul fiecărei persoane (null = fără model fix). */
export function personPatterns(
  staff: StaffMember[],
  prefs: Preferences,
  rules: Rules,
): (PersonPattern | null)[] {
  return staff.map((m) => personPattern(rules, prefs[m.id]?.preferredShift ?? "any"));
}

/**
 * Pune în program modelele fixe (Z Z liber liber, blocuri T1/T2/T3) pentru persoanele indicate.
 * Programul depinde doar de calendar și de poziția persoanei, deci ciclul continuă între luni.
 */
export function placePatterns(ctx: PatternPlacement, people: number[]): void {
  const { year, month, staff, prefs, rules, previous, following, out } = ctx;
  const dates = monthDays(year, month);
  const previousDays = new Date(year, month, 0).getDate();
  const holidays = holidayMapWithNextYear(year);
  const workdays = dates.map((d) => isWorkday(d, holidays));
  const patterns = personPatterns(staff, prefs, rules);
  const restOptsFor = (pattern: PersonPattern) => ({
    shiftHours: rules.shiftHours,
    ...PATTERN_REST_OPTIONS,
    // Z N liber liber nu permite Z Z consecutiv.
    ...(pattern.type === "zNLL" ? { allowConsecutiveDays: false } : {}),
  });
  const read = (p: number) =>
    staffShiftReader(out, previous, following, staff[p].id, dates.length, previousDays);
  const free = (p: number, di: number) =>
    !out[shiftKey(staff[p].id, di)] && !prefs[staff[p].id]?.unavailable.includes(di + 1);

  // Decalarea grupelor: fiecare model are propriul contor, deci persoanele se împart echilibrat.
  const counters = new Map<string, number>();
  const phase = new Map<number, number>();
  for (const p of people) {
    const pattern = patterns[p];
    if (!pattern) continue;
    const key =
      pattern.type === "weekly" ? `w:${pattern.kinds.join(",")}` : pattern.type === "zNLL" ? "znll" : "zz";
    const seen = counters.get(key) ?? 0;
    counters.set(key, seen + 1);
    // Z Z liber liber: persoanele se decalează cu 2 zile (faze 0, 2, 1, 3), astfel încât două
    // persoane acoperă exact fiecare zi, iar patru persoane acoperă câte două pe zi.
    // Z N liber liber: faze 0, 1, 2, 3 — patru persoane acoperă exact o Z și o N în fiecare zi.
    phase.set(p, key === "zz" ? [0, 2, 1, 3][seen % 4] : key === "znll" ? seen % 4 : seen);
  }

  for (const p of people) {
    const pattern = patterns[p];
    if (!pattern) continue;
    const offset = phase.get(p) ?? 0;
    const restOpts = restOptsFor(pattern);
    dates.forEach((date, di) => {
      if (!free(p, di)) return;
      if (pattern.type === "zNLL") {
        const step = positiveMod(absoluteDay(date) + offset, 4);
        if (step > 1) return;
        const shift = step === 0 ? "Z" : "N";
        if (restConflicts(read(p), di, shift, restOpts).length > 0) return;
        out[shiftKey(staff[p].id, di)] = shift;
        return;
      }
      if (pattern.type === "twoOnTwoOff") {
        if (positiveMod(absoluteDay(date) + offset, 4) >= 2) return;
        if (restConflicts(read(p), di, "Z", restOpts).length > 0) return;
        out[shiftKey(staff[p].id, di)] = "Z";
        return;
      }
      if (!workdays[di]) return;
      const kinds = pattern.kinds;
      const shift = kinds[positiveMod(absoluteWeek(date) + offset, kinds.length)];
      if (restConflicts(read(p), di, shift, restOpts).length > 0) return;
      out[shiftKey(staff[p].id, di)] = shift;
    });
  }
}

/**
 * Generator pentru categoriile cu rotație strictă: toate persoanele urmează un model, iar
 * weekendurile și sărbătorile se acoperă cu Z (12h) suplimentar, în rotație echitabilă.
 */
export function generateRotationSchedule(
  year: number,
  month: number,
  pinnedOffDays: Schedule,
  staff: StaffMember[],
  prefs: Preferences,
  rules: Rules,
  previous: Schedule,
  following: Schedule,
  holidayHistory: Record<string, number>,
): Schedule {
  const out: Schedule = { ...pinnedOffDays };
  if (!rotationMode(rules) || staff.length === 0) return out;

  const ctx: PatternPlacement = { year, month, staff, prefs, rules, previous, following, out };
  placePatterns(
    ctx,
    staff.map((_, p) => p),
  );

  if (rotationMode(rules) === "zNLL") {
    fillZnllGaps(ctx);
    return out;
  }

  // Weekenduri și sărbători: Z (12h) suplimentar pentru persoanele cu model săptămânal.
  if (rotationMode(rules) !== "weekly") return out;
  const dates = monthDays(year, month);
  const previousDays = new Date(year, month, 0).getDate();
  const holidays = holidayMapWithNextYear(year);
  const patterns = personPatterns(staff, prefs, rules);
  const restOpts = { shiftHours: rules.shiftHours, ...PATTERN_REST_OPTIONS };
  const read = (p: number) =>
    staffShiftReader(out, previous, following, staff[p].id, dates.length, previousDays);
  const eligible = staff
    .map((_, p) => p)
    .filter((p) => patterns[p]?.type === "weekly");
  const count = staff.map(() => 0);
  const needed = Math.max(0, rules.weekendDayMin);
  dates.forEach((date, di) => {
    if (isWorkday(date, holidays)) return;
    const already = staff.filter((m) => out[shiftKey(m.id, di)] === "Z").length;
    for (let slot = already; slot < needed; slot++) {
      const candidates = eligible
        .filter(
          (p) =>
            !out[shiftKey(staff[p].id, di)] &&
            !prefs[staff[p].id]?.unavailable.includes(di + 1) &&
            restConflicts(read(p), di, "Z", restOpts).length === 0,
        )
        .sort(
          (a, b) =>
            (holidayHistory[staff[a].id] ?? 0) +
              count[a] * HOLIDAY_Z_HOURS -
              ((holidayHistory[staff[b].id] ?? 0) + count[b] * HOLIDAY_Z_HOURS) || a - b,
        );
      if (candidates.length === 0) break;
      const p = candidates[0];
      out[shiftKey(staff[p].id, di)] = "Z";
      count[p]++;
    }
  });

  return out;
}

/**
 * Z N liber liber: ciclul nu ține cont de concedii, liberele fixate sau zilele indisponibile, deci
 * pot rămâne nopți sau zile fără acoperire minimă. Aici golurile se umplu (întâi nopțile) cu
 * persoane libere în ziua respectivă, doar dacă repausul permite; cel mai puțin încărcate primele.
 * Ce nu se poate umple rămâne gol (validatorul îl semnalează).
 */
function fillZnllGaps(ctx: PatternPlacement): void {
  const { year, month, staff, prefs, rules, previous, following, out } = ctx;
  const dates = monthDays(year, month);
  const previousDays = new Date(year, month, 0).getDate();
  const holidays = holidayMapWithNextYear(year);
  const patterns = personPatterns(staff, prefs, rules);
  const restOpts = { shiftHours: rules.shiftHours, ...PATTERN_REST_OPTIONS, allowConsecutiveDays: false };
  const read = (p: number) =>
    staffShiftReader(out, previous, following, staff[p].id, dates.length, previousDays);
  const eligible = staff.map((_, p) => p).filter((p) => patterns[p]?.type === "zNLL");
  const hours = staff.map((m) =>
    dates.reduce((sum, _d, di) => sum + (["Z", "N"].includes(out[shiftKey(m.id, di)] ?? "") ? 12 : 0), 0),
  );

  for (const shift of ["N", "Z"] as const) {
    dates.forEach((date, di) => {
      const workday = isWorkday(date, holidays);
      const needed =
        shift === "N" ? rules.nightMin : workday ? rules.weekdayDayMin : rules.weekendDayMin;
      // Aceleași ture ca la validator: noaptea = N sau T3 (persoane fixe pe 8h), ziua = Z sau T1.
      const counts = (code: string | undefined) =>
        shift === "N" ? code === "N" || code === "T3" : code === "Z" || code === "T1";
      let have = staff.filter((m) => counts(out[shiftKey(m.id, di)])).length;
      while (have < needed) {
        const candidates = eligible
          .filter(
            (p) =>
              !out[shiftKey(staff[p].id, di)] &&
              !prefs[staff[p].id]?.unavailable.includes(di + 1) &&
              restConflicts(read(p), di, shift, restOpts).length === 0,
          )
          .sort((a, b) => hours[a] - hours[b] || a - b);
        if (candidates.length === 0) break;
        const p = candidates[0];
        out[shiftKey(staff[p].id, di)] = shift;
        hours[p] += 12;
        have++;
      }
    });
  }
}
