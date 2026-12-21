import {
  DEFAULT_CATEGORIES,
  DEFAULT_STAFF,
  migrateLegacyDefaultNames,
  monthKey,
  normalizeRules,
  shiftKey,
  type CategoryColor,
  type FullBackupV4,
  type MonthData,
  type Preference,
  type Preferences,
  type Rules,
  type WorkLocation,
  type Schedule,
  type Shift,
  type StaffCategory,
  type StaffMember,
  type Version,
} from "./types.ts";

const CATEGORIES_KEY = "shift-manager-categories";
const STAFF_KEY = "shift-manager-staff";
const LEGACY_RULES_KEY = "shift-manager-rules";
const LEGACY_PREFS_KEY = "shift-manager-prefs";
const SCHEMA_VERSION_KEY = "shift-manager-schema-version";

const SCHEDULE_PREFIX = "shift-manager-";
const VERSIONS_PREFIX = "shift-manager-versions-";
const PREFS_PREFIX = "shift-manager-prefs-";

const VALID_COLORS: Set<CategoryColor> = new Set([
  "blue",
  "green",
  "lightblue",
  "violet",
  "amber",
  "rose",
]);

export function scheduleStorageKey(year: number, month: number): string {
  return `${SCHEDULE_PREFIX}${year}-${month}`;
}

export function versionsStorageKey(year: number, month: number): string {
  return `${VERSIONS_PREFIX}${year}-${month}`;
}

export function prefsStorageKey(year: number, month: number): string {
  return `${PREFS_PREFIX}${year}-${month}`;
}

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeShift(value: unknown): Shift | null {
  if (value === "D" || value === "Z") return "Z";
  // Cod vechi „N8” (noapte 8h) redenumit în „T3”.
  if (value === "N8") return "T3";
  if (
    value === "T1" ||
    value === "T2" ||
    value === "N" ||
    value === "T3" ||
    value === "C" ||
    value === "BO" ||
    value === "CFP" ||
    value === "L" ||
    value === "R"
  ) {
    return value;
  }
  return null;
}

export function normalizeCategories(raw: unknown, fallbackRules?: Partial<Rules>): StaffCategory[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_CATEGORIES.map((c, idx) =>
      idx === 0 && fallbackRules
        ? { ...c, rules: normalizeRules(fallbackRules) }
        : { ...c, rules: { ...c.rules }, ...(c.locations ? { locations: c.locations.map((l) => ({ ...l, rules: { ...l.rules } })) } : {}) },
    );
  }
  const list = raw
    .map((entry): StaffCategory | null => {
      if (!entry || typeof entry !== "object") return null;
      const obj = entry as Partial<StaffCategory>;
      if (typeof obj.id !== "string" || typeof obj.name !== "string") return null;
      const color: CategoryColor =
        obj.color && VALID_COLORS.has(obj.color) ? obj.color : "blue";
      const locations = Array.isArray(obj.locations)
        ? obj.locations
            .filter(
              (l): l is WorkLocation =>
                Boolean(l) && typeof l.id === "string" && typeof l.name === "string",
            )
            .map((l) => ({ id: l.id, name: l.name, rules: normalizeRules(l.rules) }))
        : [];
      return {
        id: obj.id,
        name: obj.name,
        color,
        rules: normalizeRules(obj.rules),
        ...(locations.length > 0 ? { locations } : {}),
      };
    })
    .filter((x): x is StaffCategory => x !== null);
  return list.length > 0 ? list : DEFAULT_CATEGORIES;
}

export function normalizeStaffList(
  raw: unknown,
  defaultCategoryId = DEFAULT_CATEGORIES[0].id,
): StaffMember[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_STAFF;
  const parsed = raw
    .map((entry, i): StaffMember | null => {
      if (typeof entry === "string") {
        return { id: `staff-${i + 1}`, name: entry, categoryId: defaultCategoryId };
      }
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as StaffMember).id === "string" &&
        typeof (entry as StaffMember).name === "string"
      ) {
        const m = entry as Partial<StaffMember>;
        return {
          id: m.id!,
          name: m.name!,
          categoryId:
            typeof m.categoryId === "string" && m.categoryId ? m.categoryId : defaultCategoryId,
        };
      }
      return null;
    })
    .filter((x): x is StaffMember => x !== null);
  return migrateLegacyDefaultNames(parsed);
}

