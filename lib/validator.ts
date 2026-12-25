import {
  carryInPremium,
  holidayMapWithNextYear,
  iso,
  isWorkday,
  lookupPremiumHours,
  monthDays,
  monthPremiumTable,
  previousMonthPremium,
  weekKey,
} from "./holidays.ts";
import { computePersonNorm, countMonthWorkingDays, withNightCapacity } from "./norm.ts";
import { monthOvertime } from "./overtime.ts";
import { personPattern, rotationMode, ZNLL_NORM_TOLERANCE_HOURS } from "./rotation.ts";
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
  type DayCoverage,
  type Preferences,
  type Rules,
  type Schedule,
  type StaffMember,
  type StaffStats,
  type ValidationResult,
} from "./types.ts";

export function validateSchedule(
  year: number,
  month: number,
  schedule: Schedule,
  staff: StaffMember[],
  prefs: Preferences,
  rules: Rules,
  previous: Schedule = {},
  following: Schedule = {},
  categoryPrefix = "",
): ValidationResult {
  rules = withNightCapacity(rules, staff, prefs, new Date(year, month + 1, 0).getDate());
  const is8h = rules.shiftHours === 8;
  const hasAfternoon =
    is8h && (rules.weekdayAfternoonMax > 0 || rules.weekendAfternoonMax > 0);
  const dates = monthDays(year, month);
  const previousDays = new Date(year, month, 0).getDate();
  const holidays = holidayMapWithNextYear(year);
  const premiumTable = monthPremiumTable(year, month);
  const monthWorkingDays = countMonthWorkingDays(dates, holidays);
  // Rotație strictă: acoperirea e dictată de rotație, deci nu se avertizează peste maxim,
  // nopțile/lună și săptămână nu au limită, iar la „Z Z liber liber” norma nu e țintă fixă.
  const rotation = rotationMode(rules);
  const weeklyRotation = rotation === "weekly";
  const restOpts = {
    shiftHours: rules.shiftHours,
    // Z N liber liber: Z Z rămâne avertisment chiar dacă opțiunea generală îl permite.
    allowConsecutiveDays:
      rotation !== "zNLL" && (rules.allowConsecutiveDays || Boolean(rotation)),
    allowShortNightRest: Boolean(rules.allowShortNightRest) && rules.hasNights,
    allowShortDayRest:
      Boolean(rules.allowShortDayRest) &&
      rules.shiftHours === 12 &&
      !rules.allowConsecutiveDays &&
      !rotation,
    allowConsecutiveNights: weeklyRotation && rules.hasNights,
  };
  const prefix = categoryPrefix ? `[${categoryPrefix}] ` : "";

  const stats: Record<string, StaffStats> = {};
  const cellWarnings: Record<string, string[]> = {};
  const warnings: string[] = [];

  const warn = (k: string, msg: string) => {
    (cellWarnings[k] ??= []).push(msg);
    warnings.push(`${prefix}${msg}`);
  };

  for (const member of staff) {
    let z = 0;
    let t1 = 0;
    let t2 = 0;
    let n = 0;
    let t3 = 0;
    let c = 0;
    let bo = 0;
    let cfp = 0;
    let l = 0;
    let r = 0;
    let total = 0;
    let premium = carryInPremium(previous, member.id, year, month);

    for (let i = 0; i < dates.length; i++) {
      const s = schedule[shiftKey(member.id, i)];
      if (s === "Z") z++;
      if (s === "T1") t1++;
      if (s === "T2") t2++;
      if (s === "N") n++;
      if (s === "T3") t3++;
      if (s === "C") c++;
      if (s === "BO") bo++;
      if (s === "CFP") cfp++;
      if (s === "L") l++;
      if (s === "R") r++;
      total += shiftDurationHours(s);
      premium += lookupPremiumHours(premiumTable, i, s);
    }

    const memberPref = prefs[member.id];
    // Model fix al persoanei (Z Z liber liber sau blocuri săptămânale T1/T2/T3): Z consecutive și
    // nopți T3 consecutive sunt permise, iar numărul de nopți/normă nu sunt ținte fixe.
    const pattern = personPattern(rules, memberPref?.preferredShift ?? "any");
    const memberRestOpts = pattern
      ? {
          ...restOpts,
          allowConsecutiveDays: pattern.type !== "zNLL",
          allowConsecutiveNights: pattern.type === "weekly" && pattern.kinds.includes("T3"),
        }
      : restOpts;
    const norm = computePersonNorm(
      dates,
      holidays,
      schedule,
      member.id,
      rules,
      monthWorkingDays,
      memberPref,
    );
    const totalNights = n + t3;
    // Z lucrat în sărbători legale (format 8h) = ore suplimentare, în afara normei.
    // Se judecă după formatul persoanei (nu al categoriei): un T1 într-o categorie de 12h
    // care lucrează Z în weekend/sărbători câștigă ore suplimentare la fel ca în formatele 8h.
    const overtimeInfo =
      norm.shiftHours === 8
        ? monthOvertime(schedule, member.id, year, month)
        : { earned: 0, recovered: 0 };
    const diff = total - overtimeInfo.earned - norm.targetHours;
    stats[member.id] = {
      z,
      t1,
      t2,
      n: totalNights,
      t3,
      c,
      bo,
      cfp,
      l,
      r,
      overtime: overtimeInfo.earned,
      recovered: overtimeInfo.recovered,
      workingLeaveDays: norm.workingLeaveDays,
      premium: Math.round(premium * 100) / 100,
      total,
      targetShifts: norm.targetShifts,
      targetHours: norm.targetHours,
      targetNights: norm.targetNights,
      diff,
    };

    const weeks: Record<string, number[]> = {};
    const reader = staffShiftReader(
      schedule,
      previous,
      following,
      member.id,
      dates.length,
      previousDays,
    );

    for (let i = 0; i < dates.length; i++) {
      const k = shiftKey(member.id, i);
      const s = schedule[k];
      if (s === "N" || s === "T3") {
        if (
          memberPref?.preferredShift === "Z" ||
          memberPref?.preferredShift === "T1" ||
          memberPref?.preferredShift === "T2" ||
          memberPref?.preferredShift === "T1T2"
        ) {
          warn(k, `${member.name}: este setat(ă) fără nopți (ziua ${i + 1})`);
        }
        (weeks[weekKey(dates[i])] ??= []).push(i);
      }
      // Persoanele cu program fix luni–vineri lucrează în weekend și sărbători doar Z (suplimentar).
      if (
        pattern?.type === "weekly" &&
        (s === "T1" || s === "T2" || s === "T3") &&
        !isWorkday(dates[i], holidays)
      ) {
        warn(
          k,
          `${member.name}: ${s} în weekend/sărbătoare (ziua ${i + 1}); în aceste zile se lucrează doar Z, ca ore suplimentare`,
        );
      }
      if (prefs[member.id]?.unavailable.includes(i + 1) && isWorkShift(s)) {
        warn(k, `${member.name} lucrează într-o zi indisponibilă (${i + 1})`);
      }

      for (const other of restConflicts(reader, i, s, memberRestOpts)) {
        if (other >= 0 && other < dates.length && other < i) continue;
        const otherShift = reader(other);
        const is12hNight = s === "N" || otherShift === "N";
        const is8hNight = s === "T3" || otherShift === "T3";
        const t2ToMorning =
          (s === "T2" && (otherShift === "T1" || otherShift === "Z")) ||
          ((s === "T1" || s === "Z") && otherShift === "T2");
        const otherDate = new Date(year, month, other + 1).toLocaleDateString("ro-RO");
        warn(
          k,
          is12hNight
            ? restOpts.allowShortNightRest
              ? `${member.name}: după noapte (12h), ziua ieșirii trebuie liberă (conflict ${i + 1} / ${otherDate})`
              : `${member.name}: după noapte (12h), ziua ieșirii și următoarea trebuie libere (conflict ${i + 1} / ${otherDate})`
            : is8hNight
              ? `${member.name}: după noapte 22–07 (T3), ziua următoare trebuie liberă (${i + 1} / ${otherDate})`
              : t2ToMorning
                ? `${member.name}: repaus sub 12h între T2 (14–22) și tura de dimineață (${i + 1} / ${otherDate})`
                : `${member.name}: repaus sub 24h după tura de zi (${i + 1} / ${otherDate})`,
        );
        if (other >= 0 && other < dates.length) {
          (cellWarnings[shiftKey(member.id, other)] ??= []).push("Repaus insuficient");
        }
      }
    }

    if (restOpts.allowShortNightRest && !pattern) {
      const shortDays = shortNightRestDays(reader, dates.length);
      if (shortDays.length > 1) {
        for (const day of shortDays) {
          warn(
            shiftKey(member.id, day),
            `${member.name}: ${shortDays.length} excepții de repaus după noapte (maxim 1 pe lună), ziua ${day + 1}`,
          );
        }
      }
    }

    if (restOpts.allowShortDayRest && !pattern) {
      const dayExceptions = shortDayRestDays(reader, dates.length);
      if (dayExceptions.length > 1) {
        for (const day of dayExceptions) {
          warn(
            shiftKey(member.id, day),
            `${member.name}: ${dayExceptions.length} excepții de repaus după tura de zi (maxim 1 pe lună), ziua ${day + 1}`,
          );
        }
      }
    }

    if (rules.hasNights && !weeklyRotation && !pattern) {
      for (const [w, list] of Object.entries(weeks)) {
        if (list.length > rules.weeklyNights) {
          for (const i of list) {
            warn(shiftKey(member.id, i), `${member.name}: ${list.length} nopți în săptămâna ${w}`);
          }
        }
      }
      if (totalNights !== norm.targetNights) {
        warnings.push(`${prefix}${member.name}: ${totalNights} nopți din ${norm.targetNights}`);
      }
    }

    // Z N liber liber: ciclul dă ~6h/zi, deci o tură (12h) în plus sau în minus față de normă e normală.
    const withinCycleTolerance =
      pattern?.type === "zNLL" && Math.abs(diff) <= ZNLL_NORM_TOLERANCE_HOURS;
    if (diff !== 0 && pattern?.type !== "twoOnTwoOff" && !withinCycleTolerance) {
      warnings.push(
        `${prefix}${member.name}: ${diff > 0 ? "depășire" : "lipsă"} de ${Math.abs(diff)}h față de normă`,
      );
    }
  }

  const dayCoverage: DayCoverage[] = dates.map((date, i) => {
    const wd = isWorkday(date, holidays);
    let d = 0;
    let t2 = 0;
    let n = 0;
    for (const member of staff) {
      const s = schedule[shiftKey(member.id, i)];
      if (s === "Z" || s === "T1") d++;
      if (s === "T2") t2++;
      if (s === "N" || s === "T3") n++;
    }
    const minD = wd ? rules.weekdayDayMin : rules.weekendDayMin;
    const maxD = wd ? rules.weekdayDayMax : rules.weekendDayMax;
    // Sărbători legale acoperite cu Z (12h): nu se cere tură de după-masă.
    const holidayZDay =
      Boolean(rules.holidayZOvertime) && is8h && Boolean(holidays[iso(date.getFullYear(), date.getMonth(), date.getDate())]);
    const minT2 = hasAfternoon && !holidayZDay ? (wd ? rules.weekdayAfternoonMin : rules.weekendAfternoonMin) : 0;
    const maxT2 = hasAfternoon && !holidayZDay ? (wd ? rules.weekdayAfternoonMax : rules.weekendAfternoonMax) : 0;
    // Rotație săptămânală: în weekend/sărbători acoperă Z (12h); T2 și noaptea nu se cer.
    const rotationOffDay = weeklyRotation && !wd;
    const dayOk = rotation ? d >= minD : d >= minD && d <= maxD;
    const afternoonOk =
      !hasAfternoon || rotationOffDay
        ? true
        : rotation
          ? t2 >= minT2
          : t2 >= minT2 && t2 <= maxT2;
    const nightOk = !rules.hasNights
      ? n === 0
      : rotationOffDay
        ? true
        : rotation
          ? n >= rules.nightMin
          : n >= rules.nightMin && n <= rules.nightMax;

    if (!dayOk) {
      warnings.push(
        `${prefix}Ziua ${i + 1}: ${d} în tura de ${is8h ? "dimineață (T1)" : "zi (Z)"} (necesar ${minD}–${maxD})`,
      );
    }
    if (!afternoonOk) {
      warnings.push(
        `${prefix}Ziua ${i + 1}: ${t2} în tura de după-masă (T2) (necesar ${minT2}–${maxT2})`,
      );
    }
    if (!nightOk) {
      warnings.push(
        `${prefix}Ziua ${i + 1}: ${n} în tura de noapte (necesar ${rules.nightMin}–${rules.nightMax})`,
      );
    }
    return {
      dayIndex: i,
      d,
      t2,
      n,
      minD,
      maxD,
      minT2,
      maxT2,
      minN: rules.hasNights ? rules.nightMin : 0,
      maxN: rules.hasNights ? rules.nightMax : 0,
      dayOk,
      afternoonOk,
      nightOk,
    };
  });

  // Prea puține persoane pentru acoperirea cerută (12h cu noapte): ore necesare / normă.
  if (rules.hasNights && rules.shiftHours === 12 && staff.length > 0) {
    const workdayCount = dates.filter((d) => isWorkday(d, holidays)).length;
    const nightHours = dates.length * 12 * rules.nightMin;
    const requiredHours = dates.reduce(
      (sum, d) => sum + 12 * (isWorkday(d, holidays) ? rules.weekdayDayMin : rules.weekendDayMin),
      nightHours,
    );
    const normHours = workdayCount * 8;
    const people = staff.filter((m) => {
      const ps = prefs[m.id]?.preferredShift ?? "any";
      // „8h” (T1+T2+T3) acoperă și nopți (T3).
      return ps === "any" || ps === "8h";
    }).length;
    // Ciclul Z N liber liber: 4 persoane decalate acoperă 1 Z + 1 N pe zi (ore ~6h/zi, peste normă).
    // Altfel: nopțile cer persoane cu noapte, iar toată acoperirea (zi + noapte) cere, în total,
    // destule persoane; cei doar de zi (Z, T1...) contează la total, dar nu la nopți.
    let required: number;
    let counted: number;
    if (rotation === "zNLL") {
      required = 4 * Math.max(rules.weekdayDayMin, rules.weekendDayMin, rules.nightMin);
      counted = people;
    } else if (normHours > 0) {
      const needNight = Math.ceil(nightHours / normHours);
      const needTotal = Math.ceil(requiredHours / normHours);
      if (people < needNight) {
        required = needNight;
        counted = people;
      } else {
        required = needTotal;
        counted = staff.length;
      }
    } else {
      required = 0;
      counted = people;
    }
    if (counted < required) {
      warnings.push(
        `${prefix}Prea puține persoane: pentru acoperirea cerută (${rules.weekdayDayMin} zi + ${rules.nightMin} noapte pe zi) ai nevoie de minim ${required} persoane${counted === people ? " cu noapte" : ""}, ai ${counted}; pot rămâne ture neacoperite, mai ales la concedii`,
      );
    }
  }

  // Echilibrul orelor de sărbătoare se judecă pe luna curentă + luna anterioară.
  const activeMembers = staff.filter((m) => (stats[m.id]?.targetShifts ?? 0) > 0);
  const previousTotals = activeMembers.map((m) => previousMonthPremium(previous, m.id, year, month));
  const hasPreviousPremium = previousTotals.some((x) => x > 0);
  const activePremiums = activeMembers.map((m, idx) => stats[m.id].premium + previousTotals[idx]);
  const premiumSpread =
    activePremiums.length > 1
      ? Math.round((Math.max(...activePremiums) - Math.min(...activePremiums)) * 100) / 100
      : 0;
  if (premiumSpread > 0 && !rotation) {
    warnings.push(
      `${prefix}Diferență de ${premiumSpread}h între orele de sărbătoare${
        hasPreviousPremium ? " (luna curentă + luna anterioară)" : ""
      }`,
    );
  }

  return { warnings, cellWarnings, stats, dayCoverage, premiumSpread };
}
