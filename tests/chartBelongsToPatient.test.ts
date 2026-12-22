/**
 * Nothing in a patient's chart comes from another patient.
 *
 * This exists because it was once violated. A quiet ward day used to be
 * filled with a spaced-repetition question drawn from a *different* case, and
 * it rendered inside the chart beside this patient's vitals — so a three-year-
 * old with pyelonephritis was asked whether to section a suicidal adult, with
 * a stem that said "he". The idea was sound and the placement was indefensible:
 * a stem is written about one patient and means nothing under another.
 *
 * The rule is now structural rather than remembered. Every question, value and
 * study the encounter hands to the screen must belong to the case the patient
 * is an instance of.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import * as schema from "@/db/schema";
import { getCaseById } from "@/domain/cases";
import { createPatientInstance, getPatient } from "@/domain/patients";
import { pickPatientName } from "@/domain/patients/naming";
import { buildRoundsEncounter } from "@/domain/rounds";
import { CHILD_NAME_MAX_AGE, DEMO_PATIENT_NAMES } from "@/content/demo/patientNames";
import { closeTestDb, createTestDb, seedProfile, type TestContext } from "./helpers";

const TODAY = "2026-05-01";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestDb();
  seedProfile(ctx, { studyStartDate: TODAY });
});

afterEach(() => closeTestDb(ctx));

function admit(caseId: string, room: string): schema.PatientInstanceRow {
  const id = createPatientInstance(ctx.db, {
    caseId,
    patientName: `Patient ${room}`,
    roomNumber: room,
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

describe("everything the chart shows", () => {
  it("belongs to this patient's own case, on every case in the library", () => {
    const cases = ctx.db.select().from(schema.caseTemplate).all();
    expect(cases.length).toBeGreaterThan(5);

    cases.forEach((template, index) => {
      const patient = admit(template.id, String(400 + index));
      const encounter = buildRoundsEncounter(ctx.db, patient, template, { today: TODAY });

      const ownPrompts = new Set(
        ctx.db
          .select({ id: schema.casePrompt.id })
          .from(schema.casePrompt)
          .where(eq(schema.casePrompt.caseId, template.id))
          .all()
          .map((r) => r.id),
      );
      if (encounter.prompt) {
        expect(ownPrompts.has(encounter.prompt.id)).toBe(true);
      }

      const ownFindings = new Set(
        ctx.db
          .select({ label: schema.caseFinding.label })
          .from(schema.caseFinding)
          .where(eq(schema.caseFinding.caseId, template.id))
          .all()
          .map((r) => r.label),
      );
      for (const finding of [...encounter.findings, ...encounter.vitals]) {
        expect(ownFindings.has(finding.label)).toBe(true);
      }

      const ownProblems = new Set(
        ctx.db
          .select({ id: schema.caseProblem.id })
          .from(schema.caseProblem)
          .where(eq(schema.caseProblem.caseId, template.id))
          .all()
          .map((r) => r.id),
      );
      for (const problem of encounter.problems) {
        expect(ownProblems.has(problem.id)).toBe(true);
      }

      const ownStudies = new Set(
        ctx.db
          .select({ id: schema.caseImagingResult.id })
          .from(schema.caseImagingResult)
          .where(eq(schema.caseImagingResult.caseId, template.id))
          .all()
          .map((r) => r.id),
      );
      for (const study of encounter.imaging) {
        expect(ownStudies.has(study.id)).toBe(true);
      }
    });
  });

  it("asks nothing at all on a day with nothing to ask", () => {
    const template = ctx.db.select().from(schema.caseTemplate).all()[0];
    if (!template) throw new Error("fixture: no cases");
    const patient = admit(template.id, "499");

    // Spend every question, on an earlier day.
    for (const prompt of ctx.db
      .select()
      .from(schema.casePrompt)
      .where(eq(schema.casePrompt.caseId, template.id))
      .all()) {
      ctx.db
        .insert(schema.patientPromptResponse)
        .values({
          id: `ppr_${prompt.id}`,
          patientInstanceId: patient.id,
          promptId: prompt.id,
          stage: prompt.stage,
          response: "a",
          correct: true,
          createdAt: "2026-04-20T09:00:00.000Z",
        })
        .run();
    }

    const encounter = buildRoundsEncounter(ctx.db, patient, template, { today: TODAY });
    expect(encounter.prompt).toBeNull();
    // A quiet day offers an acknowledgement, never a question from elsewhere.
    expect(Object.keys(encounter)).not.toContain("review");
  });

  it("has no component that renders another case's prompt", () => {
    // The route back into this bug would be a second grading action wired into
    // the chart. There is one, and it writes to the patient it is given.
    const encounter = readFileSync("src/components/emr/RoundsEncounter.tsx", "utf8");
    expect(encounter).not.toMatch(/Recall|submitReviewAction|fromCaseTitle/);

    const card = readFileSync("src/components/patient/PromptCard.tsx", "utf8");
    expect(card).toContain("useActionState(submitPromptAction");
  });
});

describe("the case a patient is an instance of", () => {
  it("is the only one the encounter reads", () => {
    const [first, second] = ctx.db.select().from(schema.caseTemplate).all();
    if (!first || !second) throw new Error("fixture: need two cases");

    const patient = admit(first.id, "401");
    admit(second.id, "402");

    const encounter = buildRoundsEncounter(ctx.db, patient, first, { today: TODAY });
    const otherDiagnosis = getCaseById(ctx.db, second.id)?.primaryDiagnosis;
    expect(encounter.diagnosis).toBe(first.primaryDiagnosis);
    expect(encounter.diagnosis).not.toBe(otherDiagnosis);
  });
});

describe("the name a patient is given", () => {
  it("matches the sex the case's own prose uses", () => {
    const used = new Set<string>();
    const cases = ctx.db.select().from(schema.caseTemplate).all();

    for (const template of cases) {
      const name = pickPatientName(ctx.db, {
        caseId: template.id,
        today: TODAY,
        used,
        salt: "test",
        userId: "user:local",
      });
      const entry = DEMO_PATIENT_NAMES.find((n) => n.name === name);
      expect(entry, `${name} is not in the roster`).toBeDefined();
      if (template.patientSex === "M" || template.patientSex === "F") {
        // A case written about a man says "he" in every stem; naming that
        // patient Margaret makes the whole chart read as a mistake.
        expect(entry?.sex, `${template.code} is ${template.patientSex}`).toBe(
          template.patientSex,
        );
      }
    }
  });

  it("uses a child's name for a child", () => {
    // Built here rather than taken from the library, so the rule holds for
    // whatever content is installed.
    const template = ctx.db.select().from(schema.caseTemplate).all()[0];
    if (!template) throw new Error("fixture: no cases");
    ctx.db
      .update(schema.caseTemplate)
      .set({ patientAgeYears: 3, patientSex: "F" })
      .where(eq(schema.caseTemplate.id, template.id))
      .run();

    const name = pickPatientName(ctx.db, {
      caseId: template.id,
      today: TODAY,
      used: new Set(),
      salt: "test",
      userId: "user:local",
    });
    const entry = DEMO_PATIENT_NAMES.find((n) => n.name === name);
    expect(entry?.child).toBe(true);
    expect(entry?.sex).toBe("F");
  });

  it("never hands out the same name twice on one service", () => {
    const used = new Set<string>();
    const cases = ctx.db.select().from(schema.caseTemplate).all();
    const names = cases.map((template) =>
      pickPatientName(ctx.db, {
        caseId: template.id,
        today: TODAY,
        used,
        salt: "test",
        userId: "user:local",
      }),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("is the same name for the same case on the same day", () => {
    const template = ctx.db.select().from(schema.caseTemplate).all()[0];
    if (!template) throw new Error("fixture: no cases");
    const once = pickPatientName(ctx.db, {
      caseId: template.id,
      today: TODAY,
      used: new Set(),
      salt: "test",
      userId: "user:local",
    });
    const twice = pickPatientName(ctx.db, {
      caseId: template.id,
      today: TODAY,
      used: new Set(),
      salt: "test",
      userId: "user:local",
    });
    expect(twice).toBe(once);
  });
});
