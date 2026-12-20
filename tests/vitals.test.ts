/**
 * Vitals on the board (spec V4).
 *
 * The monitor rail shows a number only when it can say whether the number is
 * a problem, and shows the reading rather than the sentence around it. Both
 * halves have to be right: a wrong flag is worse than no flag, and a vital
 * that prints a whole clinical phrase pushes the row off a phone.
 */

import { describe, expect, it } from "vitest";
import {
  compactVitalValue,
  deriveVitalFlag,
  findVitalRange,
  VITAL_PRIORITY,
  VITAL_RANGES,
} from "@/config/vitals";

describe("matching a finding to a range", () => {
  it("matches the labels the case content actually uses", () => {
    expect(findVitalRange("Heart rate")?.short).toBe("HR");
    expect(findVitalRange("Blood pressure")?.short).toBe("BP");
    expect(findVitalRange("Oxygen saturation")?.short).toBe("SpO2");
    expect(findVitalRange("Respiratory rate")?.short).toBe("RR");
    expect(findVitalRange("Temperature")?.short).toBe("Temp");
  });

  it("has no opinion about a vital it does not model", () => {
    expect(findVitalRange("Pain score")).toBeNull();
    // …and an unmodelled vital is never flagged on a guess.
    expect(deriveVitalFlag("9", null)).toBe("NORMAL");
  });

  it("only promises readings it can rank", () => {
    for (const wanted of VITAL_PRIORITY) {
      expect(VITAL_RANGES.some((r) => r.label === wanted)).toBe(true);
    }
  });
});

describe("flagging a value", () => {
  const hr = findVitalRange("Heart rate");
  const bp = findVitalRange("Blood pressure");
  const spo2 = findVitalRange("Oxygen saturation");

  it("ranks a heart rate against the adult range", () => {
    expect(deriveVitalFlag("72", hr)).toBe("NORMAL");
    expect(deriveVitalFlag("112", hr)).toBe("HIGH");
    expect(deriveVitalFlag("52", hr)).toBe("LOW");
    expect(deriveVitalFlag("142", hr)).toBe("CRITICAL_HIGH");
    expect(deriveVitalFlag("38", hr)).toBe("CRITICAL_LOW");
  });

  it("judges a blood pressure on its systolic", () => {
    expect(deriveVitalFlag("118/72", bp)).toBe("NORMAL");
    // Hypotensive but not yet at the threshold that should shout.
    expect(deriveVitalFlag("88/50", bp)).toBe("LOW");
    expect(deriveVitalFlag("78/44", bp)).toBe("CRITICAL_LOW");
    expect(deriveVitalFlag("186/98", bp)).toBe("CRITICAL_HIGH");
  });

  it("reads a saturation through its percent sign and its prose", () => {
    expect(deriveVitalFlag("99% on room air", spo2)).toBe("NORMAL");
    expect(deriveVitalFlag("91% on room air", spo2)).toBe("LOW");
    expect(deriveVitalFlag("86% on room air", spo2)).toBe("CRITICAL_LOW");
  });

  it("says nothing about a value it cannot read as a number", () => {
    // Guessing at a described finding would be worse than leaving it plain.
    expect(deriveVitalFlag("irregularly irregular", hr)).toBe("NORMAL");
    expect(deriveVitalFlag("unobtainable", bp)).toBe("NORMAL");
  });
});

describe("shortening a value for the board", () => {
  it("keeps a blood pressure whole", () => {
    expect(compactVitalValue("104/64")).toBe("104/64");
    expect(compactVitalValue("138 / 82")).toBe("138/82");
  });

  it("takes the reading out of a phrase", () => {
    expect(compactVitalValue("138, irregularly irregular")).toBe("138");
    expect(compactVitalValue("26, deep and regular breaths/min")).toBe("26");
    expect(compactVitalValue("99% on room air")).toBe("99%");
    // The first reading is the one the board alarms on; the rest is chart.
    expect(compactVitalValue("91% on room air, 95% on 2 L nasal cannula")).toBe("91%");
  });

  it("keeps a decimal temperature intact", () => {
    expect(compactVitalValue("36.8")).toBe("36.8");
  });

  it("returns nothing when there is no reading to show", () => {
    // Better an absent column than a sentence in a numeric one.
    expect(compactVitalValue("unobtainable")).toBeNull();
    expect(compactVitalValue("")).toBeNull();
  });
});
