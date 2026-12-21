import { personPattern } from "./rotation.ts";
import { validateSchedule } from "./validator.ts";
import type { WorkGroup } from "./groups.ts";
import type { Preferences, Schedule, Shift, StaffStats } from "./types.ts";
import { shiftKey } from "./types.ts";

export interface NormFillResult {
  schedule: Schedule;
  /** Câte ture noi au fost adăugate (net). */
  added: number;
  /** Persoanele care au rămas sub normă (nu s-a găsit nicio zi validă). */
  remaining: { name: string; diff: number }[];
}

const MAX_CANDIDATE_CHECKS = 80;

type Slot = 0 | 1 | 2; // 0 liber, 1 Z, 2 N

/**
 * Reașază rândul unei persoane (12h: Z/N) cu programare dinamică: alege cea mai bună combinație
 * de ture care respectă repausul (Z fără Z lângă, N cu 2 zile libere), zilele blocate (C/L/R),
 * indisponibilitățile, acoperirea maximă a celorlalți și limita de nopți pe săptămână.
 * Prioritate: cât mai multe ture până la normă; apoi zilele unde acoperirea e sub minim;
 * apoi cât mai puține schimbări față de programul existent.
 */
function replanPerson(
  year: number,
  month: number,
  row: (Slot | "lock")[],
  current: Slot[],
  others: { d: number; n: number; minD: number; maxD: number; minN: number; maxN: number }[],
  unavailable: Set<number>,
  start: [Slot, Slot], // zilele -2, -1 din luna anterioară
  target: { z: number; n: number },
  weeklyNights: number,
  /** Ture fixate (📌): ziua rămâne exact cu tura dată. */
  forced: (Slot | null)[],
): Slot[] | null {
  const days = row.length;
  const Zc = target.z + 1;
  const Nc = target.n + 1;
  const W = weeklyNights + 1;
  const size = Zc * Nc * 9 * W;
  const idx = (z: number, n: number, p2: number, p1: number, w: number) =>
    ((((z * Nc + n) * 3 + p2) * 3 + p1) * W + w);
  const NEG = -1e9;
  let dp = new Float64Array(size).fill(NEG);
  const parents: Int32Array[] = [];
  const choices: Int8Array[] = [];
  dp[idx(0, 0, start[0], start[1], 0)] = 0;

  for (let day = 0; day < days; day++) {
    const next = new Float64Array(size).fill(NEG);
    const parent = new Int32Array(size).fill(-1);
    const choice = new Int8Array(size);
    const isMonday = new Date(year, month, day + 1).getDay() === 1;
    const o = others[day];
    for (let z = 0; z < Zc; z++)
      for (let n = 0; n < Nc; n++)
        for (let p2 = 0; p2 < 3; p2++)
          for (let p1 = 0; p1 < 3; p1++)
            for (let w = 0; w < W; w++) {
              const from = idx(z, n, p2, p1, w);
              const base = dp[from];
              if (base <= NEG / 2) continue;
              const wBase = isMonday ? 0 : w;
              for (const slot of [0, 1, 2] as const) {
                if (forced[day] !== null && slot !== forced[day]) continue;
                let nz = z;
                let nn = n;
                let nw = wBase;
                let score = base;
                if (slot !== 0) {
                  if (row[day] === "lock" || unavailable.has(day + 1)) continue;
                  if (slot === 1) {
                    if (p1 === 1 || p1 === 2 || p2 === 2) continue;
                    if (o.d + 1 > o.maxD || z + 1 >= Zc) continue;
                    nz = z + 1;
                    score += 1000 + (o.d < o.minD ? 20 : 0);
                  } else {
                    if (p1 === 2 || p2 === 2) continue;
                    if (o.n + 1 > o.maxN || n + 1 >= Nc || wBase + 1 > weeklyNights) continue;
                    nn = n + 1;
                    nw = wBase + 1;
                    score += 1000 + (o.n < o.minN ? 20 : 0);
                  }
                }
                if (slot === current[day]) score += 1; // cât mai puține schimbări
                const to = idx(nz, nn, p1, slot, nw);
                if (score > next[to]) {
                  next[to] = score;
                  parent[to] = from;
                  choice[to] = slot;
                }
              }
            }
    dp = next;
    parents.push(parent);
    choices.push(choice);
  }

  let best = -1;
  let bestScore = NEG;
  for (let i = 0; i < size; i++) {
    if (dp[i] > bestScore) {
      bestScore = dp[i];
      best = i;
    }
  }
  if (best < 0) return null;
  const result: Slot[] = new Array(days).fill(0);
  let state = best;
  for (let day = days - 1; day >= 0; day--) {
    result[day] = choices[day][state] as Slot;
    state = parents[day][state];
  }
  return result;
}


