/**
 * Assessment & Plan (spec §20-21).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addProblem,
  buildChart,
  listCaseProblems,
  removeProblem,
  renderPlanAsNote,
  scorePlan,
  scoreProblem,
  setProblemSelections,
  togglePlanSelection,
  unansweredProblems,
} from "@/domain/chart";
import { createPatientInstance } from "@/domain/patients";
import { closeTestDb, createTestDb, seedProfile, type TestContext } from "./helpers";

const CASE_ID = "case:DEMO-ENDO-001";
const TODAY = "2026-05-01";

let ctx: TestContext;
let patientId: string;

beforeEach(() => {
  ctx = createTestDb();
  seedProfile(ctx, { studyStartDate: TODAY });
  patientId = createPatientInstance(ctx.db, {
    caseId: CASE_ID,
    patientName: "Test Patient",
    roomNumber: "401",
    entryMode: "HANDOFF",
    assignedDate: TODAY,
  });
});

afterEach(() => closeTestDb(ctx));

describe("assessment and plan", () => {
  it("offers the case's problem list, none added yet", () => {
    const chart = buildChart(ctx.db, patientId, CASE_ID);

    expect(chart.length).toBeGreaterThan(0);
    expect(chart.every((p) => !p.added)).toBe(true);
    expect(chart.some((p) => p.isPrimary)).toBe(true);
    expect(chart.every((p) => p.options.length >= 2)).toBe(true);
  });

  it("adds and removes problems", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");

    addProblem(ctx.db, patientId, problem.id);
    expect(buildChart(ctx.db, patientId, CASE_ID)[0]?.added).toBe(true);

    removeProblem(ctx.db, patientId, problem.id);
    expect(buildChart(ctx.db, patientId, CASE_ID)[0]?.added).toBe(false);
  });

  it("toggles a plan selection on and off", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    const option = buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0];
    if (!option) throw new Error("no option");

    expect(togglePlanSelection(ctx.db, patientId, problem.id, option.id)).toBe(true);
    expect(buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0]?.selected).toBe(true);

    expect(togglePlanSelection(ctx.db, patientId, problem.id, option.id)).toBe(false);
    expect(buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0]?.selected).toBe(false);
  });

  it("discards selections when its problem is removed", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    const option = buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0];
    if (!option) throw new Error("no option");
    togglePlanSelection(ctx.db, patientId, problem.id, option.id);

    removeProblem(ctx.db, patientId, problem.id);
    addProblem(ctx.db, patientId, problem.id);

    // Re-adding the problem must not silently restore an old plan.
    expect(buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0]?.selected).toBe(false);
  });

  it("scores required items and flags missed ones", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    const chart = buildChart(ctx.db, patientId, CASE_ID);
    const required = chart[0]?.options.filter((o) => o.classification === "REQUIRED") ?? [];
    expect(required.length).toBeGreaterThan(0);

    const first = required[0];
    if (!first) throw new Error("no required option");
    togglePlanSelection(ctx.db, patientId, problem.id, first.id);

    const score = scorePlan(ctx.db, patientId, CASE_ID);
    expect(score.requiredSelected).toBe(1);
    expect(score.score).toBeGreaterThan(0);
    expect(score.missedRequired.length).toBe(required.length - 1);
  });

  it("penalises a contraindicated selection", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    const contraindicated = buildChart(ctx.db, patientId, CASE_ID)[0]?.options.find(
      (o) => o.classification === "CONTRAINDICATED",
    );
    if (!contraindicated) throw new Error("no contraindicated option");

    togglePlanSelection(ctx.db, patientId, problem.id, contraindicated.id);
    const score = scorePlan(ctx.db, patientId, CASE_ID);

    expect(score.score).toBeLessThan(0);
    expect(score.harmful.length).toBe(1);
  });

  it("reports expected problems that were never added", () => {
    const score = scorePlan(ctx.db, patientId, CASE_ID);
    expect(score.missedProblems.length).toBeGreaterThan(0);
    // Nothing added means nothing scored, but also nothing penalised.
    expect(score.selectedCount).toBe(0);
  });

  it("grades one problem on its own, not the whole plan", () => {
    const [first, second] = listCaseProblems(ctx.db, CASE_ID);
    if (!first || !second) throw new Error("fixture: need two problems");
    addProblem(ctx.db, patientId, first.id);
    addProblem(ctx.db, patientId, second.id);

    const options = buildChart(ctx.db, patientId, CASE_ID).find((p) => p.id === first.id)?.options;
    const required = options?.filter((o) => o.classification === "REQUIRED") ?? [];
    const firstRequired = required[0];
    if (!firstRequired) throw new Error("fixture: no required option");

    setProblemSelections(ctx.db, patientId, first.id, [firstRequired.id]);

    const verdict = scoreProblem(ctx.db, patientId, CASE_ID, first.id);
    expect(verdict?.answered).toBe(true);
    expect(verdict?.requiredChosen).toBe(1);
    expect(verdict?.requiredTotal).toBe(required.length);
    // The other problem's misses are its own business.
    expect(verdict?.missedRequired.every((l) => l.problemLabel === first.label)).toBe(true);

    const untouched = scoreProblem(ctx.db, patientId, CASE_ID, second.id);
    expect(untouched?.answered).toBe(false);
  });

  it("replaces a problem's selections wholesale on each commit", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);
    const options = buildChart(ctx.db, patientId, CASE_ID)[0]?.options ?? [];
    const [a, b] = options;
    if (!a || !b) throw new Error("fixture: need two options");

    setProblemSelections(ctx.db, patientId, problem.id, [a.id, b.id]);
    expect(scoreProblem(ctx.db, patientId, CASE_ID, problem.id)?.chosen.length).toBe(2);

    // Amending drops what was deselected rather than adding to it.
    setProblemSelections(ctx.db, patientId, problem.id, [b.id]);
    const after = scoreProblem(ctx.db, patientId, CASE_ID, problem.id);
    expect(after?.chosen.map((l) => l.optionLabel)).toEqual([b.label]);
  });

  it("counts a problem as answered once anything is chosen", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    // A plan saved before per-problem grading existed reads correctly: there
    // is no separate marker to keep in step, only the selections themselves.
    expect(unansweredProblems(ctx.db, patientId, CASE_ID).map((p) => p.id)).toContain(problem.id);

    const option = buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0];
    if (!option) throw new Error("no option");
    togglePlanSelection(ctx.db, patientId, problem.id, option.id);

    expect(unansweredProblems(ctx.db, patientId, CASE_ID).map((p) => p.id)).not.toContain(
      problem.id,
    );
  });

  it("renders the plan as a note", () => {
    const problem = listCaseProblems(ctx.db, CASE_ID)[0];
    if (!problem) throw new Error("no problem");
    addProblem(ctx.db, patientId, problem.id);

    const option = buildChart(ctx.db, patientId, CASE_ID)[0]?.options[0];
    if (!option) throw new Error("no option");
    togglePlanSelection(ctx.db, patientId, problem.id, option.id);

    const note = renderPlanAsNote(buildChart(ctx.db, patientId, CASE_ID));
    expect(note).toContain(`# ${problem.label}`);
    expect(note).toContain(`- ${option.label}`);
  });

  it("omits problems that were never added from the note", () => {
    const note = renderPlanAsNote(buildChart(ctx.db, patientId, CASE_ID));
    expect(note).toBe("");
  });
});
