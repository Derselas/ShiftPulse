import { supportsStrictRotation, weeklyRotationKinds } from "./rotation.ts";
export type Shift = "Z" | "N" | "T1" | "T2" | "T3" | "C" | "BO" | "CFP" | "L" | "R";

export type CategoryColor = "blue" | "green" | "lightblue" | "violet" | "amber" | "rose";

export interface Rules {
  shiftHours: 8 | 12;
  hasNights: boolean;
  allowConsecutiveDays: boolean;
  /**
   * 12h: permite, izolat (max 1/lună/persoană), o tură în ziua i+2 după o noapte (N),
   * adică doar 1 zi liberă în loc de 2. Folosită doar pentru completarea normei.
   */
  allowShortNightRest?: boolean;
  /**
   * 12h (fără Z consecutive): permite, izolat (max 1/lună/persoană), o tură Z chiar în ziua de după
   * o altă tură Z (Z Z). Folosită doar pentru completarea normei.
   */
  allowShortDayRest?: boolean;
  /**
   * Formate 8h: în zilele de sărbătoare legală se lucrează Z (12h), în rotație între persoane.
   * Orele din aceste ture sunt suplimentare (nu consumă norma) și se recuperează cu zile „R”.
   */
  holidayZOvertime?: boolean;
  /**
   * Rotație strictă: 8h cu mai multe ture → săptămâni alternate T1 / T2 / T3 (grupe decalate);
   * 12h fără nopți → Z Z liber liber. Weekendurile/sărbătorile 8h se acoperă cu Z (12h) suplimentar.
   */
  strictRotation?: boolean;
  weekdayDayMin: number;
  weekdayDayMax: number;
  weekendDayMin: number;
  weekendDayMax: number;
  /** Used in 8h mode for După-masă (T2, 14:00–22:00) */
  weekdayAfternoonMin: number;
  weekdayAfternoonMax: number;
  weekendAfternoonMin: number;
  weekendAfternoonMax: number;
  nightMin: number;
  nightMax: number;
  monthlyNights: number;
  weeklyNights: number;
}

/** Punct de lucru al unei categorii (ex. „Punct A”): are propriul format și propria acoperire. */
export interface WorkLocation {
  id: string;
  name: string;
  rules: Rules;
}

export interface StaffCategory {
  id: string;
  name: string;
  color: CategoryColor;
  /** Regulile categoriei (folosite când nu există puncte de lucru). */
  rules: Rules;
  /** Puncte de lucru: aceeași categorie lucrează în locuri cu reguli diferite. */
  locations?: WorkLocation[];
}

export interface StaffMember {
  id: string;
  name: string;
  categoryId: string;
}

/** Map of `${staffId}:${dayIndex}` -> Shift */
export type Schedule = Record<string, Shift>;

/**
 * Format de lucru al unei persoane (tabul „Personal”), cu aceleași reguli ca la categorii:
 * - "any": ca în categorie
 * - "Z": Z Z liber liber (12h, fără nopți)
 * - "T1" / "T2": doar T1 sau doar T2, luni–vineri
 * - "T1T2": rotație săptămânală T1 ↔ T2
 * - "8h": rotație săptămânală T1 → T2 → T3 (cu noapte)
 *
 * (istoric)
 * - "any": any shift allowed by the category
 * - "Z": Day only (no nights; in 8h mode allows T1 & T2, no N)
 * - "T1": Morning only (8h mode)
 * - "T2": Afternoon only (8h mode)
 * - "N": Prefers night shifts
 */
export type PreferredShift = "any" | "Z" | "T1" | "T2" | "T1T2" | "8h";

export interface Preference {
  unavailable: number[];
  preferred: number[];
  preferredShift: PreferredShift;
  /** Punctul de lucru al persoanei în luna respectivă (lipsă = primul punct al categoriei). */
  locationId?: string;
  /** Zile (1-based) cu tura fixată (📌): „Generează” și „Completează norma” nu le mută și nu le șterg. */
  pinned?: number[];
}

/** Map of `${staffId}` -> Preference (scoped per month) */
export type Preferences = Record<string, Preference>;

export interface Version {
  id: number;
  label: string;
  schedule: Schedule;
}

export interface StaffStats {
  z: number;
  t1: number;
  t2: number;
  n: number;
  t3: number;
  c: number;
  /** Zile de concediu medical (BO). */
  bo: number;
  /** Zile de concediu fără plată (CFP). */
  cfp: number;
  l: number;
  /** Zile de liber compensator (R). */
  r: number;
  /** Ore suplimentare câștigate în lună (Z lucrat în sărbători legale, format 8h). */
  overtime: number;
  /** Ore recuperate în lună (8h pentru fiecare R într-o zi lucrătoare). */
  recovered: number;
  workingLeaveDays: number;
  premium: number;
  total: number;
  targetShifts: number;
  targetHours: number;
  targetNights: number;
  diff: number;
}