/** Turele pe care o persoană fără model fix le poate primi, în ordinea priorității (după nevoie). */
function candidateShifts(group: WorkGroup, stats: StaffStats): Shift[] {
  const rules = group.rules;
  const nightsLeft = group.rules.hasNights && stats.n < stats.targetNights;
  const dayTarget = Math.max(0, stats.targetShifts - stats.targetNights);
  const daysDone = stats.z + stats.t1;
  const dayFirst = daysDone < dayTarget;
  const dayShifts: Shift[] = rules.shiftHours === 8 ? ["T1"] : ["Z"];
  if (rules.shiftHours === 8 && (rules.weekdayAfternoonMax > 0 || rules.weekendAfternoonMax > 0)) {
    dayShifts.push("T2");
  }
  const night: Shift[] = nightsLeft ? [rules.shiftHours === 8 ? "T3" : "N"] : [];
  return dayFirst ? [...dayShifts, ...night] : [...night, ...dayShifts];
}

function cellWarningCount(cellWarnings: Record<string, string[]>, staffId: string): number {
  const prefix = `${staffId}:`;
  let total = 0;
  for (const [key, list] of Object.entries(cellWarnings)) {
    if (key.startsWith(prefix)) total += list.length;
  }
  return total;
}

/**
 * „Completează norma”: pentru fiecare persoană sub normă adaugă ture în zilele libere, doar acolo
 * unde nu încalcă repausul, indisponibilitățile sau acoperirea maximă. Nu mută și nu șterge nimic.
 * Persoanele cu model fix (Z Z liber liber, rotații T1/T2/T3) sunt sărite.
 */
