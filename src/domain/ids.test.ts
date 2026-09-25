import { describe, expect, it } from "vitest";
import { displayLoadCode, formatLoadCode, parseScannedCode } from "./ids";

describe("load ids", () => {
  it("formats with 6-digit padding", () => {
    expect(formatLoadCode(1)).toBe("LOAD-000001");
    expect(formatLoadCode(1234567)).toBe("LOAD-1234567");
  });

  it("display adds link revision", () => {
    expect(displayLoadCode("LOAD-000002", 0)).toBe("LOAD-000002");
    expect(displayLoadCode("LOAD-000002", 2)).toBe("LOAD-000002-m2");
  });

  it.each([
    ["LOAD-000001", "LOAD-000001"],
    ["  load-000001\r\n", "LOAD-000001"],
    ["LOAD-000002-m1", "LOAD-000002"],
    ["LOAD'000003", "LOAD-000003"], // ES keyboard layout artifact
    ["LOAD000004", "LOAD-000004"],
    ["15", "LOAD-000015"],
    ["LOAD-15", "LOAD-000015"],
  ])("parses %j", (raw, expected) => {
    expect(parseScannedCode(raw)).toBe(expected);
  });

  it.each(["", "   ", "HELLO", "LOAD-", "LOAD-0", "0", "SO-1234"])("rejects %j", (raw) => {
    expect(parseScannedCode(raw)).toBeNull();
  });
});
