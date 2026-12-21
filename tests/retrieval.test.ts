/**
 * What the app asks, and when it asks it.
 *
 * Three habits a question bank must not have: putting the right answer first,
 * asking the same question two days running, and teaching the point before the
 * learner has had a go at it.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { casePromptSchema } from "@/content/schema";
import { getCasePrompts, gradePromptResponse, promptChoices } from "@/domain/cases";
import { updateConceptMastery } from "@/domain/mastery";
import {
  createPatientInstance,
  getPatient,
  recordPromptResponse,
  recordStudyEvent,
} from "@/domain/patients";
import { hasReviewedOn, pickReviewQuestion } from "@/domain/review";
import { outstandingWork, roundsPromptForDay } from "@/domain/rounds";
import { closeTestDb, createTestDb, seedProfile, type TestContext } from "./helpers";

const CASE_ID = "case:DEMO-PULM-001";
const TODAY = "2026-05-01";
const TOMORROW = "2026-05-02";

let ctx: TestContext;

/** Backdates a recorded answer, since the fixture's "today" is not the clock's. */
function answeredOn(promptId: string, date: string): void {
  ctx.handle.sqlite
    .prepare("UPDATE patient_prompt_response SET created_at = ? WHERE prompt_id = ?")
    .run(`${date}T09:00:00.000Z`, promptId);
}

function admit(caseId: string, room: string, date = TODAY): string {
  const id = createPatientInstance(ctx.db, {
    caseId,
    patientName: `Patient ${room}`,
    roomNumber: room,
    entryMode: "HANDOFF",
    assignedDate: date,
  });
  ctx.db
    .update(schema.patientInstance)
    .set({ state: "ON_SERVICE" })
    .where(eq(schema.patientInstance.id, id))
    .run();
  return id;
}

beforeEach(() => {
  ctx = createTestDb();
  seedProfile(ctx, { studyStartDate: TODAY });
});

afterEach(() => closeTestDb(ctx));

describe("choice order", () => {
  it("is shuffled per patient but stable for one", () => {
    const prompt = getCasePrompts(ctx.db, CASE_ID, "ROUNDS")[0];
    if (!prompt) throw new Error("fixture: no rounds prompt");

    const authored = promptChoices(prompt).map((c) => c.key);
    expect(authored.length).toBeGreaterThan(2);

    const a1 = promptChoices(prompt, "patient-a").map((c) => c.key);
    const a2 = promptChoices(prompt, "patient-a").map((c) => c.key);
    // Re-reading a question must not rearrange it under the learner.
    expect(a2).toEqual(a1);
    // Every option survives the shuffle; only the order moves.
    expect([...a1].sort()).toEqual([...authored].sort());
  });

  it("keeps each option's key with its text, so grading is untouched", () => {
    const prompt = getCasePrompts(ctx.db, CASE_ID, "ROUNDS")[0];
    if (!prompt) throw new Error("fixture: no rounds prompt");

    const authored = new Map(promptChoices(prompt).map((c) => [c.key, c.text]));
    for (const choice of promptChoices(prompt, "pt_shuffled")) {
      expect(choice.text).toBe(authored.get(choice.key));
    }

    // And the right answer still grades right whatever position it landed in.
    const correctKey = [...authored.keys()].find(
      (key) => gradePromptResponse(prompt, key).correct,
    );
    if (!correctKey) throw new Error("fixture: no correct key");
    expect(gradePromptResponse(prompt, correctKey).correct).toBe(true);
  });

  it("does not always put the right answer first across the library", () => {
    const seed = "pt_spread";
    const prompts = ctx.db.select().from(schema.casePrompt).all();
    const choicePrompts = prompts.filter((p) => promptChoices(p).length >= 3);
    expect(choicePrompts.length).toBeGreaterThan(5);

    const firstIsCorrect = choicePrompts.filter((p) => {
      const first = promptChoices(p, seed)[0];
      return first ? gradePromptResponse(p, first.key).correct : false;
    });

    // Authored content clusters the answer at the top; shuffling must not.
    expect(firstIsCorrect.length).toBeLessThan(choicePrompts.length / 2);
  });
});

describe("the day's question", () => {
  it("never asks the same question twice", () => {
    const patientId = admit(CASE_ID, "401");
    const patient = getPatient(ctx.db, patientId);
    if (!patient) throw new Error("patient vanished");

    const first = roundsPromptForDay(ctx.db, patient, TODAY);
    expect(first.prompt).not.toBeNull();
    expect(first.answeredToday).toBe(false);

    // Today's question stays put once answered, so the explanation survives.
    recordPromptResponse(ctx.db, patientId, first.prompt!.id, "ROUNDS", "A", true);
    answeredOn(first.prompt!.id, TODAY);
    const sameDay = roundsPromptForDay(ctx.db, patient, TODAY);
    expect(sameDay.prompt?.id).toBe(first.prompt!.id);
    expect(sameDay.answeredToday).toBe(true);

    // Tomorrow brings a different one, not yesterday's again.
    const nextDay = roundsPromptForDay(ctx.db, patient, TOMORROW);
    expect(nextDay.answeredToday).toBe(false);
    expect(nextDay.prompt?.id).not.toBe(first.prompt!.id);
  });

  it("runs out rather than looping, which is what makes a day quiet", () => {
    const patientId = admit(CASE_ID, "402");
    const patient = getPatient(ctx.db, patientId);
    if (!patient) throw new Error("patient vanished");

    for (const prompt of getCasePrompts(ctx.db, CASE_ID, "ROUNDS")) {
      recordPromptResponse(ctx.db, patientId, prompt.id, "ROUNDS", "A", true);
    }

    // Answered on an earlier day, so nothing is "today's question".
    ctx.handle.sqlite
      .prepare("UPDATE patient_prompt_response SET created_at = ?")
      .run("2026-04-20T09:00:00.000Z");


    expect(roundsPromptForDay(ctx.db, patient, TODAY).prompt).toBeNull();
    expect(outstandingWork(ctx.db, patient, TODAY).question).toBe(false);
  });
});

