/**
 * Assessment & Plan (spec §20-23).
 *
 * The learner builds a note by selecting from case-authored options rather than
 * typing prose. That is a deliberate constraint: it keeps the app free of
 * free-text clinical interpretation, keeps scoring deterministic, and still
 * exercises the real decision — which problems exist and what belongs under
 * each one.
 *
 * Nothing here is graded until the learner signs the note, so a half-built plan
 * carries no penalty.
 */

import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import { CLASSIFICATION_SCORE, type Classification } from "@/domain/constants";
import { nowIso, type IsoDate } from "@/lib/date";

export interface PlanOptionView {
  id: string;
  label: string;
  classification: Classification;
  actionCode: string | null;
  feedbackText: string;
  selected: boolean;
}

export interface ProblemView {
  id: string;
  label: string;
  assessmentText: string;
  isPrimary: boolean;
  isExpected: boolean;
  /** True while it is on this patient's active problem list. */
  added: boolean;
  /** The hospital day it joined the list, or null if it never has. */
  addedOnDay: number | null;
  /** The hospital day it was resolved on, or null while it is active. */
  resolvedOnDay: number | null;
  options: PlanOptionView[];
}

export function listCaseProblems(db: Db, caseId: string): t.CaseProblemRow[] {
  return db
    .select()
    .from(t.caseProblem)
    .where(eq(t.caseProblem.caseId, caseId))
    .orderBy(asc(t.caseProblem.displayOrder))
    .all();
}

export function listProblemOptions(db: Db, problemId: string): t.CaseProblemOptionRow[] {
  return db
    .select()
    .from(t.caseProblemOption)
    .where(eq(t.caseProblemOption.problemId, problemId))
    .orderBy(asc(t.caseProblemOption.displayOrder))
    .all();
}

export function listPatientProblems(db: Db, patientId: string): t.PatientProblemRow[] {
  return db
    .select()
    .from(t.patientProblem)
    .where(eq(t.patientProblem.patientInstanceId, patientId))
    .all();
}

/** Problems currently on the list. A resolved problem is not one of them. */
export function listAddedProblemIds(db: Db, patientId: string): Set<string> {
  return new Set(
    listPatientProblems(db, patientId)
      .filter((row) => row.resolvedOnDay === null)
      .map((r) => r.problemId),
  );
}

/**
 * When each of a case's expected problems joins the problem list.
 *
 * The admitting problem is there from day one; the rest of the expected list
 * arrives a day at a time, in the order the case authored. That is a pacing
 * rule, not a clinical claim — every problem, its assessment and its plan
 * options are authored content, and this only decides which day they surface
 * so that a new diagnosis can appear mid-admission with its management still
 * to be chosen.
 *
 * Cases that want explicit control over the day are the natural next step; this
 * is the schedule used until one says otherwise.
 */
export function emergenceSchedule(
  problems: readonly t.CaseProblemRow[],
): Map<string, number> {
  const expected = problems.filter((p) => p.isExpected);
  const primaries = expected.filter((p) => p.isPrimary);
  const rest = expected.filter((p) => !p.isPrimary);

  // A case with no problem flagged primary admits on its first expected one.
  const onAdmission = primaries.length > 0 ? primaries : rest.slice(0, 1);
  const later = primaries.length > 0 ? rest : rest.slice(1);

  const schedule = new Map<string, number>();
  for (const problem of onAdmission) schedule.set(problem.id, 1);
  later.forEach((problem, index) => schedule.set(problem.id, index + 2));
  return schedule;
}

/**
 * Puts every problem that has emerged by `hospitalDay` on the patient's list.
 *
 * The diagnosis is given; the management is not. That is the point — the
 * learner's work on a new problem is choosing what to do about it, which is
 * the part worth practising.
 *
 * Idempotent, and it never revives a problem: a row exists for anything that
 * has ever been on the list, resolved or not, so nothing is added twice.
 */