export function fillNorm(
  year: number,
  month: number,
  schedule: Schedule,
  groups: WorkGroup[],
  prefs: Preferences,
  previous: Schedule = {},
  following: Schedule = {},
): NormFillResult {
  const next: Schedule = { ...schedule };
  let added = 0;
  const remaining: { name: string; diff: number }[] = [];
  const days = new Date(year, month + 1, 0).getDate();

  for (const group of groups) {
    if (group.staff.length === 0) continue;
    const validate = () =>
      validateSchedule(year, month, next, group.staff, prefs, group.rules, previous, following);
    let current = validate();
    const stuck = new Set<string>();

    for (let guard = 0; guard < 200; guard++) {
      // Cea mai deficitară persoană care încă poate primi ture.
      const needy = group.staff
        .filter(
          (m) =>
            !stuck.has(m.id) &&
            !personPattern(group.rules, prefs[m.id]?.preferredShift ?? "any") &&
            (current.stats[m.id]?.diff ?? 0) < 0,
        )
        .sort((a, b) => current.stats[a.id].diff - current.stats[b.id].diff)[0];
      if (!needy) break;

      const stats = current.stats[needy.id];
      const unavailable = new Set(prefs[needy.id]?.unavailable ?? []);
      const before = cellWarningCount(current.cellWarnings, needy.id);
      const options: { day: number; shift: Shift; load: number }[] = [];
      for (const shift of candidateShifts(group, stats)) {
        for (let day = 0; day < days; day++) {
          if (next[shiftKey(needy.id, day)] || unavailable.has(day + 1)) continue;
          const cov = current.dayCoverage[day];
          const load =
            shift === "Z" || shift === "T1"
              ? cov.d - cov.maxD
              : shift === "T2"
                ? cov.t2 - cov.maxT2
                : cov.n - cov.maxN;
          if (load >= 0) continue; // acoperirea maximă e deja atinsă
          // Zilele cu cea mai mică acoperire (față de maxim) primele; la egalitate, după nevoie.
          const coverage = shift === "Z" || shift === "T1" ? cov.d - cov.minD : shift === "T2" ? cov.t2 - cov.minT2 : cov.n - cov.minN;
          options.push({ day, shift, load: coverage * 100 + day });
        }
      }
      options.sort((a, b) => a.load - b.load);

      let placed = false;
      for (const option of options.slice(0, MAX_CANDIDATE_CHECKS)) {
        const key = shiftKey(needy.id, option.day);
        next[key] = option.shift;
        const trial = validate();
        const ok =
          cellWarningCount(trial.cellWarnings, needy.id) <= before &&
          (trial.stats[needy.id].diff ?? 0) > stats.diff;
        if (ok) {
          current = trial;
          added++;
          placed = true;
          break;
        }
        delete next[key];
      }
      if (!placed) stuck.add(needy.id);
    }

    // Etapa 2 (format 12h): persoanele rămase sub normă își reașază rândul prin programare
    // dinamică (mută turele proprii ca să încapă încă una), doar dacă nu apar avertismente noi.
    if (group.rules.shiftHours === 12) {
      const order = group.staff
        .filter(
          (m) =>
            !personPattern(group.rules, prefs[m.id]?.preferredShift ?? "any") &&
            (current.stats[m.id]?.diff ?? 0) < 0,
        )
        .sort((a, b) => current.stats[a.id].diff - current.stats[b.id].diff);
      for (const m of order) {
        const stats = current.stats[m.id];
        const slotOf = (v: string | undefined): Slot => (v === "Z" ? 1 : v === "N" ? 2 : 0);
        const row = Array.from({ length: days }, (_, d) => {
          const v = next[shiftKey(m.id, d)];
          return v === "C" || v === "BO" || v === "CFP" || v === "L" || v === "R" ? ("lock" as const) : slotOf(v);
        });
        const cur = row.map((v) => (v === "lock" ? (0 as Slot) : v)) as Slot[];
        const others = current.dayCoverage.map((c, d) => ({
          d: c.d - (cur[d] === 1 ? 1 : 0),
          n: c.n - (cur[d] === 2 ? 1 : 0),
          minD: c.minD,
          maxD: c.maxD,
          minN: c.minN,
          maxN: c.maxN,
        }));
        const prevDays = new Date(year, month, 0).getDate();
        const startSlot = (back: number): Slot => slotOf(previous[shiftKey(m.id, prevDays - back)]);
        const dayTarget = Math.max(0, stats.targetShifts - stats.targetNights);
        const pins = new Set(prefs[m.id]?.pinned ?? []);
        const forced = cur.map((v, d) => (pins.has(d + 1) && v !== 0 ? v : null));
        const plan = replanPerson(
          year,
          month,
          row,
          cur,
          others,
          new Set(prefs[m.id]?.unavailable ?? []),
          [startSlot(2), startSlot(1)],
          { z: dayTarget, n: group.rules.hasNights ? stats.targetNights : 0 },
          group.rules.weeklyNights,
          forced,
        );
        if (!plan) continue;
        const trialSchedule: Schedule = { ...next };
        let changed = 0;
        for (let d = 0; d < days; d++) {
          if (row[d] === "lock") continue;
          const key = shiftKey(m.id, d);
          const want = plan[d] === 1 ? "Z" : plan[d] === 2 ? "N" : undefined;
          if (trialSchedule[key] === want) continue;
          if (want) trialSchedule[key] = want;
          else delete trialSchedule[key];
          changed++;
        }
        if (changed === 0) continue;
        const trial = validateSchedule(year, month, trialSchedule, group.staff, prefs, group.rules, previous, following);
        const gained = Math.max(0, trial.stats[m.id].diff - stats.diff);
        if (trial.warnings.length <= current.warnings.length && gained > 0) {
          for (const k of Object.keys(next)) if (!(k in trialSchedule)) delete next[k];
          Object.assign(next, trialSchedule);
          added += gained / 12;
          current = trial;
        }
      }
    }

    for (const m of group.staff) {
      const diff = current.stats[m.id]?.diff ?? 0;
      if (diff < 0 && !personPattern(group.rules, prefs[m.id]?.preferredShift ?? "any")) {
        remaining.push({ name: m.name, diff });
      }
    }
  }
  return { schedule: next, added, remaining };
}

/** Câte persoane (fără model fix) sunt sub normă, pentru eticheta butonului. */
export function countUnderNorm(
  groups: WorkGroup[],
  prefs: Preferences,
  stats: Record<string, StaffStats>,
): number {
  let total = 0;
  for (const g of groups) {
    for (const m of g.staff) {
      if (personPattern(g.rules, prefs[m.id]?.preferredShift ?? "any")) continue;
      if ((stats[m.id]?.diff ?? 0) < 0) total++;
    }
  }
  return total;
}
