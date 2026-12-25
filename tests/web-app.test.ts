import assert from "node:assert/strict";
import test from "node:test";
import { generateForCategories, generateSchedule } from "../lib/generator.ts";
import {
  buildPremiumTable,
  carryInPremium,
  computePremiumHours,
  holidayMapWithNextYear,
  iso,
  monthDays,
  weekKey,
  previousMonthPremium,
} from "../lib/holidays.ts";
import { buildShiftIcs, icsFileName } from "../lib/ics.ts";
import { buildGroups } from "../lib/groups.ts";
import { fillNorm } from "../lib/norm-fill.ts";
import { computePersonNorm } from "../lib/norm.ts";
import { locationRulesFromPreset } from "../lib/presets.ts";
import { holidayDayIndexes, monthOvertime } from "../lib/overtime.ts";
import { rotationMode } from "../lib/rotation.ts";
import { MAX_COVERAGE_VALUE, setRuleValue } from "../lib/rules-edit.ts";
import { moveStaff } from "../lib/staff-move.ts";
import { restConflicts, shortDayRestDays, shortNightRestDays, staffShiftReader } from "../lib/rest-rules.ts";
import {
  ensureMigratedStorage,
  exportFullBackup,
  loadMonthData,
  normalizeStaffList,
  parseBackupJson,
  saveMonthData,
} from "../lib/storage.ts";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_STAFF,
  RULES_12H_FULL,
  RULES_12H_SIMILAR,
  RULES_8H_DAY_ONLY,
  RULES_8H_THREE_SHIFTS,
  RULES_8H_TWO_SHIFTS,
  normalizeRules,
  shiftKey,
  type Schedule,
  type StaffCategory,
} from "../lib/types.ts";
import { validateSchedule } from "../lib/validator.ts";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

test("generates Z for 12h categories and preserves L (liber) without reducing monthly norm", () => {
  const asistenti = DEFAULT_STAFF.filter((m) => m.categoryId === "cat-asistenti");
  const liberKey1 = shiftKey(asistenti[0].id, 4);
  const liberKey2 = shiftKey(asistenti[0].id, 12);

  const t0 = performance.now();
  const schedule = generateForCategories(
    2026,
    9,
    { [liberKey1]: "L", [liberKey2]: "L" },
    DEFAULT_CATEGORIES,
    DEFAULT_STAFF,
    {},
  );
  const elapsed = performance.now() - t0;
  // Prag larg: doar prinde regresii mari (de obicei ~60 ms); nu depinde de viteza calculatorului de CI.
  assert.ok(elapsed < 1500, `Expected <1500ms for all 3 categories, got ${elapsed.toFixed(1)}ms`);

  assert.equal(schedule[liberKey1], "L");
  assert.equal(schedule[liberKey2], "L");

  const asistentiCat = DEFAULT_CATEGORIES.find((c) => c.id === "cat-asistenti")!;
  const asistentiVal = validateSchedule(2026, 9, schedule, asistenti, {}, asistentiCat.rules);
  assert.equal(asistentiVal.stats[asistenti[0].id].l, 2);
  assert.equal(
    asistentiVal.stats[asistenti[0].id].targetHours,
    asistentiVal.stats[asistenti[1].id].targetHours,
  );
  for (const m of asistenti) {
    assert.ok(asistentiVal.stats[m.id].z > 0);
    const read = staffShiftReader(schedule, {}, {}, m.id, 31, 30);
    for (let d = 0; d < 31; d++) {
      assert.deepEqual(
        restConflicts(read, d, read(d), { shiftHours: 12, allowConsecutiveDays: false }),
        [],
      );
    }
  }
});

test("8h 3-shift mode generates T1, T2, N respecting T2->T1 rest and individual preferences", () => {
  const team = DEFAULT_STAFF.filter((m) => m.categoryId === "cat-ingrijitoare");
  const prefs = {
    [team[0].id]: { unavailable: [], preferred: [], preferredShift: "T1" as const },
  };
  const schedule = generateSchedule(2026, 9, {}, team, prefs, RULES_8H_THREE_SHIFTS);
  const val = validateSchedule(2026, 9, schedule, team, prefs, RULES_8H_THREE_SHIFTS);

  // Person set to Doar Dimineață (T1) gets only T1 (0 T2, 0 N)
  assert.ok(val.stats[team[0].id].t1 > 0);
  assert.equal(val.stats[team[0].id].t2, 0);
  assert.equal(val.stats[team[0].id].n, 0);

  // Team overall has T1, T2, and N shifts, with zero 8h rest conflicts (no T2->T1, no work day after N)
  const totalT2 = team.reduce((sum, m) => sum + val.stats[m.id].t2, 0);
  const totalN = team.reduce((sum, m) => sum + val.stats[m.id].n, 0);
  assert.ok(totalT2 > 0, "8h 3-shift schedule must generate T2 afternoon shifts");
  assert.ok(totalN > 0, "8h 3-shift schedule must generate N night shifts");

  for (const m of team) {
    const read = staffShiftReader(schedule, {}, {}, m.id, 31, 30);
    for (let d = 0; d < 31; d++) {
      assert.deepEqual(
        restConflicts(read, d, read(d), { shiftHours: 8, allowConsecutiveDays: true }),
        [],
      );
    }
  }
});

test("Dec 31 night shift: 7h of Jan 1 (Anul Nou) are counted in January, not December", () => {
  const dates = monthDays(2026, 11);
  const holidays = holidayMapWithNextYear(2026);
  // Tura întreagă are 7h de sărbătoare (1 ianuarie, 00:00–07:00)...
  assert.equal(computePremiumHours(new Date(2026, 11, 31), "N", holidays), 7);
  // ...dar în decembrie (după data orelor) nu se numără nimic, iar orele trec în ianuarie.
  const table = buildPremiumTable(dates, holidays);
  assert.equal(table.N[30], 0);
  const previous = { "p1:30": "N" } as const;
  assert.equal(carryInPremium({ ...previous }, "p1", 2027, 0), 7);
  assert.equal(carryInPremium({ ...previous }, "p2", 2027, 0), 0);
  const jan = validateSchedule(
    2027,
    0,
    {},
    [{ id: "p1", name: "Ana", categoryId: "c" }],
    {},
    DEFAULT_CATEGORIES[0].rules,
    { ...previous },
  );
  assert.equal(jan.stats.p1.premium, 7, "ianuarie include orele din noaptea de 31 decembrie");
});

test("Nov 30 night: 5h in November, 7h carried into December (Ziua Națională)", () => {
  const prev = { "p1:29": "N" } as const; // 30 noiembrie 2026 (luni, sărbătoare)
  assert.equal(previousMonthPremium({ ...prev }, "p1", 2026, 11), 5);
  assert.equal(carryInPremium({ ...prev }, "p1", 2026, 11), 7);
});

test("generator with a loaded previous month keeps rest rules and stays valid", () => {
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti");
  const rules = DEFAULT_CATEGORIES[0].rules;
  const previous = generateSchedule(2026, 10, {}, staff, {}, rules);
  const schedule = generateSchedule(2026, 11, {}, staff, {}, rules, previous);
  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules, previous);
  assert.ok(!validation.warnings.some((w) => w.includes("după noapte")));
  for (const m of staff) {
    assert.ok(validation.stats[m.id].premium >= 0);
  }
});

test("migrates legacy D shifts to Z and preserves T1/T2/L in v4 backup/import", () => {
  const storage = new MemoryStorage();
  storage.setItem("shift-manager-staff", JSON.stringify(["Ana", "Ion"]));
  storage.setItem(
    "shift-manager-2026-9",
    JSON.stringify({ "0-0": "D", "1-1": "N", "0-2": "L", "1-3": "T2" }),
  );

  const { categories, staff } = ensureMigratedStorage(storage);
  const oct = loadMonthData(storage, 2026, 9, staff);
  assert.equal(oct.schedule["staff-1:0"], "Z");
  assert.equal(oct.schedule["staff-2:1"], "N");
  assert.equal(oct.schedule["staff-1:2"], "L");
  assert.equal(oct.schedule["staff-2:3"], "T2");

  const backup = exportFullBackup(storage, categories, staff, 2026, 9, oct);
  const parsed = parseBackupJson(JSON.stringify(backup));
  assert.equal(parsed.importedMonths["2026-9"].schedule["staff-2:3"], "T2");
});