export function syncEmergedProblems(
  db: Db,
  patientId: string,
  caseId: string,
  hospitalDay: number,
): string[] {
  const problems = listCaseProblems(db, caseId);
  const schedule = emergenceSchedule(problems);
  const known = new Set(listPatientProblems(db, patientId).map((r) => r.problemId));

  const added: string[] = [];
  for (const problem of problems) {
    const day = schedule.get(problem.id);
    if (day === undefined || day > hospitalDay || known.has(problem.id)) continue;
    db.insert(t.patientProblem)
      .values({
        patientInstanceId: patientId,
        problemId: problem.id,
        addedAt: nowIso(),
        addedOnDay: day,
      })
      .onConflictDoNothing()
      .run();
    added.push(problem.id);
  }
  return added;
}

/** Takes a problem off the active list, keeping it in the hospital course. */
export function resolveProblem(
  db: Db,
  patientId: string,
  problemId: string,
  hospitalDay: number,
): void {
  db.update(t.patientProblem)
    .set({ resolvedOnDay: hospitalDay })
    .where(
      and(
        eq(t.patientProblem.patientInstanceId, patientId),
        eq(t.patientProblem.problemId, problemId),
      ),
    )
    .run();
}

export function listSelectedOptionIds(db: Db, patientId: string): Set<string> {
  return new Set(
    db
      .select({ optionId: t.patientPlanSelection.optionId })
      .from(t.patientPlanSelection)
      .where(eq(t.patientPlanSelection.patientInstanceId, patientId))
      .all()
      .map((r) => r.optionId),
  );
}

/** The whole A&P for one patient, with the learner's current selections. */
export function buildChart(db: Db, patientId: string, caseId: string): ProblemView[] {
  const added = listAddedProblemIds(db, patientId);
  const selected = listSelectedOptionIds(db, patientId);
  const rows = new Map(listPatientProblems(db, patientId).map((r) => [r.problemId, r]));

  return listCaseProblems(db, caseId).map((problem) => ({
    id: problem.id,
    label: problem.label,
    assessmentText: problem.assessmentText,
    isPrimary: problem.isPrimary,
    isExpected: problem.isExpected,
    added: added.has(problem.id),
    addedOnDay: rows.get(problem.id)?.addedOnDay ?? null,
    resolvedOnDay: rows.get(problem.id)?.resolvedOnDay ?? null,
    options: listProblemOptions(db, problem.id).map((option) => ({
      id: option.id,
      label: option.label,
      classification: option.classification as Classification,
      actionCode: option.actionCode,
      feedbackText: option.feedbackText,
      selected: selected.has(option.id),
    })),
  }));
}

/**
 * The day this patient's plan was last signed, or null if it never has been.
 *
 * Read from the study-event log rather than a column on the patient: signing is
 * already recorded there, and a derived answer cannot drift from the audit
 * trail the way a duplicated flag would.
 *
 * Rounds uses this to decide whether the learner *has* to write a note. A plan
 * already on file is carried forward silently; only a patient with no plan at
 * all is asked for one, so charting stays a response to a decision rather than
 * a daily toll.
 */
export function lastPlanSignedDate(db: Db, patientId: string): IsoDate | null {
  const row = db
    .select({ eventDate: t.studyEvent.eventDate })
    .from(t.studyEvent)
    .where(
      and(
        eq(t.studyEvent.patientInstanceId, patientId),
        eq(t.studyEvent.eventType, "PLAN_SIGNED"),
      ),
    )
    .orderBy(desc(t.studyEvent.eventDate))
    .limit(1)
    .get();
  return row?.eventDate ?? null;
}

/* ----------------------------- hospital course ---------------------------- */

/** One problem as it stands in the chart record, with its finalised plan. */
export interface CourseProblem {
  problemId: string;
  label: string;
  assessmentText: string;
  isPrimary: boolean;
  /** Plan items as they were when the plan was last finalised. */
  planItems: string[];
  /** The hospital day that plan was finalised on, when it is known. */
  hospitalDay: number | null;
  signedOn: IsoDate | null;
}

