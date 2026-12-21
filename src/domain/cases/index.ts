/**
 * Case engine: reading case content and grading responses deterministically.
 *
 * Nothing here consults a model. Every classification, result string and
 * correct answer is read from the database exactly as it was authored.
 */

import { and, asc, eq } from "drizzle-orm";
import { answerConfigSchema, type AnswerConfig } from "@/content/schema";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import {
  CLASSIFICATION_SCORE,
  UNDEFINED_RESULT_TEXT,
  type CaseStage,
  type Classification,
} from "@/domain/constants";
import { matchShortAnswer } from "@/domain/actions";
import { seededShuffle } from "@/lib/seededRandom";

/**
 * Whether this case authors any daily work at all — a rounds question or a
 * problem list to plan against.
 *
 * A case with neither has nothing to ask on rounds, and reporting such a
 * patient as "rounds due" every day is how the workload screen ends up lying
 * to the learner.
 */
export function caseHasRoundsTask(db: Db, caseId: string): boolean {
  const hasPrompt =
    db
      .select({ id: t.casePrompt.id })
      .from(t.casePrompt)
      .where(and(eq(t.casePrompt.caseId, caseId), eq(t.casePrompt.stage, "ROUNDS")))
      .limit(1)
      .get() !== undefined;
  if (hasPrompt) return true;

  return (
    db
      .select({ id: t.caseProblem.id })
      .from(t.caseProblem)
      .where(eq(t.caseProblem.caseId, caseId))
      .limit(1)
      .get() !== undefined
  );
}

export function getCaseById(db: Db, caseId: string): t.CaseTemplateRow | null {
  return db.select().from(t.caseTemplate).where(eq(t.caseTemplate.id, caseId)).get() ?? null;
}

export function listCases(db: Db): t.CaseTemplateRow[] {
  return db.select().from(t.caseTemplate).all();
}

export function getCaseConceptIds(db: Db, caseId: string): string[] {
  return db
    .select({ conceptId: t.caseConcept.conceptId })
    .from(t.caseConcept)
    .where(eq(t.caseConcept.caseId, caseId))
    .all()
    .map((r) => r.conceptId);
}

/**
 * Keeps, per key, the newest row that has come into effect by `day`.
 *
 * This is how a value changes overnight: the author writes the same label
 * again with a later `onDay`, and from that day the later row is the one the
 * chart shows. Content written before days existed is all day 1, so passing a
 * day leaves it exactly as it was.
 *
 * Authored order is preserved — superseding changes which row is shown, never
 * where it sits on the screen.
 */
export function supersedeByDay<T extends { onDay: number }>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  day: number | undefined,
): T[] {
  if (day === undefined) return [...rows];

  const current = new Map<string, T>();
  for (const row of rows) {
    if (row.onDay > day) continue;
    const key = keyOf(row);
    const held = current.get(key);
    if (!held || row.onDay >= held.onDay) current.set(key, row);
  }
  return rows.filter((row) => current.get(keyOf(row)) === row);
}

/**
 * A case's findings. Pass `onDay` for what the chart shows on that hospital
 * day; omit it for the whole authored set, which is what an editor wants.
 */
export function getCaseFindings(
  db: Db,
  caseId: string,
  options: { onDay?: number } = {},
): t.CaseFindingRow[] {
  const rows = db
    .select()
    .from(t.caseFinding)
    .where(eq(t.caseFinding.caseId, caseId))
    .orderBy(asc(t.caseFinding.displayOrder))
    .all();
  return supersedeByDay(rows, (f) => `${f.category}|${f.label}`, options.onDay);
}

export function getCaseActionRules(db: Db, caseId: string): t.CaseActionRuleRow[] {
  return db.select().from(t.caseActionRule).where(eq(t.caseActionRule.caseId, caseId)).all();
}

export function getCasePrompts(db: Db, caseId: string, stage: CaseStage): t.CasePromptRow[] {
  return db
    .select()
    .from(t.casePrompt)
    .where(and(eq(t.casePrompt.caseId, caseId), eq(t.casePrompt.stage, stage)))
    .orderBy(asc(t.casePrompt.sequence))
    .all();
}

export function parseAnswerConfig(prompt: t.CasePromptRow): AnswerConfig {
  return answerConfigSchema.parse(JSON.parse(prompt.answerConfigJson));
}

/* --------------------------------- actions -------------------------------- */

export interface ActionOutcome {
  actionCode: string;
  classification: Classification;
  resultText: string;
  feedbackText: string;
  conceptId: string | null;
  score: number;
  /** True when the case defines no rule and the generic fallback was used. */
  isUndefined: boolean;
}

/**
 * Resolves what happens when the learner takes an action on a case.
 *
 * When a case defines no rule, the result is the explicit fallback string —
 * never an invented finding (spec §19).
 */
