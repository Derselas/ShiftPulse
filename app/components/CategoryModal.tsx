"use client";

import { useState } from "react";
import { CATEGORY_THEMES, COLOR_OPTIONS } from "@/lib/category-theme";
import { PRESETS, detectPresetId, locationRulesFromPreset, type PresetId } from "@/lib/presets";
import {
  RULES_12H_FULL,
  createLocationId,
  type CategoryColor,
  type Rules,
  type StaffCategory,
  type WorkLocation,
} from "@/lib/types";

interface CategoryModalProps {
  initial?: StaffCategory | null;
  onSave: (payload: {
    id?: string;
    name: string;
    color: CategoryColor;
    rules: Rules;
    locations?: WorkLocation[];
  }) => void;
  onDelete?: (cat: StaffCategory) => void;
  canDelete?: boolean;
  onClose: () => void;
}

export function CategoryModal({
  initial,
  onSave,
  onDelete,
  canDelete = false,
  onClose,
}: CategoryModalProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState<CategoryColor>(initial?.color ?? "blue");
  const initialPreset: PresetId = initial ? detectPresetId(initial.rules) : "12h-full";
  const [preset, setPreset] = useState<PresetId>(initialPreset);
  const formatChanged = Boolean(initial) && preset !== initialPreset;
  const [allowShortRest, setAllowShortRest] = useState<boolean>(
    Boolean(initial?.rules.allowShortNightRest),
  );
  const supportsShortRest = preset === "12h-full";
  const supports8hHoliday = preset === "8h-three" || preset === "8h-two" || preset === "8h-day";
  const supportsRotation =
    preset === "8h-three" || preset === "8h-two" || preset === "12h-day" || preset === "12h-full";
  // Z N liber liber (12h cu noapte) pornește dezactivat; celelalte rotații pornesc activate.
  const [strictRotChoice, setStrictRot] = useState<boolean | null>(
    initial ? Boolean(initial.rules.strictRotation) : null,
  );
  const strictRot = strictRotChoice ?? preset !== "12h-full";
  const [allowShortDay, setAllowShortDay] = useState<boolean>(
    Boolean(initial?.rules.allowShortDayRest),
  );
  const supportsShortDay = preset === "12h-full" || (preset === "12h-day" && !strictRot);
  const [holidayZ, setHolidayZ] = useState<boolean>(Boolean(initial?.rules.holidayZOvertime));

  // Puncte de lucru: aceeași categorie, în locuri cu formate diferite (ex. A: doar Z, B: Z + N).
  interface PointDraft {
    id: string;
    name: string;
    presetId: PresetId;
    rules: Rules;
  }
  const [usePoints, setUsePoints] = useState<boolean>(Boolean(initial?.locations?.length));
  const [points, setPoints] = useState<PointDraft[]>(() =>
    (initial?.locations ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      presetId: detectPresetId(l.rules),
      rules: l.rules,
    })),
  );
  const pointLetter = (index: number) => String.fromCharCode(65 + (index % 26));
  const togglePoints = (on: boolean) => {
    setUsePoints(on);
    if (on && points.length < 2) {
      setPoints([
        {
          id: createLocationId(),
          name: "Punct A",
          presetId: "12h-day",
          rules: locationRulesFromPreset("12h-day"),
        },
        {
          id: createLocationId(),
          name: "Punct B",
          presetId: "12h-full",
          rules: locationRulesFromPreset("12h-full"),
        },
      ]);
    }
  };
  const updatePoint = (id: string, patch: Partial<PointDraft>) =>
    setPoints((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    // La editare, regulile personalizate se păstrează dacă formatul nu a fost schimbat.
    const chosenRules =
      initial && !formatChanged
        ? initial.rules
        : PRESETS.find((p) => p.id === preset)?.rules ?? { ...RULES_12H_FULL };
    if (usePoints && points.length >= 2) {
      const locations: WorkLocation[] = points.map((p, i) => ({
        id: p.id,
        name: p.name.trim() || `Punct ${pointLetter(i)}`,
        rules: p.rules,
      }));
      onSave({ id: initial?.id, name: trimmed, color, rules: { ...locations[0].rules }, locations });
      onClose();
      return;
    }
    onSave({
      id: initial?.id,
      name: trimmed,
      color,
      rules: {
        ...chosenRules,
        allowShortNightRest: supportsShortRest && allowShortRest,
        allowShortDayRest: supportsShortDay && allowShortDay,
        strictRotation: supportsRotation && strictRot,
        holidayZOvertime: supports8hHoliday && holidayZ,
      },
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900">
            {initial ? "Editează categoria" : "Categorie nouă de personal"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200"
          >
            ×
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Nume categorie / specialitate
            </label>
            <input
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="ex. Asistenți medicali, Brancardieri, Îngrijitoare"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-bold text-slate-700">Culoare categorie</label>
            <div className="grid grid-cols-3 gap-2">
              {COLOR_OPTIONS.map((c) => {
                const t = CATEGORY_THEMES[c];
                const selected = color === c;
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                      selected
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <span className={`h-3 w-3 rounded-full ${t.dot}`} />
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-2.5 hover:bg-slate-50">
              <input
                type="checkbox"
                checked={usePoints}
                onChange={(e) => togglePoints(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-blue-600"
              />
              <div>
                <div className="text-xs font-bold text-slate-900">
                  Mai multe puncte de lucru (aceeași categorie, formate diferite)
                </div>
                <div className="text-[11px] text-slate-500">
                  Exemplu: la Punctul A se lucrează doar Z (07–19), la Punctul B Z + N. Fiecare
                  persoană este într-un singur punct pe lună, iar fiecare punct are propriul program
                  și propria acoperire (minim 1 de zi, minim 1 noapte unde se lucrează și noaptea).
                </div>
              </div>
            </label>
            {usePoints && (
              <div className="mt-2 space-y-2">
                {points.map((p, index) => (
                  <div key={p.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-2.5">
                    <div className="flex items-center gap-2">
                      <input
                        value={p.name}
                        onChange={(e) => updatePoint(p.id, { name: e.target.value })}
                        placeholder={`Punct ${pointLetter(index)}`}
                        className="w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900"
                      />
                      <select
                        value={p.presetId}
                        onChange={(e) => {
                          const presetId = e.target.value as PresetId;
                          updatePoint(p.id, { presetId, rules: locationRulesFromPreset(presetId) });
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800"
                      >
                        {PRESETS.map((pr) => (
                          <option key={pr.id} value={pr.id}>
                            {pr.title}
                          </option>
                        ))}
                      </select>
                      {points.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setPoints((list) => list.filter((x) => x.id !== p.id))}
                          className="rounded-lg bg-rose-50 px-2 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                          title="Șterge punctul"
                        >
                          ×
                        </button>
                      )}
                    </div>
                    <div className="mt-1.5 text-[11px] text-slate-500">
                      Acoperire: zi {p.rules.weekdayDayMin}–{p.rules.weekdayDayMax}
                      {p.rules.hasNights
                        ? `, noapte ${p.rules.nightMin}–${p.rules.nightMax}`
                        : ", fără noapte"}
                      {p.rules.weekdayAfternoonMax > 0
                        ? `, după-masă ${p.rules.weekdayAfternoonMin}–${p.rules.weekdayAfternoonMax}`
                        : ""}
                      . Se poate ajusta din „Reguli”.
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setPoints((list) => [
                      ...list,
                      {
                        id: createLocationId(),
                        name: `Punct ${pointLetter(list.length)}`,
                        presetId: "12h-full",
                        rules: locationRulesFromPreset("12h-full"),
                      },
                    ])
                  }
                  className="rounded-lg border border-dashed border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600 hover:border-blue-400 hover:text-blue-700"
                >
                  + Adaugă punct de lucru
                </button>
              </div>
            )}
          </div>

          {!usePoints && (
          <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">
                {initial
                  ? "Formatul de lucru al categoriei"
                  : "Format de lucru (reglabil ulterior din „Reguli”)"}
              </label>
              <div className="space-y-2">
                {PRESETS.map((p) => (
                  <label
                    key={p.id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 transition ${
                      preset === p.id
                        ? "border-blue-500 bg-blue-50/50"
                        : "border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <input
                      type="radio"
                      name="preset"
                      checked={preset === p.id}
                      onChange={() => {
                        setPreset(p.id);
                        // La schimbarea formatului, rotația strictă pornește activată.
                        if (p.id !== preset) setStrictRot(true);
                      }}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="text-xs font-bold text-slate-900">{p.title}</div>
                      <div className="text-[11px] text-slate-500">{p.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
              {preset === "8h-day" && (
                <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-[11px] text-blue-900">
                  La „doar T1” toți lucrează T1 luni–vineri. Weekendurile și sărbătorile legale se
                  acoperă mereu cu Z (12h) suplimentar, în rotație, recuperat cu zile R.
                </p>
              )}
              {supportsRotation && (
                <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={strictRot}
                    onChange={(e) => setStrictRot(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-blue-600"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900">Rotație strictă</div>
                    <div className="text-[11px] text-slate-500">
                      {preset === "12h-full"
                        ? "Zi, Noapte, liber, liber, în ciclu continuu (și între luni), persoanele decalate între ele. Norma poate ieși ±12h (o tură) fără avertisment; abaterile izolate le faci manual în celule."
                        : preset === "12h-day"
                        ? "Z, Z, liber, liber, în ciclu continuu (și între luni), persoanele decalate între ele."
                        : preset === "8h-two"
                          ? "O săptămână dimineață (T1), o săptămână după-masă (T2), în grupe decalate. Weekendurile și sărbătorile se acoperă cu Z (12h) suplimentar, recuperat cu R."
                          : "O săptămână T1, o săptămână T2, o săptămână noapte (T3), în grupe decalate. Weekendurile și sărbătorile se acoperă cu Z (12h) suplimentar, recuperat cu R."}
                    </div>
                  </div>
                </label>
              )}
              {supportsShortRest && (
                <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={allowShortRest}
                    onChange={(e) => setAllowShortRest(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-blue-600"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Permite excepție de repaus după noapte (izolat)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Doar pentru completarea normei: o tură în a doua zi după noapte (1 zi liberă
                      în loc de 2), maxim o dată pe lună pentru fiecare persoană.
                    </div>
                  </div>
                </label>
              )}
              {supportsShortDay && (
                <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={allowShortDay}
                    onChange={(e) => setAllowShortDay(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-blue-600"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Permite excepție de repaus după tura de zi (izolat)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Doar pentru completarea normei: o tură Z chiar în ziua de după o altă tură Z
                      (Z Z), maxim o dată pe lună pentru fiecare persoană.
                    </div>
                  </div>
                </label>
              )}
              {supports8hHoliday && (
                <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={holidayZ}
                    onChange={(e) => setHolidayZ(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-blue-600"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Lucrează în sărbători legale pe Z (12h), în rotație
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Sărbătorile legale se acoperă cu tură Z de 12h, pe rând între persoane. Orele
                      sunt suplimentare (nu consumă norma) și se recuperează cu zile de liber
                      compensator (R), în luna curentă sau în lunile următoare.
                    </div>
                  </div>
                </label>
              )}
              {formatChanged && (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                  Schimbarea formatului resetează regulile de acoperire la valorile standard ale
                  formatului ales. Turele deja puse în grafic nu se șterg: regenerează graficul
                  categoriei. Preferințele individuale ale persoanelor rămân neschimbate.
                </p>
              )}
          </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-between gap-2">
          <div>
            {initial && canDelete && onDelete && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onDelete(initial);
                }}
                className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
              >
                Șterge categoria
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Anulează
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
            >
              {initial ? "Salvează" : "Creează categoria"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
