"use client";

/**
 * Repairs names that contradict their case.
 *
 * Before names carried a sex they were drawn from a flat pool, so a service
 * built then holds patients whose every stem says "he" above a chart headed
 * Margaret. New patients are named correctly; this fixes the ones already on
 * service. It is asked for rather than automatic, because a patient changing
 * name mid-stay is a surprise the learner should have chosen.
 */

import { useActionState } from "react";
import { renamePatientsAction, type RenameState } from "@/app/actions";
import { Card } from "@/components/ui";

const initial: RenameState = { status: "idle" };

export function RenamePatients() {
  const [state, submit, pending] = useActionState(renamePatientsAction, initial);

  return (
    <Card className="p-4">
      <p className="text-sm font-medium text-ink-800">Names that contradict their case</p>
      <p className="mt-1 text-xs text-ink-500">
        A case written about a man reads wrong under a woman&apos;s name. This
        renames patients on service whose name disagrees with the sex their
        case states, and leaves everyone else alone.
      </p>

      {state.status === "done" ? (
        <div className="mt-3">
          <p className="text-sm text-ink-800">
            ✓ Checked {state.checked}. Renamed {state.renamed?.length ?? 0}.
          </p>
          {state.renamed?.length ? (
            <ul className="mt-1 space-y-0.5">
              {state.renamed.map((row) => (
                <li key={row.from} className="font-mono text-xs text-ink-600">
                  {row.from} → {row.to}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (
        <form action={submit} className="mt-3">
          <button
            type="submit"
            disabled={pending}
            className="h-10 rounded-lg border border-ink-200 px-4 text-sm font-medium text-ink-700 disabled:opacity-50"
          >
            {pending ? "Checking…" : "Check and fix"}
          </button>
        </form>
      )}
    </Card>
  );
}
