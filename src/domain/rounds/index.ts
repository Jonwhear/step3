/**
 * The daily rounds encounter (spec V3 §10-16).
 *
 * Everything one patient needs for one hospital day is assembled here, so the
 * patient chart and the service-wide walker render the same encounter from the
 * same data rather than two screens that drift apart.
 *
 * Two ideas carry most of the weight:
 *
 *  - **A rounds task is something that actually exists.** A patient is only
 *    "rounds due" when there is real work on them today — an unanswered
 *    question, or a plan to write. A case that authors neither is reported as
 *    having no task rather than as perpetually overdue.
 *  - **Prior values are recorded, never derived.** Case content holds one value
 *    per vital and lab, so the trend disclosure shows what the learner was
 *    shown on earlier days, written at sign-off. Where there is no history
 *    there is no disclosure.
 */

import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import { caseHasRoundsTask, getCaseFindings, getCasePrompts, promptChoices } from "@/domain/cases";
import {
  buildChart,
  lastPlanSignedDate,
  planSnapshot,
  scorePlan,
  syncEmergedProblems,
  unansweredProblems,
  type ProblemView,
} from "@/domain/chart";
import { buildImagingViews, buildLabPanels, type ImagingResultView, type LabPanelView } from "@/domain/labs";
import {
  advancePatientAfterRounds,
  hasAnsweredPromptOn,
  hospitalDayOn,
  listPatientActions,
  listPromptResponses,
  recordStudyEvent,
} from "@/domain/patients";
import { nowIso, todayIso, toIsoDate, type IsoDate } from "@/lib/date";
import { seededShuffle } from "@/lib/seededRandom";
import { hasReviewedOn, pickReviewQuestion, type ReviewQuestion } from "@/domain/review";

/**
 * Where this patient stands today.
 *
 * `NO_TASK` is a real answer, not a failure: it keeps the app from telling the
 * learner that rounds are due on a patient it has nothing to ask them about.
 */
export type RoundsStatus = "DUE" | "COMPLETED_TODAY" | "NO_TASK";

export function roundsStatusFor(
  db: Db,
  patient: t.PatientInstanceRow,
  today: IsoDate = todayIso(),
): RoundsStatus {
  const onService = patient.state === "ON_SERVICE" || patient.state === "DISCHARGE_ELIGIBLE";
  if (!onService) return "NO_TASK";
  if (patient.lastRoundsDate === today) return "COMPLETED_TODAY";
  return caseHasRoundsTask(db, patient.caseId) ? "DUE" : "NO_TASK";
}

/**
 * What this patient still owes today.
 *
 * Two pieces: the rounds question, and a management answer for every problem on
 * the list. Whichever of them the case actually has must be done, and when the
 * last one is, the patient's day is over — there is no "I am finished" button,
 * because answering the last question already says it.
 */
export interface RoundWork {
  question: boolean;
  plan: boolean;
  /**
   * A quiet day's retrieval question. Only ever outstanding when the first two
   * are not: a patient with real decisions to make is not interrupted for a
   * flashcard.
   */
  review: boolean;
}

/**
 * The rounds question this patient owes today, and whether it is already done.
 *
 * One new question a day, and never the same one twice. The cursor this used
 * to walk wrapped when it ran out, so a patient who outlived their question
 * list was asked yesterday's question again — which teaches recall of the app,
 * not of medicine. A question already answered on any day is spent; when they
 * are all spent the patient has a quiet day, which is a real thing that
 * happens on a ward.
 *
 * The order is shuffled per patient, so two learners' patients on the same
 * case do not walk the same script.
 */