export interface HospitalCourse {
  active: CourseProblem[];
  /** Problems that were once on the list and have since been taken off it. */
  resolved: CourseProblem[];
}

/** The shape stored in a PLAN_SIGNED event's metadata. */
interface PlanSnapshot {
  hospitalDay?: number;
  problems?: { problemId: string; label: string; items: string[] }[];
}

/**
 * Builds the snapshot recorded when a plan is finalised.
 *
 * The chart record has to survive the learner later changing their mind, so it
 * is written out at signing rather than recomputed from today's selections.
 */
export function planSnapshot(
  chart: readonly ProblemView[],
): { problemId: string; label: string; items: string[] }[] {
  return chart
    .filter((problem) => problem.added)
    .map((problem) => ({
      problemId: problem.id,
      label: problem.label,
      items: problem.options.filter((o) => o.selected).map((o) => o.label),
    }));
}

function readSnapshot(row: t.StudyEventRow): PlanSnapshot | null {
  try {
    const parsed: unknown = JSON.parse(row.metadataJson);
    if (typeof parsed !== "object" || parsed === null) return null;
    const snapshot = parsed as PlanSnapshot;
    return Array.isArray(snapshot.problems) ? snapshot : null;
  } catch {
    return null;
  }
}

/**
 * The hospital course: every problem this patient has carried, each with the
 * plan as it was last finalised.
 *
 * Everything here is read back from what the learner actually signed. Nothing
 * is generated, inferred, or filled in — a problem with no finalised plan
 * simply shows no plan.
 *
 * A resolved problem keeps its last plan and moves to the resolved list rather
 * than vanishing: it was real, and the course is the record of the admission.
 */
export function buildHospitalCourse(
  db: Db,
  patientId: string,
  caseId: string,
): HospitalCourse {
  const problems = new Map(listCaseProblems(db, caseId).map((p) => [p.id, p]));
  const rows = new Map(listPatientProblems(db, patientId).map((r) => [r.problemId, r]));
  const added = listAddedProblemIds(db, patientId);

  const signings = db
    .select()
    .from(t.studyEvent)
    .where(
      and(
        eq(t.studyEvent.patientInstanceId, patientId),
        eq(t.studyEvent.eventType, "PLAN_SIGNED"),
      ),
    )
    .orderBy(asc(t.studyEvent.createdAt))
    .all();

  // Later signings overwrite earlier ones: the chart shows the plan in force.
  const finalised = new Map<string, CourseProblem>();
  for (const event of signings) {
    const snapshot = readSnapshot(event);
    if (!snapshot?.problems) continue;
    for (const entry of snapshot.problems) {
      const problem = problems.get(entry.problemId);
      finalised.set(entry.problemId, {
        problemId: entry.problemId,
        label: problem?.label ?? entry.label,
        assessmentText: problem?.assessmentText ?? "",
        isPrimary: problem?.isPrimary ?? false,
        planItems: entry.items,
        hospitalDay: snapshot.hospitalDay ?? null,
        signedOn: event.eventDate,
      });
    }
  }

  const active: CourseProblem[] = [];
  for (const problem of listCaseProblems(db, caseId)) {
    if (!added.has(problem.id)) continue;
    active.push(
      finalised.get(problem.id) ?? {
        problemId: problem.id,
        label: problem.label,
        assessmentText: problem.assessmentText,
        isPrimary: problem.isPrimary,
        planItems: [],
        hospitalDay: null,
        signedOn: null,
      },
    );
  }

  // Anything the learner has resolved, whether or not a plan was ever signed
  // for it, so the course does not quietly lose a problem that existed.
  const resolved: CourseProblem[] = [];
  for (const row of rows.values()) {
    if (row.resolvedOnDay === null) continue;
    const problem = problems.get(row.problemId);
    resolved.push(
      finalised.get(row.problemId) ?? {
        problemId: row.problemId,
        label: problem?.label ?? row.problemId,
        assessmentText: problem?.assessmentText ?? "",
        isPrimary: problem?.isPrimary ?? false,
        planItems: [],
        hospitalDay: row.addedOnDay,
        signedOn: null,
      },
    );
  }

  return { active, resolved };
}