export function migrateScheduleKeys(
  raw: Record<string, unknown>,
  staff: StaffMember[],
): Schedule {
  const out: Schedule = {};
  for (const [k, v] of Object.entries(raw)) {
    const shift = normalizeShift(v);
    if (!shift) continue;
    if (k.includes(":")) {
      out[k] = shift;
      continue;
    }
    const match = /^(\d+)-(\d+)$/.exec(k);
    if (!match) continue;
    const index = Number(match[1]);
    const day = Number(match[2]);
    const member = staff[index];
    if (member) {
      out[shiftKey(member.id, day)] = shift;
    }
  }
  return out;
}

export function migratePreferencesKeys(
  raw: Record<string, unknown>,
  staff: StaffMember[],
): Preferences {
  const out: Preferences = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    const pref = v as Partial<Preference>;
    const rawShift = (v as { preferredShift?: string }).preferredShift;
    const normalized: Preference = {
      unavailable: Array.isArray(pref.unavailable) ? pref.unavailable.filter(Number.isInteger) : [],
      preferred: Array.isArray(pref.preferred) ? pref.preferred.filter(Number.isInteger) : [],
      preferredShift:
        rawShift === "D" || rawShift === "Z"
          ? "Z"
          : rawShift === "T1" || rawShift === "T2" || rawShift === "T1T2" || rawShift === "8h"
            ? rawShift
            : rawShift === "T3" || rawShift === "N8"
              ? "8h"
              : "any",
      ...(typeof pref.locationId === "string" && pref.locationId
        ? { locationId: pref.locationId }
        : {}),
      ...(Array.isArray(pref.pinned) && pref.pinned.some(Number.isInteger)
        ? { pinned: pref.pinned.filter(Number.isInteger) }
        : {}),
    };
    if (/^\d+$/.test(k)) {
      const member = staff[Number(k)];
      if (member) out[member.id] = normalized;
    } else {
      out[k] = normalized;
    }
  }
  return out;
}

/**
 * Runs non-destructive migration of localStorage from v1/v2/v3 to v4 (multi-category).
 */
