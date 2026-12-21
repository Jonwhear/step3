"use client";

/**
 * One patient's rounds for one hospital day (spec V3 §10-17).
 *
 * The day is a queue of questions: the clinical question first, before any data
 * is interpreted for the learner, then one management question per problem on
 * the list. Answering the last one is what ends the patient's day — there is no
 * sign-off button, because pressing Submit and then pressing Done would be
 * saying the same thing twice.
 *
 * On a wide screen the work sits left and the data sits beside it, so a chart
 * is read across rather than scrolled through. At phone width the two stack in
 * that same order.
 *
 * The same component serves the patient chart and the service walker.
 */

import { useState } from "react";
import { CurrentData } from "@/components/emr/CurrentData";
import { ProblemQueue, type ProblemProp } from "@/components/emr/ProblemQueue";
import { PromptCard, type PromptView } from "@/components/patient/PromptCard";
import { continueRoundAction, submitReviewAction } from "@/app/actions";
import { Badge, Card, Disclosure } from "@/components/ui";
import type {
  EncounterFinding,
  EncounterLabPanel,
  EncounterVital,
  PriorAnswer,
  RoundsStatus,
} from "@/domain/rounds";
import type { ImagingResultView } from "@/domain/labs";
import { formatShortDate } from "@/lib/date";

/** A quiet day's retrieval question, as the server hands it over. */
export interface ReviewPrompt {
  promptId: string;
  conceptName: string;
  fromCaseTitle: string;
  prompt: PromptView;
}

export interface RoundsEncounterProps {
  patientId: string;
  patientName: string;
  hospitalDay: number;
  status: RoundsStatus;
  prompt: PromptView | null;
  answeredToday: boolean;
  vitals: EncounterVital[];
  labPanels: EncounterLabPanel[];
  imaging: ImagingResultView[];
  findings: EncounterFinding[];
  problems: ProblemProp[];
  priorAnswers: PriorAnswer[];
  /** A quiet day's retrieval question, when the schedule has one due. */
  review: ReviewPrompt | null;
  /** True when the day asks nothing beyond acknowledging it. */
  quiet: boolean;
  dischargeEligible: boolean;
  showReferenceRanges: boolean;
  audio: { rate: number; voiceUri: string | null };
  /** True on a chart that is a record rather than today's work. */
  readOnly?: boolean;
  /** Rendered when the case engine has made the patient discharge-eligible. */
  discharge?: React.ReactNode;
  /** Called when answering finished the patient's day. */
  onAnswered?: () => void;
}

export function RoundsEncounter({
  patientId,
  patientName,
  hospitalDay,
  status,
  prompt,
  answeredToday,
  vitals,
  labPanels,
  imaging,
  findings,
  problems,
  priorAnswers,
  review,
  quiet,
  dischargeEligible,
  showReferenceRanges,
  audio,
  readOnly = false,
  discharge,
  onAnswered,
}: RoundsEncounterProps) {
  // Whether the question was already answered when the learner arrived. Taken
  // once: answering flips the live prop, and swapping the card out at that
  // moment would throw away the explanation they are reading.
  const [askedOnArrival] = useState(() => !answeredToday);

  const completed = status === "COMPLETED_TODAY";

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
      {/* ------------------------------- the work ----------------------------- */}
      <div className="space-y-4 lg:col-span-3">
        {completed ? (
          <Card className="border-good-200 bg-good-50 px-3 py-2">
            <p className="text-sm font-medium text-good-700">
              ✓ Day {hospitalDay} complete · {patientName}
            </p>
          </Card>
        ) : status === "NO_TASK" ? (
          <Card className="px-3 py-2">
            <p className="text-sm text-ink-500">No task today.</p>
          </Card>
        ) : prompt && askedOnArrival ? (
          <PromptCard
            key={`${patientId}:${prompt.id}`}
            patientId={patientId}
            prompt={prompt}
            ttsRate={audio.rate}
            voiceUri={audio.voiceUri}
            onGraded={() => onAnswered?.()}
          />
        ) : prompt ? (
          <Card className="px-3 py-2">
            <p className="text-sm text-ink-500">✓ Today&apos;s question answered.</p>
          </Card>
        ) : null}

        {/* --------------------------- the quiet day --------------------------- */}
        {quiet && !completed && !readOnly ? (
          review ? (
            <div>
              <p className="mb-1.5 text-xs text-ink-500">
                Nothing to change today. {review.conceptName} is due — from{" "}
                {review.fromCaseTitle}.
              </p>
              <PromptCard
                key={`review:${patientId}:${review.promptId}`}
                patientId={patientId}
                prompt={review.prompt}
                label="Recall"
                action={submitReviewAction}
                ttsRate={audio.rate}
                voiceUri={audio.voiceUri}
                onGraded={() => onAnswered?.()}
              />
            </div>
          ) : (
            <Card className="px-3 py-3">
              <p className="text-sm text-ink-700">Stable. Nothing to change today.</p>
              <form action={continueRoundAction} className="mt-2">
                <input type="hidden" name="patientId" value={patientId} />
                <button
                  type="submit"
                  className="h-10 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700"
                >
                  Agree, continue
                </button>
              </form>
            </Card>
          )
        ) : null}

        {dischargeEligible && !completed ? <Badge tone="good">Discharge eligible</Badge> : null}

        <ProblemQueue
          patientId={patientId}
          hospitalDay={hospitalDay}
          problems={problems}
          readOnly={readOnly}
        />

        {discharge ?? null}

        {priorAnswers.length > 0 ? (
          <Disclosure summary={`History (${priorAnswers.length})`}>
            <ul className="space-y-2">
              {priorAnswers.map((answer) => (
                <li key={answer.id} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-sm text-ink-800">{answer.promptText}</span>
                    <span className="block font-mono text-[11px] text-ink-400">
                      {answer.stage.toLowerCase()} · {formatShortDate(answer.date)}
                    </span>
                  </span>
                  <span
                    aria-label={answer.correct ? "Correct" : "Missed"}
                    className={`shrink-0 font-mono text-sm ${
                      answer.correct ? "text-good-700" : "text-warn-700"
                    }`}
                  >
                    {answer.correct ? "✓" : "✕"}
                  </span>
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
      </div>

      {/* ------------------------------- the data ----------------------------- */}
      <div className="@container lg:col-span-2">
        <div className="lg:sticky lg:top-4">
          <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-500">
            Data
          </h2>
          <CurrentData
            vitals={vitals}
            labPanels={labPanels}
            imaging={imaging}
            findings={findings}
            showReferenceRanges={showReferenceRanges}
          />
        </div>
      </div>
    </div>
  );
}