test("person set to Doar Zi (preferredShift: Z) never receives night shifts", () => {
  const asistenti = DEFAULT_STAFF.filter((m) => m.categoryId === "cat-asistenti");
  const dayOnlyPerson = asistenti[0];
  const prefs = {
    [dayOnlyPerson.id]: { unavailable: [], preferred: [], preferredShift: "Z" as const },
  };
  const schedule = generateForCategories(
    2026,
    9,
    {},
    DEFAULT_CATEGORIES,
    DEFAULT_STAFF,
    prefs,
    {},
    {},
    "cat-asistenti",
  );
  const asistentiCat = DEFAULT_CATEGORIES.find((c) => c.id === "cat-asistenti")!;
  const val = validateSchedule(2026, 9, schedule, asistenti, prefs, asistentiCat.rules);
  assert.equal(val.stats[dayOnlyPerson.id].n, 0);
  assert.equal(val.stats[dayOnlyPerson.id].targetNights, 0);
  assert.ok(val.stats[dayOnlyPerson.id].z > 0);
});

test("mixed team supports T1, T2, T1+T2 (no nights), and 8h 3-shift (T1+T2+T3) alongside 12h staff", () => {
  const asistenti = DEFAULT_STAFF.filter((m) => m.categoryId === "cat-asistenti");
  const prefs = {
    [asistenti[0].id]: { unavailable: [], preferred: [], preferredShift: "T1" as const },
    [asistenti[1].id]: { unavailable: [], preferred: [], preferredShift: "T1T2" as const },
    [asistenti[2].id]: { unavailable: [], preferred: [], preferredShift: "8h" as const },
  };
  const schedule = generateForCategories(
    2026,
    9,
    {},
    DEFAULT_CATEGORIES,
    DEFAULT_STAFF,
    prefs,
    {},
    {},
    "cat-asistenti",
  );
  const asistentiCat = DEFAULT_CATEGORIES.find((c) => c.id === "cat-asistenti")!;
  const val = validateSchedule(2026, 9, schedule, asistenti, prefs, asistentiCat.rules);
  assert.ok(val.stats[asistenti[0].id].t1 > 0, "T1 person gets T1 shifts");
  assert.equal(val.stats[asistenti[0].id].n, 0);
  assert.ok(val.stats[asistenti[1].id].t1 > 0 && val.stats[asistenti[1].id].t2 > 0, "T1T2 person gets both T1 and T2");
  assert.equal(val.stats[asistenti[1].id].n, 0, "T1T2 person gets 0 nights");
  assert.ok(val.stats[asistenti[2].id].t3 > 0, "8h 3-shift person gets T3 (22-07) shifts");
});

test("short night rest exception: N, 1 free day, then shift is allowed only when enabled", () => {
  const schedule: Record<string, string> = { "s:0": "N", "s:2": "Z" };
  const read = staffShiftReader(schedule, {}, {}, "s", 10, 0);
  const strict = { shiftHours: 12 as const, allowConsecutiveDays: false };
  assert.deepEqual(restConflicts(read, 2, "Z", strict), [0]);
  assert.deepEqual(restConflicts(read, 2, "Z", { ...strict, allowShortNightRest: true }), []);

  // Ziua imediat următoare nopții rămâne interzisă chiar și cu excepția (repaus legal minim 12h).
  const tooSoon: Record<string, string> = { "s:0": "N", "s:1": "Z" };
  const readSoon = staffShiftReader(tooSoon, {}, {}, "s", 10, 0);
  assert.deepEqual(
    restConflicts(readSoon, 1, "Z", { ...strict, allowShortNightRest: true }),
    [0],
  );
  assert.deepEqual(shortNightRestDays(read, 10), [2]);
});

test("generator uses short night rest at most once per person and only when enabled", () => {
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti").slice(0, 5);
  const baseRules = { ...DEFAULT_CATEGORIES[0].rules };
  const days = monthDays(2026, 11).length;

  const run = (allow: boolean) => {
    const rules = { ...baseRules, allowShortNightRest: allow };
    const schedule = generateSchedule(2026, 11, {}, staff, {}, rules);
    const validation = validateSchedule(2026, 11, schedule, staff, {}, rules);
    const perPerson = staff.map((member) => {
      const read = staffShiftReader(schedule, {}, {}, member.id, days, 31);
      return shortNightRestDays(read, days).length;
    });
    return { validation, perPerson };
  };

  const off = run(false);
  assert.ok(off.perPerson.every((n) => n === 0), "fără bifă nu există excepții");

  const on = run(true);
  assert.ok(on.perPerson.every((n) => n <= 1), "maxim o excepție pe persoană");
  assert.ok(
    !on.validation.warnings.some((w) => w.includes("excepții de repaus")),
    "validatorul nu raportează depășirea limitei",
  );
  assert.ok(
    !on.validation.warnings.some((w) => w.includes("după noapte (12h)")),
    "nu apar conflicte de repaus",
  );
});

test("ICS export: shifts, overnight end date, leave as all-day, stable UIDs, escaping", () => {
  const schedule = {
    "p1:0": "Z",
    "p1:1": "N",
    "p1:4": "T2",
    "p1:6": "C",
    "p2:2": "Z",
  } as const;
  const now = new Date(Date.UTC(2026, 11, 1, 10, 0, 0));
  const { text, eventCount } = buildShiftIcs({
    staffId: "p1",
    staffName: "Ana, Maria; Pop",
    year: 2026,
    month: 11,
    schedule: { ...schedule },
    now,
  });
  assert.equal(eventCount, 4, "doar tura persoanei, fără ale colegilor");
  assert.ok(text.startsWith("BEGIN:VCALENDAR\r\n") && text.endsWith("END:VCALENDAR\r\n"));
  assert.ok(text.includes("DTSTART:20261201T070000\r\nDTEND:20261201T190000"));
  assert.ok(
    text.includes("DTSTART:20261202T190000\r\nDTEND:20261203T070000"),
    "noaptea se termină în ziua următoare",
  );
  assert.ok(text.includes("DTSTART;VALUE=DATE:20261207\r\nDTEND;VALUE=DATE:20261208"));
  assert.ok(text.includes("UID:shiftmanager-p1-2026-12-02@shiftmanager"));
  assert.ok(text.includes("X-WR-CALNAME:Ture Ana\\, Maria\\; Pop"));
  assert.ok(text.includes("DTSTAMP:20261201T100000Z"));
  for (const line of text.split("\r\n")) {
    assert.ok(new TextEncoder().encode(line).length <= 75, `linie prea lungă: ${line}`);
  }
  assert.equal(icsFileName("Ștefan Ionescu", 2026, 11), "Ture-Stefan-Ionescu-2026-12.ics");
});

