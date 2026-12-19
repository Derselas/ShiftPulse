import type { PreferredShift, Rules } from "./types.ts";

/**
 * Rotație strictă:
 * - "weekly": format 8h (doar T1, T1+T2 sau T1+T2+T3): o săptămână T1, următoarea T2, apoi T3
 *   (dacă există), în grupe decalate; la „doar T1” toți fac T1 luni–vineri. Weekendurile și
 *   sărbătorile se acoperă cu Z (12h) suplimentar.
 * - "twoOnTwoOff": format 12h fără nopți („Doar Z”): Z, Z, liber, liber, în ciclu continuu.
 * - "zNLL": format 12h cu noapte: Zi, Noapte, liber, liber, în ciclu continuu.
 */
export type RotationMode = "weekly" | "twoOnTwoOff" | "zNLL";

/** Toleranță la normă (ore) pentru ciclul Z N L L: o tură de 12h în plus sau în minus nu e avertisment. */
export const ZNLL_NORM_TOLERANCE_HOURS = 12;
export type RotationShift = "T1" | "T2" | "T3";

export function hasAfternoonShift(rules: Rules): boolean {
  return rules.weekdayAfternoonMax > 0 || rules.weekendAfternoonMax > 0;
}

/** Turele din rotația săptămânală, în ordinea dimineață → după-masă → noapte. */
export function weeklyRotationKinds(rules: Rules): RotationShift[] {
  const kinds: RotationShift[] = ["T1"];
  if (hasAfternoonShift(rules)) kinds.push("T2");
  if (rules.hasNights) kinds.push("T3");
  return kinds;
}

/** Formatul permite rotație strictă (independent de bifa activată). */
export function supportsStrictRotation(rules: Rules): RotationMode | null {
  // 8h: și „doar T1” (o singură tură): T1 luni–vineri, weekend și sărbători doar Z suplimentar.
  if (rules.shiftHours === 8) return "weekly";
  if (rules.shiftHours === 12 && !rules.hasNights) return "twoOnTwoOff";
  if (rules.shiftHours === 12 && rules.hasNights) return "zNLL";
  return null;
}

/** Format 8h cu o singură tură (doar T1): regula „weekend/sărbători doar Z” e mereu activă. */
export function isT1OnlyFormat(rules: Rules): boolean {
  return rules.shiftHours === 8 && weeklyRotationKinds(rules).length === 1;
}

/**
 * Modul de rotație activ: la „doar T1” întotdeauna (T1 luni–vineri, weekend și sărbători doar Z
 * suplimentar); la celelalte formate doar dacă rotația strictă e bifată.
 */
export function rotationMode(rules: Rules): RotationMode | null {
  if (isT1OnlyFormat(rules)) return "weekly";
  return rules.strictRotation ? supportsStrictRotation(rules) : null;
}

/**
 * Modelul de lucru al unei persoane (aceleași reguli ca la categorii):
 * - "twoOnTwoOff": Z, Z, liber, liber (12h, fără nopți);
 * - "zNLL": Z, N, liber, liber (12h, cu noapte);
 * - "weekly": blocuri săptămânale luni–vineri, alternând turele din `kinds`
 *   (o singură tură = fixă; T1+T2 sau T1+T2+T3 = rotație).
 */
export type PersonPattern =
  | { type: "twoOnTwoOff" }
  | { type: "zNLL" }
  | { type: "weekly"; kinds: RotationShift[] };

/**
 * Modelul persoanei: formatul ales în tabul „Personal” are prioritate; „Ca în categorie” preia
 * rotația strictă a categoriei (dacă e activă), altfel persoana nu are model fix (null).
 */
export function personPattern(rules: Rules, preferred: PreferredShift): PersonPattern | null {
  switch (preferred) {
    case "Z":
      return { type: "twoOnTwoOff" };
    case "T1":
      return { type: "weekly", kinds: ["T1"] };
    case "T2":
      return { type: "weekly", kinds: ["T2"] };
    case "T1T2":
      return { type: "weekly", kinds: ["T1", "T2"] };
    case "8h":
      return { type: "weekly", kinds: ["T1", "T2", "T3"] };
    default: {
      const mode = rotationMode(rules);
      if (mode === "twoOnTwoOff") return { type: "twoOnTwoOff" };
      if (mode === "zNLL") return { type: "zNLL" };
      if (mode === "weekly") return { type: "weekly", kinds: weeklyRotationKinds(rules) };
      return null;
    }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
// Luni, 1 ianuarie 2024: ancora absolută a săptămânilor și zilelor (ciclul continuă între luni).
const EPOCH_MONDAY = Date.UTC(2024, 0, 1);

function utcDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Numărul absolut al săptămânii (luni–duminică) față de ancoră. */
export function absoluteWeek(date: Date): number {
  return Math.floor((utcDay(date) - EPOCH_MONDAY) / (7 * DAY_MS));
}

/** Numărul absolut al zilei față de ancoră. */
export function absoluteDay(date: Date): number {
  return Math.round((utcDay(date) - EPOCH_MONDAY) / DAY_MS);
}

export function positiveMod(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}