export function addProblem(db: Db, patientId: string, problemId: string): void {
  db.insert(t.patientProblem)
    .values({ patientInstanceId: patientId, problemId, addedAt: nowIso() })
    .onConflictDoNothing()
    .run();
}

export function removeProblem(db: Db, patientId: string, problemId: string): void {
  db.transaction((tx) => {
    tx.delete(t.patientProblem)
      .where(
        and(
          eq(t.patientProblem.patientInstanceId, patientId),
          eq(t.patientProblem.problemId, problemId),
        ),
      )
      .run();
    // Selections under a removed problem would otherwise keep scoring.
    tx.delete(t.patientPlanSelection)
      .where(
        and(
          eq(t.patientPlanSelection.patientInstanceId, patientId),
          eq(t.patientPlanSelection.problemId, problemId),
        ),
      )
      .run();
  });
}

export function togglePlanSelection(
  db: Db,
  patientId: string,
  problemId: string,
  optionId: string,
): boolean {
  const existing = db
    .select()
    .from(t.patientPlanSelection)
    .where(
      and(
        eq(t.patientPlanSelection.patientInstanceId, patientId),
        eq(t.patientPlanSelection.optionId, optionId),
      ),
    )
    .get();

  if (existing) {
    db.delete(t.patientPlanSelection)
      .where(
        and(
          eq(t.patientPlanSelection.patientInstanceId, patientId),
          eq(t.patientPlanSelection.optionId, optionId),
        ),
      )
      .run();
    return false;
  }

  db.insert(t.patientPlanSelection)
    .values({
      patientInstanceId: patientId,
      optionId,
      problemId,
      createdAt: nowIso(),
    })
    .run();
  return true;
}

/* --------------------------------- scoring -------------------------------- */

export interface PlanScoreLine {
  problemLabel: string;
  optionLabel: string;
  classification: Classification;
  feedbackText: string;
  /** True when the option was expected but the learner did not select it. */
  missed: boolean;
}

export interface PlanScore {
  score: number;
  maxScore: number;
  selectedCount: number;
  requiredSelected: number;
  requiredTotal: number;
  missedRequired: PlanScoreLine[];
  harmful: PlanScoreLine[];
  strong: PlanScoreLine[];
  /** Expected problems the learner never added to the list. */
  missedProblems: string[];
}

/**
 * Scores the signed plan with the same classification weights the admission
 * workup uses, so a REQUIRED order is worth the same wherever it is placed.
 */
export function scorePlan(db: Db, patientId: string, caseId: string): PlanScore {
  const chart = buildChart(db, patientId, caseId);

  const result: PlanScore = {
    score: 0,
    maxScore: 0,
    selectedCount: 0,
    requiredSelected: 0,
    requiredTotal: 0,
    missedRequired: [],
    harmful: [],
    strong: [],
    missedProblems: [],
  };

  for (const problem of chart) {
    if (problem.isExpected && !problem.added) {
      result.missedProblems.push(problem.label);
    }

    for (const option of problem.options) {
      const weight = CLASSIFICATION_SCORE[option.classification] ?? 0;
      if (option.classification === "REQUIRED") {
        result.requiredTotal += 1;
        result.maxScore += weight;
      }

      if (!option.selected) {
        if (option.classification === "REQUIRED" && problem.added) {
          result.missedRequired.push({
            problemLabel: problem.label,
            optionLabel: option.label,
            classification: option.classification,
            feedbackText: option.feedbackText,
            missed: true,
          });
        }
        continue;
      }

      result.selectedCount += 1;
      result.score += weight;
      if (option.classification === "REQUIRED") result.requiredSelected += 1;

      const line: PlanScoreLine = {
        problemLabel: problem.label,
        optionLabel: option.label,
        classification: option.classification,
        feedbackText: option.feedbackText,
        missed: false,
      };
      if (option.classification === "CONTRAINDICATED" || option.classification === "UNNECESSARY") {
        result.harmful.push(line);
      } else if (option.classification === "REQUIRED") {
        result.strong.push(line);
      }
    }
  }

  return result;
}

