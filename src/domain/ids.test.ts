import { describe, expect, it } from "vitest";
import {
  displayLoadCode,
  cleanScannedText,
  fixScannedText,
  formatLoadCode,
  isLoadCode,
  nextDerivedCode,
  parseScannedCode,
  returnPrefix,
  reworkChildPrefix,
} from "./ids";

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
    ["LOAD-000001-R1", "LOAD-000001-R1"],
    ["load-000001-r1-r2", "LOAD-000001-R1-R2"],
    ["LOAD-000001-R1-m2", "LOAD-000001-R1"],
    ["RETURN-LOAD-000001-R1", "RETURN-LOAD-000001-R1"],
    ["return'load'000001'r3", "RETURN-LOAD-000001-R3"],
  ])("parses %j", (raw, expected) => {
    expect(parseScannedCode(raw)).toBe(expected);
  });

  it("derived codes are numbered per prefix", () => {
    expect(nextDerivedCode(reworkChildPrefix("LOAD-000001"), [])).toBe("LOAD-000001-R1");
    expect(
      nextDerivedCode(reworkChildPrefix("LOAD-000001"), [
        "LOAD-000001-R1",
        "LOAD-000001-R2",
        "LOAD-000001-R2-R1",
      ]),
    ).toBe("LOAD-000001-R3");
    expect(returnPrefix("LOAD-000001")).toBe("RETURN-LOAD-000001-R");
    expect(returnPrefix("RETURN-LOAD-000001-R1")).toBe("RETURN-LOAD-000001-R1-R");
    for (const c of ["LOAD-000001-R3", "RETURN-LOAD-000001-R1", "LOAD-000001-R1-R2"])
      expect(isLoadCode(c)).toBe(true);
    expect(isLoadCode("LOAD-000001-m1")).toBe(false);
  });

  it.each([
    "",
    "   ",
    "HELLO",
    "LOAD-",
    "LOAD-0",
    "0",
    "SO-1234",
    "LOAD-000001-X1",
    "RETURN-000001",
  ])("rejects %j", (raw) => {
    expect(parseScannedCode(raw)).toBeNull();
  });
});

describe("scanned part numbers / shop orders (US-layout scanner on a Latin-American Windows)", () => {
  it("fixScannedText works key by key: every apostrophe becomes a dash", () => {
    let typed = "";
    for (const ch of "201'00724'001'M1") typed = fixScannedText(typed + ch);
    expect(typed).toBe("201-00724-001-M1");
    expect(fixScannedText("AB^1~\u0007")).toBe("AB1");
  });
  it("cleanScannedText gives the final value without the trailing dash", () => {
    expect(cleanScannedText("201'00724'001'")).toBe("201-00724-001");
    expect(cleanScannedText(" 201'00724'001'M1 ")).toBe("201-00724-001-M1");
    expect(cleanScannedText("RB93103'M2")).toBe("RB93103-M2");
    expect(cleanScannedText("201-00724-001-M1")).toBe("201-00724-001-M1");
    expect(cleanScannedText("456")).toBe("456");
  });
});
