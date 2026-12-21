"use server";

/**
 * Server actions.
 *
 * Every mutation the UI performs goes through here, so scoring, mastery
 * updates and audit events all happen in one place on the server. Nothing is
 * graded on the client.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { deleteDemoContent, resetDemoContent, seedDemoContent } from "@/db/seed";
import { listActions, matchTranscriptToActions } from "@/domain/actions";
import { admitFromEd } from "@/domain/admissions";
import {
  getCaseActionRules,
  getCaseById,
  getCaseConceptIds,
  getCaseFindings,
  getCasePrompts,
  gradePromptResponse,
  resolveAction,
  type ChoiceVerdict,
} from "@/domain/cases";
import {
  addProblem,
  resolveProblem,
  scoreProblem,
  setProblemSelections,
  type PlanScoreLine,
} from "@/domain/chart";
import { describeEvidence } from "@/domain/content/provenance";
import { completeRoundIfDone } from "@/domain/rounds";
import { hasReviewedOn, pickReviewQuestion } from "@/domain/review";
import { completeLecture, getLectureConceptIds, startLecture } from "@/domain/lectures";
import { introduceConcepts, updateConceptMastery } from "@/domain/mastery";
import {
  acceptHandoffPatient,
  advancePatientAfterRounds,
  hasAnsweredPromptOn,
  hospitalDayOn,
  completeAdmission,
  dischargePatient,
  getPatient,
  listPatientActions,
  recordPatientAction,
  recordPromptResponse,
  recordStudyEvent,
  revealFindings,
  touchPatient,
} from "@/domain/patients";
import {
  addRotation,
  deleteRotation,
  SETTING_KEYS,
  setSetting,
  updateRotation,
  upsertProfile,
} from "@/domain/profile";
import { bootstrapNewUserService } from "@/domain/scheduler";
import {
  resetPreferences,
  REVIEWABLE_LEVELS,
  setPreference,
  setReviewIntervals,
} from "@/domain/settings";
import { db } from "@/server/db";
import { todayIso } from "@/lib/date";

const REVALIDATE_PATHS = [
  "/",
  "/handoff",
  "/rounds",
  "/admissions",
  "/conference",
  "/progress",
  "/patients",
  "/settings",
  "/settings/developer",
];

function revalidateAll(): void {
  for (const path of REVALIDATE_PATHS) revalidatePath(path);
}

/* -------------------------------- onboarding ------------------------------ */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

const profileSchema = z.object({
  name: z.string().min(1, "Name is required"),
  degree: z.string().min(1),
  specialty: z.string().min(1),
  step3Date: isoDate,
  targetPatientCount: z.coerce.number().int().min(1).max(5000),
});

export interface ActionState {
  ok: boolean;
  error?: string;
}

export async function saveProfileAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = profileSchema.safeParse({
    name: formData.get("name"),
    degree: formData.get("degree"),
    specialty: formData.get("specialty"),
    step3Date: formData.get("step3Date"),
    targetPatientCount: formData.get("targetPatientCount"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  upsertProfile(db(), parsed.data);
  revalidateAll();
  return { ok: true };
}

const rotationSchema = z
  .object({
    name: z.string().min(1, "Rotation name is required"),
    specialty: z.string().min(1),
    startDate: isoDate,
    endDate: isoDate,
  })
  .refine((r) => r.startDate <= r.endDate, {
    message: "End date must be on or after the start date",
  });

export async function addRotationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = rotationSchema.safeParse({
    name: formData.get("name"),
    specialty: formData.get("specialty"),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid rotation" };
  }
  addRotation(db(), parsed.data);
  revalidateAll();
  return { ok: true };
}

export async function updateRotationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const id = String(formData.get("id") ?? "");
  const parsed = rotationSchema.safeParse({
    name: formData.get("name"),
    specialty: formData.get("specialty"),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate"),
  });
  if (!id) return { ok: false, error: "Missing rotation id" };
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid rotation" };
  }
  updateRotation(db(), id, parsed.data);
  revalidateAll();
  return { ok: true };
}

export async function deleteRotationAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  if (id) deleteRotation(db(), id);
  revalidateAll();
}

export async function finishOnboardingAction(): Promise<void> {
  const database = db();
  setSetting(database, SETTING_KEYS.onboarded, "true");
  // Hand the learner a service immediately rather than an empty hospital that
  // fills in tomorrow (spec §35). Runs once; the marker prevents repeats.
  bootstrapNewUserService(database, { today: todayIso() });
  revalidateAll();
  redirect("/");
}

/* -------------------------------- preferences ----------------------------- */