test("default staff use generic names; legacy default names migrate, custom names stay", () => {
  assert.deepEqual(
    DEFAULT_STAFF.map((m) => m.name),
    [
      ...Array.from({ length: 8 }, (_, i) => `Asistent ${i + 1}`),
      "Infirmier 1",
      "Infirmier 2",
      "Infirmier 3",
      "Brancardier 1",
      "Brancardier 2",
      ...Array.from({ length: 5 }, (_, i) => `Îngrijitoare de curățenie ${i + 1}`),
    ],
  );
  const stored = [
    { id: "staff-1", name: "Camelia", categoryId: "cat-asistenti" },
    { id: "staff-2", name: "Nume schimbat de utilizator", categoryId: "cat-asistenti" },
    { id: "staff-inf-4", name: "Marius P.", categoryId: "cat-infirmiere" },
    { id: "staff-ing-3", name: "Mariana V.", categoryId: "cat-ingrijitoare" },
    { id: "custom-1", name: "Camelia", categoryId: "cat-asistenti" },
  ];
  const result = normalizeStaffList(stored);
  assert.deepEqual(
    result.map((m) => m.name),
    ["Asistent 1", "Nume schimbat de utilizator", "Brancardier 1", "Îngrijitoare de curățenie 3", "Camelia"],
  );
});

test("8h two-shift format (T1 + T2, no nights) generates only T1/T2 and fills the norm", () => {
  const staff = DEFAULT_STAFF.slice(0, 5);
  for (const month of [0, 3, 11]) {
    const schedule = generateSchedule(2026, month, {}, staff, {}, RULES_8H_TWO_SHIFTS);
    const kinds = new Set(Object.values(schedule));
    assert.deepEqual([...kinds].sort(), ["T1", "T2"]);
    const validation = validateSchedule(2026, month, schedule, staff, {}, RULES_8H_TWO_SHIFTS);
    for (const m of staff) assert.equal(validation.stats[m.id].diff, 0);
    assert.ok(!validation.warnings.some((w) => w.includes("repaus")));
  }
});

test("holiday Z overtime: legal holidays covered by Z (12h) in rotation, outside the norm", () => {
  const staff = DEFAULT_STAFF.slice(0, 6);
  const rules = { ...RULES_8H_TWO_SHIFTS, holidayZOvertime: true };
  const holidays = holidayDayIndexes(2026, 11); // 1, 25, 26 decembrie
  assert.deepEqual(holidays, [0, 24, 25]);

  const schedule = generateSchedule(2026, 11, {}, staff, {}, rules);
  const holidayWorkers: string[] = [];
  for (const di of holidays) {
    const zWorkers = staff.filter((m) => schedule[shiftKey(m.id, di)] === "Z");
    assert.equal(zWorkers.length, 1, `o singură tură Z în ziua ${di + 1}`);
    holidayWorkers.push(zWorkers[0].id);
    for (const m of staff) {
      assert.ok(!["T1", "T2"].includes(schedule[shiftKey(m.id, di)]), "fără T1/T2 în sărbători");
    }
  }
  assert.equal(new Set(holidayWorkers).size, 3, "rotație: persoane diferite");

  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules);
  for (const m of staff) {
    const worked = holidayWorkers.includes(m.id);
    assert.equal(validation.stats[m.id].overtime, worked ? 12 : 0);
    assert.equal(validation.stats[m.id].diff, 0, "orele suplimentare nu consumă norma");
  }
  assert.ok(!validation.warnings.some((w) => w.includes("tura de după-masă")));

  // Fără opțiune, personalul 8h nu primește Z.
  const off = generateSchedule(2026, 11, {}, staff, {}, RULES_8H_TWO_SHIFTS);
  assert.ok(!Object.values(off).includes("Z"));
});

test("holiday Z rotation respects history: who earned more before is scheduled later", () => {
  const staff = DEFAULT_STAFF.slice(0, 4);
  const rules = { ...RULES_8H_TWO_SHIFTS, holidayZOvertime: true };
  const history = { [staff[0].id]: 48, [staff[1].id]: 24, [staff[2].id]: 0, [staff[3].id]: 0 };
  const schedule = generateSchedule(2026, 11, {}, staff, {}, rules, {}, {}, history);
  const first = staff.find((m) => schedule[shiftKey(m.id, 0)] === "Z");
  assert.ok(first && first.id !== staff[0].id, "cel cu cele mai multe ore anterioare nu e primul");
  assert.equal(schedule[shiftKey(staff[0].id, 0)], undefined);
});

test("R (compensatory day off) lowers the norm like leave, is kept by regeneration and tracked", () => {
  const staff = DEFAULT_STAFF.slice(0, 5);
  const rules = RULES_8H_TWO_SHIFTS;
  const pinnedR = { [shiftKey(staff[0].id, 2)]: "R" } as const; // 3 dec 2026 (joi, zi lucrătoare)
  const dates = monthDays(2026, 11);
  const holidays = holidayMapWithNextYear(2026);
  const base = computePersonNorm(dates, holidays, {}, staff[0].id, rules);
  const withR = computePersonNorm(dates, holidays, { ...pinnedR }, staff[0].id, rules);
  assert.equal(base.targetHours - withR.targetHours, 8);

  const schedule = generateForCategories(
    2026,
    11,
    { ...pinnedR },
    [{ id: "c", name: "X", color: "blue", rules: { ...rules } }],
    staff.map((m) => ({ ...m, categoryId: "c" })),
    {},
  );
  assert.equal(schedule[shiftKey(staff[0].id, 2)], "R");
  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules);
  assert.equal(validation.stats[staff[0].id].r, 1);
  assert.equal(validation.stats[staff[0].id].recovered, 8);
  assert.equal(validation.stats[staff[0].id].diff, 0);

  // Ianuarie 2026: 1 ian = sărbătoare (Z → 12h câștigate); R luni 5 ian recuperează 8h;
  // R sâmbătă 3 ian și R în sărbătoarea de 6 ian nu recuperează nimic (nu sunt zile lucrătoare).
  assert.deepEqual(monthOvertime({ "p:0": "Z", "p:2": "R", "p:4": "R", "p:5": "R" }, "p", 2026, 0), {
    earned: 12,
    recovered: 8,
  });
});

const Z_ONLY_ROTATION = {
  ...RULES_12H_FULL,
  hasNights: false,
  nightMin: 0,
  nightMax: 0,
  monthlyNights: 0,
  weeklyNights: 0,
  allowConsecutiveDays: true,
  strictRotation: true,
};

test("strict weekly rotation T1+T2+T3: one shift per week, T1 → T2 → T3, balanced groups", () => {
  const staff = DEFAULT_STAFF.slice(0, 6);
  const rules = { ...RULES_8H_THREE_SHIFTS, strictRotation: true };
  const previous = generateSchedule(2026, 10, {}, staff, {}, rules);
  const schedule = generateSchedule(2026, 11, {}, staff, {}, rules, previous);
  const dates = monthDays(2026, 11);

  // fiecare persoană are aceeași tură pe tot blocul luni–vineri (zile lucrătoare)
  const weekShift = new Map<string, string>();
  for (const m of staff) {
    dates.forEach((d, i) => {
      const s = schedule[shiftKey(m.id, i)];
      if (!["T1", "T2", "T3"].includes(s)) return;
      const key = `${m.id}:${weekKey(d)}`;
      assert.ok(!weekShift.has(key) || weekShift.get(key) === s, `tură unică pe săptămână (${key})`);
      weekShift.set(key, s);
    });
  }
  // săptămâna următoare urmează ciclul T1 → T2 → T3 → T1
  const order = { T1: "T2", T2: "T3", T3: "T1" } as Record<string, string>;
  for (const m of staff) {
    const weeks = [...new Set(dates.map((d) => weekKey(d)))];
    for (let w = 0; w + 1 < weeks.length; w++) {
      const a = weekShift.get(`${m.id}:${weeks[w]}`);
      const b = weekShift.get(`${m.id}:${weeks[w + 1]}`);
      if (a && b) assert.equal(b, order[a]);
    }
  }
  // grupe echilibrate: într-o zi lucrătoare, 2 pe fiecare tură
  const wed = dates.findIndex((d) => d.getDay() === 3 && !holidayMapWithNextYear(2026)[iso(2026, 11, d.getDate())]);
  const counts = { T1: 0, T2: 0, T3: 0 } as Record<string, number>;
  for (const m of staff) counts[schedule[shiftKey(m.id, wed)]]++;
  assert.deepEqual(counts, { T1: 2, T2: 2, T3: 2 });

  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules, previous);
  assert.deepEqual(validation.warnings, [], "fără avertismente (nopți consecutive permise, fără conflicte de repaus)");
});

