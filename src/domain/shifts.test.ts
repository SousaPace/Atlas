import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHIFT_SCHEDULE as S,
  currentShift,
  isWorkingDay,
  scheduleOn,
  sessionExpiry,
  shiftDefProblems,
  shiftInstancesBetween,
  shiftNames,
  zonedTimeToUtc,
} from "./shifts";

// America/Mexico_City is UTC-6 all year (no DST since 2022).
const mx = (y: number, m: number, d: number, hh: number, mm = 0) =>
  zonedTimeToUtc(y, m, d, hh, mm, S.timeZone);

describe("shift sessions (BR-01)", () => {
  it("converts plant wall-clock to UTC", () => {
    expect(mx(2026, 9, 28, 7, 30).toISOString()).toBe("2026-09-28T13:30:00.000Z");
  });

  it("Monday 09:00 → expires at 15:30", () => {
    // 2026-09-28 is a Monday
    expect(sessionExpiry(mx(2026, 9, 28, 9), S)).toEqual(mx(2026, 9, 28, 15, 30));
    expect(currentShift(mx(2026, 9, 28, 9), S)?.name).toBe("Turno 1");
  });

  it("third shift crosses midnight: Tue 02:00 → expires Tue 07:30", () => {
    expect(sessionExpiry(mx(2026, 9, 29, 2), S)).toEqual(mx(2026, 9, 29, 7, 30));
    expect(currentShift(mx(2026, 9, 29, 2), S)?.name).toBe("Turno 3");
  });

  it("exact boundary belongs to the next shift", () => {
    expect(sessionExpiry(mx(2026, 9, 28, 15, 30), S)).toEqual(mx(2026, 9, 28, 23, 30));
  });

  it("Saturday second shift ends at 22:00", () => {
    // 2026-10-03 is a Saturday
    expect(sessionExpiry(mx(2026, 10, 3, 20), S)).toEqual(mx(2026, 10, 3, 22, 0));
  });

  it("Friday third shift ends Saturday 07:30", () => {
    expect(sessionExpiry(mx(2026, 10, 2, 23, 45), S)).toEqual(mx(2026, 10, 3, 7, 30));
  });

  it("Sunday (no shift) → expires when Monday first shift starts", () => {
    expect(currentShift(mx(2026, 10, 4, 12), S)).toBeNull();
    expect(sessionExpiry(mx(2026, 10, 4, 12), S)).toEqual(mx(2026, 10, 5, 7, 30));
    expect(sessionExpiry(mx(2026, 10, 3, 23), S)).toEqual(mx(2026, 10, 5, 7, 30));
  });

  it("handles DST zones", () => {
    const ny = {
      timeZone: "America/New_York",
      shifts: [{ weekday: 7, name: "T", start: "00:00", end: "08:00" }],
    };
    // 2026-03-08 DST starts in New York at 02:00 → shift is 7h long
    const start = zonedTimeToUtc(2026, 3, 8, 0, 0, ny.timeZone);
    expect(sessionExpiry(new Date(start.getTime() + 60_000), ny).getTime() - start.getTime()).toBe(
      7 * 3600_000,
    );
  });
});

describe("schedule versions (BR-41)", () => {
  const mx = (y: number, m: number, d: number, hh: number, mm = 0) =>
    zonedTimeToUtc(y, m, d, hh, mm, S.timeZone);
  // From Wednesday 2026-09-30 the plant runs two 12-hour shifts on weekdays.
  const twelve = {
    timeZone: S.timeZone,
    shifts: [1, 2, 3, 4, 5].flatMap((weekday) => [
      { weekday, name: "Día", start: "07:00", end: "19:00" },
      { weekday, name: "Noche", start: "19:00", end: "07:00" },
    ]),
  };
  const history = [
    { effectiveFrom: "1970-01-01", schedule: S },
    { effectiveFrom: "2026-09-30", schedule: twelve },
  ];

  it("each day keeps the schedule in force that day", () => {
    const tue = shiftInstancesBetween(mx(2026, 9, 29, 0), mx(2026, 9, 30, 0), history);
    expect(tue.map((s) => s.name)).toEqual(["Turno 3", "Turno 1", "Turno 2", "Turno 3"]);
    const wed = shiftInstancesBetween(mx(2026, 9, 30, 0), mx(2026, 10, 1, 0), history);
    // Tuesday's T3 (old schedule) still runs into Wednesday morning.
    expect(wed.map((s) => s.name)).toEqual(["Turno 3", "Día", "Noche"]);
    expect(scheduleOn(history, "2026-09-29")).toBe(S);
    expect(isWorkingDay(history, "2026-10-03")).toBe(false); // Saturday: no shifts in the new one
    expect(isWorkingDay(history, "2026-09-26")).toBe(true); // Saturday under the old one
    expect(shiftNames(history)).toEqual(["Turno 1", "Turno 2", "Turno 3", "Día", "Noche"]);
  });

  it("sessions use the schedule in force now", () => {
    expect(sessionExpiry(mx(2026, 9, 30, 9), history)).toEqual(mx(2026, 9, 30, 19));
    expect(sessionExpiry(mx(2026, 9, 29, 9), history)).toEqual(mx(2026, 9, 29, 15, 30));
  });
});

describe("shift definitions", () => {
  it("the default schedule is valid", () => {
    expect(shiftDefProblems(S.shifts)).toEqual([]);
  });
  it("detects overlaps (also across midnight and Sunday→Monday) and zero-length shifts", () => {
    expect(
      shiftDefProblems([
        { weekday: 1, name: "A", start: "07:00", end: "16:00" },
        { weekday: 1, name: "B", start: "15:30", end: "23:30" },
      ]),
    ).toEqual(["A (lunes) se traslapa con B (lunes)."]);
    expect(
      shiftDefProblems([
        { weekday: 1, name: "Noche", start: "22:00", end: "07:00" },
        { weekday: 2, name: "Día", start: "06:00", end: "14:00" },
      ]),
    ).toHaveLength(1);
    expect(
      shiftDefProblems([
        { weekday: 7, name: "Dom", start: "22:00", end: "06:30" },
        { weekday: 1, name: "Lun", start: "06:00", end: "14:00" },
      ]),
    ).toHaveLength(1);
    expect(shiftDefProblems([{ weekday: 1, name: "X", start: "08:00", end: "08:00" }])).toEqual([
      "X: inicio y fin no pueden ser iguales.",
    ]);
  });
});