export async function saveAudioPreferenceAction(prefs: {
  rate?: number;
  voiceUri?: string | null;
}): Promise<void> {
  const database = db();
  if (typeof prefs.rate === "number") {
    setSetting(database, SETTING_KEYS.ttsRate, String(prefs.rate));
  }
  if (prefs.voiceUri !== undefined) {
    setSetting(database, SETTING_KEYS.ttsVoice, prefs.voiceUri ?? "");
  }
}

/** Appearance, lab display and scheduler preferences all share this action. */
export async function savePreferenceAction(formData: FormData): Promise<void> {
  const key = String(formData.get("key") ?? "");
  const value = String(formData.get("value") ?? "");
  if (!key.trim()) return;
  setPreference(db(), key, value);
  revalidateAll();
}

/** Saves the spaced-repetition schedule. Out-of-range values are ignored. */
export async function saveReviewIntervalsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const intervals: Record<number, number> = {};
  for (const level of REVIEWABLE_LEVELS) {
    const raw = Number(formData.get(`level_${level}`));
    if (Number.isFinite(raw)) intervals[level] = raw;
  }
  setReviewIntervals(db(), intervals);
  revalidateAll();
  return { ok: true };
}

export async function resetPreferencesAction(): Promise<void> {
  resetPreferences(db());
  revalidateAll();
}

/* --------------------------------- handoff -------------------------------- */

export async function acceptPatientAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return;

  const today = todayIso();
  acceptHandoffPatient(database, patient, today);

  // Handoff teaches rather than tests, so concepts are introduced, not graded.
  introduceConcepts(database, getCaseConceptIds(database, patient.caseId), today);

  // A handoff patient arrives with their story already told, so the findings
  // that were part of the sign-out are legitimately known.
  const findings = getCaseFindings(database, patient.caseId);
  revealFindings(
    database,
    patient.id,
    findings.map((f) => f.id),
  );

  recordStudyEvent(database, {
    eventType: "HANDOFF_COMPLETED",
    patientInstanceId: patient.id,
    caseId: patient.caseId,
    date: today,
  });

  revalidateAll();
}

/* --------------------------------- rounds --------------------------------- */

const promptResponseSchema = z.object({
  patientId: z.string().min(1),
  promptId: z.string().min(1),
  response: z.string().min(1),
});

export interface PromptResultState {
  status: "idle" | "graded";
  correct?: boolean;
  feedback?: string;
  answerLabel?: string;
  correctLabel?: string;
  masteryLabel?: string;
  error?: string;
  /* Layered explanation (spec §24). Any of these may be blank. */
  whyCorrect?: string;
  whyOthersWrong?: string;
  caseEvidence?: string;
  detailedExplanation?: string;
  sourceReferences?: string[];
  /** Every option with its verdict, for the marked-up review of the list. */
  choiceVerdicts?: ChoiceVerdict[];
}

/**
 * Grades one prompt, updates mastery, and returns the feedback for display.
 * The patient is not advanced here — that happens when the learner continues,
 * so the feedback stays on screen.
 */