export function roundsPromptForDay(
  db: Db,
  patient: t.PatientInstanceRow,
  today: IsoDate = todayIso(),
): { prompt: t.CasePromptRow | null; answeredToday: boolean } {
  const prompts = getCasePrompts(db, patient.caseId, "ROUNDS");
  if (prompts.length === 0) return { prompt: null, answeredToday: false };

  const responses = listPromptResponses(db, patient.id).filter((r) => r.stage === "ROUNDS");

  // Today's question stays on screen once it is answered, so the explanation
  // the learner is reading is not swapped for tomorrow's question.
  // `created_at` is a UTC instant and `today` a local calendar day, so the
  // comparison converts rather than matching the stored string's prefix.
  const askedToday = responses.find((r) => toIsoDate(new Date(r.createdAt)) === today);
  if (askedToday) {
    const prompt = prompts.find((p) => p.id === askedToday.promptId);
    if (prompt) return { prompt, answeredToday: true };
  }

  const spent = new Set(responses.map((r) => r.promptId));
  const day = hospitalDayOn(patient, today);

  const shuffled = seededShuffle(prompts, `rounds|${patient.id}`);
  const remaining = shuffled
    .filter((p) => !spent.has(p.id))
    // `onDay` is the day a question becomes askable, not the only day it can
    // be asked — a learner who skips a day should not lose the question.
    .filter((p) => p.onDay === null || p.onDay <= day);

  // A question that unlocked on a later day is asked on the day it unlocks:
  // it was written for the state the patient is in now. Otherwise the day's
  // questions ramp, easiest first, with the shuffle breaking ties.
  const ordered = [...remaining].sort(
    (a, b) => (b.onDay ?? 0) - (a.onDay ?? 0) || (a.difficulty ?? 3) - (b.difficulty ?? 3),
  );
  return { prompt: ordered[0] ?? null, answeredToday: false };
}

export function outstandingWork(
  db: Db,
  patient: t.PatientInstanceRow,
  today: IsoDate = todayIso(),
): RoundWork {
  const { prompt, answeredToday } = roundsPromptForDay(db, patient, today);
  const question = prompt !== null && !answeredToday;
  // A problem on the list with no management chosen is a question the learner
  // has not answered yet. Once every problem has an answer there is nothing
  // left to write, so the day closes on the answers themselves rather than on
  // a separate signing gesture.
  const plan = unansweredProblems(db, patient.id, patient.caseId).length > 0;

  return {
    question,
    plan,
    review:
      !question &&
      !plan &&
      !hasReviewedOn(db, patient.id, today) &&
      pickReviewQuestion(db, patient, today) !== null,
  };
}

/**
 * Ends the patient's day once nothing is outstanding.
 *
 * Called after the two things that can finish it — submitting the answer and
 * signing the note — so the last of them closes the day, whichever it is. A
 * case with no note finishes on Submit; a case with one finishes on Sign.
 *
 * Idempotent for the day, so a double submit cannot spend two rounds of a case
 * that only has so many questions in it.
 */
/**
 * Writes the day's plan to the record.
 *
 * Signing used to be its own button; the plan is now committed one problem at a
 * time, so the record is written when the day closes. Later days overwrite
 * earlier ones in the course view, so this is a snapshot and not a diff.
 */
function recordPlanSnapshot(db: Db, patient: t.PatientInstanceRow, today: IsoDate): void {
  const chart = buildChart(db, patient.id, patient.caseId);
  if (!chart.some((problem) => problem.added)) return;

  const score = scorePlan(db, patient.id, patient.caseId);
  recordStudyEvent(db, {
    eventType: "PLAN_SIGNED",
    patientInstanceId: patient.id,
    caseId: patient.caseId,
    metadata: {
      score: score.score,
      maxScore: score.maxScore,
      requiredSelected: score.requiredSelected,
      requiredTotal: score.requiredTotal,
      harmfulCount: score.harmful.length,
      hospitalDay: hospitalDayOn(patient, today),
      problems: planSnapshot(chart),
    },
    date: today,
  });
}

