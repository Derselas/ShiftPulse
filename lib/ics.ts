import { shiftKey, type Schedule } from "./types.ts";

interface ShiftTime {
  title: string;
  startHour: number;
  endHour: number;
  /** Tura se termină în ziua următoare (nopțile). */
  overnight: boolean;
}

const SHIFT_TIMES: Record<string, ShiftTime> = {
  Z: { title: "Tură zi (Z)", startHour: 7, endHour: 19, overnight: false },
  N: { title: "Tură noapte (N)", startHour: 19, endHour: 7, overnight: true },
  T1: { title: "Tură dimineață (T1)", startHour: 7, endHour: 15, overnight: false },
  T2: { title: "Tură după-masă (T2)", startHour: 14, endHour: 22, overnight: false },
  T3: { title: "Tură T3 (noapte 8h)", startHour: 22, endHour: 7, overnight: true },
};

const pad = (n: number) => String(n).padStart(2, "0");

function dateStamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function localStamp(d: Date, hour: number): string {
  return `${dateStamp(d)}T${pad(hour)}0000`;
}

function utcStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function escapeText(text: string): string {
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll("\r\n", "\\n")
    .replaceAll("\n", "\\n");
}

/** Pliere de linii la max. 75 de octeți, conform RFC 5545 (continuarea începe cu un spațiu). */
function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (bytes + size > limit) {
      parts.push(current);
      current = "";
      bytes = 0;
      limit = 74;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export interface IcsOptions {
  staffId: string;
  staffName: string;
  year: number;
  /** Luna 0–11, ca în `Date`. */
  month: number;
  schedule: Schedule;
  /** Moment fix pentru DTSTAMP (în teste); implicit acum. */
  now?: Date;
}

/**
 * Construiește un calendar .ics cu turele unei persoane pentru o lună.
 * Orele sunt „flotante” (ora locală a dispozitivului), potrivit pentru echipe din aceeași țară.
 * UID-urile sunt stabile, deci reimportarea aceluiași program actualizează evenimentele existente.
 */
export function buildShiftIcs(options: IcsOptions): { text: string; eventCount: number } {
  const { staffId, staffName, year, month, schedule } = options;
  const stamp = utcStamp(options.now ?? new Date());
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ShiftPulse//Program ture//RO",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(`Ture ${staffName}`)}`,
  ];
  let eventCount = 0;

  for (let i = 0; i < daysInMonth; i++) {
    const shift = schedule[shiftKey(staffId, i)];
    const day = new Date(year, month, i + 1);
    const next = new Date(year, month, i + 2);
    // UID păstrat din versiunile anterioare: reimportarea actualizează evenimentele existente.
    const uid = `shiftmanager-${staffId}-${year}-${pad(month + 1)}-${pad(i + 1)}@shiftmanager`;

    if (shift === "C" || shift === "BO" || shift === "CFP" || shift === "R") {
      lines.push(
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${dateStamp(day)}`,
        `DTEND;VALUE=DATE:${dateStamp(next)}`,
        `SUMMARY:${escapeText(
          shift === "R"
            ? "Liber compensator"
            : shift === "BO"
              ? "Concediu medical"
              : shift === "CFP"
                ? "Concediu fără plată"
                : "Concediu",
        )}`,
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
      );
      eventCount++;
      continue;
    }

    const time = SHIFT_TIMES[shift ?? ""];
    if (!time) continue;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${localStamp(day, time.startHour)}`,
      `DTEND:${localStamp(time.overnight ? next : day, time.endHour)}`,
      `SUMMARY:${escapeText(time.title)}`,
      "END:VEVENT",
    );
    eventCount++;
  }

  lines.push("END:VCALENDAR");
  return { text: lines.map(foldLine).join("\r\n") + "\r\n", eventCount };
}

export function icsFileName(staffName: string, year: number, month: number): string {
  const safe = staffName
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `Ture-${safe || "persoana"}-${year}-${pad(month + 1)}.ics`;
}
