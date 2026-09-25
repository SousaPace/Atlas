import { describe, expect, it } from "vitest";
import { DEFAULT_SHIFT_SCHEDULE as S, currentShift, sessionExpiry, zonedTimeToUtc } from "./shifts";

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