export function completeRoundIfDone(
  db: Db,
  patient: t.PatientInstanceRow,
  template: t.CaseTemplateRow,
  today: IsoDate = todayIso(),
): boolean {
  if (patient.lastRoundsDate === today) return false;
  if (roundsStatusFor(db, patient, today) !== "DUE") return false;

  const work = outstandingWork(db, patient, today);
  if (work.question || work.plan || work.review) return false;

  // While `hospitalDayOn` still reports the day being closed, not the next one.
  recordObservations(db, patient, today);
  recordPlanSnapshot(db, patient, today);
  advancePatientAfterRounds(
    db,
    patient,
    getCasePrompts(db, patient.caseId, "ROUNDS").length,
    template.minimumRoundsBeforeDischarge,
    today,
  );
  recordStudyEvent(db, {
    eventType: "ROUND_COMPLETED",
    patientInstanceId: patient.id,
    caseId: patient.caseId,
    date: today,
  });
  return true;
}

/* ------------------------------ observations ------------------------------ */

export interface ObservationPoint {
  hospitalDay: number;
  value: string;
}

export type ObservationHistory = Map<string, ObservationPoint[]>;

export function observationKeyForVital(label: string): string {
  return `VITAL:${label}`;
}

export function observationKeyForLab(code: string): string {
  return `LAB:${code}`;
}

/** Every recorded value for this patient, oldest hospital day first. */
export function listObservationHistory(db: Db, patientId: string): ObservationHistory {
  const rows = db
    .select()
    .from(t.patientObservation)
    .where(eq(t.patientObservation.patientInstanceId, patientId))
    .orderBy(asc(t.patientObservation.hospitalDay))
    .all();

  const history: ObservationHistory = new Map();
  for (const row of rows) {
    const list = history.get(row.observationKey) ?? [];
    list.push({ hospitalDay: row.hospitalDay, value: row.value });
    history.set(row.observationKey, list);
  }
  return history;
}

/**
 * Writes today's vitals and labs against the current hospital day.
 *
 * Write-once per day by primary key: signing off twice records one day, and a
 * value the learner already saw is never rewritten after the fact.
 */
export function recordObservations(
  db: Db,
  patient: t.PatientInstanceRow,
  today: IsoDate = todayIso(),
): number {
  const day = hospitalDayOn(patient, today);
  const rows: {
    observationKey: string;
    label: string;
    value: string;
    units: string | null;
  }[] = [];

  for (const finding of getCaseFindings(db, patient.caseId, { onDay: day })) {
    if (finding.category !== "VITAL") continue;
    rows.push({
      observationKey: observationKeyForVital(finding.label),
      label: finding.label,
      value: finding.value,
      units: finding.units,
    });
  }

  const takenCodes = new Set(listPatientActions(db, patient.id).map((a) => a.actionCode));
  const unlocked = patient.entryMode === "HANDOFF" ? null : takenCodes;
  for (const panel of buildLabPanels(db, patient.caseId, {
    takenActionCodes: unlocked,
    onDay: day,
  })) {
    for (const result of panel.results) {
      rows.push({
        observationKey: observationKeyForLab(result.code),
        label: result.displayName,
        value: result.value,
        units: result.units || null,
      });
    }
  }

  let written = 0;
  for (const row of rows) {
    const result = db
      .insert(t.patientObservation)
      .values({
        patientInstanceId: patient.id,
        observationKey: row.observationKey,
        label: row.label,
        value: row.value,
        units: row.units,
        hospitalDay: day,
        recordedAt: nowIso(),
      })
      .onConflictDoNothing()
      .run();
    written += result.changes;
  }
  return written;
}

/**
 * The prior values worth offering behind a disclosure.
 *
 * Only days *before* the one on screen count, and only when they say something
 * the current value does not — a column of identical numbers is not a trend,
 * and opening a control to find one wastes the learner's attention.
 */
export function priorValuesFor(
  history: ObservationHistory,
  key: string,
  currentValue: string,
  currentDay: number,
): ObservationPoint[] {
  const points = (history.get(key) ?? []).filter((p) => p.hospitalDay < currentDay);
  if (points.length === 0) return [];
  const values = new Set([...points.map((p) => p.value), currentValue]);
  return values.size > 1 ? points : [];
}

/* ------------------------------ the encounter ----------------------------- */

export interface EncounterVital {
  label: string;
  value: string;
  observationKey: string;
  prior: ObservationPoint[];
}

