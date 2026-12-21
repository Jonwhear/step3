/**
 * A patient who changes overnight, and a pack that survives a round trip.
 *
 * Until now a case's data was fixed for the whole admission: the creatinine on
 * day 3 was the creatinine on arrival. `onDay` lets a value be written again
 * for a later day, and everything written before it existed is day 1 — so
 * these tests check both the new behaviour and that the old behaviour is
 * exactly unchanged.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { getCaseFindings, getCasePrompts, supersedeByDay } from "@/domain/cases";
import { buildImagingViews, buildLabPanels } from "@/domain/labs";
import { createPatientInstance, getPatient, recordPromptResponse } from "@/domain/patients";
import { roundsPromptForDay } from "@/domain/rounds";
import {
  CURRENT_PACK_SCHEMA_VERSION,
  exportPack,
  importPack,
  PACK_FORMAT,
} from "@/domain/content/packs";
import type { CaseTemplateInput } from "@/content/schema";
import { setDbHandle } from "@/db/client";
import { DEMO_PACK_ID } from "@/db/seed";
import { closeTestDb, createTestDb, seedProfile, type TestContext } from "./helpers";

const TODAY = "2026-05-01";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestDb();
  seedProfile(ctx, { studyStartDate: TODAY });
});

afterEach(() => closeTestDb(ctx));

/** A case whose kidney fails on day 3 and whose question waits for it. */
function evolvingCase(): CaseTemplateInput {
  return {
    code: "DAYS-CASE-001",
    title: "A patient who changes overnight",
    specialty: "Internal Medicine",
    topic: "Nephrology",
    primaryDiagnosis: "Acute kidney injury",
    handoffScript:
      "A synthetic handoff written to exercise day-indexed data from end to end.",
    dailySignout: "Synthetic daily sign-out.",
    admissionOpening:
      "A synthetic patient admitted so that their creatinine can rise on schedule.",
    concepts: [{ code: "CARD.AF.01", weight: 1 }],
    findings: [
      { category: "VITAL", label: "Heart rate", value: "78", initiallyVisible: true },
      { category: "VITAL", label: "Heart rate", value: "112", initiallyVisible: true, onDay: 3 },
      { category: "EXAM", label: "Volume status", value: "Euvolaemic", initiallyVisible: true },
    ],
    labs: [
      { labCode: "CR", value: "0.8", collectedLabel: "Admission" },
      { labCode: "CR", value: "1.9", collectedLabel: "Hospital day 3", onDay: 3 },
    ],
    imaging: [
      {
        studyName: "Renal ultrasound",
        modality: "US",
        impression: "Normal kidneys, no hydronephrosis.",
      },
      {
        studyName: "Renal ultrasound",
        modality: "US",
        impression: "New mild bilateral hydronephrosis.",
        onDay: 3,
      },
    ],
    prompts: [
      {
        stage: "ROUNDS",
        promptText: "What is the first thing to check on arrival?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "Volume status" },
            { key: "b", text: "Nothing yet" },
          ],
          correctKey: "a",
        },
        difficulty: 1,
      },
      {
        stage: "ROUNDS",
        promptText: "The creatinine has risen. What explains it?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "Obstruction" },
            { key: "b", text: "Nothing has changed" },
          ],
          correctKey: "a",
        },
        onDay: 3,
        difficulty: 4,
      },
      {
        stage: "ROUNDS",
        promptText: "Which drug should be held while the kidney recovers?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "The ACE inhibitor" },
            { key: "b", text: "The paracetamol" },
          ],
          correctKey: "a",
        },
        difficulty: 3,
      },
    ],
  };
}

function packWith(cases: CaseTemplateInput[]) {
  return {
    manifest: {
      format: PACK_FORMAT,
      schemaVersion: CURRENT_PACK_SCHEMA_VERSION,
      packId: "days-test-pack",
      name: "Day-indexed test pack",
      version: "1.0.0",
      author: "Tests",
      description: "",
    },
    content: {
      concepts: [],
      actions: [],
      labDefinitions: [],
      cases,
      lectures: [],
      sources: [],
      learningPoints: [],
    },
  };
}

const CASE_ID = "case:DAYS-CASE-001";

function importEvolvingCase(): void {
  const result = importPack(ctx.db, packWith([evolvingCase()]));
  if (!result.ok) throw new Error(`fixture failed to import: ${result.error}`);
}

describe("supersedeByDay", () => {
  const rows = [
    { onDay: 1, key: "hr", value: "78" },
    { onDay: 3, key: "hr", value: "112" },
    { onDay: 1, key: "rr", value: "16" },
  ];

  it("shows the value in force and hides what has not happened yet", () => {
    expect(supersedeByDay(rows, (r) => r.key, 1).map((r) => r.value)).toEqual(["78", "16"]);
    expect(supersedeByDay(rows, (r) => r.key, 2).map((r) => r.value)).toEqual(["78", "16"]);
    expect(supersedeByDay(rows, (r) => r.key, 3).map((r) => r.value)).toEqual(["112", "16"]);
  });

  it("returns everything when no day is given, for an authoring view", () => {
    expect(supersedeByDay(rows, (r) => r.key, undefined)).toHaveLength(3);
  });
});