test("strict weekly rotation: weekends and holidays covered by Z (12h) overtime", () => {
  const staff = DEFAULT_STAFF.slice(0, 6);
  const rules = { ...RULES_8H_TWO_SHIFTS, strictRotation: true };
  const schedule = generateSchedule(2026, 11, {}, staff, {}, rules);
  const dates = monthDays(2026, 11);
  const holidays = holidayMapWithNextYear(2026);
  dates.forEach((d, i) => {
    const workday = d.getDay() > 0 && d.getDay() < 6 && !holidays[iso(2026, 11, d.getDate())];
    const zCount = staff.filter((m) => schedule[shiftKey(m.id, i)] === "Z").length;
    assert.equal(zCount, workday ? 0 : 1, `ziua ${i + 1}`);
  });
  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules);
  const overtime = staff.reduce((s, m) => s + validation.stats[m.id].overtime, 0);
  const nonWorkdays = dates.filter(
    (d) => d.getDay() === 0 || d.getDay() === 6 || holidays[iso(2026, 11, d.getDate())],
  ).length;
  assert.equal(overtime, 12 * nonWorkdays);
  for (const m of staff) assert.equal(validation.stats[m.id].diff, 0);
});

test("strict Z Z off off rotation: 2 on, 2 off, 2 people per day, continuous across months", () => {
  const staff = DEFAULT_STAFF.slice(0, 4);
  const nov = generateSchedule(2026, 10, {}, staff, {}, Z_ONLY_ROTATION);
  const dec = generateSchedule(2026, 11, {}, staff, {}, Z_ONLY_ROTATION, nov);
  const days = (s: Record<string, string>, id: string, count: number) =>
    Array.from({ length: count }, (_, i) => (s[shiftKey(id, i)] === "Z" ? "Z" : "."));
  for (const m of staff) {
    const line = [...days(nov, m.id, 30), ...days(dec, m.id, 31)].join("");
    assert.ok(!line.includes("ZZZ"), "niciodată 3 Z la rând");
    assert.ok(!line.includes("..."), "niciodată 3 zile libere la rând");
    assert.ok(!line.includes("Z.Z"), "tiparul e Z Z liber liber");
  }
  for (const schedule of [nov, dec]) {
    const total = Object.keys(schedule).length;
    const monthLen = schedule === nov ? 30 : 31;
    assert.equal(total, monthLen * 2, "două persoane pe zi");
  }
  const validation = validateSchedule(2026, 11, dec, staff, {}, Z_ONLY_ROTATION, nov);
  assert.deepEqual(validation.warnings, []);
});

test("legacy N8 (8h night) is migrated to T3 in stored months, backups and preferences", () => {
  const storage = new MemoryStorage();
  storage.setItem("shift-manager-staff", JSON.stringify(["Ana", "Ion"]));
  storage.setItem(
    "shift-manager-2026-9",
    JSON.stringify({ "0-0": "N8", "1-1": "T3", "0-2": "Z" }),
  );
  storage.setItem(
    "shift-manager-prefs-2026-9",
    JSON.stringify({ "0": { unavailable: [], preferred: [], preferredShift: "N8" } }),
  );
  const { categories, staff } = ensureMigratedStorage(storage);
  const oct = loadMonthData(storage, 2026, 9, staff);
  assert.equal(oct.schedule["staff-1:0"], "T3");
  assert.equal(oct.schedule["staff-2:1"], "T3");
  assert.equal(oct.prefs["staff-1"]?.preferredShift, "8h");

  const backup = JSON.parse(JSON.stringify(exportFullBackup(storage, categories, staff, 2026, 9, oct)));
  backup.months["2026-9"].schedule["staff-1:5"] = "N8";
  const parsed = parseBackupJson(JSON.stringify(backup));
  assert.equal(parsed.importedMonths["2026-9"].schedule["staff-1:5"], "T3");
});

function patternPrefs(map: Record<string, "Z" | "T1" | "T2" | "T1T2" | "8h">) {
  return Object.fromEntries(
    Object.entries(map).map(([id, preferredShift]) => [
      id,
      { unavailable: [], preferred: [], preferredShift },
    ]),
  );
}

test("personal formats: Z Z liber liber and T1+T2 rotation apply per person in a normal category", () => {
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti");
  const rules = DEFAULT_CATEGORIES[0].rules; // 12h Z + N, fără rotație strictă
  const zz = staff[0].id;
  const rot = staff[1].id;
  const prefs = patternPrefs({ [zz]: "Z", [rot]: "T1T2" });
  const previous = generateSchedule(2026, 10, {}, staff, prefs, rules);
  const schedule = generateSchedule(2026, 11, {}, staff, prefs, rules, previous);
  const days = monthDays(2026, 11);

  const zzLine = [
    ...monthDays(2026, 10).map((_, i) => (previous[shiftKey(zz, i)] === "Z" ? "Z" : ".")),
    ...days.map((_, i) => (schedule[shiftKey(zz, i)] === "Z" ? "Z" : ".")),
  ].join("");
  assert.ok(!zzLine.includes("ZZZ") && !zzLine.includes("...") && !zzLine.includes("Z.Z"), zzLine);
  assert.ok(Object.keys(schedule).filter((k) => k.startsWith(`${zz}:`)).every((k) => schedule[k] === "Z"));

  // T1+T2: tură unică pe săptămână, alternând T1 ↔ T2, doar luni–vineri
  const weekly = new Map<string, string>();
  days.forEach((d, i) => {
    const s = schedule[shiftKey(rot, i)];
    if (!s) return;
    assert.ok(s === "T1" || s === "T2");
    assert.ok(d.getDay() >= 1 && d.getDay() <= 5);
    const key = weekKey(d);
    assert.ok(!weekly.has(key) || weekly.get(key) === s);
    weekly.set(key, s);
  });
  const seq = [...weekly.values()];
  for (let i = 0; i + 1 < seq.length; i++) assert.notEqual(seq[i], seq[i + 1]);

  // colegii fără model sunt generați ca înainte, iar modelele fixe nu produc avertismente
  const validation = validateSchedule(2026, 11, schedule, staff, prefs, rules, previous);
  assert.ok(!validation.warnings.some((w) => w.includes(staff[0].name) || w.includes(staff[1].name)));
  assert.ok(Object.keys(schedule).some((k) => k.startsWith(`${staff[2].id}:`)));
});

test("personal format overrides category rotation: Z Z liber liber person inside a T1+T2+T3 category", () => {
  const staff = DEFAULT_STAFF.slice(0, 6);
  const rules = { ...RULES_8H_THREE_SHIFTS, strictRotation: true };
  const prefs = patternPrefs({ [staff[0].id]: "Z", [staff[1].id]: "T1" });
  const schedule = generateSchedule(2026, 11, {}, staff, prefs, rules);
  const days = monthDays(2026, 11);
  const shifts0 = days.map((_, i) => schedule[shiftKey(staff[0].id, i)] ?? ".").join("");
  assert.ok(/^[Z.]+$/.test(shifts0) && !shifts0.includes("ZZZ") && !shifts0.includes("..."));
  const holidays = holidayMapWithNextYear(2026);
  days.forEach((d, i) => {
    const s = schedule[shiftKey(staff[1].id, i)];
    const workday = d.getDay() > 0 && d.getDay() < 6 && !holidays[iso(2026, 11, d.getDate())];
    if (workday) assert.equal(s, "T1", `ziua ${i + 1} doar T1`);
  });
  const validation = validateSchedule(2026, 11, schedule, staff, prefs, rules);
  assert.deepEqual(validation.warnings, []);
});