export interface EncounterLabResult {
  id: string;
  displayName: string;
  value: string;
  units: string;
  flagLabel: string;
  flag: string;
  referenceRange: string;
  observationKey: string;
  prior: ObservationPoint[];
}

export interface EncounterLabPanel {
  category: string;
  label: string;
  abnormalCount: number;
  results: EncounterLabResult[];
}

export interface EncounterFinding {
  category: string;
  label: string;
  value: string;
  /** An image of the finding itself — an ECG strip, a photograph. */
  imageAssetPath: string | null;
}

export interface PriorAnswer {
  id: string;
  promptText: string;
  stage: string;
  correct: boolean;
  date: string;
}

export interface RoundsEncounterData {
  patientId: string;
  patientName: string;
  roomNumber: string;
  diagnosis: string | null;
  hospitalDay: number;
  status: RoundsStatus;
  roundsCompleted: number;
  minimumRounds: number;
  dischargeEligible: boolean;
  /** Today's question, or null when the case authors none. */
  prompt: {
    id: string;
    promptText: string;
    responseType: string;
    choices: { key: string; text: string }[];
    allowsFreeText: boolean;
  } | null;
  answeredToday: boolean;
  vitals: EncounterVital[];
  labPanels: EncounterLabPanel[];
  imaging: ImagingResultView[];
  findings: EncounterFinding[];
  problems: ProblemView[];
  planSignedOn: string | null;
  /** True when the note for today has already been signed. */
  noteSignedToday: boolean;
  /** Problems that joined the list on the day being worked. */
  newProblemIds: string[];
  priorAnswers: PriorAnswer[];
  /**
   * A quiet day's retrieval question, drawn from a concept that is due and an
   * earlier patient the learner has worked. Null when the day has real work,
   * or when nothing is due yet.
   */
  review: {
    promptId: string;
    conceptName: string;
    fromCaseTitle: string;
    prompt: {
      id: string;
      promptText: string;
      responseType: string;
      choices: { key: string; text: string }[];
      allowsFreeText: boolean;
    };
  } | null;
  /** Nothing is owed today beyond acknowledging it. */
  quiet: boolean;
}

/**
 * Assembles one patient's encounter. Read-only: nothing here records that the
 * learner looked, so opening a chart can never change what is owed.
 */