export async function submitPromptAction(
  _prev: PromptResultState,
  formData: FormData,
): Promise<PromptResultState> {
  const parsed = promptResponseSchema.safeParse({
    patientId: formData.get("patientId"),
    promptId: formData.get("promptId"),
    response: formData.get("response"),
  });
  if (!parsed.success) {
    return { status: "idle", error: "Please choose an answer before submitting." };
  }

  const database = db();
  const { patientId, promptId, response } = parsed.data;
  const patient = getPatient(database, patientId);
  if (!patient) return { status: "idle", error: "Patient not found." };

  const allPrompts = [
    ...getCasePrompts(database, patient.caseId, "ROUNDS"),
    ...getCasePrompts(database, patient.caseId, "DISCHARGE"),
    ...getCasePrompts(database, patient.caseId, "ADMISSION"),
    ...getCasePrompts(database, patient.caseId, "HANDOFF"),
  ];
  const prompt = allPrompts.find((p) => p.id === promptId);
  if (!prompt) return { status: "idle", error: "Prompt not found." };

  const today = todayIso();

  // A patient stays on the rounds list until the learner finishes with them, so
  // the same question is reachable twice in one day. Answering it twice would
  // record two responses and move mastery twice off one piece of knowledge.
  if (hasAnsweredPromptOn(database, patient.id, prompt.id, today)) {
    return {
      status: "idle",
      error: "You have already answered this question today.",
    };
  }

  const grade = gradePromptResponse(prompt, response);

  recordPromptResponse(database, patient.id, prompt.id, prompt.stage, response, grade.correct);
  recordStudyEvent(database, {
    eventType: grade.correct ? "PROMPT_CORRECT" : "PROMPT_INCORRECT",
    patientInstanceId: patient.id,
    caseId: patient.caseId,
    conceptId: prompt.conceptId,
    response,
    correct: grade.correct,
    metadata: { stage: prompt.stage, promptId: prompt.id },
    date: today,
  });

  let masteryLabel: string | undefined;
  if (prompt.conceptId) {
    const update = updateConceptMastery(database, prompt.conceptId, grade.correct, today);
    masteryLabel = `Mastery ${update.previousLevel} → ${update.newLevel}${
      update.nextDueAt ? `, review ${update.nextDueAt}` : ""
    }`;
  }

  touchPatient(database, patient, today);

  // Submitting is the whole gesture for a case that has no note to sign: there
  // is no second "done for today" button to press afterwards. Where the case
  // does have a note, this leaves the day open until that note is signed.
  if (prompt.stage === "ROUNDS") {
    const template = getCaseById(database, patient.caseId);
    const refreshed = getPatient(database, patient.id);
    if (template && refreshed) completeRoundIfDone(database, refreshed, template, today);
  }

  // Deliberately no revalidate here: the grading is already persisted, and
  // refreshing now would remount this prompt and discard the feedback the
  // learner is reading. The client refreshes when they press Continue.

  return {
    status: "graded",
    correct: grade.correct,
    feedback: grade.feedback,
    answerLabel: grade.answerLabel,
    correctLabel: grade.correctLabel,
    choiceVerdicts: grade.choiceVerdicts,
    masteryLabel,
    whyCorrect: prompt.whyCorrect || undefined,
    whyOthersWrong: prompt.whyOthersWrong || undefined,
    caseEvidence: prompt.caseEvidence || undefined,
    detailedExplanation: prompt.detailedExplanation || undefined,
    sourceReferences: describeEvidence(database, "CASE_PROMPT", prompt.id),
  };
}

/* ------------------------------- ED board --------------------------------- */

export interface EdAdmitState {
  status: "idle" | "admitted";
  error?: string;
  patientName?: string;
  roomNumber?: string;
  patientId?: string;
  openedOverflow?: boolean;
}

/** Admits a case the learner chose from the ED board (spec §27). */
export async function admitFromEdAction(
  _prev: EdAdmitState,
  formData: FormData,
): Promise<EdAdmitState> {
  const caseId = String(formData.get("caseId") ?? "");
  if (!caseId) return { status: "idle", error: "Pick a patient to admit." };

  const result = admitFromEd(db(), caseId, todayIso());
  if (!result.ok) return { status: "idle", error: result.error };

  revalidateAll();
  return {
    status: "admitted",
    patientId: result.patientId,
    patientName: result.patientName,
    roomNumber: result.roomNumber,
    openedOverflow: result.openedOverflow,
  };
}

/* -------------------------------- admission ------------------------------- */

export interface AdmissionActionState {
  status: "idle" | "resolved";
  actionCode?: string;
  displayName?: string;
  classification?: string;
  resultText?: string;
  feedbackText?: string;
  error?: string;
}

/** Takes one admission action and reveals its deterministic result. */
export async function takeAdmissionActionAction(
  _prev: AdmissionActionState,
  formData: FormData,
): Promise<AdmissionActionState> {
  const patientId = String(formData.get("patientId") ?? "");
  const actionCode = String(formData.get("actionCode") ?? "");
  if (!patientId || !actionCode) return { status: "idle", error: "Missing action." };

  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return { status: "idle", error: "Patient not found." };

  const already = listPatientActions(database, patient.id).some(
    (a) => a.actionCode === actionCode,
  );

  const outcome = resolveAction(database, patient.caseId, actionCode);
  const today = todayIso();

  if (!already) {
    recordPatientAction(
      database,
      patient.id,
      actionCode,
      outcome.classification,
      outcome.resultText,
    );
    recordStudyEvent(database, {
      eventType: "ADMISSION_ACTION",
      patientInstanceId: patient.id,
      caseId: patient.caseId,
      conceptId: outcome.conceptId,
      response: actionCode,
      metadata: { classification: outcome.classification, score: outcome.score },
      date: today,
    });
  }

  // Reveal any findings this action unlocks.
  const findings = getCaseFindings(database, patient.caseId).filter(
    (f) => f.triggerActionCode === actionCode,
  );
  if (findings.length) {
    revealFindings(
      database,
      patient.id,
      findings.map((f) => f.id),
    );
  }

  touchPatient(database, patient, today);
  revalidateAll();

  const actionDef = listActions(database).find((a) => a.actionCode === actionCode);
  return {
    status: "resolved",
    actionCode,
    displayName: actionDef?.displayName ?? actionCode,
    classification: outcome.classification,
    resultText: outcome.resultText,
    feedbackText: outcome.feedbackText,
  };
}