function twoPointCategory(): StaffCategory {
  return {
    id: "cat-asistenti",
    name: "Asistenți medicali",
    color: "blue",
    rules: locationRulesFromPreset("12h-day"),
    locations: [
      { id: "A", name: "Punct A", rules: locationRulesFromPreset("12h-day") },
      { id: "B", name: "Punct B", rules: locationRulesFromPreset("12h-full") },
    ],
  };
}

test("work points: coverage defaults (min 1 day, min 1 night where nights exist)", () => {
  const a = locationRulesFromPreset("12h-day");
  assert.equal(a.weekdayDayMin, 1);
  assert.equal(a.weekendDayMin, 1);
  assert.equal(a.hasNights, false);
  assert.equal(a.nightMin, 0);
  const b = locationRulesFromPreset("12h-full");
  assert.equal(b.weekdayDayMin, 1);
  assert.equal(b.nightMin, 1);
  assert.ok(b.nightMax >= 1);
});

test("work points: groups follow the month's assignment; no point chosen → first point", () => {
  const cat = twoPointCategory();
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti");
  const prefs: Record<string, { unavailable: number[]; preferred: number[]; preferredShift: "any"; locationId?: string }> = {};
  staff.forEach((m, i) => {
    prefs[m.id] = {
      unavailable: [],
      preferred: [],
      preferredShift: "any",
      locationId: i < 3 ? "A" : i < 7 ? "B" : undefined,
    };
  });
  const groups = buildGroups([cat], staff, prefs);
  assert.deepEqual(groups.map((g) => g.label), ["Asistenți medicali · Punct A", "Asistenți medicali · Punct B"]);
  assert.equal(groups[0].staff.length, 4, "3 alocate + 1 fără alegere (implicit primul punct)");
  assert.equal(groups[1].staff.length, 4);
});

test("work points: Punct A (only Z) follows Z Z liber liber, Punct B (Z + N) covers day and night", () => {
  const cat = twoPointCategory();
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti");
  const prefs: Record<string, { unavailable: number[]; preferred: number[]; preferredShift: "any"; locationId?: string }> = {};
  staff.forEach((m, i) => {
    prefs[m.id] = { unavailable: [], preferred: [], preferredShift: "any", locationId: i < 3 ? "A" : "B" };
  });
  const schedule = generateForCategories(2026, 11, {}, [cat], staff, prefs);
  const [groupA, groupB] = buildGroups([cat], staff, prefs);
  const days = monthDays(2026, 11);

  for (const m of groupA.staff) {
    const line = days.map((_, i) => (schedule[shiftKey(m.id, i)] === "Z" ? "Z" : ".")).join("");
    assert.ok(!Object.values(Object.fromEntries(days.map((_, i) => [i, schedule[shiftKey(m.id, i)]]))).includes("N"));
    assert.ok(!line.includes("ZZZ") && !line.includes("..."), line);
  }
  const valA = validateSchedule(2026, 11, schedule, groupA.staff, prefs, groupA.rules);
  assert.deepEqual(valA.warnings, []);

  const valB = validateSchedule(2026, 11, schedule, groupB.staff, prefs, groupB.rules);
  assert.ok(!valB.warnings.some((w) => w.includes("după noapte")), "fără conflicte de repaus");
  // fiecare zi: minim 1 de zi (punct B) — acoperirea de noapte se judecă la echipe de 5+ persoane
  assert.ok(valB.dayCoverage.every((c) => c.d >= 1));
});

test("work points scenario: Punct A with 2 people (Z Z liber liber) and Punct B with 8 people (Z + N)", () => {
  const cat = twoPointCategory();
  const staff = DEFAULT_STAFF.slice(0, 10).map((m) => ({ ...m, categoryId: cat.id }));
  const prefs: Record<string, { unavailable: number[]; preferred: number[]; preferredShift: "any"; locationId: string }> = {};
  staff.forEach((m, i) => {
    prefs[m.id] = { unavailable: [], preferred: [], preferredShift: "any", locationId: i < 2 ? "A" : "B" };
  });
  const [groupA, groupB] = buildGroups([cat], staff, prefs);
  assert.equal(groupA.staff.length, 2);
  assert.equal(groupB.staff.length, 8);

  let previous = {};
  let coverageGaps = 0;
  for (let month = 0; month < 12; month++) {
    const schedule = generateForCategories(2026, month, {}, [cat], staff, prefs, previous);
    const valA = validateSchedule(2026, month, schedule, groupA.staff, prefs, groupA.rules, previous);
    const valB = validateSchedule(2026, month, schedule, groupB.staff, prefs, groupB.rules, previous);
    assert.deepEqual(valA.warnings, [], `Punct A, luna ${month + 1}`);
    // Punct A: exact o persoană pe Z în fiecare zi
    monthDays(2026, month).forEach((_, i) => {
      const z = groupA.staff.filter((m) => schedule[shiftKey(m.id, i)] === "Z").length;
      assert.equal(z, 1, `Punct A, luna ${month + 1}, ziua ${i + 1}`);
    });
    assert.ok(!valB.warnings.some((w) => w.includes("după noapte")), "fără conflicte de repaus în B");
    coverageGaps += valB.dayCoverage.filter((c) => c.d < 1 || c.n < 1).length;
    previous = schedule;
  }
  assert.equal(coverageGaps, 0, "Punct B: minim 1 de zi și 1 noapte în fiecare zi, în toate lunile");
});

test("short day rest exception: Z after Z is allowed only when enabled, and counted", () => {
  const schedule: Record<string, string> = { "s:0": "Z", "s:1": "Z" };
  const read = staffShiftReader(schedule, {}, {}, "s", 10, 0);
  const strict = { shiftHours: 12 as const, allowConsecutiveDays: false };
  assert.deepEqual(restConflicts(read, 1, "Z", strict), [0]);
  assert.deepEqual(restConflicts(read, 1, "Z", { ...strict, allowShortDayRest: true }), []);
  assert.deepEqual(shortDayRestDays(read, 10), [1]);
  // trei Z la rând = două excepții
  const three = staffShiftReader({ "s:0": "Z", "s:1": "Z", "s:2": "Z" }, {}, {}, "s", 10, 0);
  assert.deepEqual(shortDayRestDays(three, 10), [1, 2]);
});

test("generator uses Z after Z at most once per person per month, only when enabled, and completes more of the norm", () => {
  const staff = DEFAULT_STAFF.slice(0, 7);
  const base = locationRulesFromPreset("12h-full");
  const days = (month: number) => monthDays(2026, month).length;
  const run = (allow: boolean) => {
    const rules = { ...base, allowShortDayRest: allow };
    let missing = 0;
    let exceptions = 0;
    let previous: Schedule = {};
    for (let month = 0; month < 6; month++) {
      const schedule = generateSchedule(2026, month, {}, staff, {}, rules, previous);
      const validation = validateSchedule(2026, month, schedule, staff, {}, rules, previous);
      assert.ok(!validation.warnings.some((w) => w.includes("excepții de repaus după tura de zi")));
      assert.ok(!validation.warnings.some((w) => w.includes("după noapte")));
      for (const m of staff) {
        missing += Math.max(0, -validation.stats[m.id].diff);
        const read = staffShiftReader(schedule, previous, {}, m.id, days(month), new Date(2026, month, 0).getDate());
        const count = shortDayRestDays(read, days(month)).length;
        assert.ok(count <= 1, `${m.name}, luna ${month + 1}: ${count} excepții`);
        exceptions += count;
      }
      previous = schedule;
    }
    return { missing, exceptions };
  };
  const off = run(false);
  const on = run(true);
  assert.equal(off.exceptions, 0, "fără bifă nu există Z Z");
  assert.ok(on.exceptions > 0, "cu bifă se folosește excepția");
  assert.ok(on.missing < off.missing, `mai puține lipsuri de normă (${on.missing}h față de ${off.missing}h)`);
});