export function buildRoundsEncounter(
  db: Db,
  patient: t.PatientInstanceRow,
  template: t.CaseTemplateRow,
  options: { today?: IsoDate; planSignedOn?: string | null } = {},
): RoundsEncounterData {
  const today = options.today ?? todayIso();
  const day = hospitalDayOn(patient, today);

  // A problem that arises during the admission is put on the list with its
  // diagnosis already written; choosing its management is the learner's work.
  syncEmergedProblems(db, patient.id, patient.caseId, day);

  const history = listObservationHistory(db, patient.id);

  const { prompt, answeredToday } = roundsPromptForDay(db, patient, today);
  const question = prompt !== null && !answeredToday;

  const takenCodes = new Set(listPatientActions(db, patient.id).map((a) => a.actionCode));
  const unlocked = patient.entryMode === "HANDOFF" ? null : takenCodes;

  const allFindings = getCaseFindings(db, patient.caseId, { onDay: day });
  const vitals: EncounterVital[] = allFindings
    .filter((f) => f.category === "VITAL")
    .map((finding) => {
      const value = finding.units ? `${finding.value} ${finding.units}` : finding.value;
      const key = observationKeyForVital(finding.label);
      return {
        label: finding.label,
        value,
        observationKey: key,
        prior: priorValuesFor(history, key, finding.value, day),
      };
    });

  const labPanels: EncounterLabPanel[] = buildLabPanels(db, patient.caseId, {
    onDay: day,
    takenActionCodes: unlocked,
    patientSex: (template.patientSex as "M" | "F" | null) ?? null,
  }).map((panel: LabPanelView) => ({
    category: panel.category,
    label: panel.label,
    abnormalCount: panel.abnormalCount,
    results: panel.results.map((result) => {
      const key = observationKeyForLab(result.code);
      return {
        id: result.id,
        displayName: result.displayName,
        value: result.value,
        units: result.units,
        flag: result.flag,
        flagLabel: result.flagLabel,
        referenceRange: result.referenceRange,
        observationKey: key,
        prior: priorValuesFor(history, key, result.value, day),
      };
    }),
  }));

  const revealed = new Set(
    db
      .select({ findingId: t.patientRevealedFinding.findingId })
      .from(t.patientRevealedFinding)
      .where(eq(t.patientRevealedFinding.patientInstanceId, patient.id))
      .all()
      .map((r) => r.findingId),
  );

  const findings: EncounterFinding[] = allFindings
    .filter((f) => f.category !== "VITAL")
    .filter((f) => f.initiallyVisible || revealed.has(f.id) || patient.entryMode === "HANDOFF")
    .map((f) => ({
      category: f.category,
      label: f.label,
      value: f.units ? `${f.value} ${f.units}` : f.value,
      imageAssetPath: f.imageAssetPath,
    }));

  const promptsById = new Map(
    (["ROUNDS", "DISCHARGE", "ADMISSION", "HANDOFF"] as const)
      .flatMap((stage) => getCasePrompts(db, patient.caseId, stage))
      .map((p) => [p.id, p]),
  );

  const problems = buildChart(db, patient.id, patient.caseId);
  const signedOn = options.planSignedOn ?? lastPlanSignedDate(db, patient.id);

  // A day with no question left and every problem answered is a quiet day.
  // It still counts: the learner either agrees nothing changes, or spends the
  // minute on something the spacing schedule says is due.
  const quiet =
    !question &&
    unansweredProblems(db, patient.id, patient.caseId).length === 0 &&
    roundsStatusFor(db, patient, today) === "DUE";
  const review: ReviewQuestion | null =
    quiet && !hasReviewedOn(db, patient.id, today) ? pickReviewQuestion(db, patient, today) : null;

  const priorAnswers: PriorAnswer[] = listPromptResponses(db, patient.id).map((response) => ({
    id: response.id,
    promptText: promptsById.get(response.promptId)?.promptText ?? "Question",
    stage: response.stage,
    correct: response.correct,
    date: response.createdAt.slice(0, 10),
  }));

  return {
    patientId: patient.id,
    patientName: patient.patientName,
    roomNumber: patient.roomNumber,
    diagnosis: patient.state === "PENDING_ADMISSION" ? null : template.primaryDiagnosis,
    hospitalDay: day,
    status: roundsStatusFor(db, patient, today),
    roundsCompleted: patient.roundsCompleted,
    minimumRounds: template.minimumRoundsBeforeDischarge,
    dischargeEligible: patient.state === "DISCHARGE_ELIGIBLE",
    prompt: prompt
      ? {
          id: prompt.id,
          promptText: prompt.promptText,
          responseType: prompt.responseType,
          choices: promptChoices(prompt, patient.id),
          allowsFreeText: prompt.responseType === "SHORT_TEXT",
        }
      : null,
    answeredToday,
    vitals,
    labPanels,
    imaging: buildImagingViews(db, patient.caseId, unlocked, { onDay: day }),
    findings,
    problems,
    planSignedOn: signedOn,
    noteSignedToday: signedOn === today,
    newProblemIds: problems
      .filter((problem) => problem.added && problem.addedOnDay === day)
      .map((problem) => problem.id),
    priorAnswers,
    review: review
      ? {
          promptId: review.prompt.id,
          conceptName: review.conceptName,
          fromCaseTitle: review.fromCaseTitle,
          prompt: {
            id: review.prompt.id,
            promptText: review.prompt.promptText,
            responseType: review.prompt.responseType,
            choices: promptChoices(review.prompt, patient.id),
            allowsFreeText: review.prompt.responseType === "SHORT_TEXT",
          },
        }
      : null,
    quiet,
  };
}