/** Ends the admission workup; the patient joins the service. */
export async function completeAdmissionAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return;

  completeAdmission(database, patient, todayIso());
  introduceConcepts(database, getCaseConceptIds(database, patient.caseId), todayIso());
  revalidateAll();
}

/**
 * Interprets a spoken or typed phrase against the action vocabulary.
 * Returns matches for confirmation — it never applies them.
 */
export async function interpretTranscriptAction(
  transcript: string,
): Promise<{ matched: { code: string; label: string }[]; unmatched: boolean }> {
  const result = matchTranscriptToActions(transcript, listActions(db()));
  return {
    matched: result.matched.map((m) => ({ code: m.actionCode, label: m.displayName })),
    unmatched: result.unmatched,
  };
}

/**
 * Restricts interpretation to the actions a given case actually defines plus
 * the shared library, so the admission screen never confirms something the
 * case cannot respond to meaningfully.
 */
export async function interpretForCaseAction(
  caseId: string,
  transcript: string,
): Promise<{ matched: { code: string; label: string }[]; unmatched: boolean }> {
  const database = db();
  const relevant = new Set(getCaseActionRules(database, caseId).map((r) => r.actionCode));
  const all = listActions(database);
  const scoped = all.filter((a) => relevant.has(a.actionCode));
  const result = matchTranscriptToActions(transcript, scoped.length > 0 ? scoped : all);
  return {
    matched: result.matched.map((m) => ({ code: m.actionCode, label: m.displayName })),
    unmatched: result.unmatched,
  };
}

/* ---------------------------- assessment & plan --------------------------- */

export async function addProblemAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const problemId = String(formData.get("problemId") ?? "");
  if (!patientId || !problemId) return;
  addProblem(db(), patientId, problemId);
  revalidateAll();
}

/**
 * Resolves a problem: off the active list, still in the hospital course.
 *
 * Problems are not deleted. One that was real yesterday is part of the record,
 * and the row is also what stops it being put straight back on the list by the
 * emergence rule.
 */
export async function resolveProblemAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const problemId = String(formData.get("problemId") ?? "");
  if (!patientId || !problemId) return;
  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return;
  resolveProblem(database, patientId, problemId, hospitalDayOn(patient, todayIso()));
  revalidateAll();
}

/* ------------------------------ one problem ------------------------------- */

/** A line of feedback: what was chosen or missed, and why it matters. */
export interface VerdictLine {
  label: string;
  why: string;
}

export interface ProblemAnswerState {
  status: "idle" | "answered";
  problemId?: string;
  requiredChosen?: number;
  requiredTotal?: number;
  right?: VerdictLine[];
  missed?: VerdictLine[];
  harmful?: VerdictLine[];
  /** True when this answer was the last thing the patient owed today. */
  dayClosed?: boolean;
  error?: string;
}

const asLine = (line: PlanScoreLine): VerdictLine => ({
  label: line.optionLabel,
  why: line.feedbackText,
});

/**
 * Commits one problem's management and grades it on the spot.
 *
 * Grading per problem rather than per note is the whole point: the learner
 * finds out while the reasoning is still in their head, instead of collecting
 * four verdicts at once after the thinking is over. Answering the last problem
 * closes the patient's day, so there is nothing to sign afterwards.
 */
export async function answerProblemAction(
  _prev: ProblemAnswerState,
  formData: FormData,
): Promise<ProblemAnswerState> {
  const patientId = String(formData.get("patientId") ?? "");
  const problemId = String(formData.get("problemId") ?? "");
  if (!patientId || !problemId) return { status: "idle", error: "Missing patient or problem." };

  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return { status: "idle", error: "Patient not found." };

  const optionIds = formData.getAll("optionId").map(String).filter(Boolean);
  setProblemSelections(database, patient.id, problemId, optionIds);

  const verdict = scoreProblem(database, patient.id, patient.caseId, problemId);
  if (!verdict) return { status: "idle", error: "Problem not found." };

  const today = todayIso();
  touchPatient(database, patient, today);

  // Answering is signing. When this was the last open question the patient's
  // day closes here, with the plan written to the record as it now stands.
  const refreshed = getPatient(database, patient.id);
  const template = getCaseById(database, patient.caseId);
  const dayClosed =
    refreshed && template ? completeRoundIfDone(database, refreshed, template, today) : false;

  revalidateAll();

  return {
    status: "answered",
    problemId,
    requiredChosen: verdict.requiredChosen,
    requiredTotal: verdict.requiredTotal,
    right: verdict.chosen.filter((l) => l.classification === "REQUIRED").map(asLine),
    missed: verdict.missedRequired.map(asLine),
    harmful: verdict.harmful.map(asLine),
    dayClosed,
  };
}