export interface DayCoverage {
  dayIndex: number;
  d: number;
  t2: number;
  n: number;
  minD: number;
  maxD: number;
  minT2: number;
  maxT2: number;
  minN: number;
  maxN: number;
  dayOk: boolean;
  afternoonOk: boolean;
  nightOk: boolean;
}

export interface ValidationResult {
  warnings: string[];
  cellWarnings: Record<string, string[]>;
  stats: Record<string, StaffStats>;
  dayCoverage: DayCoverage[];
  premiumSpread: number;
}

export interface MonthData {
  schedule: Schedule;
  prefs: Preferences;
  versions: Version[];
}

export interface FullBackupV4 {
  version: 4;
  exportedAt: string;
  categories: StaffCategory[];
  staff: StaffMember[];
  activeYear: number;
  activeMonth: number;
  months: Record<string, MonthData>;
}

export const RULES_12H_FULL: Rules = {
  shiftHours: 12,
  hasNights: true,
  allowConsecutiveDays: false,
  weekdayDayMin: 2,
  weekdayDayMax: 3,
  weekendDayMin: 2,
  weekendDayMax: 2,
  weekdayAfternoonMin: 0,
  weekdayAfternoonMax: 0,
  weekendAfternoonMin: 0,
  weekendAfternoonMax: 0,
  nightMin: 1,
  nightMax: 2,
  monthlyNights: 5,
  weeklyNights: 2,
};

export const RULES_12H_SIMILAR: Rules = {
  shiftHours: 12,
  hasNights: true,
  allowConsecutiveDays: false,
  weekdayDayMin: 1,
  weekdayDayMax: 2,
  weekendDayMin: 1,
  weekendDayMax: 2,
  weekdayAfternoonMin: 0,
  weekdayAfternoonMax: 0,
  weekendAfternoonMin: 0,
  weekendAfternoonMax: 0,
  nightMin: 1,
  nightMax: 1,
  monthlyNights: 4,
  weeklyNights: 2,
};

export const RULES_8H_THREE_SHIFTS: Rules = {
  shiftHours: 8,
  hasNights: true,
  allowConsecutiveDays: true,
  weekdayDayMin: 1,
  weekdayDayMax: 2,
  weekendDayMin: 1,
  weekendDayMax: 1,
  weekdayAfternoonMin: 1,
  weekdayAfternoonMax: 2,
  weekendAfternoonMin: 1,
  weekendAfternoonMax: 1,
  nightMin: 1,
  nightMax: 1,
  monthlyNights: 4,
  weeklyNights: 2,
};

export const RULES_8H_TWO_SHIFTS: Rules = {
  shiftHours: 8,
  hasNights: false,
  allowConsecutiveDays: true,
  weekdayDayMin: 1,
  weekdayDayMax: 4,
  weekendDayMin: 1,
  weekendDayMax: 2,
  weekdayAfternoonMin: 1,
  weekdayAfternoonMax: 4,
  weekendAfternoonMin: 1,
  weekendAfternoonMax: 2,
  nightMin: 0,
  nightMax: 0,
  monthlyNights: 0,
  weeklyNights: 0,
};

export const RULES_8H_DAY_ONLY: Rules = {
  shiftHours: 8,
  hasNights: false,
  allowConsecutiveDays: true,
  weekdayDayMin: 2,
  weekdayDayMax: 3,
  weekendDayMin: 1,
  weekendDayMax: 1,
  weekdayAfternoonMin: 0,
  weekdayAfternoonMax: 0,
  weekendAfternoonMin: 0,
  weekendAfternoonMax: 0,
  nightMin: 0,
  nightMax: 0,
  monthlyNights: 0,
  weeklyNights: 0,
};

export const DEFAULT_RULES: Rules = RULES_12H_FULL;

export const DEFAULT_CATEGORIES: StaffCategory[] = [
  {
    id: "cat-asistenti",
    name: "Asistenți medicali",
    color: "blue",
    rules: { ...RULES_12H_FULL },
  },
  {
    id: "cat-infirmiere",
    name: "Infirmiere și brancardieri",
    color: "green",
    rules: { ...RULES_12H_SIMILAR },
  },
  {
    id: "cat-ingrijitoare",
    name: "Îngrijitoare",
    color: "lightblue",
    rules: { ...RULES_12H_SIMILAR },
  },
];

/** Persoane implicite, cu denumiri generice (id → nume). */
export const DEFAULT_STAFF: StaffMember[] = [
  ...Array.from({ length: 8 }, (_, i) => ({
    id: `staff-${i + 1}`,
    name: `Asistent ${i + 1}`,
    categoryId: "cat-asistenti",
  })),
  { id: "staff-inf-1", name: "Infirmier 1", categoryId: "cat-infirmiere" },
  { id: "staff-inf-2", name: "Infirmier 2", categoryId: "cat-infirmiere" },
  { id: "staff-inf-3", name: "Infirmier 3", categoryId: "cat-infirmiere" },
  { id: "staff-inf-4", name: "Brancardier 1", categoryId: "cat-infirmiere" },
  { id: "staff-inf-5", name: "Brancardier 2", categoryId: "cat-infirmiere" },
  ...Array.from({ length: 5 }, (_, i) => ({
    id: `staff-ing-${i + 1}`,
    name: `Îngrijitoare de curățenie ${i + 1}`,
    categoryId: "cat-ingrijitoare",
  })),
];