test("overtime follows the person's format: T1 person in a 12h category earns 12h per Z on weekends/holidays", () => {
  const cat = DEFAULT_CATEGORIES.find((c) => c.id === "cat-ingrijitoare")!;
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === cat.id);
  const person = staff[0];
  const prefs = { [person.id]: { unavailable: [], preferred: [], preferredShift: "T1" as const } };
  const dates = monthDays(2026, 11);
  const holidays = holidayMapWithNextYear(2026);
  const base: Schedule = {};
  const nonWorkdays: number[] = [];
  dates.forEach((d, i) => {
    const workday = d.getDay() > 0 && d.getDay() < 6 && !holidays[iso(2026, 11, d.getDate())];
    if (workday) base[shiftKey(person.id, i)] = "T1";
    else nonWorkdays.push(i);
  });

  let previousOvertime = -1;
  for (const k of [0, 1, 2, 3]) {
    const schedule: Schedule = { ...base };
    nonWorkdays.slice(0, k).forEach((i) => (schedule[shiftKey(person.id, i)] = "Z"));
    const stats = validateSchedule(2026, 11, schedule, staff, prefs, cat.rules).stats[person.id];
    assert.equal(stats.overtime, 12 * k, `${k} Z → ${12 * k}h suplimentare`);
    assert.ok(stats.overtime > previousOvertime, "crește cu fiecare Z");
    assert.equal(stats.diff, 0, "orele suplimentare nu intră în diferența față de normă");
    previousOvertime = stats.overtime;
  }

  // T1 lucrat sâmbătă/duminică de o persoană cu program fix luni–vineri: nu e oră suplimentară
  // (în weekend se lucrează doar Z), ci depășire de normă semnalată cu avertisment.
  const weekend: Schedule = { ...base, [shiftKey(person.id, nonWorkdays[0])]: "T1" };
  const weekendResult = validateSchedule(2026, 11, weekend, staff, prefs, cat.rules);
  assert.equal(weekendResult.stats[person.id].overtime, 0);
  assert.equal(weekendResult.stats[person.id].diff, 8);
  assert.ok(weekendResult.warnings.some((w) => w.includes("doar Z")));

  // fără program fix (persoană „ca în categorie” într-o categorie 8h), T1 în weekend rămâne normă
  const free: Schedule = { ...weekend };
  const rules8h = { ...RULES_8H_TWO_SHIFTS };
  const freeStats = validateSchedule(2026, 11, free, staff, {}, rules8h).stats[person.id];
  assert.equal(freeStats.overtime, 0);
});

test("8h T1-only: T1 Monday–Friday, weekends and holidays covered by Z overtime (strict by default)", () => {
  const rules = normalizeRules({ ...RULES_8H_DAY_ONLY });
  assert.equal(rules.strictRotation, true, "pornește activată dacă nu e setată explicit");
  // Chiar dacă o categorie salvată are rotația strictă „oprită”, la doar-T1 regula rămâne activă.
  const savedOff = normalizeRules({ ...RULES_8H_DAY_ONLY, strictRotation: false });
  assert.equal(rotationMode(savedOff), "weekly");

  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-ingrijitoare");
  const dates = monthDays(2026, 11);
  const holidays = holidayMapWithNextYear(2026);
  const schedule = generateSchedule(2026, 11, {}, staff, {}, savedOff);
  const nonWorkday = (i: number) => {
    const d = dates[i];
    return d.getDay() === 0 || d.getDay() === 6 || Boolean(holidays[iso(2026, 11, d.getDate())]);
  };
  dates.forEach((_, i) => {
    const kinds = staff.map((m) => schedule[shiftKey(m.id, i)]);
    if (nonWorkday(i)) {
      assert.deepEqual(kinds.filter(Boolean), ["Z"], `ziua ${i + 1}: un singur Z`);
    } else {
      assert.ok(kinds.every((k) => k === "T1"), `ziua ${i + 1}: toți pe T1`);
    }
  });
  const validation = validateSchedule(2026, 11, schedule, staff, {}, rules);
  let overtime = 0;
  for (const m of staff) {
    assert.equal(validation.stats[m.id].diff, 0);
    overtime += validation.stats[m.id].overtime;
  }
  assert.equal(overtime, 12 * dates.filter((_, i) => nonWorkday(i)).length);
  assert.deepEqual(validation.warnings, []);
});

test("moveStaff: reorder, move to another point, move to another category (resets point)", () => {
  const staff = [
    { id: "a", name: "A", categoryId: "c1" },
    { id: "b", name: "B", categoryId: "c1" },
    { id: "c", name: "C", categoryId: "c1" },
    { id: "d", name: "D", categoryId: "c2" },
  ];
  const prefs: Record<string, { unavailable: number[]; preferred: number[]; preferredShift: "any"; locationId?: string }> = {
    a: { unavailable: [3], preferred: [], preferredShift: "any", locationId: "P1" },
  };

  // reordonare în aceeași categorie: C înaintea lui A
  const reorder = moveStaff(staff, prefs, "c", { staffId: "a", after: false, categoryId: "c1", locationId: "P1" });
  assert.deepEqual(reorder!.staff.map((m) => m.id), ["c", "a", "b", "d"]);
  assert.equal(reorder!.prefs.c.locationId, "P1", "C intră în punctul lui A");

  // inserare după persoana țintă
  const after = moveStaff(staff, prefs, "a", { staffId: "b", after: true, categoryId: "c1", locationId: "P1" });
  assert.deepEqual(after!.staff.map((m) => m.id), ["b", "a", "c", "d"]);
  assert.equal(after!.prefs, prefs, "același punct → preferințele rămân neschimbate");

  // mutare în alt punct (rând-titlu): ajunge la sfârșitul categoriei, cu punctul nou
  const toPoint = moveStaff(staff, prefs, "a", { categoryId: "c1", locationId: "P2" });
  assert.deepEqual(toPoint!.staff.map((m) => m.id), ["b", "c", "a", "d"]);
  assert.equal(toPoint!.prefs.a.locationId, "P2");
  assert.deepEqual(toPoint!.prefs.a.unavailable, [3], "restul preferințelor se păstrează");

  // mutare în altă categorie: punctul vechi dispare
  const toCategory = moveStaff(staff, prefs, "a", { staffId: "d", after: true, categoryId: "c2" });
  assert.equal(toCategory!.staff.find((m) => m.id === "a")!.categoryId, "c2");
  assert.deepEqual(toCategory!.staff.map((m) => m.id), ["b", "c", "d", "a"]);
  assert.equal(toCategory!.prefs.a.locationId, undefined);

  // fără schimbare
  assert.equal(moveStaff(staff, prefs, "a", { staffId: "a", categoryId: "c1" }), null);
  assert.equal(moveStaff(staff, prefs, "a", { staffId: "b", after: false, categoryId: "c1", locationId: "P1" }), null);
});

test("no false 'short day rest' warnings for a person on Z Z liber liber", () => {
  const staff = DEFAULT_STAFF.filter((s) => s.categoryId === "cat-asistenti");
  const rules = { ...RULES_12H_FULL, allowShortDayRest: true };
  const prefs = {
    [staff[0].id]: { unavailable: [], preferred: [], preferredShift: "Z" as const },
  };
  const schedule = generateSchedule(2026, 11, {}, staff, prefs, rules);
  const validation = validateSchedule(2026, 11, schedule, staff, prefs, rules);
  assert.deepEqual(
    validation.warnings.filter((w) => w.includes("excepții de repaus")),
    [],
  );
});

