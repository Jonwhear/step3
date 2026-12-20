"use client";

/**
 * The day's management questions, one problem at a time.
 *
 * This replaced the progress note. A note was one long form that was graded in
 * a lump when it was signed, which meant the learner met four verdicts at once
 * and after the thinking was over. Each problem is now its own question,
 * committed and graded on its own, and answering the last one closes the
 * patient's day — so there is nothing left to sign.
 *
 * Problems still arrive with their assessment written; the learner's work is
 * the management underneath, which is the part worth practising. Every element
 * is authored, so grading stays deterministic and no free text is interpreted.
 */

import { useActionState, useMemo, useState, useTransition } from "react";
import {
  answerProblemAction,
  resolveProblemAction,
  addProblemAction,
  type ProblemAnswerState,
  type VerdictLine,
} from "@/app/actions";
import { Card } from "@/components/ui";

export interface PlanOptionProp {
  id: string;
  label: string;
  selected: boolean;
}

export interface ProblemProp {
  id: string;
  label: string;
  assessmentText: string;
  isPrimary: boolean;
  added: boolean;
  addedOnDay: number | null;
  resolvedOnDay: number | null;
  options: PlanOptionProp[];
}

export function ProblemQueue({
  patientId,
  hospitalDay,
  problems,
  readOnly = false,
}: {
  patientId: string;
  hospitalDay: number;
  problems: ProblemProp[];
  readOnly?: boolean;
}) {
  const [pending, startTransition] = useTransition();

  const active = problems.filter((p) => p.added);
  const available = problems.filter((p) => !p.added && p.resolvedOnDay === null);

  const answeredCount = active.filter((p) => p.options.some((o) => o.selected)).length;

  if (problems.length === 0) return null;

  const mutate = (action: (fd: FormData) => Promise<void>, fields: Record<string, string>) => {
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);
    startTransition(async () => {
      await action(formData);
    });
  };

  return (
    <div className={pending ? "opacity-70" : undefined}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-500">
          Problems
        </h2>
        <span className="font-mono text-[11px] text-ink-400" title="Answered / on the list">
          {answeredCount}/{active.length}
        </span>
      </div>

      <div className="space-y-2">
        {active.map((problem, index) => (
          <ProblemQuestion
            key={problem.id}
            patientId={patientId}
            index={index + 1}
            hospitalDay={hospitalDay}
            problem={problem}
            readOnly={readOnly}
            onResolve={
              readOnly
                ? undefined
                : () => mutate(resolveProblemAction, { patientId, problemId: problem.id })
            }
          />
        ))}
      </div>

      {!readOnly && available.length > 0 ? (
        <details className="group mt-2">
          <summary className="tap cursor-pointer list-none text-xs text-ink-500">
            <span aria-hidden="true" className="mr-1 text-clinical-600">
              +
            </span>
            Problem ({available.length})
          </summary>
          <ul className="mt-1 divide-y divide-ink-100 border-t border-ink-100">
            {available.map((problem) => (
              <li key={problem.id}>
                <button
                  type="button"
                  onClick={() => mutate(addProblemAction, { patientId, problemId: problem.id })}
                  className="tap w-full py-2 text-left text-sm text-ink-700"
                >
                  {problem.label}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

const initial: ProblemAnswerState = { status: "idle" };

function ProblemQuestion({
  patientId,
  index,
  hospitalDay,
  problem,
  readOnly,
  onResolve,
}: {
  patientId: string;
  index: number;
  hospitalDay: number;
  problem: ProblemProp;
  readOnly: boolean;
  onResolve?: () => void;
}) {
  const [state, submit, submitting] = useActionState(answerProblemAction, initial);

  // Whether this problem already had an answer when the learner arrived. Taken
  // once: committing flips the live prop, and collapsing the card at that
  // moment would hide the feedback they just asked for.
  const [answeredOnArrival] = useState(() => problem.options.some((o) => o.selected));
  const [amending, setAmending] = useState(false);

  const preselected = useMemo(
    () => problem.options.filter((o) => o.selected).map((o) => o.id),
    [problem.options],
  );
  const [chosen, setChosen] = useState<string[]>(preselected);

  const verdict = state.status === "answered" && state.problemId === problem.id ? state : null;
  const collapsed = (answeredOnArrival && !amending) || readOnly;
  const isNew = problem.addedOnDay === hospitalDay && hospitalDay > 1;

  if (collapsed) {
    return (
      <Card>
        <div className="flex items-center gap-2 px-3 py-2">
          <span aria-hidden="true" className="font-mono text-xs text-good-700">
            ✓
          </span>
          <span className="min-w-0 flex-1 truncate text-sm text-ink-800">{problem.label}</span>
          <span className="shrink-0 font-mono text-[11px] text-ink-400">
            {problem.options.filter((o) => o.selected).length}
          </span>
          {readOnly ? null : (
            <button
              type="button"
              onClick={() => setAmending(true)}
              title="Change this answer"
              aria-label={`Change the management for ${problem.label}`}
              className="tap shrink-0 px-1 text-sm text-clinical-600"
            >
              ⟳
            </button>
          )}
        </div>
        {/* The verdict outlives the card collapsing. Answering the last problem
            closes the day, and the grading the learner just asked for must not
            vanish in the same gesture. */}
        {verdict ? <Verdict state={verdict} /> : null}
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-start gap-2 border-b border-ink-200 bg-surface-muted px-3 py-2">
        <span aria-hidden="true" className="mt-px font-mono text-xs text-ink-400">
          {index}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink-900">{problem.label}</p>
          {problem.assessmentText ? (
            <p className="mt-0.5 text-xs leading-relaxed text-ink-600">{problem.assessmentText}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] uppercase">
          {isNew ? <span className="text-warn-700">new</span> : null}
          {problem.isPrimary ? <span className="text-clinical-700">1°</span> : null}
          {onResolve ? (
            <button
              type="button"
              onClick={onResolve}
              title="Resolve this problem"
              aria-label={`Resolve ${problem.label}`}
              className="tap text-ink-400"
            >
              ✕
            </button>
          ) : null}
        </div>
      </div>

      <form action={submit}>
        <input type="hidden" name="patientId" value={patientId} />
        <input type="hidden" name="problemId" value={problem.id} />

        {/* Two columns where there is room: a long list of short orders read
            top-to-bottom down a wide screen is mostly empty space. */}
        <ul className="grid sm:grid-cols-2">
          {problem.options.map((option) => {
            const ticked = chosen.includes(option.id);
            return (
              <li key={option.id} className="border-t border-ink-100 first:border-t-0 sm:even:border-l sm:even:border-l-ink-100 sm:[&:nth-child(2)]:border-t-0">
                <label className="tap flex h-full w-full cursor-pointer items-center gap-2.5 px-3 py-2">
                  <input
                    type="checkbox"
                    name="optionId"
                    value={option.id}
                    checked={ticked}
                    onChange={(event) =>
                      setChosen((current) =>
                        event.target.checked
                          ? [...current, option.id]
                          : current.filter((id) => id !== option.id),
                      )
                    }
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px] ${
                      ticked ? "border-clinical-500 bg-clinical-500 text-white" : "border-ink-300"
                    }`}
                  >
                    {ticked ? "✓" : ""}
                  </span>
                  <span
                    className={`text-sm ${ticked ? "font-medium text-ink-900" : "text-ink-700"}`}
                  >
                    {option.label}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>

        <div className="border-t border-ink-200 px-3 py-2">
          <button
            type="submit"
            disabled={submitting || chosen.length === 0}
            className="h-10 w-full rounded-lg bg-clinical-600 text-sm font-semibold text-white disabled:opacity-40"
          >
            {submitting ? "…" : answeredOnArrival ? "Re-commit" : "Commit"}
          </button>
        </div>
      </form>

      {verdict ? <Verdict state={verdict} /> : null}
    </Card>
  );
}

function Verdict({ state }: { state: ProblemAnswerState }) {
  return (
    <div className="border-t border-ink-200 px-3 py-2.5 text-sm">
      <p className="font-mono text-[11px] text-ink-500">
        {state.requiredChosen}/{state.requiredTotal} required
        {state.dayClosed ? <span className="ml-2 text-good-700">· day closed</span> : null}
      </p>
      <Lines tone="good" mark="✓" lines={state.right} />
      <Lines tone="warn" mark="△" lines={state.missed} />
      <Lines tone="bad" mark="✕" lines={state.harmful} />
    </div>
  );
}

function Lines({
  tone,
  mark,
  lines,
}: {
  tone: "good" | "warn" | "bad";
  mark: string;
  lines: VerdictLine[] | undefined;
}) {
  if (!lines?.length) return null;
  const colour = tone === "good" ? "text-good-700" : tone === "warn" ? "text-warn-700" : "text-bad-700";
  return (
    <ul className="mt-1.5 space-y-1.5">
      {lines.map((line) => (
        <li key={line.label} className="flex gap-2">
          <span aria-hidden="true" className={`mt-px shrink-0 font-mono text-xs ${colour}`}>
            {mark}
          </span>
          <span className="min-w-0">
            <span className="block text-ink-900">{line.label}</span>
            {line.why ? <span className="block text-xs text-ink-600">{line.why}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