/* ------------------------- one problem at a time -------------------------- */

export interface ProblemVerdict {
  problemId: string;
  label: string;
  /** True once the learner has committed an answer to this problem. */
  answered: boolean;
  requiredTotal: number;
  requiredChosen: number;
  chosen: PlanScoreLine[];
  missedRequired: PlanScoreLine[];
  harmful: PlanScoreLine[];
}

/**
 * Scores a single problem's management.
 *
 * The note used to be graded in one lump when it was signed, which meant the
 * learner found out about four problems at once and after the thinking was
 * over. A problem is a question; a question deserves its answer immediately.
 *
 * "Answered" is simply having chosen something. There is no separate marker
 * to keep in step, and a plan saved before this existed reads correctly.
 */
export function scoreProblem(
  db: Db,
  patientId: string,
  caseId: string,
  problemId: string,
): ProblemVerdict | null {
  const problem = buildChart(db, patientId, caseId).find((p) => p.id === problemId);
  if (!problem) return null;

  const verdict: ProblemVerdict = {
    problemId,
    label: problem.label,
    answered: problem.options.some((o) => o.selected),
    requiredTotal: 0,
    requiredChosen: 0,
    chosen: [],
    missedRequired: [],
    harmful: [],
  };

  for (const option of problem.options) {
    const line: PlanScoreLine = {
      problemLabel: problem.label,
      optionLabel: option.label,
      classification: option.classification,
      feedbackText: option.feedbackText,
      missed: false,
    };

    if (option.classification === "REQUIRED") {
      verdict.requiredTotal += 1;
      if (option.selected) verdict.requiredChosen += 1;
      else verdict.missedRequired.push({ ...line, missed: true });
    }

    if (!option.selected) continue;
    verdict.chosen.push(line);
    if (option.classification === "CONTRAINDICATED" || option.classification === "UNNECESSARY") {
      verdict.harmful.push(line);
    }
  }

  return verdict;
}

/** Replaces this problem's selections wholesale. One answer, one commit. */
export function setProblemSelections(
  db: Db,
  patientId: string,
  problemId: string,
  optionIds: readonly string[],
): void {
  db.transaction((tx) => {
    tx.delete(t.patientPlanSelection)
      .where(
        and(
          eq(t.patientPlanSelection.patientInstanceId, patientId),
          eq(t.patientPlanSelection.problemId, problemId),
        ),
      )
      .run();
    for (const optionId of optionIds) {
      tx.insert(t.patientPlanSelection)
        .values({ patientInstanceId: patientId, optionId, problemId, createdAt: nowIso() })
        .onConflictDoNothing()
        .run();
    }
  });
}

/** Problems still owed an answer today. The day's queue, after the question. */
export function unansweredProblems(
  db: Db,
  patientId: string,
  caseId: string,
): ProblemView[] {
  return buildChart(db, patientId, caseId).filter(
    (problem) => problem.added && !problem.options.some((o) => o.selected),
  );
}

/** Renders the current plan as note-like text (spec §20). */
export function renderPlanAsNote(chart: ProblemView[]): string {
  const lines: string[] = [];
  for (const problem of chart) {
    if (!problem.added) continue;
    lines.push(`# ${problem.label}`);
    if (problem.assessmentText) lines.push(problem.assessmentText);
    for (const option of problem.options) {
      if (option.selected) lines.push(`- ${option.label}`);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}