test("rules editing keeps min <= max and clamps values", () => {
  const base = { ...RULES_12H_FULL, weekdayDayMin: 2, weekdayDayMax: 3, nightMin: 1, nightMax: 2 };
  assert.equal(setRuleValue(base, "weekdayDayMin", 5).weekdayDayMax, 5, "minimul ridică maximul");
  assert.equal(setRuleValue(base, "weekdayDayMax", 1).weekdayDayMin, 1, "maximul coboară minimul");
  assert.equal(setRuleValue(base, "nightMax", 0).nightMin, 0);
  assert.equal(setRuleValue(base, "weekdayDayMax", 999).weekdayDayMax, MAX_COVERAGE_VALUE);
  assert.equal(setRuleValue(base, "weekdayDayMin", -4).weekdayDayMin, 0);
  // reguli salvate/importate cu min > max se corectează la normalizare
  const fixed = normalizeRules({ ...base, weekendDayMin: 4, weekendDayMax: 1 });
  assert.ok(fixed.weekendDayMax >= fixed.weekendDayMin);
});

test("backup import ignores invalid month keys (only months 0-11 are valid)", () => {
  const storage = new MemoryStorage();
  const { categories, staff } = ensureMigratedStorage(storage);
  const empty = { schedule: {}, prefs: {}, versions: [] };
  const backup = JSON.parse(JSON.stringify(exportFullBackup(storage, categories, staff, 2026, 10, empty)));
  backup.months = { "2026-10": empty, "2026-11": empty, "2026-12": empty, "2026-99": empty };
  const parsed = parseBackupJson(JSON.stringify(backup));
  assert.deepEqual(Object.keys(parsed.importedMonths).sort(), ["2026-10", "2026-11"]);
});

test("fillNorm adds shifts to under-norm staff without breaking rest rules or max coverage", () => {
  const staff = Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, name: `A${i + 1}`, categoryId: "c" }));
  const rules = { ...RULES_12H_FULL, weekdayDayMin: 2, weekdayDayMax: 3, weekendDayMin: 2, weekendDayMax: 3, nightMin: 1, nightMax: 2 };
  const category = { id: "c", name: "Asistenți", rules } as unknown as StaffCategory;
  const groups = buildGroups([category], staff, {});
  const schedule = generateSchedule(2026, 9, {}, staff, {}, rules);
  const before = validateSchedule(2026, 9, schedule, staff, {}, rules);
  const result = fillNorm(2026, 9, schedule, groups, {});
  const after = validateSchedule(2026, 9, result.schedule, staff, {}, rules);
  for (const m of staff) {
    assert.ok(after.stats[m.id].diff >= before.stats[m.id].diff, "nimeni nu coboară sub ce avea");
    assert.ok(after.stats[m.id].diff <= 0 || before.stats[m.id].diff > 0, "nu depășește norma");
  }
  assert.ok(after.warnings.length <= before.warnings.length, "nu apar avertismente noi");
  // concediile/liberele fixate rămân neschimbate
  for (const [k, v] of Object.entries(schedule)) {
    if (v === "C" || v === "L" || v === "R") assert.equal(result.schedule[k], v);
  }
});

test("fillNorm closes 12h gaps by re-planning a person's row (7 staff, October)", () => {
  const staff = Array.from({ length: 7 }, (_, i) => ({ id: `b${i}`, name: `B${i + 1}`, categoryId: "c" }));
  const rules = { ...RULES_12H_FULL, weekdayDayMin: 2, weekdayDayMax: 3, weekendDayMin: 2, weekendDayMax: 3, nightMin: 1, nightMax: 2 };
  const groups = buildGroups([{ id: "c", name: "A", rules } as unknown as StaffCategory], staff, {});
  const schedule = generateSchedule(2026, 9, {}, staff, {}, rules);
  const before = validateSchedule(2026, 9, schedule, staff, {}, rules);
  const result = fillNorm(2026, 9, schedule, groups, {});
  const after = validateSchedule(2026, 9, result.schedule, staff, {}, rules);
  const under = (v: typeof before) => staff.filter((m) => v.stats[m.id].diff < 0).length;
  assert.ok(under(after) <= under(before));
  assert.ok(after.warnings.length <= before.warnings.length);
  assert.ok(!after.warnings.some((w) => w.includes("după noapte") || w.includes("repaus sub 24h")));
});

const ZNLL_ROTATION = { ...RULES_12H_FULL, strictRotation: true };

test("rotație Z N liber liber: 4 persoane, ciclu continuu, 1 Z + 1 N pe zi, fără avertismente de acoperire", () => {
  const staff = DEFAULT_STAFF.slice(0, 4);
  const rules = { ...ZNLL_ROTATION, weekdayDayMin: 1, weekdayDayMax: 1, weekendDayMin: 1, weekendDayMax: 1, nightMin: 1, nightMax: 1 };
  assert.equal(rotationMode(rules), "zNLL");
  const nov = generateSchedule(2026, 10, {}, staff, {}, rules);
  const dec = generateSchedule(2026, 11, {}, staff, {}, rules, nov);
  const dates = monthDays(2026, 11);

  for (const m of staff) {
    // ordinea e mereu Z, N, liber, liber (cu luna anterioară ca punct de plecare)
    const seq = [...Array.from({ length: 4 }, (_, k) => nov[shiftKey(m.id, 26 + k)]), ...dates.map((_, i) => dec[shiftKey(m.id, i)])].map((s) => s ?? "-");
    for (let i = 1; i < seq.length; i++) {
      if (seq[i] === "N") assert.equal(seq[i - 1], "Z", `N vine după Z (${m.name}, poziția ${i})`);
      if (seq[i] === "Z") assert.notEqual(seq[i - 1], "Z", `fără Z Z (${m.name})`);
    }
  }
  dates.forEach((_, i) => {
    assert.equal(staff.filter((m) => dec[shiftKey(m.id, i)] === "Z").length, 1, `o Z în ziua ${i + 1}`);
    assert.equal(staff.filter((m) => dec[shiftKey(m.id, i)] === "N").length, 1, `o N în ziua ${i + 1}`);
  });
  const val = validateSchedule(2026, 11, dec, staff, {}, rules, nov);
  assert.deepEqual(
    val.warnings.filter((w) => !w.includes("față de normă")),
    [],
    "fără avertismente de repaus sau acoperire",
  );
});

test("Z N liber liber: diferența de până la 12h față de normă nu dă avertisment, peste 12h da", () => {
  const staff = DEFAULT_STAFF.slice(0, 4);
  const rules = { ...ZNLL_ROTATION, weekdayDayMin: 1, weekdayDayMax: 1, weekendDayMin: 1, weekendDayMax: 1, nightMin: 1, nightMax: 1 };
  const dec = generateSchedule(2026, 11, {}, staff, {}, rules);
  const val = validateSchedule(2026, 11, dec, staff, {}, rules);
  for (const m of staff) {
    const diff = val.stats[m.id].diff;
    const warned = val.warnings.some((w) => w.includes(m.name) && w.includes("față de normă"));
    assert.equal(warned, Math.abs(diff) > 12, `${m.name}: diff ${diff}h`);
  }
});

test("Z N liber liber: Z Z consecutiv rămâne avertisment", () => {
  const staff = DEFAULT_STAFF.slice(0, 4);
  // Chiar și cu opțiunea generală „zile consecutive” activă.
  const rules = { ...ZNLL_ROTATION, allowConsecutiveDays: true };
  const dec = generateSchedule(2026, 11, {}, staff, {}, rules);
  const m = staff[0];
  const zi = [...Array(31).keys()].find((i) => dec[shiftKey(m.id, i)] === "Z" && i < 30)!;
  dec[shiftKey(m.id, zi + 1)] = "Z";
  const val = validateSchedule(2026, 11, dec, staff, {}, rules);
  assert.ok((val.cellWarnings[shiftKey(m.id, zi + 1)] ?? []).length > 0 || (val.cellWarnings[shiftKey(m.id, zi)] ?? []).length > 0);
});