/**
 * Numele implicite folosite în versiunile anterioare (id → nume vechi).
 * Servesc doar la migrarea automată către denumirile generice: se redenumește o persoană
 * doar dacă numele ei este încă exact cel implicit vechi.
 */
const LEGACY_DEFAULT_NAMES: Record<string, string> = {
  "staff-1": "Camelia",
  "staff-2": "Erika Bock",
  "staff-3": "Eniko",
  "staff-4": "Maria",
  "staff-5": "Katalin",
  "staff-6": "Maier",
  "staff-7": "Raul",
  "staff-8": "Erica Pop",
  "staff-inf-1": "Ioana M.",
  "staff-inf-2": "Vasile B.",
  "staff-inf-3": "Elena D.",
  "staff-inf-4": "Marius P.",
  "staff-inf-5": "Doina S.",
  "staff-ing-1": "Rodica C.",
  "staff-ing-2": "Livia T.",
  "staff-ing-3": "Mariana V.",
  "staff-ing-4": "Ana G.",
  "staff-ing-5": "Simona R.",
};

export function migrateLegacyDefaultNames(staff: StaffMember[]): StaffMember[] {
  return staff.map((m) => {
    if (LEGACY_DEFAULT_NAMES[m.id] !== m.name) return m;
    const replacement = DEFAULT_STAFF.find((d) => d.id === m.id);
    return replacement ? { ...m, name: replacement.name } : m;
  });
}

export const EMPTY_PREFERENCE: Preference = {
  unavailable: [],
  preferred: [],
  preferredShift: "any",
};

export function shiftKey(staffId: string, dayIndex: number): string {
  return `${staffId}:${dayIndex}`;
}

export function monthKey(year: number, month: number): string {
  return `${year}-${month}`;
}

export function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createLocationId(): string {
  return createId("loc");
}

export function createStaffId(): string {
  return createId("staff");
}

export function createCategoryId(): string {
  return createId("cat");
}

export function normalizeRules(partial?: Partial<Rules>): Rules {
  const merged: Rules = { ...DEFAULT_RULES, ...(partial ?? {}) };
  merged.shiftHours = merged.shiftHours === 8 ? 8 : 12;
  merged.hasNights = Boolean(merged.hasNights);
  merged.allowConsecutiveDays = Boolean(merged.allowConsecutiveDays);
  merged.allowShortNightRest = merged.shiftHours === 12 && Boolean(merged.allowShortNightRest);
  merged.allowShortDayRest = merged.shiftHours === 12 && Boolean(merged.allowShortDayRest);
  merged.holidayZOvertime = merged.shiftHours === 8 && Boolean(merged.holidayZOvertime);
  // „Doar T1” (8h, o singură tură) pornește cu rotația strictă activată (weekend/sărbători = Z
  // suplimentar), dacă nu a fost setată explicit.
  const t1Only = merged.shiftHours === 8 && weeklyRotationKinds(merged).length === 1;
  merged.strictRotation =
    merged.strictRotation === undefined
      ? t1Only
      : Boolean(merged.strictRotation) && supportsStrictRotation(merged) !== null;
  merged.weekdayAfternoonMin = Number.isFinite(merged.weekdayAfternoonMin)
    ? Math.max(0, merged.weekdayAfternoonMin)
    : 0;
  merged.weekdayAfternoonMax = Number.isFinite(merged.weekdayAfternoonMax)
    ? Math.max(0, merged.weekdayAfternoonMax)
    : 0;
  merged.weekendAfternoonMin = Number.isFinite(merged.weekendAfternoonMin)
    ? Math.max(0, merged.weekendAfternoonMin)
    : 0;
  merged.weekendAfternoonMax = Number.isFinite(merged.weekendAfternoonMax)
    ? Math.max(0, merged.weekendAfternoonMax)
    : 0;
  // Minimul de acoperire nu poate depăși maximul.
  for (const [minKey, maxKey] of [
    ["weekdayDayMin", "weekdayDayMax"],
    ["weekendDayMin", "weekendDayMax"],
    ["weekdayAfternoonMin", "weekdayAfternoonMax"],
    ["weekendAfternoonMin", "weekendAfternoonMax"],
    ["nightMin", "nightMax"],
  ] as const) {
    if (merged[minKey] > merged[maxKey]) merged[maxKey] = merged[minKey];
  }
  if (!merged.hasNights) {
    merged.nightMin = 0;
    merged.nightMax = 0;
    merged.monthlyNights = 0;
    merged.weeklyNights = 0;
  }
  return merged;
}