export function ensureMigratedStorage(storage: Storage): {
  categories: StaffCategory[];
  staff: StaffMember[];
} {
  const currentVersion = storage.getItem(SCHEMA_VERSION_KEY);
  const rawLegacyRules = safeParse<Partial<Rules> | null>(
    storage.getItem(LEGACY_RULES_KEY),
    null,
  );
  const rawCategories = safeParse<unknown>(storage.getItem(CATEGORIES_KEY), null);
  const categories = normalizeCategories(rawCategories, rawLegacyRules ?? undefined);

  const rawStaff = safeParse<unknown>(storage.getItem(STAFF_KEY), null);
  let staff: StaffMember[];

  if (rawStaff === null) {
    staff = DEFAULT_STAFF;
  } else {
    staff = normalizeStaffList(rawStaff, categories[0].id);
    // Ensure every staff member points to an existing category
    const catIds = new Set(categories.map((c) => c.id));
    staff = staff.map((m) =>
      catIds.has(m.categoryId) ? m : { ...m, categoryId: categories[0].id },
    );
    // When upgrading from v3 (single-category) to v4, add default staff for newly created categories
    if (currentVersion !== "4") {
      const hasInf = staff.some((m) => m.categoryId === "cat-infirmiere");
      const hasIng = staff.some((m) => m.categoryId === "cat-ingrijitoare");
      if (!hasInf && catIds.has("cat-infirmiere")) {
        staff = [...staff, ...DEFAULT_STAFF.filter((m) => m.categoryId === "cat-infirmiere")];
      }
      if (!hasIng && catIds.has("cat-ingrijitoare")) {
        staff = [...staff, ...DEFAULT_STAFF.filter((m) => m.categoryId === "cat-ingrijitoare")];
      }
    }
  }

  if (currentVersion === "4") {
    return { categories, staff };
  }

  storage.setItem(CATEGORIES_KEY, JSON.stringify(categories));
  storage.setItem(STAFF_KEY, JSON.stringify(staff));

  // Migrate legacy v1/v2 schedule & prefs keys if needed
  const legacyPrefsRaw = safeParse<Record<string, unknown>>(
    storage.getItem(LEGACY_PREFS_KEY),
    {},
  );
  const migratedLegacyPrefs = migratePreferencesKeys(legacyPrefsRaw, staff);
  const hasLegacyPrefs = Object.keys(migratedLegacyPrefs).length > 0;

  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }

  for (const key of keys) {
    const schedMatch = /^shift-manager-(\d{4})-(1[01]|[0-9])$/.exec(key);
    if (schedMatch) {
      const raw = safeParse<Record<string, unknown>>(storage.getItem(key), {});
      const migrated = migrateScheduleKeys(raw, staff);
      storage.setItem(key, JSON.stringify(migrated));
      const pKey = `${PREFS_PREFIX}${schedMatch[1]}-${schedMatch[2]}`;
      if (hasLegacyPrefs && !storage.getItem(pKey)) {
        storage.setItem(pKey, JSON.stringify(migratedLegacyPrefs));
      }
      continue;
    }
    const verMatch = /^shift-manager-versions-(\d{4})-(1[01]|[0-9])$/.exec(key);
    if (verMatch) {
      const raw = safeParse<Version[]>(storage.getItem(key), []);
      const migrated = Array.isArray(raw)
        ? raw.map((v) => ({
            ...v,
            schedule: migrateScheduleKeys(v.schedule as Record<string, unknown>, staff),
          }))
        : [];
      storage.setItem(key, JSON.stringify(migrated));
    }
  }

  storage.setItem(SCHEMA_VERSION_KEY, "4");
  return { categories, staff };
}

export function loadMonthData(
  storage: Storage,
  year: number,
  month: number,
  staff: StaffMember[],
): MonthData {
  const rawSched = safeParse<Record<string, unknown>>(
    storage.getItem(scheduleStorageKey(year, month)),
    {},
  );
  const rawPrefs = safeParse<Record<string, unknown>>(
    storage.getItem(prefsStorageKey(year, month)),
    {},
  );
  const rawVersions = safeParse<Version[]>(
    storage.getItem(versionsStorageKey(year, month)),
    [],
  );

  return {
    schedule: migrateScheduleKeys(rawSched, staff),
    prefs: migratePreferencesKeys(rawPrefs, staff),
    versions: Array.isArray(rawVersions)
      ? rawVersions.map((v) => ({
          ...v,
          schedule: migrateScheduleKeys(v.schedule as Record<string, unknown>, staff),
        }))
      : [],
  };
}

export function saveMonthData(
  storage: Storage,
  year: number,
  month: number,
  data: MonthData,
): void {
  storage.setItem(scheduleStorageKey(year, month), JSON.stringify(data.schedule));
  storage.setItem(prefsStorageKey(year, month), JSON.stringify(data.prefs));
  storage.setItem(versionsStorageKey(year, month), JSON.stringify(data.versions));
}

export function saveCategoriesAndStaff(
  storage: Storage,
  categories: StaffCategory[],
  staff: StaffMember[],
): void {
  storage.setItem(CATEGORIES_KEY, JSON.stringify(categories));
  storage.setItem(STAFF_KEY, JSON.stringify(staff));
  storage.setItem(SCHEMA_VERSION_KEY, "4");
}