/* ------------------------------ quiet days -------------------------------- */

/**
 * Answers the spaced-retrieval question a quiet day offers.
 *
 * The question belongs to an earlier patient, so nothing is written to this
 * patient's prompt responses — that record is the chart of what was asked
 * about *them*. What a review moves is the concept's mastery and its place in
 * the spacing schedule, which is the whole point of asking again.
 */
export async function submitReviewAction(
  _prev: PromptResultState,
  formData: FormData,
): Promise<PromptResultState> {
  const patientId = String(formData.get("patientId") ?? "");
  const promptId = String(formData.get("promptId") ?? "");
  const response = String(formData.get("response") ?? "");
  if (!patientId || !promptId || !response) {
    return { status: "idle", error: "Please choose an answer before submitting." };
  }

  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return { status: "idle", error: "Patient not found." };

  const today = todayIso();
  const question = pickReviewQuestion(database, patient, today);
  if (!question || question.prompt.id !== promptId) {
    return { status: "idle", error: "This review is no longer current." };
  }
  if (hasReviewedOn(database, patient.id, today)) {
    return { status: "idle", error: "You have already reviewed on this patient today." };
  }

  const { prompt } = question;
  const grade = gradePromptResponse(prompt, response);

  recordStudyEvent(database, {
    eventType: "REVIEW_ANSWERED",
    patientInstanceId: patient.id,
    caseId: patient.caseId,
    conceptId: question.conceptId,
    response,
    correct: grade.correct,
    metadata: { promptId: prompt.id, sourceCaseId: prompt.caseId },
    date: today,
  });

  const update = updateConceptMastery(database, question.conceptId, grade.correct, today);
  touchPatient(database, patient, today);

  // The review was the day's work, so answering it closes the day.
  const template = getCaseById(database, patient.caseId);
  const refreshed = getPatient(database, patient.id);
  if (template && refreshed) completeRoundIfDone(database, refreshed, template, today);

  return {
    status: "graded",
    correct: grade.correct,
    feedback: grade.feedback,
    answerLabel: grade.answerLabel,
    correctLabel: grade.correctLabel,
    choiceVerdicts: grade.choiceVerdicts,
    masteryLabel: `Mastery ${update.previousLevel} → ${update.newLevel}${
      update.nextDueAt ? `, review ${update.nextDueAt}` : ""
    }`,
    whyCorrect: prompt.whyCorrect || undefined,
    whyOthersWrong: prompt.whyOthersWrong || undefined,
    caseEvidence: prompt.caseEvidence || undefined,
    detailedExplanation: prompt.detailedExplanation || undefined,
    sourceReferences: describeEvidence(database, "CASE_PROMPT", prompt.id),
  };
}

/**
 * Closes a day that asked nothing: no question left, no problem unanswered and
 * nothing due for review. Agreeing that a patient needs no change today is a
 * decision, and this is where the learner records it.
 */
export async function continueRoundAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return;
  const template = getCaseById(database, patient.caseId);
  if (!template) return;
  completeRoundIfDone(database, patient, template, todayIso());
  revalidateAll();
}

/* -------------------------------- discharge ------------------------------- */

export async function dischargePatientAction(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const database = db();
  const patient = getPatient(database, patientId);
  if (!patient) return;
  dischargePatient(database, patient, todayIso());
  revalidateAll();
}

/* -------------------------------- lectures -------------------------------- */

export async function startLectureAction(formData: FormData): Promise<void> {
  const lectureId = String(formData.get("lectureId") ?? "");
  if (lectureId) startLecture(db(), lectureId, todayIso());
  revalidateAll();
}

export async function completeLectureAction(formData: FormData): Promise<void> {
  const lectureId = String(formData.get("lectureId") ?? "");
  if (!lectureId) return;
  const database = db();
  completeLecture(database, lectureId, todayIso());
  void getLectureConceptIds(database, lectureId);
  revalidateAll();
}

/* ------------------------------- demo content ----------------------------- */

export async function deleteDemoContentAction(): Promise<void> {
  deleteDemoContent(db());
  revalidateAll();
}

export async function resetDemoContentAction(): Promise<void> {
  resetDemoContent(db());
  revalidateAll();
}

export async function seedDemoContentAction(): Promise<void> {
  seedDemoContent(db());
  revalidateAll();
}
