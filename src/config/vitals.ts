/**
 * Adult vital-sign reference ranges (spec V4).
 *
 * The monitor rail shows a number only if it can say whether the number is a
 * problem; a column of unflagged digits is decoration. Laboratory values
 * already derive their flag from a central range library
 * (`domain/labs.deriveFlag`), and this is the same idea for vitals, kept in
 * one place so no case can disagree with it.
 *
 * Deliberately conservative and deliberately adult. A value that cannot be
 * read as a number — "irregularly irregular", "99% on room air" — is reported
 * unflagged rather than guessed at, exactly as the lab path does.
 */

export type VitalFlag = "NORMAL" | "LOW" | "HIGH" | "CRITICAL_LOW" | "CRITICAL_HIGH";

export interface VitalRange {
  /** Matched case-insensitively against the start of the finding's label. */
  label: string;
  short: string;
  low: number;
  high: number;
  criticalLow?: number;
  criticalHigh?: number;
  /** Blood pressure reads as "104/64"; the systolic carries the judgement. */
  takeFirstOfPair?: boolean;
}

export const VITAL_RANGES: readonly VitalRange[] = [
  { label: "heart rate", short: "HR", low: 60, high: 100, criticalLow: 40, criticalHigh: 130 },
  {
    label: "blood pressure",
    short: "BP",
    low: 90,
    high: 140,
    criticalLow: 80,
    criticalHigh: 180,
    takeFirstOfPair: true,
  },
  { label: "respiratory rate", short: "RR", low: 12, high: 20, criticalLow: 8, criticalHigh: 28 },
  { label: "oxygen saturation", short: "SpO2", low: 94, high: 100, criticalLow: 88 },
  { label: "temperature", short: "Temp", low: 36, high: 38, criticalLow: 35, criticalHigh: 39.5 },
];

/** The order the rail shows them in, most decisive first. */
export const VITAL_PRIORITY = ["heart rate", "blood pressure", "oxygen saturation"] as const;

export function findVitalRange(label: string): VitalRange | null {
  const needle = label.trim().toLowerCase();
  return VITAL_RANGES.find((range) => needle.startsWith(range.label)) ?? null;
}

/**
 * The flag for a value, or NORMAL when it cannot be read as a number.
 *
 * Guessing at "irregularly irregular" would be worse than saying nothing.
 */
export function deriveVitalFlag(value: string, range: VitalRange | null): VitalFlag {
  if (!range) return "NORMAL";

  const first = range.takeFirstOfPair ? (value.split("/")[0] ?? value) : value;
  const numeric = Number.parseFloat(first.replace(/[<>,%]/g, "").trim());
  if (!Number.isFinite(numeric)) return "NORMAL";

  if (range.criticalLow !== undefined && numeric <= range.criticalLow) return "CRITICAL_LOW";
  if (range.criticalHigh !== undefined && numeric >= range.criticalHigh) return "CRITICAL_HIGH";
  if (numeric < range.low) return "LOW";
  if (numeric > range.high) return "HIGH";
  return "NORMAL";
}

/**
 * The reading itself, without the prose around it.
 *
 * Case content writes vitals the way a person says them — "138, irregularly
 * irregular", "91% on room air, 95% on 2 L nasal cannula" — which is right in
 * the chart and wrong on a board, where it pushes the row off the screen. A
 * monitor shows the number; the qualifier is a tap away under Current data.
 *
 * Returns null when there is no leading reading to show, so the rail omits
 * that vital rather than printing a sentence.
 */
export function compactVitalValue(value: string): string | null {
  const text = value.trim();

  // Blood pressure first: the pair is the reading.
  const pair = /^(\d{2,3}\s*\/\s*\d{2,3})/.exec(text);
  if (pair?.[1]) return pair[1].replace(/\s+/g, "");

  const single = /^(\d+(?:\.\d+)?)\s*(%)?/.exec(text);
  if (single?.[1]) return `${single[1]}${single[2] ?? ""}`;

  return null;
}
