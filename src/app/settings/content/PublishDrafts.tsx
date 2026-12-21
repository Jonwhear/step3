"use client";

/**
 * Publishes every draft that validates, in one press.
 *
 * The gate itself does not move: a case that fails validation stays a draft
 * and is named below. What goes away is the clicking — twenty imported
 * patients were twenty trips through the case page, and that recurs with
 * every batch.
 */

import { useActionState } from "react";
import {
  publishValidDraftsAction,
  type BulkPublishState,
} from "@/app/settings/content/actions";

const initial: BulkPublishState = { status: "idle" };

export function PublishDrafts({
  packId,
  label = "Publish all that validate",
}: {
  /** Limits publishing to one pack; omit for every draft in the library. */
  packId?: string;
  label?: string;
}) {
  const [state, submit, pending] = useActionState(publishValidDraftsAction, initial);

  if (state.status === "done") {
    return (
      <div className="mt-2">
        <p className="text-sm text-ink-800">
          ✓ Published {state.published}.
          {state.blocked?.length
            ? ` ${state.blocked.length} left as draft${state.blocked.length === 1 ? "" : "s"}.`
            : ""}
        </p>
        {state.blocked?.length ? (
          <ul className="mt-1 space-y-0.5">
            {state.blocked.slice(0, 8).map((row) => (
              <li key={row.code} className="text-xs text-warn-700">
                {row.code} — {row.errorCount} validation error
                {row.errorCount === 1 ? "" : "s"}
              </li>
            ))}
            {state.blocked.length > 8 ? (
              <li className="text-xs text-warn-700">
                …and {state.blocked.length - 8} more.
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <form action={submit} className="mt-2">
      {packId ? <input type="hidden" name="packId" value={packId} /> : null}
      <button
        type="submit"
        disabled={pending}
        className="h-10 rounded-lg bg-clinical-600 px-4 text-sm font-semibold text-white disabled:opacity-50"
      >
        {pending ? "Publishing…" : label}
      </button>
    </form>
  );
}
