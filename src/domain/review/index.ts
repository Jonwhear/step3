/**
 * Spaced retrieval on a quiet ward day.
 *
 * A patient who needs no decisions today is a real thing, and the app used to
 * have nothing to do with that day. It is the best slot in the week for
 * retrieval practice: the learner is already in a chart, already thinking
 * clinically, and has nothing competing for the minute.
 *
 * So a quiet day asks a question the learner has met before, on a concept the
 * spacing schedule says is due. Two rules keep it honest:
 *
 *  - **Only questions from cases the learner has actually worked.** A stem is
 *    written about a particular patient; asking it cold would be unfair and
 *    confusing. Re-asking one is the whole point of spacing.
 *  - **Only concepts the schedule says are due.** Drilling what is already
 *    solid is the most common way a review system wastes someone's evening.
 *
 * Nothing here generates content. The question, its answer and its explanation
 * are the authored ones, graded by the same deterministic grader as any other.
 */

import { and, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import { getDueConcepts, getWeakConcepts } from "@/domain/mastery";
import { listAssignedCaseIds } from "@/domain/patients";
import { todayIso, type IsoDate } from "@/lib/date";
import { seededShuffle } from "@/lib/seededRandom";

export interface ReviewQuestion {
  prompt: t.CasePromptRow;
  conceptId: string;
  conceptName: string;
  /** The patient this question was first asked about, for orientation. */
  fromCaseTitle: string;
}

/** Concepts already revisited today, so a quiet ward does not drill one twice. */
function conceptsReviewedOn(db: Db, today: IsoDate): Set<string> {
  const rows = db
    .select({ conceptId: t.studyEvent.conceptId })
    .from(t.studyEvent)
    .where(and(eq(t.studyEvent.eventType, "REVIEW_ANSWERED"), eq(t.studyEvent.eventDate, today)))
    .all();
  return new Set(rows.map((r) => r.conceptId).filter((id): id is string => Boolean(id)));
}

/** Whether this patient's quiet day has already been spent on a review. */
export function hasReviewedOn(db: Db, patientId: string, today: IsoDate = todayIso()): boolean {
  return (
    db
      .select({ id: t.studyEvent.id })
      .from(t.studyEvent)
      .where(
        and(
          eq(t.studyEvent.eventType, "REVIEW_ANSWERED"),
          eq(t.studyEvent.patientInstanceId, patientId),
          eq(t.studyEvent.eventDate, today),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

/**
 * The review question for this patient today, or null when there is nothing
 * worth asking — too early in the rotation, or nothing due.
 */
export function pickReviewQuestion(
  db: Db,
  patient: t.PatientInstanceRow,
  today: IsoDate = todayIso(),
): ReviewQuestion | null {
  const spentToday = conceptsReviewedOn(db, today);
  const due = getDueConcepts(db, today).filter((id) => !spentToday.has(id));
  if (due.length === 0) return null;

  // Only cases this learner has worked, and never the one in front of them:
  // re-asking today's patient their own question is not retrieval practice.
  const workedCases = listAssignedCaseIds(db).filter((id) => id !== patient.caseId);
  if (workedCases.length === 0) return null;

  const answered = new Set(
    db
      .select({ promptId: t.patientPromptResponse.promptId })
      .from(t.patientPromptResponse)
      .all()
      .map((r) => r.promptId),
  );

  const candidates = db
    .select()
    .from(t.casePrompt)
    .where(
      and(
        inArray(t.casePrompt.caseId, workedCases),
        inArray(t.casePrompt.conceptId, due),
        ne(t.casePrompt.caseId, patient.caseId),
      ),
    )
    .all()
    // A question never answered is new material, not a review.
    .filter((prompt) => answered.has(prompt.id));

  if (candidates.length === 0) return null;

  // What was got wrong comes back before what was merely due.
  const weak = new Set(getWeakConcepts(db));
  const ordered = seededShuffle(candidates, `review|${patient.id}|${today}`).sort((a, b) => {
    const aWeak = a.conceptId && weak.has(a.conceptId) ? 0 : 1;
    const bWeak = b.conceptId && weak.has(b.conceptId) ? 0 : 1;
    return aWeak - bWeak;
  });

  const prompt = ordered[0];
  if (!prompt?.conceptId) return null;

  const concept = db
    .select({ name: t.concept.name })
    .from(t.concept)
    .where(eq(t.concept.id, prompt.conceptId))
    .get();
  const source = db
    .select({ title: t.caseTemplate.title })
    .from(t.caseTemplate)
    .where(eq(t.caseTemplate.id, prompt.caseId))
    .get();

  return {
    prompt,
    conceptId: prompt.conceptId,
    conceptName: concept?.name ?? "Earlier concept",
    fromCaseTitle: source?.title ?? "an earlier patient",
  };
}