export function resolveAction(
  db: Db,
  caseId: string,
  actionCode: string,
): ActionOutcome {
  const rule = db
    .select()
    .from(t.caseActionRule)
    .where(and(eq(t.caseActionRule.caseId, caseId), eq(t.caseActionRule.actionCode, actionCode)))
    .get();

  if (!rule) {
    return {
      actionCode,
      classification: "OPTIONAL",
      resultText: UNDEFINED_RESULT_TEXT,
      feedbackText: "",
      conceptId: null,
      score: 0,
      isUndefined: true,
    };
  }

  const classification = rule.classification as Classification;
  return {
    actionCode,
    classification,
    resultText: rule.resultText || UNDEFINED_RESULT_TEXT,
    feedbackText: rule.feedbackText,
    conceptId: rule.conceptId,
    score: CLASSIFICATION_SCORE[classification] ?? 0,
    isUndefined: false,
  };
}

/* --------------------------------- prompts -------------------------------- */

/** One option, after the answer is in. */
export interface ChoiceVerdict {
  key: string;
  text: string;
  correct: boolean;
  chosen: boolean;
  /** Why this option is right or wrong; blank when the case does not say. */
  why: string;
}

export interface GradeResult {
  correct: boolean;
  feedback: string;
  /** Human-readable form of what the learner answered. */
  answerLabel: string;
  /** The correct answer, shown after an incorrect response. */
  correctLabel: string;
  /**
   * Every option with its verdict, so the review can mark up the list the
   * learner just read rather than describing it in a paragraph. Empty for
   * kinds that have no fixed option list.
   */
  choiceVerdicts: ChoiceVerdict[];
}

/**
 * Grades a prompt response against its stored answer configuration.
 *
 * `response` is a choice key for choice-type prompts, a comma-separated list
 * of action codes for ACTION prompts, or free text for SHORT_TEXT.
 */
export function gradePromptResponse(
  prompt: t.CasePromptRow,
  response: string,
): GradeResult {
  const config = parseAnswerConfig(prompt);

  switch (config.kind) {
    case "MULTIPLE_CHOICE":
    case "DIAGNOSIS":
    case "DISPOSITION": {
      const correct = response === config.correctKey;
      const chosen = config.choices.find((c) => c.key === response);
      const answer = config.choices.find((c) => c.key === config.correctKey);
      return {
        correct,
        feedback: correct ? prompt.correctFeedback : prompt.incorrectFeedback,
        answerLabel: chosen?.text ?? response,
        correctLabel: answer?.text ?? config.correctKey,
        choiceVerdicts: config.choices.map((choice) => ({
          key: choice.key,
          text: choice.text,
          correct: choice.key === config.correctKey,
          chosen: choice.key === response,
          why: choice.why ?? "",
        })),
      };
    }

    case "ACTION": {
      const selected = response
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const required = new Set(config.correctActionCodes);
      // Correct means every required action selected and nothing extra.
      const correct =
        selected.length === required.size && selected.every((code) => required.has(code));
      return {
        correct,
        feedback: correct ? prompt.correctFeedback : prompt.incorrectFeedback,
        answerLabel: selected.join(", ") || "(nothing selected)",
        correctLabel: config.correctActionCodes.join(", "),
        choiceVerdicts: [],
      };
    }

    case "SHORT_TEXT": {
      const { matched } = matchShortAnswer(response, config.acceptedAnswers);
      return {
        correct: matched,
        feedback: matched ? prompt.correctFeedback : prompt.incorrectFeedback,
        answerLabel: response,
        correctLabel: config.acceptedAnswers[0] ?? "",
        choiceVerdicts: [],
      };
    }
  }
}

/**
 * Choice options for rendering, regardless of the underlying kind.
 *
 * Pass a `seed` and the order is shuffled deterministically. Authored content
 * puts the right answer first far more often than chance does, and a learner
 * who notices that is practising the question bank rather than medicine. The
 * shuffle is seeded on the patient and the prompt, so the order is stable
 * across refreshes — re-reading a question must not rearrange it — while two
 * patients on the same case see different orders.
 *
 * Grading is unaffected: the key travels with the text, and the key is what is
 * submitted.
 */
export function promptChoices(
  prompt: t.CasePromptRow,
  seed?: string,
): { key: string; text: string }[] {
  const config = parseAnswerConfig(prompt);
  const choices =
    config.kind === "SHORT_TEXT"
      ? config.suggestions.map((s) => ({ key: s, text: s }))
      : config.kind === "ACTION"
        ? config.options.map((o) => ({ key: o, text: o }))
        : config.choices.map((c) => ({ key: c.key, text: c.text }));

  return seed ? seededShuffle(choices, `${seed}|${prompt.id}`) : choices;
}
