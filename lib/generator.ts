import {
  carryInPremium,
  holidayMapWithNextYear,
  isSpecialMoment,
  isWorkday,
  lookupPremiumHours,
  monthDays,
  monthPremiumTable,
  previousMonthPremium,
  weekKey,
} from "./holidays.ts";
import { computePersonNorm, countMonthWorkingDays, withNightCapacity } from "./norm.ts";
import { HOLIDAY_Z_HOURS, holidayDayIndexes } from "./overtime.ts";
import { rotationMode } from "./rotation.ts";
import { generateRotationSchedule } from "./rotation-generator.ts";
import { buildGroups } from "./groups.ts";
import { personPatterns, placePatterns } from "./rotation-generator.ts";
import {
  isWorkShift,
  restConflicts,
  shiftDurationHours,
  shortDayRestDays,
  shortNightRestDays,
  staffShiftReader,
} from "./rest-rules.ts";
import {
  shiftKey,
  type Preferences,
  type Rules,
  type Schedule,
  type StaffCategory,
  type StaffMember,
} from "./types.ts";

type WorkShift = "Z" | "N" | "T1" | "T2" | "T3";

function generateScheduleOnce(
  year: number,
  month: number,
  pinnedOffDays: Schedule,
  staff: StaffMember[],
  prefs: Preferences,
  rules: Rules,
  previous: Schedule = {},
  following: Schedule = {},
  /** Ore suplimentare de sărbători câștigate în lunile anterioare, pe persoană (pentru rotație). */
  holidayHistory: Record<string, number> = {},
  /** Dacă e dat, primește un scor al rezultatului (mai mic = mai bun): lipsuri de normă + goluri de acoperire. */
  scoreSink?: { score: number },
): Schedule {
  if (staff.length === 0) return { ...pinnedOffDays };
  rules = withNightCapacity(rules, staff, prefs, new Date(year, month + 1, 0).getDate());
  if (rotationMode(rules)) {
    return generateRotationSchedule(
      year,
      month,
      pinnedOffDays,
      staff,
      prefs,
      rules,
      previous,
      following,
      holidayHistory,
    );
  }

  const dates = monthDays(year, month);
  const previousDays = new Date(year, month, 0).getDate();
  const holidays = holidayMapWithNextYear(year);
  const premiumTable = monthPremiumTable(year, month);
  const workingDays = countMonthWorkingDays(dates, holidays);
  const workdays = dates.map((d) => isWorkday(d, holidays));
  const weekKeys = dates.map((d) => weekKey(d));
  // Format 8h cu sărbători legale pe Z (12h) în rotație: orele sunt suplimentare.
  const holidayZOn = Boolean(rules.holidayZOvertime) && rules.shiftHours === 8;
  const isHolidayDay = dates.map(() => false);
  if (holidayZOn) for (const i of holidayDayIndexes(year, month)) isHolidayDay[i] = true;
  const restOpts = {
    shiftHours: rules.shiftHours,
    allowConsecutiveDays: rules.allowConsecutiveDays,
  };
  // Excepție de repaus după noapte: activă doar în faza finală, pentru completarea normei.
  const shortRestOpts = { ...restOpts, allowShortNightRest: true };
  const shortRestEnabled = Boolean(rules.allowShortNightRest) && rules.hasNights;
  // Excepție după Z (Z Z consecutiv): doar la 12h, unde Z consecutive sunt altfel interzise.
  const shortDayOpts = { ...restOpts, allowShortDayRest: true };
  const shortDayEnabled =
    Boolean(rules.allowShortDayRest) && rules.shiftHours === 12 && !rules.allowConsecutiveDays;
  const lenientOpts = {
    ...restOpts,
    allowShortNightRest: shortRestEnabled,
    allowShortDayRest: shortDayEnabled,
  };
  let shortRestPhase = false;

  // Contoare de acoperire pe zi, ținute la zi la fiecare scriere în program (O(1) la citire).
  const loadDay = new Array<number>(dates.length).fill(0);
  const loadT2 = new Array<number>(dates.length).fill(0);
  const loadNight = new Array<number>(dates.length).fill(0);
  const adjustLoad = (key: string, shift: string | undefined, delta: number) => {
    if (!shift) return;
    const day = Number(key.slice(key.lastIndexOf(":") + 1));
    if (!(day >= 0 && day < dates.length)) return;
    if (shift === "Z" || shift === "T1") loadDay[day] += delta;
    else if (shift === "T2") loadT2[day] += delta;
    else if (shift === "N" || shift === "T3") loadNight[day] += delta;
  };
  const outTarget: Schedule = { ...pinnedOffDays };
  const out: Schedule = new Proxy(outTarget, {
    set(target, key, value: string) {
      if (typeof key === "string") {
        adjustLoad(key, target[key], -1);
        adjustLoad(key, value, 1);
      }
      target[key as string] = value as Schedule[string];
      return true;
    },
    deleteProperty(target, key) {
      if (typeof key === "string") adjustLoad(key, target[key], -1);
      delete target[key as string];
      return true;
    },
  });
  const norms = staff.map((member) =>
    computePersonNorm(
      dates,
      holidays,
      pinnedOffDays,
      member.id,
      rules,
      workingDays,
      prefs[member.id],
    ),
  );
  // Noaptea din ultima zi a lunii anterioare cade (parțial) în luna curentă; totalul lunii
  // anterioare se folosește doar la echilibrarea finală (faza 6), care nu afectează acoperirea.
  const carryIn = staff.map((m) => carryInPremium(previous, m.id, year, month));
  const previousPremium = staff.map((m) => previousMonthPremium(previous, m.id, year, month));
  const counts = staff.map((_, p) => ({ d: 0, t2: 0, n: 0, p: carryIn[p] }));

  // Ture fixate (📌): vin deja puse în `pinnedOffDays`; se înregistrează în contoare și nu mai
  // sunt mutate sau șterse de nicio fază.
  const pinnedWork = new Set<string>();
  staff.forEach((member, p) => {
    for (let di = 0; di < dates.length; di++) {
      const key = shiftKey(member.id, di);
      const s = pinnedOffDays[key];
      if (!isWorkShift(s)) continue;
      pinnedWork.add(key);
      adjustLoad(key, s, 1);
      counts[p].p += lookupPremiumHours(premiumTable, di, s);
      const holidayOvertime = holidayZOn && isHolidayDay[di] && s === "Z" && norms[p].shiftHours === 8;
      if (holidayOvertime) continue; // orele suplimentare nu consumă norma
      if (s === "N" || s === "T3") counts[p].n++;
      else if (s === "T2") counts[p].t2++;
      else counts[p].d++;
    }
  });
  const isPinned = (p: number, di: number): boolean => pinnedWork.has(shiftKey(staff[p].id, di));

  const unavailable = (p: number, di: number): boolean =>
    Boolean(prefs[staff[p].id]?.unavailable.includes(di + 1));

  const prefersDay = (p: number, di: number): boolean =>
    Boolean(prefs[staff[p].id]?.preferred.includes(di + 1));

  const preferredShift = (p: number) => prefs[staff[p].id]?.preferredShift ?? "any";

  const personIs8h = (p: number) => norms[p].shiftHours === 8;
  const personDayShift = (p: number): "Z" | "T1" => (personIs8h(p) ? "T1" : "Z");
  const personNightShift = (p: number): "N" | "T3" => (personIs8h(p) ? "T3" : "N");

  const hasAfternoon =
    rules.weekdayAfternoonMax > 0 ||
    rules.weekendAfternoonMax > 0 ||
    staff.some(
      (_, p) =>
        preferredShift(p) === "T2" ||
        preferredShift(p) === "T1T2" ||
        preferredShift(p) === "8h",
    );

  const personAllowsShift = (p: number, type: WorkShift): boolean => {
    const ps = preferredShift(p);
    if (type === "N" || type === "T3") {
      if (type === "N" && personIs8h(p)) return false;
      if (type === "T3" && !personIs8h(p)) return false;
      if (!rules.hasNights && ps !== "8h") return false;
      if (ps === "Z" || ps === "T1" || ps === "T2" || ps === "T1T2") return false;
      return true;
    }
    if (type === "Z") return !personIs8h(p);
    if (type === "T1") return personIs8h(p) && ps !== "T2";
    if (type === "T2") return personIs8h(p) && ps !== "T1" && hasAfternoon;
    return false;
  };

  // Un singur cititor per persoană (programul `out` rămâne același obiect pe tot parcursul).
  const readers: ((index: number) => string | undefined)[] = [];
  const read = (p: number) =>
    (readers[p] ??= staffShiftReader(out, previous, following, staff[p].id, dates.length, previousDays));

  // Persoane cu model fix (Z Z liber liber, blocuri T1/T2/T3): puse primele, nu mai sunt mutate.
  const patterns = personPatterns(staff, prefs, rules);
  const fixed = patterns.map((x) => x !== null);
  const fixedPeople = staff.map((_, p) => p).filter((p) => fixed[p]);

  const coverageLoad = (di: number, bucket: "day" | "t2" | "night"): number =>
    bucket === "day" ? loadDay[di] : bucket === "t2" ? loadT2[di] : loadNight[di];

  const dayCap = (di: number): number =>
    workdays[di] ? rules.weekdayDayMax : rules.weekendDayMax;
  const dayMin = (di: number): number =>
    workdays[di] ? rules.weekdayDayMin : rules.weekendDayMin;
  const afternoonCap = (di: number): number => {
    if (holidayZOn && isHolidayDay[di]) return 0;
    const configured = workdays[di] ? rules.weekdayAfternoonMax : rules.weekendAfternoonMax;
    return configured > 0 ? configured : hasAfternoon ? 2 : 0;
  };
  const afternoonMin = (di: number): number =>
    holidayZOn && isHolidayDay[di] ? 0 : workdays[di] ? rules.weekdayAfternoonMin : rules.weekendAfternoonMin;

  const totalWorked = (p: number) => counts[p].d + counts[p].t2 + counts[p].n;
  const totalDayLike = (p: number) => counts[p].d + counts[p].t2;

  const can = (
    p: number,
    di: number,
    type: WorkShift,
    opts: typeof restOpts & { allowShortNightRest?: boolean; allowShortDayRest?: boolean } = restOpts,
  ): boolean => {
    if (fixed[p] || !personAllowsShift(p, type)) return false;
    const id = staff[p].id;
    if (out[shiftKey(id, di)] || unavailable(p, di)) return false;
    if (holidayZOn && isHolidayDay[di] && personIs8h(p) && type !== "N" && type !== "T3") {
      return false; // sărbătorile se acoperă cu Z (12h) în rotație, nu cu T1/T2
    }
    if (totalWorked(p) >= norms[p].targetShifts) return false;
    if (type === "N" || type === "T3") {
      const w = weekKeys[di];
      let weekNights = 0;
      for (let i = 0; i < dates.length; i++) {
        const s = out[shiftKey(id, i)];
        if (weekKeys[i] === w && (s === "N" || s === "T3")) weekNights++;
      }
      if (weekNights >= rules.weeklyNights) return false;
    }
    return restConflicts(read(p), di, type, opts).length === 0;
  };

  const validPerson = (p: number): boolean => {
    const id = staff[p].id;
    const reader = read(p);
    const weeks: Record<string, number> = {};
    for (let i = 0; i < dates.length; i++) {
      const s = out[shiftKey(id, i)];
      if (isWorkShift(s)) {
        if (unavailable(p, i)) return false;
        const holidayZ = holidayZOn && personIs8h(p) && isHolidayDay[i];
        if (holidayZ ? s !== "Z" && s !== "T3" : !personAllowsShift(p, s)) return false;
      }
      if (s === "N" || s === "T3") {
        const w = weekKeys[i];
        weeks[w] = (weeks[w] || 0) + 1;
        if (weeks[w] > rules.weeklyNights) return false;
      }
      if (restConflicts(reader, i, s, shortRestPhase ? lenientOpts : restOpts).length > 0) {
        return false;
      }
    }
    if (shortRestPhase && shortRestEnabled && shortNightRestDays(reader, dates.length).length > 1) {
      return false;
    }
    if (shortRestPhase && shortDayEnabled && shortDayRestDays(reader, dates.length).length > 1) {
      return false;
    }
    return true;
  };

  if (fixedPeople.length > 0) {
    placePatterns({ year, month, staff, prefs, rules, previous, following, out }, fixedPeople);
  }

  // Phase 0: sărbători legale pe Z (12h), în rotație între persoanele pe format 8h.
  // Turele nu consumă norma (sunt ore suplimentare) și nu intră în `counts`.
  if (holidayZOn) {
    const holidayCount = staff.map(() => 0);
    const eligibleForHoliday = staff.map((_, p) => p).filter((p) => personIs8h(p));
    for (let di = 0; di < dates.length; di++) {
      if (!isHolidayDay[di]) continue;
      const needed = dayMin(di);
      for (let slot = 0; slot < needed; slot++) {
        const candidates = eligibleForHoliday
          .filter(
            (p) =>
              !out[shiftKey(staff[p].id, di)] &&
              !unavailable(p, di) &&
              restConflicts(read(p), di, "Z", restOpts).length === 0,
          )
          .sort(
            (a, b) =>
              (holidayHistory[staff[a].id] ?? 0) +
                holidayCount[a] * HOLIDAY_Z_HOURS -
                ((holidayHistory[staff[b].id] ?? 0) + holidayCount[b] * HOLIDAY_Z_HOURS) ||
              Number(prefersDay(b, di)) - Number(prefersDay(a, di)) ||
              a - b,
          );
        if (candidates.length === 0) break;
        const p = candidates[0];
        out[shiftKey(staff[p].id, di)] = "Z";
        holidayCount[p]++;
        counts[p].p += premiumTable.Z[di];
      }
    }
  }

  // Phase 1: Night shifts (N for 12h staff, T3 for 8h staff)
  const maxTargetNights = Math.max(0, ...norms.map((n) => n.targetNights));
  if (maxTargetNights > 0) {
    const nightCap = Math.max(1, rules.nightMax);
    const nightOrder = staff.map((_, p) => p);

    for (let round = 0; round < maxTargetNights; round++) {
      for (const p of nightOrder) {
        if (fixed[p] || counts[p].n >= norms[p].targetNights) continue;
        const id = staff[p].id;
        const nType = personNightShift(p);
        const dType = personDayShift(p);
        const preferredAnchor = (round * 7 + p * 3 + round * p) % dates.length;
        const average = counts.reduce((sum, c) => sum + c.p, 0) / Math.max(1, staff.length);

        const candidates = dates
          .map((_, i) => i)
          .sort((a, b) => {
            const loadDiff = coverageLoad(a, "night") - coverageLoad(b, "night");
            if (loadDiff !== 0) return loadDiff;
            const pairPremA =
              premiumTable[nType][a] + (!personIs8h(p) && a > 0 ? premiumTable[dType][a - 1] : 0);
            const pairPremB =
              premiumTable[nType][b] + (!personIs8h(p) && b > 0 ? premiumTable[dType][b - 1] : 0);
            const balDiff =
              Math.abs(counts[p].p + pairPremA - average) -
              Math.abs(counts[p].p + pairPremB - average);
            if (balDiff !== 0) return balDiff;
            const prefA = prefersDay(p, a) ? -2 : 0;
            const prefB = prefersDay(p, b) ? -2 : 0;
            if (prefA !== prefB) return prefA - prefB;
            return Math.abs(a - preferredAnchor) - Math.abs(b - preferredAnchor);
          });

        const di = candidates.find((i) => {
          if (!can(p, i, nType) || coverageLoad(i, "night") >= nightCap) return false;
          if (personIs8h(p) || i === 0 || totalDayLike(p) >= norms[p].dayTarget) return true;
          return can(p, i - 1, dType) && coverageLoad(i - 1, "day") < dayCap(i - 1);
        });

        if (di !== undefined) {
          if (
            !personIs8h(p) &&
            di > 0 &&
            totalDayLike(p) < norms[p].dayTarget &&
            can(p, di - 1, dType)
          ) {
            out[shiftKey(id, di - 1)] = dType;
            counts[p].d++;
            counts[p].p += premiumTable[dType][di - 1];
          }
          out[shiftKey(id, di)] = nType;
          counts[p].n++;
          counts[p].p += premiumTable[nType][di];
        }
      }
    }
  }

  // Phase 2: Afternoon shifts (T2) + Day/Morning shifts (Z / T1)
  const ordered = dates
    .map((_, i) => i)
    .sort((a, b) => {
      if (rules.allowConsecutiveDays) {
        return Number(workdays[b]) - Number(workdays[a]) || a - b;
      }
      return (
        (a % 2) - (b % 2) ||
        Number(isSpecialMoment(dates[b], holidays)) -
          Number(isSpecialMoment(dates[a], holidays)) ||
        a - b
      );
    });

  if (hasAfternoon) {
    let guardT2 = 0;
    while (counts.some((_, p) => totalDayLike(p) < norms[p].dayTarget) && guardT2++ < 400) {
      let changed = false;
      for (const di of ordered) {
        if (coverageLoad(di, "t2") >= afternoonCap(di)) continue;
        const needMin = coverageLoad(di, "t2") < afternoonMin(di);
        const people = staff
          .map((_, p) => p)
          .filter(
            (p) =>
              totalDayLike(p) < norms[p].dayTarget &&
              can(p, di, "T2") &&
              (needMin ||
                preferredShift(p) === "T2" ||
                (preferredShift(p) === "T1T2" && counts[p].t2 <= counts[p].d) ||
                coverageLoad(di, "day") >= dayMin(di)),
          )
          .sort((a, b) => {
            const prefA = preferredShift(a) === "T2" ? -4 : 0;
            const prefB = preferredShift(b) === "T2" ? -4 : 0;
            const ap = prefersDay(a, di) ? -2 : 0;
            const bp = prefersDay(b, di) ? -2 : 0;
            return (
              prefA - prefB ||
              ap - bp ||
              counts[a].t2 - counts[b].t2 ||
              totalDayLike(a) - totalDayLike(b) ||
              counts[a].p - counts[b].p
            );
          });

        if (people.length > 0) {
          const p = people[0];
          out[shiftKey(staff[p].id, di)] = "T2";
          counts[p].t2++;
          counts[p].p += premiumTable.T2[di];
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  // Phase 2b: Fill Day / Morning shifts (Z for 12h staff, T1 for 8h staff)
  let guard = 0;
  while (counts.some((_, p) => totalDayLike(p) < norms[p].dayTarget) && guard++ < 600) {
    let changed = false;
    for (const di of ordered) {
      if (coverageLoad(di, "day") >= dayCap(di)) continue;
      const people = staff
        .map((_, p) => p)
        .filter((p) => totalDayLike(p) < norms[p].dayTarget && can(p, di, personDayShift(p)))
        .sort((a, b) => {
          const an = di + 1 < dates.length && out[shiftKey(staff[a].id, di + 1)] === "N" ? -4 : 0;
          const bn = di + 1 < dates.length && out[shiftKey(staff[b].id, di + 1)] === "N" ? -4 : 0;
          const ap = prefersDay(a, di) ? -2 : 0;
          const bp = prefersDay(b, di) ? -2 : 0;
          const as = preferredShift(a) === personDayShift(a) ? -2 : 0;
          const bs = preferredShift(b) === personDayShift(b) ? -2 : 0;
          return (
            an - bn ||
            ap - bp ||
            as - bs ||
            counts[a].d - counts[b].d ||
            totalDayLike(a) - totalDayLike(b) ||
            counts[a].p - counts[b].p
          );
        });
      if (people.length > 0) {
        const p = people[0];
        const dType = personDayShift(p);
        out[shiftKey(staff[p].id, di)] = dType;
        counts[p].d++;
        counts[p].p += premiumTable[dType][di];
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Phase 3: Greedy completion of remaining shifts
  for (let p = 0; p < staff.length; p++) {
    if (fixed[p]) continue;
    const dType = personDayShift(p);
    for (
      let attempt = 0;
      totalDayLike(p) < norms[p].dayTarget && attempt < dates.length * 2;
      attempt++
    ) {
      const typesToTry: ("Z" | "T1" | "T2")[] =
        personIs8h(p) && hasAfternoon ? [dType, "T2"] : [dType];
      let placed = false;
      for (const sType of typesToTry) {
        const bucket = sType === "T2" ? "t2" : "day";
        const capFn = sType === "T2" ? afternoonCap : dayCap;
        const candidates = dates
          .map((_, i) => i)
          .filter((i) => can(p, i, sType))
          .sort((a, b) => {
            const loadA = coverageLoad(a, bucket);
            const loadB = coverageLoad(b, bucket);
            return (
              Number(loadA >= capFn(a)) - Number(loadB >= capFn(b)) ||
              loadA - loadB ||
              premiumTable[sType][a] - premiumTable[sType][b]
            );
          });
        const di = candidates.find((i) => coverageLoad(i, bucket) < capFn(i));
        if (di !== undefined) {
          out[shiftKey(staff[p].id, di)] = sType;
          if (sType === "T2") counts[p].t2++;
          else counts[p].d++;
          counts[p].p += premiumTable[sType][di];
          placed = true;
          break;
        }
      }
      if (!placed) break;
    }
  }

  // Phase 4: 1-hop displacement repair if a day is at capacity.
  for (let p = 0; p < staff.length; p++) {
    if (fixed[p]) continue;
    const dType = personDayShift(p);
    while (totalDayLike(p) < norms[p].dayTarget) {
      let repaired = false;
      for (let di = 0; di < dates.length && !repaired; di++) {
        if (!can(p, di, dType)) continue;
        const occupants = staff
          .map((_, q) => q)
          .filter((q) => {
            const s = out[shiftKey(staff[q].id, di)];
            return !fixed[q] && !isPinned(q, di) && (s === "Z" || s === "T1");
          });
        if (occupants.length < dayCap(di)) {
          out[shiftKey(staff[p].id, di)] = dType;
          counts[p].d++;
          counts[p].p += premiumTable[dType][di];
          repaired = true;
          break;
        }
        for (const q of occupants) {
          const qId = staff[q].id;
          const qType = out[shiftKey(qId, di)] as "Z" | "T1";
          delete out[shiftKey(qId, di)];
          counts[q].d--;
          const replacement = dates.findIndex(
            (_, i) => i !== di && can(q, i, qType) && coverageLoad(i, "day") < dayCap(i),
          );
          if (replacement !== -1) {
            out[shiftKey(qId, replacement)] = qType;
            counts[q].d++;
            counts[q].p += premiumTable[qType][replacement] - premiumTable[qType][di];
            out[shiftKey(staff[p].id, di)] = dType;
            counts[p].d++;
            counts[p].p += premiumTable[dType][di];
            repaired = true;
            break;
          }
          out[shiftKey(qId, di)] = qType;
          counts[q].d++;
        }
      }
      if (!repaired) break;
    }
  }

  // Phase 5a: Move day/morning shifts from days above minimum to understaffed days.
  for (let attempt = 0; attempt < 120; attempt++) {
    const underIndex = dates.findIndex((_, i) => coverageLoad(i, "day") < dayMin(i));
    if (underIndex === -1) break;
    let moved = false;
    for (let p = 0; p < staff.length && !moved; p++) {
      if (fixed[p]) continue;
      const id = staff[p].id;
      const dType = personDayShift(p);
      if (out[shiftKey(id, underIndex)] || unavailable(p, underIndex)) continue;
      for (let source = 0; source < dates.length; source++) {
        if (out[shiftKey(id, source)] !== dType || isPinned(p, source)) continue;
        if (coverageLoad(source, "day") <= dayMin(source)) continue;
        delete out[shiftKey(id, source)];
        out[shiftKey(id, underIndex)] = dType;
        if (validPerson(p)) {
          moved = true;
          break;
        }
        delete out[shiftKey(id, underIndex)];
        out[shiftKey(id, source)] = dType;
      }
    }
    if (!moved) break;
  }

  // Phase 5b: Move T2 shifts if understaffed.
  if (hasAfternoon) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const underIndex = dates.findIndex((_, i) => coverageLoad(i, "t2") < afternoonMin(i));
      if (underIndex === -1) break;
      let moved = false;
      for (let p = 0; p < staff.length && !moved; p++) {
        if (fixed[p]) continue;
        const id = staff[p].id;
        if (out[shiftKey(id, underIndex)] || unavailable(p, underIndex)) continue;
        for (let source = 0; source < dates.length; source++) {
          if (out[shiftKey(id, source)] !== "T2" || isPinned(p, source)) continue;
          if (coverageLoad(source, "t2") <= afternoonMin(source)) continue;
          delete out[shiftKey(id, source)];
          out[shiftKey(id, underIndex)] = "T2";
          if (validPerson(p)) {
            moved = true;
            break;
          }
          delete out[shiftKey(id, underIndex)];
          out[shiftKey(id, source)] = "T2";
        }
      }
      if (!moved) break;
    }
  }

  // Phase 5c: Move Night shifts from nights above nightMin to understaffed nights.
  if (rules.hasNights && rules.nightMin > 0) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const underIndex = dates.findIndex((_, i) => coverageLoad(i, "night") < rules.nightMin);
      if (underIndex === -1) break;
      let moved = false;
      for (let p = 0; p < staff.length && !moved; p++) {
        if (fixed[p]) continue;
        const id = staff[p].id;
        const nType = personNightShift(p);
        if (out[shiftKey(id, underIndex)] || unavailable(p, underIndex)) continue;
        for (let source = 0; source < dates.length; source++) {
          if (out[shiftKey(id, source)] !== nType || isPinned(p, source)) continue;
          if (coverageLoad(source, "night") <= rules.nightMin) continue;
          delete out[shiftKey(id, source)];
          out[shiftKey(id, underIndex)] = nType;
          if (validPerson(p)) {
            moved = true;
            break;
          }
          delete out[shiftKey(id, underIndex)];
          out[shiftKey(id, source)] = nType;
        }
      }
      if (!moved) break;
    }
  }

  // Phase 5d: excepție izolată (max 1/lună/persoană) — tură în ziua i+2 după noapte,
  // doar dacă norma nu s-a putut completa altfel.
  if (shortRestEnabled || shortDayEnabled) shortRestPhase = true;
  if (shortRestEnabled) {
    for (let p = 0; p < staff.length; p++) {
      if (fixed[p] || personIs8h(p) || totalDayLike(p) >= norms[p].dayTarget) continue;
      if (shortNightRestDays(read(p), dates.length).length >= 1) continue;
      const dType = personDayShift(p);
      const candidates = dates
        .map((_, i) => i)
        .filter(
          (i) =>
            coverageLoad(i, "day") < dayCap(i) &&
            can(p, i, dType, shortRestOpts) &&
            shortNightRestDays(read(p), dates.length).length === 0,
        )
        .sort(
          (a, b) =>
            coverageLoad(a, "day") - coverageLoad(b, "day") ||
            premiumTable[dType][a] - premiumTable[dType][b],
        );
      for (const di of candidates) {
        out[shiftKey(staff[p].id, di)] = dType;
        if (shortNightRestDays(read(p), dates.length).length === 1) {
          counts[p].d++;
          counts[p].p += premiumTable[dType][di];
          break;
        }
        delete out[shiftKey(staff[p].id, di)];
      }
    }
  }

  // Phase 5e: excepție izolată (max 1/lună/persoană) — Z chiar în ziua de după o tură Z,
  // doar dacă norma nu s-a putut completa altfel.
  if (shortDayEnabled) {
    for (let p = 0; p < staff.length; p++) {
      if (fixed[p] || personIs8h(p) || totalDayLike(p) >= norms[p].dayTarget) continue;
      if (shortDayRestDays(read(p), dates.length).length >= 1) continue;
      const candidates = dates
        .map((_, i) => i)
        .filter(
          (i) =>
            coverageLoad(i, "day") < dayCap(i) &&
            can(p, i, "Z", shortDayOpts) &&
            shortDayRestDays(read(p), dates.length).length === 0,
        )
        .sort(
          (a, b) =>
            coverageLoad(a, "day") - coverageLoad(b, "day") ||
            premiumTable.Z[a] - premiumTable.Z[b],
        );
      for (const di of candidates) {
        out[shiftKey(staff[p].id, di)] = "Z";
        if (shortDayRestDays(read(p), dates.length).length === 1) {
          counts[p].d++;
          counts[p].p += premiumTable.Z[di];
          break;
        }
        delete out[shiftKey(staff[p].id, di)];
      }
    }
  }

  // Phase 6: Local search pairwise swaps of identical shift type to equalize premium hours.
  const personPremium = (p: number): number => {
    const id = staff[p].id;
    let sum = carryIn[p] + previousPremium[p];
    for (let i = 0; i < dates.length; i++) {
      sum += lookupPremiumHours(premiumTable, i, out[shiftKey(id, i)]);
    }
    return sum;
  };

  const fairnessScore = (values: number[]): number => {
    const average = values.reduce((s, x) => s + x, 0) / Math.max(1, values.length);
    const spread = Math.max(...values) - Math.min(...values);
    return spread * 10000 + values.reduce((s, x) => s + (x - average) ** 2, 0);
  };

  for (let attempt = 0; attempt < 120; attempt++) {
    const premiums = staff.map((_, p) => personPremium(p));
    const score = fairnessScore(premiums);
    let best:
      | { p: number; q: number; a: number; b: number; type: WorkShift; score: number }
      | undefined;

    for (let p = 0; p < staff.length; p++) {
      const pId = staff[p].id;
      for (let q = 0; q < staff.length; q++) {
        if (p === q || fixed[p] || fixed[q] || premiums[p] <= premiums[q]) continue;
        const qId = staff[q].id;
        for (let a = 0; a < dates.length; a++) {
          const type = out[shiftKey(pId, a)];
          if (!isWorkShift(type) || isPinned(p, a)) continue;
          const hoursA = premiumTable[type][a];
          if (hoursA === 0 || out[shiftKey(qId, a)]) continue;
          for (let b = 0; b < dates.length; b++) {
            if (out[shiftKey(qId, b)] !== type || out[shiftKey(pId, b)] || isPinned(q, b)) continue;
            const hoursB = premiumTable[type][b];
            if (hoursB >= hoursA) continue;

            delete out[shiftKey(pId, a)];
            delete out[shiftKey(qId, b)];
            out[shiftKey(pId, b)] = type;
            out[shiftKey(qId, a)] = type;

            if (validPerson(p) && validPerson(q)) {
              const candidate = [...premiums];
              candidate[p] += hoursB - hoursA;
              candidate[q] += hoursA - hoursB;
              const candidateScore = fairnessScore(candidate);
              if (candidateScore < score && (!best || candidateScore < best.score)) {
                best = { p, q, a, b, type, score: candidateScore };
              }
            }

            delete out[shiftKey(pId, b)];
            delete out[shiftKey(qId, a)];
            out[shiftKey(pId, a)] = type;
            out[shiftKey(qId, b)] = type;
          }
        }
      }
    }

    if (!best) break;
    const pId = staff[best.p].id;
    const qId = staff[best.q].id;
    delete out[shiftKey(pId, best.a)];
    delete out[shiftKey(qId, best.b)];
    out[shiftKey(pId, best.b)] = best.type;
    out[shiftKey(qId, best.a)] = best.type;
  }

  if (scoreSink) {
    let score = 0;
    for (let p = 0; p < staff.length; p++) {
      if (fixed[p]) continue;
      let hours = 0;
      for (let i = 0; i < dates.length; i++) hours += shiftDurationHours(out[shiftKey(staff[p].id, i)]);
      score += Math.abs(hours - norms[p].targetHours);
    }
    for (let di = 0; di < dates.length; di++) {
      if (coverageLoad(di, "day") < dayMin(di)) score += 100;
      if (hasAfternoon && coverageLoad(di, "t2") < afternoonMin(di)) score += 100;
      if (rules.hasNights && coverageLoad(di, "night") < rules.nightMin) score += 100;
    }
    scoreSink.score = score;
  }

  return { ...outTarget };
}

/** Reglaj al generatorului (exportat pentru măsurători și teste). */
export const generatorTuning = { maxOrderAttempts: 5 };

/**
 * Generează programul încercând mai multe ordini ale persoanelor (euristica depinde de ordine)
 * și îl păstrează pe cel cu cele mai puține lipsuri de normă și goluri de acoperire.
 * Nu se aplică rotațiilor sau persoanelor cu model fix: ciclul lor depinde de poziția în listă.
 */
export function generateSchedule(
  year: number,
  month: number,
  pinnedOffDays: Schedule,
  staff: StaffMember[],
  prefs: Preferences,
  rules: Rules,
  previous: Schedule = {},
  following: Schedule = {},
  holidayHistory: Record<string, number> = {},
): Schedule {
  const firstScore = { score: 0 };
  const first = generateScheduleOnce(
    year,
    month,
    pinnedOffDays,
    staff,
    prefs,
    rules,
    previous,
    following,
    holidayHistory,
    firstScore,
  );
  const hasPattern = personPatterns(staff, prefs, rules).some((x) => x !== null);
  if (staff.length < 3 || hasPattern || rotationMode(rules)) return first;

  let best = first;
  let bestScore = firstScore.score;
  const attempts = Math.min(staff.length - 1, generatorTuning.maxOrderAttempts);
  for (let k = 1; k <= attempts && bestScore > 0; k++) {
    const rotated = [...staff.slice(k), ...staff.slice(0, k)];
    const sink = { score: 0 };
    const candidate = generateScheduleOnce(
      year,
      month,
      pinnedOffDays,
      rotated,
      prefs,
      rules,
      previous,
      following,
      holidayHistory,
      sink,
    );
    if (sink.score < bestScore) {
      best = candidate;
      bestScore = sink.score;
    }
  }
  return best;
}

export function generateForCategories(
  year: number,
  month: number,
  currentSchedule: Schedule,
  categories: StaffCategory[],
  staff: StaffMember[],
  prefs: Preferences,
  previous: Schedule = {},
  following: Schedule = {},
  targetCategoryId?: string,
  holidayHistory: Record<string, number> = {},
): Schedule {
  const catsToRun = targetCategoryId
    ? categories.filter((c) => c.id === targetCategoryId)
    : categories;
  const affectedStaffIds = new Set(
    staff
      .filter((m) => catsToRun.some((c) => c.id === m.categoryId))
      .map((m) => m.id),
  );

  const result: Schedule = {};
  for (const [k, v] of Object.entries(currentSchedule)) {
    const sep = k.lastIndexOf(":");
    const staffId = sep > 0 ? k.slice(0, sep) : "";
    if (!affectedStaffIds.has(staffId)) {
      result[k] = v;
    }
  }

  // Fiecare punct de lucru (sau categoria, dacă nu are puncte) se generează separat, cu regulile lui.
  for (const group of buildGroups(catsToRun, staff, prefs)) {
    const groupIds = new Set(group.staff.map((m) => m.id));
    const groupPinned: Schedule = {};
    for (const [k, v] of Object.entries(currentSchedule)) {
      const sep = k.lastIndexOf(":");
      if (sep <= 0) continue;
      const staffId = k.slice(0, sep);
      if (!groupIds.has(staffId)) continue;
      const absence = v === "C" || v === "BO" || v === "CFP" || v === "L" || v === "R";
      // Turele fixate (📌) rămân pe loc; celelalte ture de lucru se regenerează.
      const pinnedWorkShift =
        isWorkShift(v) && Boolean(prefs[staffId]?.pinned?.includes(Number(k.slice(sep + 1)) + 1));
      if (absence || pinnedWorkShift) groupPinned[k] = v;
    }
    const generated = generateSchedule(
      year,
      month,
      groupPinned,
      group.staff,
      prefs,
      group.rules,
      previous,
      following,
      holidayHistory,
    );
    Object.assign(result, generated);
  }

  return result;
}
