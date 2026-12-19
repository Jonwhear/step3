"use client";

/**
 * Backups, where the learner can see them.
 *
 * Progress is only as safe as the person's confidence that it is safe, so the
 * point of this card is less the button than the list underneath it: seeing
 * fourteen dated snapshots is what tells you nothing has quietly stopped
 * working.
 */

import { useActionState } from "react";
import { backUpNowAction, type BackupActionState } from "@/app/settings/actions";

const idle: BackupActionState = { status: "idle" };

export function BackupControls({ lastBackup }: { lastBackup: string | null }) {
  const [state, action, pending] = useActionState(backUpNowAction, idle);

  return (
    <form action={action}>
      <button
        type="submit"
        disabled={pending}
        className="h-11 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700 disabled:opacity-50"
      >
        {pending ? "Backing up…" : "Back up now"}
      </button>

      {state.status === "done" ? (
        <p className="mt-2 text-xs text-good-700">Saved {state.name}.</p>
      ) : state.status === "error" ? (
        <p className="mt-2 text-xs text-bad-700">{state.error}</p>
      ) : lastBackup ? (
        <p className="mt-2 text-xs text-ink-400">
          A backup is taken automatically the first time you open the app each
          day. Last one: {lastBackup}.
        </p>
      ) : (
        <p className="mt-2 text-xs text-ink-400">
          A backup is taken automatically the first time you open the app each
          day.
        </p>
      )}
    </form>
  );
}