describe("a quiet day", () => {
  it("offers nothing to review before the learner has worked another patient", () => {
    const patientId = admit(CASE_ID, "403");
    const patient = getPatient(ctx.db, patientId);
    if (!patient) throw new Error("patient vanished");

    expect(pickReviewQuestion(ctx.db, patient, TODAY)).toBeNull();
  });

  it("asks a due concept from a patient already worked, never this one", () => {
    // An earlier patient, whose question the learner has answered.
    const earlierId = admit("case:DEMO-ENDO-001", "404");
    const earlier = getCasePrompts(ctx.db, "case:DEMO-ENDO-001", "ROUNDS").find(
      (p) => p.conceptId,
    );
    if (!earlier?.conceptId) throw new Error("fixture: no concept-tagged prompt");
    recordPromptResponse(ctx.db, earlierId, earlier.id, "ROUNDS", "A", true);
    // …and that concept has come round again.
    updateConceptMastery(ctx.db, earlier.conceptId, true, "2026-04-01");
    ctx.handle.sqlite
      .prepare("UPDATE user_concept_state SET next_due_at = ? WHERE concept_id = ?")
      .run(TODAY, earlier.conceptId);

    const todaysId = admit(CASE_ID, "405");
    const todays = getPatient(ctx.db, todaysId);
    if (!todays) throw new Error("patient vanished");

    const review = pickReviewQuestion(ctx.db, todays, TODAY);
    expect(review?.prompt.id).toBe(earlier.id);
    expect(review?.conceptId).toBe(earlier.conceptId);
    // A review is never today's own patient re-asked.
    expect(review?.prompt.caseId).not.toBe(CASE_ID);

    // Once spent, the day does not offer it again.
    recordStudyEvent(ctx.db, {
      eventType: "REVIEW_ANSWERED",
      patientInstanceId: todays.id,
      caseId: todays.caseId,
      conceptId: earlier.conceptId,
      correct: true,
      date: TODAY,
    });
    expect(hasReviewedOn(ctx.db, todays.id, TODAY)).toBe(true);
    expect(pickReviewQuestion(ctx.db, todays, TODAY)).toBeNull();
  });
});

describe("when the teaching appears", () => {
  it("is not read out at handoff, before any of the work", () => {
    const runner = readFileSync("src/app/handoff/HandoffRunner.tsx", "utf8");
    expect(runner).not.toContain("teachingPoint");
  });

  it("waits on the chart until the learner has worked a day", () => {
    const page = readFileSync("src/app/patients/[id]/page.tsx", "utf8");
    expect(page).toContain("template.teachingPoint && patient.roundsCompleted > 0");
  });
});

describe("the review of each option", () => {
  it("marks up the list the learner read, not a paragraph about it", () => {
    const prompt = getCasePrompts(ctx.db, CASE_ID, "ROUNDS")[0];
    if (!prompt) throw new Error("fixture: no rounds prompt");

    const options = promptChoices(prompt);
    const picked = options[1];
    if (!picked) throw new Error("fixture: too few options");

    const grade = gradePromptResponse(prompt, picked.key);
    expect(grade.choiceVerdicts).toHaveLength(options.length);
    expect(grade.choiceVerdicts.filter((v) => v.correct)).toHaveLength(1);
    expect(grade.choiceVerdicts.filter((v) => v.chosen).map((v) => v.key)).toEqual([picked.key]);
  });

  it("leaves the rationale blank for content written before the field existed", () => {
    const prompt = getCasePrompts(ctx.db, CASE_ID, "ROUNDS")[0];
    if (!prompt) throw new Error("fixture: no rounds prompt");
    // The demo library predates per-option rationale, so the app must still
    // read it — and fall back to the prompt's single paragraph.
    expect(gradePromptResponse(prompt, "a").choiceVerdicts.every((v) => v.why === "")).toBe(true);
  });

  it("carries a rationale through the pack schema when one is written", () => {
    const parsed = casePromptSchema.parse({
      stage: "ROUNDS",
      promptText: "Which antibiotic covers this organism?",
      responseType: "MULTIPLE_CHOICE",
      answerConfig: {
        kind: "MULTIPLE_CHOICE",
        choices: [
          { key: "a", text: "Ceftriaxone", why: "Standard non-ICU cover." },
          { key: "b", text: "Vancomycin" },
        ],
        correctKey: "a",
      },
    });
    const config = parsed.answerConfig;
    if (config.kind !== "MULTIPLE_CHOICE") throw new Error("wrong kind");
    expect(config.choices[0]?.why).toBe("Standard non-ICU cover.");
    expect(config.choices[1]?.why).toBe("");
  });
});