describe("a patient who changes overnight", () => {
  it("shows day 1's values on day 1 and day 3's on day 3", () => {
    importEvolvingCase();

    const day1 = getCaseFindings(ctx.db, CASE_ID, { onDay: 1 });
    expect(day1.find((f) => f.label === "Heart rate")?.value).toBe("78");
    expect(day1.filter((f) => f.label === "Heart rate")).toHaveLength(1);

    const day3 = getCaseFindings(ctx.db, CASE_ID, { onDay: 3 });
    expect(day3.find((f) => f.label === "Heart rate")?.value).toBe("112");

    // The exam finding has no later version and is unaffected.
    expect(day3.find((f) => f.label === "Volume status")?.value).toBe("Euvolaemic");
  });

  it("supersedes a lab and an imaging study the same way", () => {
    importEvolvingCase();

    const creatinineOn = (day: number) =>
      buildLabPanels(ctx.db, CASE_ID, { takenActionCodes: null, onDay: day })
        .flatMap((panel) => panel.results)
        .find((r) => r.code === "CR")?.value;
    expect(creatinineOn(1)).toBe("0.8");
    expect(creatinineOn(3)).toBe("1.9");

    const impressionOn = (day: number) =>
      buildImagingViews(ctx.db, CASE_ID, null, { onDay: day })[0]?.impression;
    expect(impressionOn(1)).toContain("no hydronephrosis");
    expect(impressionOn(3)).toContain("New mild bilateral hydronephrosis");
    // Superseded, not duplicated.
    expect(buildImagingViews(ctx.db, CASE_ID, null, { onDay: 3 })).toHaveLength(1);
  });

  it("leaves content written before days existed exactly as it was", () => {
    // Every demo case is day 1 throughout, so asking for any day returns the
    // same set it always did.
    const all = getCaseFindings(ctx.db, "case:DEMO-PULM-001");
    expect(getCaseFindings(ctx.db, "case:DEMO-PULM-001", { onDay: 1 })).toEqual(all);
    expect(getCaseFindings(ctx.db, "case:DEMO-PULM-001", { onDay: 9 })).toEqual(all);
  });
});

describe("when a question is asked", () => {
  function admit(): schema.PatientInstanceRow {
    const id = createPatientInstance(ctx.db, {
      caseId: CASE_ID,
      patientName: "Test Patient",
      roomNumber: "401",
      entryMode: "HANDOFF",
      assignedDate: TODAY,
    });
    ctx.db
      .update(schema.patientInstance)
      .set({ state: "ON_SERVICE" })
      .where(eq(schema.patientInstance.id, id))
      .run();
    const patient = getPatient(ctx.db, id);
    if (!patient) throw new Error("patient vanished");
    return patient;
  }

  it("holds a day-3 question back, then asks it the day it unlocks", () => {
    importEvolvingCase();
    const patient = admit();

    const pinned = getCasePrompts(ctx.db, CASE_ID, "ROUNDS").find((p) => p.onDay === 3);
    if (!pinned) throw new Error("fixture: no pinned prompt");

    // Day 1: the pinned question does not exist yet, however the shuffle falls.
    const dayOne = roundsPromptForDay(ctx.db, patient, TODAY);
    expect(dayOne.prompt?.id).not.toBe(pinned.id);
    // …and the easiest of the two available comes first.
    expect(dayOne.prompt?.difficulty).toBe(1);

    recordPromptResponse(ctx.db, patient.id, dayOne.prompt!.id, "ROUNDS", "a", true);

    // Day 3: the question written for this state jumps the queue.
    const onDayThree = getPatient(ctx.db, patient.id);
    if (!onDayThree) throw new Error("patient vanished");
    ctx.handle.sqlite
      .prepare("UPDATE patient_instance SET active_dates_json = ? WHERE id = ?")
      .run(JSON.stringify([TODAY, "2026-05-02", "2026-05-03"]), patient.id);
    const refreshed = getPatient(ctx.db, patient.id);
    if (!refreshed) throw new Error("patient vanished");

    expect(roundsPromptForDay(ctx.db, refreshed, "2026-05-03").prompt?.id).toBe(pinned.id);
  });
});

describe("exporting a pack", () => {
  it("carries the problems, actions and labs the cases reference", () => {
    // Round-tripping the demo library is the real test: it is the only
    // content with problem lists, action rules and labs all at once.
    const exported = exportPack(ctx.db, { packId: DEMO_PACK_ID });
    const demoCase = exported.content.cases.find((c) => c.code === "DEMO-PULM-001");
    if (!demoCase) throw new Error("the demo pack exported no pulmonary case");

    expect(demoCase.problems?.length ?? 0).toBeGreaterThan(0);
    expect(demoCase.problems?.[0]?.options.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(exported.content.actions.length).toBeGreaterThan(0);
    expect(exported.content.labDefinitions.length).toBeGreaterThan(0);

    // Every code the cases name must be in the pack, or a fresh install
    // rejects it on import.
    const actionCodes = new Set(exported.content.actions.map((a) => a.actionCode));
    const labCodes = new Set(exported.content.labDefinitions.map((l) => l.code));
    for (const template of exported.content.cases) {
      for (const rule of template.actionRules ?? []) {
        expect(actionCodes.has(rule.actionCode)).toBe(true);
      }
      for (const lab of template.labs ?? []) {
        expect(labCodes.has(lab.labCode)).toBe(true);
      }
    }
  });

  it("re-imports into a fresh install", () => {
    const exported = exportPack(ctx.db, { packId: DEMO_PACK_ID });

    const fresh = createTestDb(false);
    try {
      const result = importPack(fresh.db, {
        ...exported,
        manifest: { ...exported.manifest, packId: "round-trip" },
      });
      expect(result.error ?? null).toBeNull();
      expect(result.ok).toBe(true);

      // And the problem lists really arrived, not just the headers.
      const problems = fresh.db
        .select()
        .from(schema.caseProblem)
        .where(eq(schema.caseProblem.caseId, "case:DEMO-PULM-001"))
        .all();
      expect(problems.length).toBeGreaterThan(0);
    } finally {
      fresh.handle.sqlite.close();
      // `createTestDb` installs itself as the global handle; put ours back so
      // the rest of the suite is not left pointing at a closed database.
      setDbHandle(ctx.handle);
    }
  });
});