export function exportFullBackup(
  storage: Storage,
  categories: StaffCategory[],
  staff: StaffMember[],
  activeYear: number,
  activeMonth: number,
  currentMonthData: MonthData,
): FullBackupV4 {
  const months: Record<string, MonthData> = {};
  const monthIds = new Set<string>([monthKey(activeYear, activeMonth)]);

  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    const m =
      /^shift-manager-(\d{4})-(1[01]|[0-9])$/.exec(key) ??
      /^shift-manager-prefs-(\d{4})-(1[01]|[0-9])$/.exec(key) ??
      /^shift-manager-versions-(\d{4})-(1[01]|[0-9])$/.exec(key);
    if (m) monthIds.add(`${m[1]}-${m[2]}`);
  }

  for (const id of monthIds) {
    const [yStr, mStr] = id.split("-");
    const y = Number(yStr);
    const m = Number(mStr);
    months[id] =
      y === activeYear && m === activeMonth
        ? currentMonthData
        : loadMonthData(storage, y, m, staff);
  }

  return {
    version: 4,
    exportedAt: new Date().toISOString(),
    categories,
    staff,
    activeYear,
    activeMonth,
    months,
  };
}

export interface ImportedBackupResult {
  categories: StaffCategory[];
  staff: StaffMember[];
  targetYear: number;
  targetMonth: number;
  importedMonths: Record<string, MonthData>;
  monthCount: number;
}

/**
 * Parses v4 (multi-category), v3 (multi-month), or v2 (legacy single-month) JSON backups.
 */
export function parseBackupJson(rawText: string): ImportedBackupResult {
  const data = JSON.parse(rawText) as Record<string, unknown>;

  if (
    (data.version === 4 || data.version === 3) &&
    Array.isArray(data.staff) &&
    data.months &&
    typeof data.months === "object"
  ) {
    const categories =
      data.version === 4
        ? normalizeCategories(data.categories)
        : normalizeCategories(null, data.rules as Partial<Rules> | undefined);
    const staff = normalizeStaffList(data.staff, categories[0].id);
    const importedMonths: Record<string, MonthData> = {};

    for (const [mKey, rawMonth] of Object.entries(data.months as Record<string, unknown>)) {
      if (!/^\d{4}-(?:1[01]|[0-9])$/.test(mKey) || !rawMonth || typeof rawMonth !== "object") continue;
      const md = rawMonth as Partial<MonthData>;
      importedMonths[mKey] = {
        schedule: migrateScheduleKeys((md.schedule ?? {}) as Record<string, unknown>, staff),
        prefs: migratePreferencesKeys((md.prefs ?? {}) as Record<string, unknown>, staff),
        versions: Array.isArray(md.versions)
          ? md.versions.map((v) => ({
              ...v,
              schedule: migrateScheduleKeys(v.schedule as Record<string, unknown>, staff),
            }))
          : [],
      };
    }

    const keys = Object.keys(importedMonths);
    const targetYear = Number.isInteger(data.activeYear)
      ? Number(data.activeYear)
      : Number(keys[0]?.split("-")[0] ?? new Date().getFullYear());
    const targetMonth = Number.isInteger(data.activeMonth)
      ? Number(data.activeMonth)
      : Number(keys[0]?.split("-")[1] ?? new Date().getMonth());

    return {
      categories,
      staff,
      targetYear,
      targetMonth,
      importedMonths,
      monthCount: keys.length,
    };
  }

  // Legacy v2 single-month format
  if (
    data.schedule &&
    typeof data.schedule === "object" &&
    Array.isArray(data.staff) &&
    Number.isInteger(data.year) &&
    Number.isInteger(data.month)
  ) {
    const categories = normalizeCategories(null, data.rules as Partial<Rules> | undefined);
    const staff = normalizeStaffList(data.staff, categories[0].id);
    const year = Number(data.year);
    const month = Number(data.month);
    const mKey = monthKey(year, month);
    const versions = Array.isArray(data.versions)
      ? (data.versions as Version[]).map((v) => ({
          ...v,
          schedule: migrateScheduleKeys(v.schedule as Record<string, unknown>, staff),
        }))
      : [];

    return {
      categories,
      staff,
      targetYear: year,
      targetMonth: month,
      importedMonths: {
        [mKey]: {
          schedule: migrateScheduleKeys(data.schedule as Record<string, unknown>, staff),
          prefs: migratePreferencesKeys((data.prefs ?? {}) as Record<string, unknown>, staff),
          versions,
        },
      },
      monthCount: 1,
    };
  }

  throw new Error("Fișierul nu este o copie ShiftPulse validă");
}
