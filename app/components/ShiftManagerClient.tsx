"use client";
/* eslint-disable react-hooks/set-state-in-effect -- localStorage is loaded when the selected month changes */

import { Fragment, type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CATEGORY_THEMES } from "@/lib/category-theme";
import { generateForCategories } from "@/lib/generator";
import {
  DAYS,
  holidayMapWithNextYear,
  isSpecialMoment,
  iso,
  MONTHS,
  monthDays,
  parseDays,
} from "@/lib/holidays";
import { countMonthWorkingDays } from "@/lib/norm";
import {
  ensureMigratedStorage,
  exportFullBackup,
  loadMonthData,
  parseBackupJson,
  saveCategoriesAndStaff,
  saveMonthData,
} from "@/lib/storage";
import {
  createCategoryId,
  createStaffId,
  DEFAULT_CATEGORIES,
  DEFAULT_STAFF,
  EMPTY_PREFERENCE,
  monthKey,
  normalizeRules,
  shiftKey,
  type CategoryColor,
  type Preference,
  type Preferences,
  type Rules,
  type Schedule,
  type StaffCategory,
  type StaffMember,
  type WorkLocation,
  type ValidationResult,
  type Version,
} from "@/lib/types";
import { validateSchedule } from "@/lib/validator";
import { APP_AUTHOR, APP_VERSION } from "@/lib/version";
import { buildShiftIcs, icsFileName } from "@/lib/ics";
import { buildGroups, rulesForStaff, staffLocation } from "@/lib/groups";
import { countUnderNorm, fillNorm } from "@/lib/norm-fill";
import { MAX_COVERAGE_VALUE, setRuleValue } from "@/lib/rules-edit";
import { moveStaff, type StaffMoveTarget } from "@/lib/staff-move";
import { effectivePersonShiftHours } from "@/lib/norm";
import { monthOvertime } from "@/lib/overtime";
import { isT1OnlyFormat, supportsStrictRotation } from "@/lib/rotation";
import { CategoryModal } from "./CategoryModal";
import { ShiftLegend } from "./ShiftLegend";

interface DialogState {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  infoOnly?: boolean;
  onConfirm?: () => void;
}

const NUMERIC_RULE_FIELDS: [string, keyof Rules, "day" | "afternoon" | "night"][] = [
  ["Zi / Dimineață lucrătoare min", "weekdayDayMin", "day"],
  ["Zi / Dimineață lucrătoare max", "weekdayDayMax", "day"],
  ["Zi / Dimineață weekend min", "weekendDayMin", "day"],
  ["Zi / Dimineață weekend max", "weekendDayMax", "day"],
  ["După-masă (T2) lucrătoare min", "weekdayAfternoonMin", "afternoon"],
  ["După-masă (T2) lucrătoare max", "weekdayAfternoonMax", "afternoon"],
  ["După-masă (T2) weekend min", "weekendAfternoonMin", "afternoon"],
  ["După-masă (T2) weekend max", "weekendAfternoonMax", "afternoon"],
  ["Noapte minim", "nightMin", "night"],
  ["Noapte maxim", "nightMax", "night"],
  ["Nopți / lună", "monthlyNights", "night"],
  ["Nopți / săptămână", "weeklyNights", "night"],
];