test("BO and CFP absences reduce the norm like leave and stay pinned on regeneration", () => {
  const staff = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, name: `D${i + 1}`, categoryId: "c" }));
  const rules = { ...RULES_12H_FULL, weekdayDayMin: 2, weekdayDayMax: 3, weekendDayMin: 2, weekendDayMax: 3, nightMin: 1, nightMax: 2 };
  const category = { id: "c", name: "A", rules } as unknown as StaffCategory;
  const pinned: Schedule = {};
  for (let d = 0; d < 31; d++) {
    pinned[`d0:${d}`] = "BO"; // concediu medical toată luna
    pinned[`d1:${d}`] = "CFP"; // fără plată toată luna
  }
  pinned["d2:5"] = "BO"; // marți, zi lucrătoare
  const next = generateForCategories(2026, 9, pinned, [category], staff, {});
  const v = validateSchedule(2026, 9, next, staff, {}, rules);
  assert.equal(next["d0:5"], "BO");
  assert.equal(next["d1:5"], "CFP");
  assert.equal(next["d2:5"], "BO");
  assert.equal(v.stats.d0.targetHours, 0);
  assert.equal(v.stats.d0.diff, 0);
  assert.equal(v.stats.d0.bo, 31);
  assert.equal(v.stats.d1.cfp, 31);
  assert.ok(v.stats.d2.workingLeaveDays >= 1, "o zi BO într-o zi lucrătoare scade norma");
  assert.ok(!v.warnings.some((w) => /^D[12]:/.test(w)), "persoanele în concediu toată luna nu au avertismente");
  // se păstrează la salvare/import
  const storage = new MemoryStorage();
  storage.setItem("shift-manager-2026-9", JSON.stringify({ "d0:0": "BO", "d1:0": "CFP" }));
  const loaded = loadMonthData(storage, 2026, 9, staff).schedule;
  assert.equal(loaded["d0:0"], "BO");
  assert.equal(loaded["d1:0"], "CFP");
});

test("Z N liber liber: golurile lăsate de concediu se umplu cu persoane libere, cu repaus respectat", () => {
  const staff = DEFAULT_STAFF.slice(0, 5);
  const rules = { ...RULES_12H_SIMILAR, strictRotation: true };
  const pinned: Record<string, "C"> = {};
  for (let d = 5; d < 12; d++) pinned[shiftKey(staff[0].id, d)] = "C";
  const schedule = generateSchedule(2027, 0, pinned, staff, {}, rules);
  const val = validateSchedule(2027, 0, schedule, staff, {}, rules);
  assert.equal(val.dayCoverage.filter((d) => !d.nightOk).length, 0, "nicio noapte goală");
  assert.equal(val.dayCoverage.filter((d) => !d.dayOk).length, 0, "nicio zi goală");
  assert.deepEqual(
    val.warnings.filter((w) => !w.includes("față de normă")),
    [],
    "fără avertismente de repaus",
  );
  for (let d = 5; d < 12; d++) assert.equal(schedule[shiftKey(staff[0].id, d)], "C", "concediul rămâne");
});

test("avertisment „prea puține persoane” când acoperirea cere mai mulți oameni decât există", () => {
  const rules = { ...RULES_12H_SIMILAR, strictRotation: true };
  const few = DEFAULT_STAFF.slice(0, 3);
  const valFew = validateSchedule(2027, 0, generateSchedule(2027, 0, {}, few, {}, rules), few, {}, rules);
  assert.ok(valFew.warnings.some((w) => w.includes("Prea puține persoane")));
  const enough = DEFAULT_STAFF.slice(0, 6);
  const valEnough = validateSchedule(2027, 0, generateSchedule(2027, 0, {}, enough, {}, rules), enough, {}, rules);
  assert.ok(!valEnough.warnings.some((w) => w.includes("Prea puține persoane")));
});

test("avertismentul „prea puține persoane” ține cont de personalul doar pe zi (Z)", () => {
  const rules = { ...RULES_12H_FULL, weekdayDayMin: 2, weekendDayMin: 2, nightMin: 1 };
  const staff = DEFAULT_STAFF.slice(0, 8);
  const prefs: Record<string, { unavailable: number[]; preferredShift: "any" | "Z" }> = {};
  staff.forEach((m, i) => (prefs[m.id] = { unavailable: [], preferredShift: i < 4 ? "any" : "Z" }));
  const val = validateSchedule(2027, 0, {}, staff, prefs as never, rules);
  assert.ok(!val.warnings.some((w) => w.includes("Prea puține persoane")), "4 cu noapte + 4 doar zi ajung");
});

test("categorie mixtă 12h + 8h: personalul fix pe 8h cu noapte (T3) se numără la avertisment și la umplerea nopților", () => {
  const rules = { ...RULES_12H_SIMILAR, strictRotation: true };
  const staff = DEFAULT_STAFF.slice(0, 8);
  const prefs: Record<string, { unavailable: number[]; preferredShift: "any" | "8h" }> = {};
  staff.forEach((m, i) => (prefs[m.id] = { unavailable: [], preferredShift: i < 5 ? "any" : "8h" }));
  const schedule = generateSchedule(2027, 0, {}, staff, prefs as never, rules);
  const val = validateSchedule(2027, 0, schedule, staff, prefs as never, rules);
  assert.ok(!val.warnings.some((w) => w.includes("Prea puține persoane")), "8h cu noapte se numără");
  // o noapte deja acoperită cu T3 nu primește încă o N din umplere: totalul de nopți 12h nu crește
  // peste ce pune ciclul singur
  const withoutFill = val.dayCoverage.filter((d) => !d.nightOk).length;
  assert.equal(withoutFill, 0, "nicio noapte goală");
  const nCount = staff.filter((m) => schedule[shiftKey(m.id, 20)] === "N" || schedule[shiftKey(m.id, 20)] === "T3").length;
  assert.ok(nCount >= rules.nightMin);
});

test("pinned shifts survive regeneration, norm completion and storage", () => {
  const staff = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, name: `E${i + 1}`, categoryId: "c" }));
  const rules = { ...RULES_12H_FULL, weekdayDayMin: 2, weekdayDayMax: 3, weekendDayMin: 2, weekendDayMax: 3, nightMin: 1, nightMax: 2 };
  const category = { id: "c", name: "A", rules } as unknown as StaffCategory;
  const base = generateForCategories(2026, 9, {}, [category], staff, {});

  // fixăm primele 4 ture de lucru ale primelor 4 persoane
  const prefs: Record<string, { unavailable: number[]; preferred: number[]; preferredShift: "any"; pinned: number[] }> = {};
  const pinnedKeys: string[] = [];
  for (const m of staff.slice(0, 4)) {
    const days: number[] = [];
    for (let d = 0; d < 31 && days.length < 4; d++) {
      if (["Z", "N"].includes(base[`${m.id}:${d}`] ?? "")) {
        days.push(d + 1);
        pinnedKeys.push(`${m.id}:${d}`);
      }
    }
    prefs[m.id] = { unavailable: [], preferred: [], preferredShift: "any", pinned: days };
  }

  const again = generateForCategories(2026, 9, base, [category], staff, prefs);
  for (const k of pinnedKeys) assert.equal(again[k], base[k], `tura fixată ${k} rămâne`);
  const v = validateSchedule(2026, 9, again, staff, prefs, rules);
  assert.ok(!v.warnings.some((w) => w.includes("după noapte") || w.includes("repaus sub 24h")));

  // Completează norma nu atinge turele fixate
  const groups = buildGroups([category], staff, prefs);
  const filled = fillNorm(2026, 9, again, groups, prefs);
  for (const k of pinnedKeys) assert.equal(filled.schedule[k], base[k]);

  // fixările se păstrează la salvare/încărcare
  const storage = new MemoryStorage();
  saveMonthData(storage, 2026, 9, { schedule: again, prefs, versions: [] });
  const loaded = loadMonthData(storage, 2026, 9, staff);
  assert.deepEqual(loaded.prefs.e0.pinned, prefs.e0.pinned);
});