function downloadFile(name: string, text: string, type: string) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], { type }));
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ShiftManagerClient() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [categories, setCategories] = useState<StaffCategory[]>(DEFAULT_CATEGORIES);
  const [staff, setStaff] = useState<StaffMember[]>(DEFAULT_STAFF);
  /** "all" = Grafic comun cu toate categoriile, sau ID-ul unei categorii pentru pagina ei dedicată */
  const [activePage, setActivePage] = useState<"all" | string>("all");
  const [rulesEditCatId, setRulesEditCatId] = useState<string>(DEFAULT_CATEGORIES[0].id);

  const [schedule, setSchedule] = useState<Schedule>({});
  const [prefs, setPrefs] = useState<Preferences>({});
  const [versions, setVersions] = useState<Version[]>([]);
  const [adjacent, setAdjacent] = useState<{ previous: Schedule; following: Schedule }>({
    previous: {},
    following: {},
  });

  const [panel, setPanel] = useState<"staff" | "rules" | "stats" | null>(null);
  const [paintShift, setPaintShift] = useState<"cycle" | "Z" | "N" | "T1" | "T2" | "T3" | "C" | "BO" | "CFP" | "L" | "R" | "pin" | "clear">("cycle");
  const [newName, setNewName] = useState("");
  const [newMemberCatId, setNewMemberCatId] = useState<string>(DEFAULT_CATEGORIES[0].id);
  const [dragKey, setDragKey] = useState<string | null>(null);
  // Tragerea persoanelor (reordonare / mutare între categorii și puncte de lucru).
  const [dragStaffId, setDragStaffId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ staffId?: string; groupKey?: string; after?: boolean } | null>(null);
  const [status, setStatus] = useState("Salvat local în browser");
  // Rămâne vizibil cât timp salvarea în browser nu funcționează (spațiu plin, mod privat etc.).
  const [monthSaveError, setMonthSaveError] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState(false);
  const saveError = monthSaveError || settingsSaveError;
  const [past, setPast] = useState<Schedule[]>([]);
  const [future, setFuture] = useState<Schedule[]>([]);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [categoryModal, setCategoryModal] = useState<
    { open: true; editing: StaffCategory | null } | { open: false }
  >({ open: false });

  const fileRef = useRef<HTMLInputElement>(null);
  const hydratedGlobalRef = useRef(false);
  // Luna se încarcă după ce personalul a fost citit din memorie, nu la fiecare schimbare a listei
  // (redenumire, adăugare, mutare): altfel s-ar goli Undo și s-ar suprascrie modificările nesalvate.
  const [hydrated, setHydrated] = useState(false);
  const staffRef = useRef<StaffMember[]>(DEFAULT_STAFF);
  const loadedMonthRef = useRef<string | null>(null);
  const activeMonthId = monthKey(year, month);

  const dates = useMemo(() => monthDays(year, month), [year, month]);
  const holidays = useMemo(() => holidayMapWithNextYear(year), [year]);
  const workingDays = useMemo(() => countMonthWorkingDays(dates, holidays), [dates, holidays]);

  const activeCategory = useMemo(
    () => (activePage === "all" ? null : categories.find((c) => c.id === activePage) ?? null),
    [activePage, categories],
  );

  const visibleCategories = useMemo(
    () => (activeCategory ? [activeCategory] : categories),
    [activeCategory, categories],
  );

  const visibleStaff = useMemo(
    () =>
      activeCategory ? staff.filter((m) => m.categoryId === activeCategory.id) : staff,
    [activeCategory, staff],
  );

  // Ținta panoului „Reguli”: o categorie sau un punct de lucru al ei.
  const rulesTargets = useMemo(() => {
    const list: { key: string; label: string; categoryId: string; locationId?: string; rules: Rules }[] = [];
    for (const c of visibleCategories) {
      if (c.locations && c.locations.length > 0) {
        for (const l of c.locations) {
          list.push({
            key: `${c.id}:${l.id}`,
            label: `${c.name} · ${l.name}`,
            categoryId: c.id,
            locationId: l.id,
            rules: l.rules,
          });
        }
      } else {
        list.push({ key: c.id, label: c.name, categoryId: c.id, rules: c.rules });
      }
    }
    return list;
  }, [visibleCategories]);
  const rulesTarget = rulesTargets.find((t) => t.key === rulesEditCatId) ?? rulesTargets[0];

  const staffCategoryMap = useMemo(() => {
    const map = new Map<string, StaffCategory>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  // Hydrate categories & staff from browser localStorage
  useEffect(() => {
    hydratedGlobalRef.current = false;
    try {
      const migrated = ensureMigratedStorage(localStorage);
      setCategories(migrated.categories);
      setStaff(migrated.staff);
      if (migrated.categories[0]) {
        setRulesEditCatId(migrated.categories[0].id);
        setNewMemberCatId(migrated.categories[0].id);
      }
    } catch {
      // Fallback to defaults
    }
    setHydrated(true);
    // Cere browserului să nu șteargă datele locale automat când e puțin spațiu.
    navigator.storage?.persist?.().catch(() => {});
    const timer = setTimeout(() => {
      hydratedGlobalRef.current = true;
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Ține la zi lista curentă de persoane pentru încărcarea lunii (declarat înaintea ei).
  useEffect(() => {
    staffRef.current = staff;
  }, [staff]);

  // Load selected month + adjacent months from browser localStorage
  useEffect(() => {
    if (!hydrated) return;
    const members = staffRef.current;
    loadedMonthRef.current = null;
    try {
      const current = loadMonthData(localStorage, year, month, members);
      setSchedule(current.schedule);
      setVersions(current.versions);

      const prevDate = new Date(year, month - 1, 1);
      const nextDate = new Date(year, month + 1, 1);
      const previousData = loadMonthData(
        localStorage,
        prevDate.getFullYear(),
        prevDate.getMonth(),
        members,
      );
      const previous = previousData.schedule;
      // Punctul de lucru se păstrează de la o lună la alta, până îl schimbi.
      const inheritedPrefs = { ...current.prefs };
      for (const [id, p] of Object.entries(previousData.prefs)) {
        if (p.locationId && !inheritedPrefs[id]?.locationId) {
          inheritedPrefs[id] = { ...(inheritedPrefs[id] ?? EMPTY_PREFERENCE), locationId: p.locationId };
        }
      }
      setPrefs(inheritedPrefs);
      const following = loadMonthData(
        localStorage,
        nextDate.getFullYear(),
        nextDate.getMonth(),
        members,
      ).schedule;
      setAdjacent({ previous, following });
    } catch {
      setSchedule({});
      setPrefs({});
      setVersions([]);
      setAdjacent({ previous: {}, following: {} });
    }
    setPast([]);
    setFuture([]);
    const timer = setTimeout(() => {
      loadedMonthRef.current = activeMonthId;
    }, 0);
    return () => clearTimeout(timer);
  }, [year, month, activeMonthId, hydrated]);

  // Persist current month
  useEffect(() => {
    if (loadedMonthRef.current !== activeMonthId) return;
    try {
      saveMonthData(localStorage, year, month, { schedule, prefs, versions });
      setMonthSaveError(false);
    } catch {
      setMonthSaveError(true);
      setStatus("Eroare la salvarea locală");
    }
  }, [schedule, prefs, versions, year, month, activeMonthId]);

  // Persist categories & staff
  useEffect(() => {
    if (!hydratedGlobalRef.current) return;
    try {
      saveCategoriesAndStaff(localStorage, categories, staff);
      setSettingsSaveError(false);
    } catch {
      setSettingsSaveError(true);
      setStatus("Eroare la salvarea setărilor");
    }
  }, [categories, staff]);

  // Validate each visible category independently according to its own rules
  // Grupuri de lucru: câte unul pe punct de lucru (sau pe categorie, dacă nu are puncte).
  const groups = useMemo(
    () => buildGroups(visibleCategories, staff, prefs),
    [visibleCategories, staff, prefs],
  );

  // Poziția fiecărei persoane în grupul ei (punct de lucru sau categorie), pentru butoanele ↑ ↓.
  const groupPositionByStaff = useMemo(() => {
    const map = new Map<string, { group: (typeof groups)[number]; index: number }>();
    for (const g of groups) g.staff.forEach((m, index) => map.set(m.id, { group: g, index }));
    return map;
  }, [groups]);

  const validationsByGroup = useMemo(() => {
    const map: Record<string, ValidationResult> = {};
    for (const g of groups) {
      map[g.key] = validateSchedule(
        year,
        month,
        schedule,
        g.staff,
        prefs,
        g.rules,
        adjacent.previous,
        adjacent.following,
        groups.length > 1 ? g.label : "",
      );
    }
    return map;
  }, [groups, year, month, schedule, prefs, adjacent]);

  const combinedWarnings = useMemo(
    () => groups.flatMap((g) => validationsByGroup[g.key]?.warnings ?? []),
    [groups, validationsByGroup],
  );

  const combinedCellWarnings = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const g of groups) {
      Object.assign(out, validationsByGroup[g.key]?.cellWarnings ?? {});
    }
    return out;
  }, [groups, validationsByGroup]);

  const combinedStats = useMemo(() => {
    const out: ValidationResult["stats"] = {};
    for (const g of groups) {
      Object.assign(out, validationsByGroup[g.key]?.stats ?? {});
    }
    return out;
  }, [groups, validationsByGroup]);

  // Ore suplimentare (Z în sărbători legale, format 8h) din lunile anterioare, pentru
  // rotația sărbătorilor și soldul de recuperare (calculat în funcție de lunile salvate).
  const overtimeHistory = useMemo(() => {
    const earned: Record<string, number> = {};
    const recovered: Record<string, number> = {};
    // Se judecă după formatul persoanei: un T1 dintr-o categorie de 12h câștigă tot ore suplimentare.
    const eligible = staff.filter((m) => {
      const cat = staffCategoryMap.get(m.categoryId);
      if (!cat) return false;
      return effectivePersonShiftHours(rulesForStaff(cat, prefs[m.id]), prefs[m.id]) === 8;
    });
    if (eligible.length === 0) return { earned, recovered };
    for (let back = 1; back <= 24; back++) {
      const d = new Date(year, month - back, 1);
      let data: Schedule;
      try {
        data = loadMonthData(localStorage, d.getFullYear(), d.getMonth(), staff).schedule;
      } catch {
        continue;
      }
      if (Object.keys(data).length === 0) continue;
      for (const m of eligible) {
        const o = monthOvertime(data, m.id, d.getFullYear(), d.getMonth());
        earned[m.id] = (earned[m.id] ?? 0) + o.earned;
        recovered[m.id] = (recovered[m.id] ?? 0) + o.recovered;
      }
    }
    return { earned, recovered };
  }, [staff, staffCategoryMap, prefs, year, month]);

  const commit = useCallback(
    (next: Schedule, label = "Salvat local în browser") => {
      setPast((p) => [...p.slice(-39), schedule]);
      setFuture([]);
      setSchedule(next);
      setStatus(label);
    },
    [schedule],
  );

  const undo = useCallback(() => {
    const prev = past.at(-1);
    if (!prev) return;
    setFuture((f) => [schedule, ...f]);
    setSchedule(prev);
    setPast((p) => p.slice(0, -1));
    setStatus("Modificare anulată");
  }, [past, schedule]);

  const redo = useCallback(() => {
    const next = future[0];
    if (!next) return;
    setPast((p) => [...p, schedule]);
    setSchedule(next);
    setFuture((f) => f.slice(1));
    setStatus("Modificare refăcută");
  }, [future, schedule]);

  const handleExportBackup = useCallback(() => {
    const backup = exportFullBackup(localStorage, categories, staff, year, month, {
      schedule,
      prefs,
      versions,
    });
    downloadFile(
      `ShiftPulse-backup-${year}-${String(month + 1).padStart(2, "0")}.json`,
      JSON.stringify(backup, null, 2),
      "application/json",
    );
    const count = Object.keys(backup.months).length;
    setStatus(`Backup exportat (${count} ${count === 1 ? "lună" : "luni"})`);
  }, [categories, staff, year, month, schedule, prefs, versions]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const editing = el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
      if (e.key === "Escape") {
        if (categoryModal.open) setCategoryModal({ open: false });
        else if (dialog) setDialog(null);
        else setPanel(null);
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        handleExportBackup();
        return;
      }
      if (editing) return;
      if (k === "z" && e.shiftKey) {
        e.preventDefault();
        redo();
      } else if (k === "z") {
        e.preventDefault();
        undo();
      } else if (k === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [categoryModal.open, dialog, handleExportBackup, undo, redo]);

  const changeMonth = (delta: number) => {
    const d = new Date(year, month + delta, 1);
    setYear(d.getFullYear());
    setMonth(d.getMonth());
  };

  const isPinnedCell = (staffId: string, dayIndex: number): boolean =>
    Boolean(prefs[staffId]?.pinned?.includes(dayIndex + 1));

  const setPinnedDays = (staffId: string, days: number[]) => {
    setPrefs((prev) => {
      const current = prev[staffId] ?? EMPTY_PREFERENCE;
      const { pinned: _old, ...rest } = current;
      void _old;
      const unique = [...new Set(days)].sort((a, b) => a - b);
      return { ...prev, [staffId]: unique.length > 0 ? { ...rest, pinned: unique } : rest };
    });
  };

  const handleTogglePin = (member: StaffMember, dayIndex: number) => {
    const k = shiftKey(member.id, dayIndex);
    const day = dayIndex + 1;
    const pinned = prefs[member.id]?.pinned ?? [];
    if (pinned.includes(day)) {
      setPinnedDays(member.id, pinned.filter((d) => d !== day));
      setStatus("Fixare scoasă");
      return;
    }
    if (!schedule[k] || !["Z", "N", "T1", "T2", "T3"].includes(schedule[k])) {
      setStatus("Se pot fixa doar turele de lucru (Z, N, T1, T2, T3)");
      return;
    }
    setPinnedDays(member.id, [...pinned, day]);
    setStatus("Tură fixată 📌: „Generează” și „Completează norma” n-o mai mută");
  };

  const handlePinAll = () => {
    let count = 0;
    for (const g of groups) {
      for (const m of g.staff) {
        const days: number[] = [];
        for (let i = 0; i < dates.length; i++) {
          if (["Z", "N", "T1", "T2", "T3"].includes(schedule[shiftKey(m.id, i)] ?? "")) days.push(i + 1);
        }
        if (days.length > 0) {
          setPinnedDays(m.id, days);
          count += days.length;
        }
      }
    }
    setStatus(count > 0 ? `${count} ture fixate 📌` : "Nu există ture de fixat");
  };

  const handleClearPins = () => {
    let any = false;
    for (const g of groups) {
      for (const m of g.staff) {
        if ((prefs[m.id]?.pinned?.length ?? 0) > 0) {
          setPinnedDays(m.id, []);
          any = true;
        }
      }
    }
    setStatus(any ? "Toate fixările au fost scoase" : "Nu există ture fixate");
  };

  const pinnedCount = groups.reduce(
    (sum, g) => sum + g.staff.reduce((n, m) => n + (prefs[m.id]?.pinned?.length ?? 0), 0),
    0,
  );

  const handleCellClick = (member: StaffMember, dayIndex: number) => {
    if (paintShift === "pin") {
      handleTogglePin(member, dayIndex);
      return;
    }
    const next = { ...schedule };
    const k = shiftKey(member.id, dayIndex);
    const current = next[k];

    if (paintShift === "clear") {
      if (!current) return;
      delete next[k];
      commit(next);
      return;
    }

    if (paintShift !== "cycle") {
      if (current === paintShift) delete next[k];
      else next[k] = paintShift;
      commit(next);
      return;
    }

    const sequence: ("Z" | "N" | "T1" | "T2" | "T3" | "C" | "BO" | "CFP" | "L" | "R")[] = [
      "Z",
      "N",
      "T1",
      "T2",
      "T3",
      "C",
      "BO",
      "CFP",
      "L",
      "R",
    ];
    if (!current) {
      next[k] = sequence[0];
    } else {
      const idx = sequence.indexOf(current);
      if (idx === -1 || idx === sequence.length - 1) delete next[k];
      else next[k] = sequence[idx + 1];
    }
    commit(next);
  };

  const keyIsPinned = (key: string): boolean => {
    const sep = key.lastIndexOf(":");
    return sep > 0 && isPinnedCell(key.slice(0, sep), Number(key.slice(sep + 1)));
  };

  const handleDrop = (targetKey: string) => {
    if (!dragKey || dragKey === targetKey) return;
    if (keyIsPinned(dragKey) || keyIsPinned(targetKey)) {
      setStatus("Celulă fixată 📌: scoate întâi fixarea ca s-o muți");
      setDragKey(null);
      return;
    }
    const next = { ...schedule };
    const a = next[dragKey];
    const b = next[targetKey];
    if (a) next[targetKey] = a;
    else delete next[targetKey];
    if (b) next[dragKey] = b;
    else delete next[dragKey];
    commit(next, "Tură mutată");
    setDragKey(null);
  };

  const underNormCount = useMemo(
    () => countUnderNorm(groups, prefs, combinedStats),
    [groups, prefs, combinedStats],
  );

  const handleFillNorm = () => {
    const result = fillNorm(
      year,
      month,
      schedule,
      groups,
      prefs,
      adjacent.previous,
      adjacent.following,
    );
    if (result.added === 0) {
      setStatus(
        result.remaining.length === 0
          ? "Toți sunt la normă — nu era nimic de completat"
          : `Nu s-a putut adăuga nimic fără să se încalce repausul sau acoperirea maximă (${result.remaining.length} sub normă)`,
      );
      return;
    }
    commit(
      result.schedule,
      result.remaining.length === 0
        ? `Norma completată: ${result.added} ture adăugate`
        : `Norma completată parțial: ${result.added} ture adăugate, ${result.remaining.length} persoane rămân sub normă`,
    );
  };

  const handleGenerate = () => {
    const t0 = performance.now();
    const next = generateForCategories(
      year,
      month,
      schedule,
      categories,
      staff,
      prefs,
      adjacent.previous,
      adjacent.following,
      activeCategory?.id,
      overtimeHistory.earned,
    );
    const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
    const scopeLabel = activeCategory ? activeCategory.name : "toate categoriile";
    commit(next, `Generat: ${scopeLabel} (${elapsedMs} ms)`);
    setVersions((v) =>
      [
        {
          id: Date.now(),
          label: `${activeCategory ? activeCategory.name : "Toate"} · ${new Date().toLocaleTimeString(
            "ro-RO",
            { hour: "2-digit", minute: "2-digit" },
          )}`,
          schedule: next,
        },
        ...v,
      ].slice(0, 8),
    );
  };

  const handleSaveCategory = (payload: {
    id?: string;
    name: string;
    color: CategoryColor;
    rules: Rules;
    locations?: WorkLocation[];
  }) => {
    const locations = payload.locations?.map((l) => ({ ...l, rules: normalizeRules(l.rules) }));
    if (payload.id) {
      setCategories((prev) =>
        prev.map((c) => {
          if (c.id !== payload.id) return c;
          const { locations: _old, ...rest } = c;
          void _old;
          return {
            ...rest,
            name: payload.name,
            color: payload.color,
            rules: normalizeRules(payload.rules),
            ...(locations && locations.length > 0 ? { locations } : {}),
          };
        }),
      );
      setStatus(`Categoria „${payload.name}” actualizată`);
    } else {
      const created: StaffCategory = {
        id: createCategoryId(),
        name: payload.name,
        color: payload.color,
        rules: normalizeRules(payload.rules),
        ...(locations && locations.length > 0 ? { locations } : {}),
      };
      setCategories((prev) => [...prev, created]);
      setActivePage(created.id);
      setRulesEditCatId(created.id);
      setNewMemberCatId(created.id);
      setStatus(`Categoria „${created.name}” a fost creată`);
    }
  };

  const handleDeleteCategory = (cat: StaffCategory) => {
    if (categories.length <= 1) return;
    const catStaffCount = staff.filter((m) => m.categoryId === cat.id).length;
    setDialog({
      title: "Șterge categoria",
      message: `Sigur ștergi categoria „${cat.name}”${
        catStaffCount > 0 ? ` și cele ${catStaffCount} persoane din ea` : ""
      }?`,
      confirmLabel: "Șterge categoria",
      danger: true,
      onConfirm: () => {
        const removedIds = new Set(
          staff.filter((m) => m.categoryId === cat.id).map((m) => m.id),
        );
        const nextSchedule: Schedule = {};
        for (const [k, v] of Object.entries(schedule)) {
          const sep = k.lastIndexOf(":");
          if (sep > 0 && !removedIds.has(k.slice(0, sep))) nextSchedule[k] = v;
        }
        commit(nextSchedule, `Categoria „${cat.name}” a fost ștearsă`);
        setStaff((s) => s.filter((m) => m.categoryId !== cat.id));
        setCategories((prev) => prev.filter((c) => c.id !== cat.id));
        if (activePage === cat.id) setActivePage("all");
      },
    });
  };

  const handleUpdateTargetRules = (
    target: { categoryId: string; locationId?: string },
    nextRules: Rules,
  ) => {
    const clean = normalizeRules(nextRules);
    setCategories((prev) =>
      prev.map((c) => {
        if (c.id !== target.categoryId) return c;
        if (!target.locationId || !c.locations) return { ...c, rules: clean };
        const locations = c.locations.map((l) =>
          l.id === target.locationId ? { ...l, rules: clean } : l,
        );
        // regulile categoriei urmează primul punct (folosite în titluri și norma afișată)
        return {
          ...c,
          locations,
          rules: locations[0].id === target.locationId ? clean : c.rules,
        };
      }),
    );
    setStatus(target.locationId ? "Reguli salvate pentru punctul de lucru" : "Reguli salvate pentru categorie");
  };

  const handleAddStaff = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const targetCat = activeCategory?.id ?? newMemberCatId ?? categories[0]?.id;
    if (!targetCat) return;
    setStaff((s) => [...s, { id: createStaffId(), name: trimmed, categoryId: targetCat }]);
    setNewName("");
    setStatus(`${trimmed} adăugat în echipă`);
  };

  const handleRenameStaff = (id: string, name: string) => {
    setStaff((s) => s.map((m) => (m.id === id ? { ...m, name } : m)));
  };

  const handleMoveStaff = (target: StaffMoveTarget) => {
    const id = dragStaffId;
    setDragStaffId(null);
    setDropHint(null);
    if (!id) return;
    const result = moveStaff(staff, prefs, id, target);
    if (!result) return;
    setStaff(result.staff);
    setPrefs(result.prefs);
    const member = staff.find((m) => m.id === id);
    const cat = categories.find((x) => x.id === target.categoryId);
    const loc = cat?.locations?.find((l) => l.id === target.locationId);
    setStatus(
      `${member?.name ?? "Persoana"} mutată${cat ? ` în ${cat.name}${loc ? ` · ${loc.name}` : ""}` : ""}`,
    );
  };

  // Alternativa tactilă la drag-and-drop: mută o persoană cu o poziție în sus (-1) sau în jos (1).
  const handleNudgeStaff = (id: string, direction: -1 | 1) => {
    const position = groupPositionByStaff.get(id);
    const neighbor = position?.group.staff[position.index + direction];
    if (!position || !neighbor) return;
    const result = moveStaff(staff, prefs, id, {
      staffId: neighbor.id,
      after: direction > 0,
      categoryId: position.group.category.id,
      locationId: position.group.location?.id,
    });
    if (!result) return;
    setStaff(result.staff);
    setPrefs(result.prefs);
    setStatus(`${staff.find((m) => m.id === id)?.name ?? "Persoana"} mutată ${direction < 0 ? "în sus" : "în jos"}`);
  };

  const handleChangeStaffCategory = (id: string, categoryId: string) => {
    setStaff((s) => s.map((m) => (m.id === id ? { ...m, categoryId } : m)));
    // Punctul de lucru aparține categoriei: la schimbarea categoriei se alege din nou.
    setPrefs((p) => {
      const current = p[id];
      if (!current?.locationId) return p;
      const { locationId: _removed, ...rest } = current;
      void _removed;
      return { ...p, [id]: rest };
    });
    setStatus("Categorie actualizată");
  };

  const handleRemoveStaff = (member: StaffMember) => {
    setDialog({
      title: "Șterge persoană",
      message: `Sigur ștergi „${member.name}” din echipă? Turele colegilor din toate lunile rămân intacte.`,
      confirmLabel: "Șterge",
      danger: true,
      onConfirm: () => {
        const prefix = `${member.id}:`;
        const nextSchedule: Schedule = {};
        for (const [k, v] of Object.entries(schedule)) {
          if (!k.startsWith(prefix)) nextSchedule[k] = v;
        }
        commit(nextSchedule, `${member.name} eliminat`);
        setStaff((s) => s.filter((m) => m.id !== member.id));
        setPrefs((old) => {
          const next = { ...old };
          delete next[member.id];
          return next;
        });
      },
    });
  };

  const handleUpdatePref = (staffId: string, nextPref: Preference) => {
    setPrefs((prev) => ({ ...prev, [staffId]: nextPref }));
    setStatus("Preferințe salvate local");
  };

  const handleExportCsv = () => {
    const rows = [
      [
        "Categorie",
        "Punct de lucru",
        "Nume",
        ...dates.map((d) => String(d.getDate())),
        "Ore totale",
        "Normă",
        "Nopți",
        "Concedii (CO)",
        "Boală (BO)",
        "Fără plată (CFP)",
        "Ore sărbătoare",
        "Ore suplimentare",
      ],
      ...visibleCategories.flatMap((cat) =>
        staff
          .filter((m) => m.categoryId === cat.id)
          .map((member) => {
            const s = combinedStats[member.id];
            return [
              cat.name,
              staffLocation(cat, prefs[member.id])?.name ?? "",
              member.name,
              ...dates.map((_, i) => schedule[shiftKey(member.id, i)] || ""),
              String(s?.total ?? 0),
              String(s?.targetHours ?? 0),
              String(s?.n ?? 0),
              String(s?.c ?? 0),
              String(s?.bo ?? 0),
              String(s?.cfp ?? 0),
              String(s?.premium ?? 0),
              String(s?.overtime ?? 0),
            ];
          }),
      ),
    ];
    const suffix = activeCategory ? `-${activeCategory.name}` : "-Toate";
    downloadFile(
      `Program-${MONTHS[month]}-${year}${suffix}.csv`,
      `\uFEFF${rows.map((r) => r.map((x) => `"${String(x).replaceAll('"', '""')}"`).join(";")).join("\n")}`,
      "text/csv;charset=utf-8",
    );
    setStatus("Export Excel (CSV) descărcat");
  };

  const handleExportIcs = (member: StaffMember) => {
    const { text, eventCount } = buildShiftIcs({
      staffId: member.id,
      staffName: member.name,
      year,
      month,
      schedule,
    });
    if (eventCount === 0) {
      setStatus(`${member.name} nu are ture în ${MONTHS[month]} ${year}`);
      return;
    }
    downloadFile(icsFileName(member.name, year, month), text, "text/calendar;charset=utf-8");
    setStatus(`Calendar .ics descărcat pentru ${member.name} (${eventCount} evenimente)`);
  };

  const applyImport = (result: ReturnType<typeof parseBackupJson>) => {
    try {
      saveCategoriesAndStaff(localStorage, result.categories, result.staff);
      for (const [mKey, data] of Object.entries(result.importedMonths)) {
        const [yStr, mStr] = mKey.split("-");
        saveMonthData(localStorage, Number(yStr), Number(mStr), data);
      }
    } catch {
      setSettingsSaveError(true);
      setStatus("Importul nu a putut fi salvat în browser (spațiu insuficient?)");
      return;
    }
    setCategories(result.categories);
    setStaff(result.staff);
    setActivePage("all");
    const targetId = monthKey(result.targetYear, result.targetMonth);
    const importedActive = result.importedMonths[targetId];
    const label = `Backup importat (${result.monthCount} ${result.monthCount === 1 ? "lună" : "luni"})`;
    if (result.targetYear === year && result.targetMonth === month && importedActive) {
      commit(importedActive.schedule, label);
      setPrefs(importedActive.prefs);
      setVersions(importedActive.versions);
    } else {
      setYear(result.targetYear);
      setMonth(result.targetMonth);
      setStatus(label);
    }
  };

  const handleImportBackup = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      let result: ReturnType<typeof parseBackupJson>;
      try {
        result = parseBackupJson(String(reader.result));
      } catch {
        setDialog({
          title: "Import eșuat",
          message: "Fișierul selectat nu este o copie ShiftPulse validă (v2, v3 sau v4).",
          infoOnly: true,
        });
        return;
      }
      // Importul suprascrie categoriile, personalul și lunile din fișier: cerem confirmarea.
      setDialog({
        title: "Importă backup",
        message: `Fișierul conține ${result.categories.length} categorii, ${result.staff.length} persoane și ${result.monthCount} ${
          result.monthCount === 1 ? "lună" : "luni"
        }. Importul înlocuiește categoriile și personalul curente, plus lunile din fișier. Dacă vrei să păstrezi datele de acum, fă întâi „Backup complet JSON”. Continui?`,
        confirmLabel: "Importă",
        danger: true,
        onConfirm: () => applyImport(result),
      });
    };
    reader.readAsText(f);
    e.target.value = "";
  };

  const handleClearScope = () => {
    const scopeName = activeCategory
      ? `categoria „${activeCategory.name}”`
      : `toate categoriile`;
    setDialog({
      title: "Șterge turele lunii",
      message: `Sigur ștergi turele din ${MONTHS[month]} ${year} pentru ${scopeName}? Poți reveni cu Undo (↶).`,
      confirmLabel: "Șterge turele",
      danger: true,
      onConfirm: () => {
        if (!activeCategory) {
          setPrefs((prev) => {
            const out: Preferences = {};
            for (const [id, pref] of Object.entries(prev)) {
              const { pinned: _p, ...rest } = pref;
              void _p;
              out[id] = rest;
            }
            return out;
          });
          commit({}, "Turele lunii au fost șterse");
          return;
        }
        const catIds = new Set(
          staff.filter((m) => m.categoryId === activeCategory.id).map((m) => m.id),
        );
        const next: Schedule = {};
        for (const [k, v] of Object.entries(schedule)) {
          const sep = k.lastIndexOf(":");
          if (sep > 0 && !catIds.has(k.slice(0, sep))) next[k] = v;
        }
        setPrefs((prev) => {
          const out: Preferences = { ...prev };
          for (const id of catIds) {
            if (!out[id]) continue;
            const { pinned: _p, ...rest } = out[id];
            void _p;
            out[id] = rest;
          }
          return out;
        });
        commit(next, `Turele pentru ${activeCategory.name} au fost șterse`);
      },
    });
  };

  const getPref = (id: string): Preference => prefs[id] ?? EMPTY_PREFERENCE;
  const activeTheme = activeCategory ? CATEGORY_THEMES[activeCategory.color] : null;
  const normHoursForActive = activeCategory
    ? Math.round((workingDays * 8) / activeCategory.rules.shiftHours) *
      activeCategory.rules.shiftHours
    : workingDays * 8;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Navbar */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between px-4 sm:px-8">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/logo.png`}
              alt="ShiftPulse"
              width={40}
              height={40}
              className="h-10 w-10 rounded-xl shadow-md shadow-blue-600/25"
            />
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
                Shift<span className="text-blue-600">Pulse</span>{" "}
                <span className="ml-1 rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-blue-700">
                  Web · Multi-Categorii
                </span>
              </h1>
              <p className="text-xs text-slate-500">
                Planificare pe specialități cu reguli separate · date private salvate în browserul tău
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-600">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span>{status}</span>
          </div>
        </div>

        {/* Multi-Page Category Navigation Bar */}
        <div className="border-t border-slate-100 bg-slate-50/80">
          <div className="mx-auto flex max-w-[1600px] items-center gap-2 overflow-x-auto px-4 py-2.5 sm:px-8">
            <button
              type="button"
              onClick={() => setActivePage("all")}
              className={`flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-1.5 text-xs font-bold transition ${
                activePage === "all"
                  ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              <span>Toate categoriile</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  activePage === "all" ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"
                }`}
              >
                {staff.length}
              </span>
            </button>

            <span className="h-5 w-px shrink-0 bg-slate-200" />

            {categories.map((cat) => {
              const t = CATEGORY_THEMES[cat.color];
              const isSelected = activePage === cat.id;
              const count = staff.filter((m) => m.categoryId === cat.id).length;
              return (
                <div key={cat.id} className="flex shrink-0 items-center">
                  <button
                    type="button"
                    onClick={() => {
                      setActivePage(cat.id);
                      setRulesEditCatId(cat.id);
                      setNewMemberCatId(cat.id);
                    }}
                    className={`flex items-center gap-2 rounded-l-xl border px-3 py-1.5 text-xs font-bold transition ${
                      isSelected ? t.tabActive : t.tabInactive
                    }`}
                  >
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${isSelected ? "bg-white" : t.dot}`}
                    />
                    <span>{cat.name}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                        isSelected ? "bg-white/20 text-white" : "bg-white/70 text-slate-600"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                  <button
                    type="button"
                    title={`Editează categoria ${cat.name}`}
                    onClick={() => setCategoryModal({ open: true, editing: cat })}
                    className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-bold transition ${
                      isSelected
                        ? `${t.tabActive} opacity-90 hover:opacity-100`
                        : `${t.tabInactive} opacity-75 hover:opacity-100`
                    }`}
                  >
                    ✎
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => setCategoryModal({ open: true, editing: null })}
              className="ml-auto flex shrink-0 items-center gap-1 rounded-xl border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:border-blue-400 hover:text-blue-700"
            >
              + Categorie nouă
            </button>
          </div>
        </div>
      </header>
      {saveError && (
        <div role="alert" className="no-print border-b border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-800">
          ⚠ Modificările NU se salvează în browser (spațiu plin sau mod privat). Descarcă acum „Backup complet JSON”, ca să nu pierzi munca.
        </div>
      )}

      <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-8">
        {/* Month Nav & Primary Actions */}
        <section className="no-print mb-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => changeMonth(-1)}
              className="no-print grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white text-xl font-semibold text-slate-700 hover:bg-slate-50"
              aria-label="Luna anterioară"
            >
              ‹
            </button>
            <div className="min-w-[210px] text-center">
              <h2 className="text-xl font-bold text-slate-900">
                {MONTHS[month]} {year}
              </h2>
              <p className="text-xs text-slate-500">
                {workingDays} zile lucrătoare ·{" "}
                {activeCategory
                  ? `${activeCategory.name} · normă ${normHoursForActive}h (${activeCategory.rules.shiftHours}h/tură)`
                  : `${categories.length} categorii · grafic comun`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => changeMonth(1)}
              className="no-print grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white text-xl font-semibold text-slate-700 hover:bg-slate-50"
              aria-label="Luna următoare"
            >
              ›
            </button>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={undo}
              disabled={!past.length}
              title="Anulează (⌘/Ctrl+Z)"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-35"
            >
              ↶
            </button>
            <button
              type="button"
              onClick={redo}
              disabled={!future.length}
              title="Refă (⌘/Ctrl+Shift+Z)"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-35"
            >
              ↷
            </button>
            {(
              [
                ["staff", "Personal"],
                ["rules", "Reguli"],
                ["stats", "Statistici"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPanel(panel === key ? null : key)}
                className={`rounded-lg border px-3.5 py-2 text-xs font-bold transition ${
                  panel === key
                    ? "border-blue-300 bg-blue-50 text-blue-700"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={handleFillNorm}
              disabled={underNormCount === 0}
              title="Adaugă ture persoanelor sub normă, doar în zilele libere unde nu se încalcă repausul sau acoperirea maximă. Nu mută și nu șterge nimic."
              className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              ⚖ Completează norma{underNormCount > 0 ? ` (${underNormCount})` : ""}
            </button>
            <button
              type="button"
              onClick={handleGenerate}
              className={`rounded-lg px-4 py-2 text-xs font-bold text-white shadow-sm transition ${
                activeTheme ? activeTheme.primaryBtn : "bg-blue-600 hover:bg-blue-700 shadow-blue-600/30"
              }`}
            >
              ✦ {activeCategory ? `Generează (${activeCategory.name})` : "Generează tot"}
            </button>
          </div>
        </section>

        {/* File & Versions Bar */}
        <section className="no-print mb-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportBackup}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            ↓ Backup complet JSON
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            ↑ Importă JSON
          </button>
          <input ref={fileRef} type="file" accept=".json" hidden onChange={handleImportBackup} />
          <button
            type="button"
            onClick={handleExportCsv}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            ↓ Excel (CSV)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            ↓ PDF / Tipărire
          </button>

          {versions.length > 0 && (
            <select
              defaultValue=""
              onChange={(e) => {
                const v = versions.find((x) => x.id === Number(e.target.value));
                if (v) commit(v.schedule, "Versiune restaurată");
                e.target.value = "";
              }}
              className="ml-auto rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600"
            >
              <option value="">Versiuni salvate ({versions.length})…</option>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          )}
        </section>

        {/* Expandable Management Panels */}
        {panel === "staff" && (
          <section className="no-print mb-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Personal și preferințe — {activeCategory ? activeCategory.name : "Toate categoriile"} ({MONTHS[month]} {year})
                </h3>
                <p className="text-xs text-slate-500">
                  Preferințele sunt salvate separat pe fiecare lună · Poți muta persoane între categorii
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPanel(null)}
                className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200"
              >
                ×
              </button>
            </div>

            <div className="space-y-2">
              {visibleStaff.map((member) => {
                const pref = getPref(member.id);
                return (
                  <div
                    key={member.id}
                    className="grid grid-cols-1 items-center gap-2 rounded-xl border border-slate-200 p-2.5 md:grid-cols-[1.1fr_1fr_0.9fr_0.9fr_1.05fr_auto]"
                  >
                    <input
                      value={member.name}
                      onChange={(e) => handleRenameStaff(member.id, e.target.value)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-900"
                    />
                    <div className="flex flex-col gap-1">
                      <select
                        value={member.categoryId}
                        onChange={(e) => handleChangeStaffCategory(member.id, e.target.value)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {(() => {
                        const memberCat = staffCategoryMap.get(member.categoryId);
                        if (!memberCat?.locations || memberCat.locations.length === 0) return null;
                        return (
                          <select
                            value={staffLocation(memberCat, pref)?.id}
                            title="Punctul de lucru în această lună"
                            onChange={(e) =>
                              handleUpdatePref(member.id, { ...pref, locationId: e.target.value })
                            }
                            className="rounded-lg border border-blue-200 bg-blue-50/60 px-2.5 py-1.5 text-xs font-semibold text-blue-900"
                          >
                            {memberCat.locations.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                          </select>
                        );
                      })()}
                    </div>
                    <input
                      key={`u-${member.id}-${year}-${month}-${pref.unavailable.join(",")}`}
                      placeholder="Indisponibil: ex. 3, 12"
                      defaultValue={pref.unavailable.join(", ")}
                      onBlur={(e) =>
                        handleUpdatePref(member.id, {
                          ...pref,
                          unavailable: parseDays(e.target.value, dates.length),
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800"
                    />
                    <input
                      key={`p-${member.id}-${year}-${month}-${pref.preferred.join(",")}`}
                      placeholder="Preferat: ex. 5, 18"
                      defaultValue={pref.preferred.join(", ")}
                      onBlur={(e) =>
                        handleUpdatePref(member.id, {
                          ...pref,
                          preferred: parseDays(e.target.value, dates.length),
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800"
                    />
                    <select
                      value={pref.preferredShift}
                      onChange={(e) =>
                        handleUpdatePref(member.id, {
                          ...pref,
                          preferredShift: e.target.value as Preference["preferredShift"],
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800"
                    >
                      <option value="any">Ca în categorie</option>
                      <option value="Z">Z Z liber liber (12h, fără nopți)</option>
                      <option value="T1">Doar T1 (8h 07–15, luni–vineri)</option>
                      <option value="T2">Doar T2 (8h 14–22, luni–vineri)</option>
                      <option value="T1T2">T1 + T2 (rotație săptămânală)</option>
                      <option value="8h">T1 + T2 + T3 (rotație săptămânală, noapte)</option>
                    </select>
                    <div className="flex items-center gap-1">
                      {(() => {
                        const position = groupPositionByStaff.get(member.id);
                        const isFirst = !position || position.index === 0;
                        const isLast = !position || position.index === position.group.staff.length - 1;
                        const nudgeClass =
                          "grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-sm font-bold text-slate-600 hover:border-blue-400 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:border-slate-200 disabled:hover:text-slate-600";
                        return (
                          <>
                            <button
                              type="button"
                              disabled={isFirst}
                              onClick={() => handleNudgeStaff(member.id, -1)}
                              title="Mută în sus"
                              aria-label={`Mută ${member.name} în sus`}
                              className={nudgeClass}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={isLast}
                              onClick={() => handleNudgeStaff(member.id, 1)}
                              title="Mută în jos"
                              aria-label={`Mută ${member.name} în jos`}
                              className={nudgeClass}
                            >
                              ↓
                            </button>
                          </>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => handleRemoveStaff(member)}
                        className="rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                      >
                        Șterge
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleAddStaff()}
                placeholder="Nume persoană nouă"
                className="w-60 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
              />
              {!activeCategory && (
                <select
                  value={newMemberCatId}
                  onChange={(e) => setNewMemberCatId(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={handleAddStaff}
                className="rounded-lg bg-blue-50 px-4 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100"
              >
                + Adaugă
              </button>
            </div>
          </section>
        )}

        {panel === "rules" && rulesTarget && (
          <section className="no-print mb-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Reguli de lucru — {rulesTarget.label}
                </h3>
                <p className="text-xs text-slate-500">
                  Fiecare categorie are propriul tip de program, ore pe tură și limite de acoperire
                </p>
              </div>
              <div className="flex items-center gap-2">
                {rulesTargets.length > 1 && (
                  <select
                    value={rulesTarget.key}
                    onChange={(e) => setRulesEditCatId(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800"
                  >
                    {rulesTargets.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setPanel(null)}
                  className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200"
                >
                  ×
                </button>
              </div>
            </div>

            {/* Schedule Mode Toggles */}
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-slate-700">Tip program (ore / tură)</span>
                <select
                  value={rulesTarget.rules.shiftHours}
                  onChange={(e) => {
                    const to8h = Number(e.target.value) === 8;
                    const r = rulesTarget.rules;
                    handleUpdateTargetRules(
                      rulesTarget,
                      to8h
                        ? {
                            ...r,
                            shiftHours: 8,
                            allowConsecutiveDays: true,
                            weekdayAfternoonMin: Math.max(1, r.weekdayAfternoonMin),
                            weekdayAfternoonMax: Math.max(2, r.weekdayAfternoonMax),
                            weekendAfternoonMin: Math.max(1, r.weekendAfternoonMin),
                            weekendAfternoonMax: Math.max(1, r.weekendAfternoonMax),
                          }
                        : {
                            ...r,
                            shiftHours: 12,
                            allowConsecutiveDays: false,
                            weekdayAfternoonMin: 0,
                            weekdayAfternoonMax: 0,
                            weekendAfternoonMin: 0,
                            weekendAfternoonMax: 0,
                          },
                    );
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 font-bold text-slate-900"
                >
                  <option value={12}>12 ore (Z / N)</option>
                  <option value={8}>8 ore (T1 / T2 / N)</option>
                </select>
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-slate-700">Include ture de noapte (N)</span>
                <input
                  type="checkbox"
                  checked={rulesTarget.rules.hasNights}
                  onChange={(e) =>
                    handleUpdateTargetRules(rulesTarget, {
                      ...rulesTarget.rules,
                      hasNights: e.target.checked,
                      nightMin: e.target.checked ? Math.max(1, rulesTarget.rules.nightMin) : 0,
                      nightMax: e.target.checked ? Math.max(1, rulesTarget.rules.nightMax) : 0,
                      monthlyNights: e.target.checked
                        ? Math.max(4, rulesTarget.rules.monthlyNights)
                        : 0,
                      weeklyNights: e.target.checked
                        ? Math.max(2, rulesTarget.rules.weeklyNights)
                        : 0,
                    })
                  }
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-slate-700">Permite zile consecutive (Z→Z)</span>
                <input
                  type="checkbox"
                  checked={rulesTarget.rules.allowConsecutiveDays}
                  onChange={(e) =>
                    handleUpdateTargetRules(rulesTarget, {
                      ...rulesTarget.rules,
                      allowConsecutiveDays: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              {supportsStrictRotation(rulesTarget.rules) !== null && !isT1OnlyFormat(rulesTarget.rules) && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-700">
                    {rulesTarget.rules.shiftHours === 12
                      ? rulesTarget.rules.hasNights
                        ? "Rotație strictă: Zi, Noapte, liber, liber"
                        : "Rotație strictă: Z, Z, liber, liber"
                      : "Rotație strictă: săptămâni alternate T1 / T2 / T3, weekend pe Z suplimentar"}
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(rulesTarget.rules.strictRotation)}
                    onChange={(e) =>
                      handleUpdateTargetRules(rulesTarget, {
                        ...rulesTarget.rules,
                        strictRotation: e.target.checked,
                      })
                    }
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                </label>
              )}

              {rulesTarget.rules.shiftHours === 8 && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-700">
                    Sărbători legale pe Z (12h) în rotație, ore suplimentare recuperate cu liber (R)
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(rulesTarget.rules.holidayZOvertime)}
                    onChange={(e) =>
                      handleUpdateTargetRules(rulesTarget, {
                        ...rulesTarget.rules,
                        holidayZOvertime: e.target.checked,
                      })
                    }
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                </label>
              )}

              {rulesTarget.rules.shiftHours === 12 && !rulesTarget.rules.allowConsecutiveDays && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-700">
                    Excepție repaus după tura de zi (Z Z, izolat, max 1/lună/persoană, doar pentru
                    normă)
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(rulesTarget.rules.allowShortDayRest)}
                    onChange={(e) =>
                      handleUpdateTargetRules(rulesTarget, {
                        ...rulesTarget.rules,
                        allowShortDayRest: e.target.checked,
                      })
                    }
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                </label>
              )}

              {rulesTarget.rules.shiftHours === 12 && rulesTarget.rules.hasNights && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-700">
                    Excepție repaus după noapte (izolat, max 1/lună/persoană, doar pentru normă)
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(rulesTarget.rules.allowShortNightRest)}
                    onChange={(e) =>
                      handleUpdateTargetRules(rulesTarget, {
                        ...rulesTarget.rules,
                        allowShortNightRest: e.target.checked,
                      })
                    }
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                </label>
              )}
            </div>

            {/* Numeric Rules Grid */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {NUMERIC_RULE_FIELDS.filter(
                ([, , group]) =>
                  group !== "afternoon" || rulesTarget.rules.shiftHours === 8,
              ).map(([label, key, group]) => {
                const disabled = group === "night" && !rulesTarget.rules.hasNights;
                return (
                  <label
                    key={key}
                    className={`flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-medium text-slate-600 ${
                      disabled ? "opacity-45" : ""
                    }`}
                  >
                    <span>{label}</span>
                    <input
                      type="number"
                      min={0}
                      max={MAX_COVERAGE_VALUE}
                      disabled={disabled}
                      value={Number(rulesTarget.rules[key])}
                      onChange={(e) => {
                        const v = Number.parseInt(e.target.value, 10);
                        handleUpdateTargetRules(
                          rulesTarget,
                          setRuleValue(rulesTarget.rules, key, Number.isNaN(v) ? 0 : v),
                        );
                      }}
                      className="w-14 rounded-md border border-slate-200 px-2 py-1 text-center font-bold text-slate-900"
                    />
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {panel === "stats" && (
          <section className="no-print mb-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Statistici lunare</h3>
                <p className="text-xs text-slate-500">
                  Ore lucrate, normă ajustată la concedii și ore de sărbătoare per categorie
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPanel(null)}
                className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200"
              >
                ×
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {visibleStaff.map((m) => {
                const s = combinedStats[m.id];
                const cat = staffCategoryMap.get(m.categoryId);
                const mRules = cat ? rulesForStaff(cat, prefs[m.id]) : undefined;
                const mHours = mRules ? effectivePersonShiftHours(mRules, prefs[m.id]) : 12;
                const mLocation = cat ? staffLocation(cat, prefs[m.id]) : undefined;
                const t = cat ? CATEGORY_THEMES[cat.color] : CATEGORY_THEMES.blue;
                if (!s) return null;
                return (
                  <div key={m.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-bold text-slate-900">{m.name}</span>
                      <span
                        className={`text-xs font-bold ${s.diff === 0 ? "text-emerald-600" : "text-rose-600"}`}
                      >
                        {s.diff > 0 ? "+" : ""}
                        {s.diff}h
                      </span>
                    </div>
                    {cat && (
                      <span className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${t.badge}`}>
                        {cat.name}
                        {mLocation ? ` · ${mLocation.name}` : ""}
                      </span>
                    )}
                    <div className="mt-1 text-base font-extrabold text-slate-800">
                      {s.total}h <span className="text-xs font-normal text-slate-400">/ {s.targetHours}h</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {mHours === 8
                        ? `${s.t1} dim. (T1) · ${s.t2} d.m. (T2)${s.t3 > 0 ? ` · ${s.t3} T3` : ""}${
                            s.z > 0 ? ` · ${s.z} Z (12h)` : ""
                          }`
                        : `${s.z} zile (12h)`}{" "}
                      · {s.targetNights > 0 || s.n > 0 ? `${s.n}/${s.targetNights} nopți · ` : ""}
                      {s.c} concedii{s.bo > 0 ? ` · ${s.bo} BO` : ""}{s.cfp > 0 ? ` · ${s.cfp} CFP` : ""}{s.l > 0 ? ` · ${s.l} libere` : ""} · ★ {s.premium}h
                    </div>
                    {mHours === 8 &&
                      (s.overtime > 0 || s.recovered > 0 || mRules?.holidayZOvertime) && (
                        <div className="mt-1 text-[11px] font-semibold text-teal-700">
                          {(() => {
                            const balance =
                              (overtimeHistory.earned[m.id] ?? 0) -
                              (overtimeHistory.recovered[m.id] ?? 0) +
                              s.overtime -
                              s.recovered;
                            return `Ore suplimentare: +${s.overtime}h · recuperate ${s.recovered}h (${s.r} R) · sold de recuperat ${balance}h`;
                          })()}
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Summary Cards */}
        <section className="no-print mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-blue-50 text-base text-blue-600">
              ☀
            </span>
            <div>
              <div className="text-xs font-bold text-slate-900">
                {activeCategory?.locations?.length
                  ? `${activeCategory.locations.length} puncte de lucru`
                  : activeCategory
                    ? activeCategory.rules.shiftHours === 8
                      ? "07:00 — 15:00 (8h)"
                      : "07:00 — 19:00 (12h)"
                    : "Reguli distincte pe categorii"}
              </div>
              <div className="text-[11px] text-slate-500">
                {activeCategory?.locations?.length
                  ? activeCategory.locations.map((l) => l.name).join(" · ")
                  : activeCategory
                    ? activeCategory.rules.allowConsecutiveDays
                      ? "Zile consecutive permise"
                      : "Zi → Noapte permis (24h)"
                    : `${categories.length} specialități active în grafic`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-violet-50 text-base text-violet-600">
              ☾
            </span>
            <div>
              <div className="text-xs font-bold text-slate-900">
                {activeCategory?.locations?.length
                  ? "Reguli separate pe punct"
                  : activeCategory && !activeCategory.rules.hasNights
                    ? "Fără ture de noapte"
                    : "19:00 — 07:00 (Noapte)"}
              </div>
              <div className="text-[11px] text-slate-500">
                {activeCategory?.locations?.length
                  ? "Acoperire și format pentru fiecare punct de lucru"
                  : activeCategory && !activeCategory.rules.hasNights
                    ? "Categoria lucrează exclusiv pe ture de zi"
                    : "După noapte: 2 zile libere obligatoriu"}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-50 text-base text-amber-600">
              ★
            </span>
            <div>
              <div className="text-xs font-bold text-slate-900">Calcul exact pe minute</div>
              <div className="text-[11px] text-slate-500">Weekend + sărbători (incl. 1 Ianuarie)</div>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <span
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg text-base font-bold ${
                combinedWarnings.length
                  ? "bg-rose-50 text-rose-600"
                  : "bg-emerald-50 text-emerald-600"
              }`}
            >
              {combinedWarnings.length ? "!" : "✓"}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900">
                {combinedWarnings.length
                  ? `${combinedWarnings.length} atenționări`
                  : "Program valid"}
              </div>
              <div
                className="truncate text-[11px] text-slate-500"
                title={combinedWarnings.join("\n")}
              >
                {combinedWarnings[0] || "Toate regulile sunt respectate"}
              </div>
            </div>
          </div>
        </section>

        {/* Unified / Per-Category Calendar Table */}
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {/* Antet pentru tipărire (spital): titlu, lună, secție de completat */}
          <div className="print-only mb-2 flex items-end justify-between gap-6 border-b border-slate-400 pb-1.5">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Program de lucru
              </div>
              <div className="text-lg font-extrabold text-slate-900">
                {MONTHS[month]} {year}
              </div>
              <div className="text-[10px] text-slate-600">
                {activeCategory ? activeCategory.name : "Toate categoriile"} · {workingDays} zile
                lucrătoare
              </div>
            </div>
            <div className="text-[11px] text-slate-700">
              Secția: ______________________________
            </div>
          </div>

          {/* Quick-Paint Universal Shift Bar + Legend */}
          <div className="no-print flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50/70 px-4 py-2 text-[11px]">
            <span className="mr-1 font-bold text-slate-500">Selectare rapidă:</span>
            {(
              [
                ["cycle", "Ciclic", "Click ciclează Z → N → T1 → T2 → T3 → C → BO → CFP → L → R"],
                ["Z", "Z (12h 07–19)", "Tură Zi 12 ore (07:00–19:00)"],
                ["N", "N (12h 19–07)", "Tură Noapte 12 ore (19:00–07:00)"],
                ["T1", "T1 (8h 07–15)", "Tură 8 ore Dimineață (07:00–15:00)"],
                ["T2", "T2 (8h 14–22)", "Tură 8 ore După-masă (14:00–22:00)"],
                ["T3", "T3 (8h 22–07)", "Tură 8 ore Noapte (22:00–07:00)"],
                ["C", "C (Concediu)", "Concediu de odihnă (scade norma)"],
                ["BO", "BO (Boală)", "Concediu medical (scade norma, nu intră în acoperire)"],
                ["CFP", "CFP (Fără plată)", "Concediu fără plată (scade norma, nu intră în acoperire)"],
                ["L", "L (Liber)", "Liber (ocolit la generare)"],
                ["R", "R (Liber compensator)", "Liber compensator: recuperează ore suplimentare (scade norma cu 8h)"],
                ["pin", "📌 Fixează", "Click pe o tură o fixează (sau scoate fixarea): „Generează” și „Completează norma” n-o mută și n-o șterg"],
                ["clear", "✕ Șterge", "Șterge tura din celulă"],
              ] as const
            ).map(([mode, label, title]) => {
              const active = paintShift === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  title={title}
                  onClick={() => setPaintShift(mode)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {label}
                </button>
              );
            })}
            <span className="mx-1 h-4 w-px bg-slate-300" aria-hidden />
            <button
              type="button"
              onClick={handlePinAll}
              title="Fixează toate turele de lucru din tabel (ce vezi acum rămâne neschimbat la „Generează”)"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
            >
              📌 Fixează tot
            </button>
            <button
              type="button"
              onClick={handleClearPins}
              disabled={pinnedCount === 0}
              title="Scoate toate fixările"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              Scoate fixările{pinnedCount > 0 ? ` (${pinnedCount})` : ""}
            </button>
          </div>

          <ShiftLegend />

          <div className="print-table-wrap max-h-[calc(100vh-340px)] overflow-auto">
            <table className="w-full min-w-[1180px] border-separate border-spacing-0 text-center text-[11px]">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 min-w-[175px] border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-left font-bold text-slate-700">
                    Personal
                  </th>
                  {dates.map((d, i) => {
                    const holiday = holidays[iso(year, month, i + 1)];
                    const special = isSpecialMoment(d, holidays);
                    return (
                      <th
                        key={i}
                        title={holiday || ""}
                        className={`sticky top-0 z-10 border-b border-r border-slate-200 px-1 py-2 ${
                          special
                            ? "border-t-2 border-t-amber-400 bg-amber-50/90 text-amber-900"
                            : "bg-slate-50 text-slate-600"
                        }`}
                      >
                        <div className="font-bold leading-tight">
                          {i + 1}
                          {holiday && <span className="ml-0.5 text-rose-500">•</span>}
                        </div>
                        <div className="text-[10px] font-normal opacity-75">{DAYS[d.getDay()]}</div>
                      </th>
                    );
                  })}
                  <th className="sticky top-0 z-10 min-w-[60px] border-b border-r border-slate-200 bg-slate-50 px-2 font-bold text-slate-700">
                    Total
                  </th>
                  <th className="sticky top-0 z-10 min-w-[54px] border-b border-r border-slate-200 bg-slate-50 px-2 font-bold text-slate-700">
                    Nopți
                  </th>
                  <th className="sticky top-0 z-10 min-w-[64px] border-b border-slate-200 bg-amber-50 px-2 font-bold text-amber-800">
                    ★ Sărb.
                  </th>
                </tr>
              </thead>

              <tbody>
                {visibleCategories.map((cat) => {
                  const catTheme = CATEGORY_THEMES[cat.color];
                  const catGroups = groups.filter((g) => g.category.id === cat.id);
                  const catStaffCount = catGroups.reduce((n, g) => n + g.staff.length, 0);
                  const catRules = catGroups[0]?.rules ?? cat.rules;

                  return (
                    <Fragment key={cat.id}>
                      {/* Category Group Banner Row (țintă de mutare: sfârșitul categoriei) */}
                      <tr
                        onDragOver={(e) => {
                          if (dragStaffId) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          if (!dragStaffId) return;
                          e.preventDefault();
                          handleMoveStaff({ categoryId: cat.id });
                        }}
                      >
                        <td
                          colSpan={dates.length + 4}
                          className={`px-3 py-2 text-left ${catTheme.groupRow}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className={`flex items-center gap-2 text-xs font-extrabold ${catTheme.groupText}`}>
                              <span className={`h-2.5 w-2.5 rounded-full ${catTheme.dot}`} />
                              <span>{cat.name}</span>
                              <span className="font-medium opacity-75">
                                {cat.locations && cat.locations.length > 0
                                  ? `(${catStaffCount} pers. · ${cat.locations.length} puncte de lucru)`
                                  : `(${catStaffCount} pers. · ${catRules.shiftHours}h/tură · ${
                                      catRules.hasNights
                                        ? `zi ${catRules.weekdayDayMin}–${catRules.weekdayDayMax}, noapte ${catRules.nightMin}–${catRules.nightMax}`
                                        : `doar zi ${catRules.weekdayDayMin}–${catRules.weekdayDayMax}`
                                    })`}
                              </span>
                            </div>
                            {activePage === "all" && (
                              <button
                                type="button"
                                onClick={() => setActivePage(cat.id)}
                                className={`no-print rounded-md bg-white/80 px-2 py-0.5 text-[10px] font-bold ${catTheme.groupText} hover:bg-white`}
                              >
                                Deschide pagina →
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {catGroups.map((group) => {
                        const catStaff = group.staff;
                        const catVal = validationsByGroup[group.key];
                        return (
                          <Fragment key={group.key}>
                      {group.location && (
                        <tr
                          onDragOver={(e) => {
                            if (!dragStaffId) return;
                            e.preventDefault();
                            setDropHint((h) => (h?.groupKey === group.key && !h.staffId ? h : { groupKey: group.key }));
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            handleMoveStaff({ categoryId: cat.id, locationId: group.location?.id });
                          }}
                        >
                          <td
                            colSpan={dates.length + 4}
                            className={`border-b border-slate-200 px-3 py-1.5 text-left ${
                              dropHint?.groupKey === group.key && !dropHint.staffId
                                ? "bg-blue-100"
                                : dragStaffId
                                  ? "bg-blue-50/70"
                                  : "bg-white"
                            }`}
                          >
                            <span className={`text-[11px] font-extrabold ${catTheme.groupText}`}>
                              ▸ {group.location.name}
                            </span>{" "}
                            <span className="text-[11px] font-medium text-slate-500">
                              ({group.staff.length} pers. · {group.rules.shiftHours}h/tură ·{" "}
                              {group.rules.hasNights
                                ? `zi ${group.rules.weekdayDayMin}–${group.rules.weekdayDayMax}, noapte ${group.rules.nightMin}–${group.rules.nightMax}`
                                : `doar zi ${group.rules.weekdayDayMin}–${group.rules.weekdayDayMax}`}
                              )
                            </span>
                          </td>
                        </tr>
                      )}

                      {catStaff.length === 0 && (
                        <tr
                          onDragOver={(e) => {
                            if (!dragStaffId) return;
                            e.preventDefault();
                            setDropHint((h) => (h?.groupKey === group.key && !h.staffId ? h : { groupKey: group.key }));
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            handleMoveStaff({ categoryId: cat.id, locationId: group.location?.id });
                          }}
                        >
                          <td
                            colSpan={dates.length + 4}
                            className={`border-b border-slate-100 py-4 text-xs text-slate-400 ${
                              dropHint?.groupKey === group.key && !dropHint.staffId ? "bg-blue-100" : ""
                            }`}
                          >
                            Nicio persoană în „{group.label}”. Apasă pe „Personal” pentru a adăuga sau a muta persoane.
                          </td>
                        </tr>
                      )}

                      {catStaff.map((member) => {
                        const s = combinedStats[member.id];
                        const memberPref = prefs[member.id];
                        const initials = member.name
                          .split(" ")
                          .filter(Boolean)
                          .map((x) => x[0])
                          .join("")
                          .slice(0, 2)
                          .toUpperCase();

                        return (
                          <tr
                            key={member.id}
                            className={`hover:bg-slate-50/50 ${dragStaffId === member.id ? "opacity-40" : ""} ${
                              dropHint?.staffId === member.id
                                ? dropHint.after
                                  ? "[&>*]:shadow-[inset_0_-3px_0_0_#2563eb]"
                                  : "[&>*]:shadow-[inset_0_3px_0_0_#2563eb]"
                                : ""
                            }`}
                            onDragOver={(e) => {
                              if (!dragStaffId || dragStaffId === member.id) return;
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const after = e.clientY > rect.top + rect.height / 2;
                              setDropHint((h) =>
                                h?.staffId === member.id && h.after === after
                                  ? h
                                  : { staffId: member.id, after },
                              );
                            }}
                            onDrop={(e) => {
                              if (!dragStaffId) return;
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              handleMoveStaff({
                                staffId: member.id,
                                after: e.clientY > rect.top + rect.height / 2,
                                categoryId: member.categoryId,
                                locationId: group.location?.id,
                              });
                            }}
                          >
                            <th
                              draggable
                              onDragStart={(e) => {
                                setDragStaffId(member.id);
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", member.id);
                              }}
                              onDragEnd={() => {
                                setDragStaffId(null);
                                setDropHint(null);
                              }}
                              title="Trage numele ca să reordonezi sau să muți persoana în alt punct sau altă categorie"
                              className="sticky left-0 z-10 cursor-grab border-b border-r border-slate-200 bg-white px-3 py-2 text-left font-semibold text-slate-800 active:cursor-grabbing">
                              <span
                                className={`no-print mr-2 inline-grid h-7 w-7 place-items-center rounded-lg text-[10px] font-extrabold ${catTheme.avatar}`}
                              >
                                {initials || "?"}
                              </span>
                              {member.name}
                              <button
                                type="button"
                                title={`Descarcă programul lui ${member.name} (.ics) pentru calendar`}
                                aria-label={`Descarcă calendarul .ics pentru ${member.name}`}
                                onClick={() => handleExportIcs(member)}
                                className="no-print ml-1.5 inline-grid h-6 w-6 place-items-center rounded-md border border-slate-200 bg-white align-middle text-[11px] text-slate-500 hover:border-blue-400 hover:text-blue-700"
                              >
                                📅
                              </button>
                            </th>

                            {dates.map((d, i) => {
                              const k = shiftKey(member.id, i);
                              const shift = schedule[k];
                              const problem = combinedCellWarnings[k]?.join("\n");
                              const isUnavail = Boolean(memberPref?.unavailable.includes(i + 1));
                              const isPref = Boolean(memberPref?.preferred.includes(i + 1));
                              const holiday = holidays[iso(year, month, i + 1)];
                              const special = isSpecialMoment(d, holidays);

                              const tips = [
                                problem,
                                shift === "Z" ? "Zi 07:00–19:00 (12h)" : "",
                                shift === "N" ? "Noapte 19:00–07:00 (12h)" : "",
                                shift === "T1" ? "Dimineață 07:00–15:00 (8h)" : "",
                                shift === "T2" ? "După-masă 14:00–22:00 (8h)" : "",
                                shift === "T3" ? "T3 noapte 22:00–07:00 (8h)" : "",
                                shift === "BO" ? "Concediu medical (scade norma)" : "",
                                shift === "CFP" ? "Concediu fără plată (scade norma)" : "",
                                shift && isPinnedCell(member.id, i) ? "Tură fixată 📌 (nu e mutată la generare)" : "",
                                shift === "L" ? "Liber (zi ocolită la generare)" : "",
                                shift === "R" ? "Liber compensator (recuperează 8h suplimentare)" : "",
                                isUnavail ? "Zi indisponibilă" : "",
                                isPref ? "Zi preferată" : "",
                                holiday,
                              ].filter(Boolean);

                              const shiftStyle =
                                shift === "Z" || shift === "T1"
                                  ? catTheme.dayShift
                                  : shift === "T2"
                                    ? "border border-amber-300 bg-amber-100/90 text-amber-900"
                                    : shift === "N"
                                      ? "border border-violet-200 bg-violet-50 text-violet-700"
                                      : shift === "T3"
                                        ? "border border-indigo-300 bg-indigo-100 text-indigo-800"
                                        : shift === "C"
                                          ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                                          : shift === "BO"
                                          ? "border border-yellow-300 bg-yellow-100 text-yellow-800"
                                          : shift === "CFP"
                                          ? "border border-sky-300 bg-sky-100 text-sky-800"
                                          : shift === "R"
                                            ? "border border-teal-300 bg-teal-50 text-teal-700"
                                            : shift === "L"
                                            ? "border border-slate-300 bg-slate-100 text-slate-600"
                                            : "bg-transparent hover:bg-slate-100";

                              return (
                                <td
                                  key={i}
                                  title={tips.join("\n")}
                                  onDragOver={(e) => e.preventDefault()}
                                  onDrop={() => handleDrop(k)}
                                  className={`relative border-b border-r border-slate-100 p-1 ${
                                    special ? "bg-amber-50/60" : ""
                                  } ${isUnavail ? "cell-unavail-pattern" : ""} ${
                                    !isUnavail && isPref ? "border-b-2 border-b-emerald-400" : ""
                                  } ${problem ? "ring-2 ring-inset ring-rose-500" : ""}`}
                                >
                                  <button
                                    type="button"
                                    draggable={
                                      shift === "Z" ||
                                      shift === "N" ||
                                      shift === "T1" ||
                                      shift === "T2" ||
                                      shift === "T3"
                                    }
                                    onDragStart={() => setDragKey(k)}
                                    onClick={() => handleCellClick(member, i)}
                                    className={`h-8 w-8 rounded-lg text-[11px] font-extrabold transition ${shiftStyle}`}
                                  >
                                    {shift || ""}
                                  </button>
                                  {shift && isPinnedCell(member.id, i) && (
                                    <span
                                      aria-hidden
                                      className="pointer-events-none absolute right-0.5 top-0 text-[9px] leading-none"
                                    >
                                      📌
                                    </span>
                                  )}
                                </td>
                              );
                            })}

                            <td
                              className="border-b border-r border-slate-100 bg-slate-50/60 px-1.5"
                              title={s ? `Normă: ${s.targetHours}h` : ""}
                            >
                              <div className="font-bold text-slate-800">{s?.total ?? 0}h</div>
                              {s && s.overtime > 0 && (
                                <div
                                  className="text-[10px] font-bold text-rose-600"
                                  title="Ore suplimentare (Z în weekend sau sărbători), de recuperat cu zile R"
                                >
                                  +{s.overtime}h supl.
                                </div>
                              )}
                              {(!s || s.overtime === 0 || s.diff !== 0) && (
                                <div
                                  className={`text-[10px] ${
                                    s && s.diff !== 0 ? "font-bold text-rose-600" : "text-slate-400"
                                  }`}
                                >
                                  {s && s.diff > 0 ? "+" : ""}
                                  {s?.diff ?? 0}h
                                </div>
                              )}
                            </td>
                            <td className="border-b border-r border-slate-100 bg-slate-50/60 px-1.5 font-bold">
                              {group.rules.hasNights ? (
                                <span
                                  className={
                                    s && s.n !== s.targetNights ? "text-rose-600" : "text-slate-700"
                                  }
                                >
                                  {s?.n ?? 0}/{s?.targetNights ?? 0}
                                </span>
                              ) : (
                                <span className="text-slate-300">—</span>
                              )}
                            </td>
                            <td className="border-b border-slate-100 bg-amber-50/50 px-1.5 font-bold text-amber-700">
                              {s?.premium ?? 0}h
                            </td>
                          </tr>
                        );
                      })}

                      {/* Per-Category Daily Coverage Summary Row */}
                      {catVal && (
                        <tr>
                          <th className="sticky left-0 z-10 border-b-2 border-r border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-[10px] font-bold text-slate-600">
                            Acoperire {group.location ? group.location.name : cat.name.split(" ")[0]} (☀
                            {group.rules.shiftHours === 8 &&
                            (group.rules.weekdayAfternoonMax > 0 ||
                              group.rules.weekendAfternoonMax > 0)
                              ? " / ⛅"
                              : ""}
                            {group.rules.hasNights ? " / ☾" : ""})
                          </th>
                          {catVal.dayCoverage.map((cov) => {
                            const showT2 =
                              group.rules.shiftHours === 8 &&
                              (group.rules.weekdayAfternoonMax > 0 ||
                                group.rules.weekendAfternoonMax > 0);
                            return (
                              <td
                                key={cov.dayIndex}
                                title={`${group.label} · Ziua ${cov.dayIndex + 1}: ${cov.d} ${
                                  group.rules.shiftHours === 8 ? "T1" : "Z"
                                } (${cov.minD}–${cov.maxD})${
                                  showT2 ? `, ${cov.t2} T2 (${cov.minT2}–${cov.maxT2})` : ""
                                }${
                                  group.rules.hasNights
                                    ? `, ${cov.n} N (${cov.minN}–${cov.maxN})`
                                    : ""
                                }`}
                                className="border-b-2 border-r border-slate-200 bg-slate-50 px-0.5 py-1"
                              >
                                <span
                                  className={`block rounded text-[10px] font-bold ${
                                    cov.dayOk
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-rose-100 text-rose-700"
                                  }`}
                                >
                                  ☀{cov.d}
                                </span>
                                {showT2 && (
                                  <span
                                    className={`mt-0.5 block rounded text-[10px] font-bold ${
                                      cov.afternoonOk
                                        ? "bg-emerald-50 text-emerald-700"
                                        : "bg-rose-100 text-rose-700"
                                    }`}
                                  >
                                    ⛅{cov.t2}
                                  </span>
                                )}
                                {group.rules.hasNights && (
                                  <span
                                    className={`mt-0.5 block rounded text-[10px] font-bold ${
                                      cov.nightOk
                                        ? "bg-emerald-50 text-emerald-700"
                                        : "bg-rose-100 text-rose-700"
                                    }`}
                                  >
                                    ☾{cov.n}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                          <td
                            colSpan={3}
                            className="border-b-2 border-slate-200 bg-slate-100 text-[11px] font-bold text-slate-600"
                          >
                            {
                              catVal.dayCoverage.filter(
                                (c) => c.dayOk && c.afternoonOk && c.nightOk,
                              ).length
                            }
                            /{catVal.dayCoverage.length} zile OK
                          </td>
                        </tr>
                      )}
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Subsol pentru tipărire: legendă scurtă și semnături */}
          <div className="print-only mt-3 text-[9px] text-slate-700">
            <div className="mb-3">
              <b>Legendă:</b> Z 07–19 · N 19–07 · T1 07–15 · T2 14–22 · T3 22–07 · C concediu · L liber ·
              R liber compensator
            </div>
            <div className="flex justify-between gap-6 text-[11px]">
              <span>Întocmit: ______________________</span>
              <span>Aprobat: ______________________</span>
              <span>Data: ______________</span>
            </div>
            <div className="mt-2 text-right text-[8px] text-slate-400">
              ShiftPulse v{APP_VERSION}
            </div>
          </div>
        </section>

        {/* Warnings Accordion */}
        {combinedWarnings.length > 0 && (
          <details className="no-print mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <summary className="cursor-pointer font-bold">
              Vezi toate cele {combinedWarnings.length} atenționări
            </summary>
            <ul className="mt-2 list-disc columns-1 space-y-1 pl-5 md:columns-2">
              {combinedWarnings.slice(0, 80).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </main>

      <footer className="no-print mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 pb-6 pt-4 text-xs text-slate-500 sm:px-8">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-slate-700">
            © {new Date().getFullYear()} {APP_AUTHOR}. Toate drepturile rezervate.
          </span>
          <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
            v{APP_VERSION}
          </span>
          <span className="hidden text-slate-400 sm:inline">·</span>
          <span className="text-slate-500">
            Date salvate privat în browser · Scurtături: ⌘/Ctrl+Z (Undo), ⌘/Ctrl+S (Backup)
          </span>
        </div>
        <button
          type="button"
          onClick={handleClearScope}
          className="font-semibold text-rose-600 hover:underline"
        >
          {activeCategory ? `Șterge luna (${activeCategory.name})` : "Șterge luna"}
        </button>
      </footer>

      {/* Category Create/Edit Modal */}
      {categoryModal.open && (
        <CategoryModal
          initial={categoryModal.editing}
          canDelete={categories.length > 1}
          onSave={handleSaveCategory}
          onDelete={handleDeleteCategory}
          onClose={() => setCategoryModal({ open: false })}
        />
      )}

      {/* Confirmation Modal */}
      {dialog && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={() => setDialog(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-slate-900">{dialog.title}</h3>
            <p className="mt-2 text-sm text-slate-600">{dialog.message}</p>
            <div className="mt-5 flex justify-end gap-2">
              {!dialog.infoOnly && (
                <button
                  type="button"
                  onClick={() => setDialog(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
                >
                  Anulează
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  dialog.onConfirm?.();
                  setDialog(null);
                }}
                className={`rounded-lg px-4 py-2 text-xs font-bold text-white ${
                  dialog.danger ? "bg-rose-600 hover:bg-rose-700" : "bg-blue-600 hover:bg-blue-700"
                }`}
              >
                {dialog.confirmLabel ?? (dialog.infoOnly ? "Am înțeles" : "Confirmă")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
