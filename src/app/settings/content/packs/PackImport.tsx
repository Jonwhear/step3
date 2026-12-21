"use client";

/**
 * Pack import (spec §43).
 *
 * Two explicit steps — inspect, then confirm — because a pack that silently
 * rewrote the library would be very hard to undo. The inspect step writes
 * nothing; the confirm step is a single transaction.
 *
 * A pack arrives as a file, so you can drop one here or pick one. Pasting
 * still works and is still the same field underneath: the file is read in the
 * browser and its text goes into the textarea, so there is one code path to
 * the server rather than two.
 */

import Link from "next/link";
import { useActionState, useRef, useState } from "react";
import {
  confirmPackImportAction,
  inspectPackAction,
  type PackImportState,
} from "@/app/settings/content/actions";
import { PublishDrafts } from "@/app/settings/content/PublishDrafts";
import { Badge, Card } from "@/components/ui";

const idle: PackImportState = { status: "idle" };

export function PackImport() {
  const [inspectState, inspectAction, inspecting] = useActionState(inspectPackAction, idle);
  const [importState, importAction, importing] = useActionState(confirmPackImportAction, idle);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);

  /** Reads a dropped or chosen file into the field, then checks it. */
  const loadFile = async (file: File) => {
    setReadError(null);
    if (!/\.json$/i.test(file.name)) {
      setReadError(`${file.name} is not a .json file.`);
      return;
    }
    try {
      const text = await file.text();
      if (textarea.current) textarea.current.value = text;
      setFileName(file.name);
      // Checking is read-only, so there is no reason to make them press it.
      formRef.current?.requestSubmit();
    } catch (cause) {
      setReadError(
        `Could not read ${file.name}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
    }
  };

  if (importState.status === "imported") {
    const cases = importState.imported?.cases ?? 0;
    return (
      <Card className="p-4">
        <p className="text-sm font-medium text-good-700">Import complete.</p>
        <ul className="mt-2 space-y-0.5">
          {Object.entries(importState.imported ?? {}).map(([kind, count]) => (
            <li key={kind} className="text-sm text-ink-700">
              {count} {kind}
            </li>
          ))}
        </ul>

        {/* The thing that was missing: importing twenty patients and finding
            an empty service, with nothing on this screen connecting the two. */}
        {cases > 0 ? (
          <div className="mt-3 rounded-lg border border-warn-200 bg-warn-50 p-3">
            <p className="text-sm text-warn-700">
              {cases} case{cases === 1 ? "" : "s"} imported as draft
              {cases === 1 ? "" : "s"}. A draft is invisible to the scheduler, so
              nothing reaches your service until it is published.
            </p>
            <PublishDrafts packId={importState.packId} />
          </div>
        ) : null}

        <Link
          href="/settings/content"
          className="mt-3 inline-block text-xs font-medium text-clinical-600"
        >
          Content library ›
        </Link>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <form action={inspectAction} ref={formRef}>
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file) void loadFile(file);
            }}
            className={`rounded-lg border-2 border-dashed p-4 text-center transition-colors ${
              dragging
                ? "border-clinical-500 bg-clinical-50"
                : "border-ink-200 bg-surface-muted"
            }`}
          >
            <p className="text-sm text-ink-700">
              {fileName ? `Loaded ${fileName}` : "Drop a pack file here"}
            </p>
            <label className="mt-1 inline-block cursor-pointer text-xs font-medium text-clinical-600">
              or choose a .json file
              <input
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void loadFile(file);
                }}
              />
            </label>
          </div>

          {readError ? (
            <p className="mt-2 text-xs text-bad-700">{readError}</p>
          ) : null}

          <details className="mt-3">
            <summary className="cursor-pointer list-none text-xs font-medium text-ink-500">
              or paste the JSON instead
            </summary>
            <textarea
              ref={textarea}
              name="payload"
              rows={8}
              defaultValue={inspectState.payload}
              placeholder='{"manifest": {"format": "general-hospital-content-pack", ...}, "content": {...}}'
              className="mt-1 w-full rounded-lg border border-ink-200 bg-surface px-3 py-2 font-mono text-xs text-ink-900"
            />
          </details>

          <button
            type="submit"
            disabled={inspecting}
            className="mt-2 h-11 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700 disabled:opacity-50"
          >
            {inspecting ? "Checking…" : "Check pack"}
          </button>
        </form>

        {inspectState.error ? (
          <p className="mt-3 rounded-lg border border-bad-200 bg-bad-50 p-3 text-sm text-bad-700">
            {inspectState.error}
          </p>
        ) : null}
        {importState.error ? (
          <p className="mt-3 rounded-lg border border-bad-200 bg-bad-50 p-3 text-sm text-bad-700">
            {importState.error}
          </p>
        ) : null}
      </Card>

      {inspectState.status === "inspected" && inspectState.summary ? (
        <Card className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-ink-900">
                {inspectState.summary.name}
              </p>
              <p className="mt-0.5 text-xs text-ink-400">
                v{inspectState.summary.version}
                {inspectState.summary.author ? ` · ${inspectState.summary.author}` : ""}
              </p>
            </div>
            <Badge tone={inspectState.summary.unresolved.length > 0 ? "bad" : "good"}>
              {inspectState.summary.unresolved.length > 0 ? "Cannot import" : "Compatible"}
            </Badge>
          </div>

          <dl className="mt-3 space-y-1 border-t border-ink-100 pt-3 text-sm">
            {Object.entries(inspectState.summary.counts).map(([kind, count]) => (
              <div key={kind} className="flex justify-between gap-4">
                <dt className="text-ink-600">{kind}</dt>
                <dd className="tabular-nums text-ink-900">{count}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-4 border-t border-ink-100 pt-1">
              <dt className="text-ink-600">Schema version</dt>
              <dd className="tabular-nums text-ink-900">
                {inspectState.summary.schemaVersion}
              </dd>
            </div>
          </dl>

          {inspectState.summary.migrationNotes.length > 0 ? (
            <div className="mt-3 rounded-lg border border-clinical-200 bg-clinical-50 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-clinical-700">
                Migrated from an older format
              </p>
              <ul className="mt-1 space-y-0.5">
                {inspectState.summary.migrationNotes.map((note) => (
                  <li key={note} className="text-xs text-clinical-700">
                    {note}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Said before the button, not after it: a pack that names an action
              it does not carry imports into cases that all fail validation,
              and that is not obvious from a success message. */}
          {inspectState.summary.unresolved.length > 0 ? (
            <div className="mt-3 rounded-lg border border-bad-200 bg-bad-50 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-bad-700">
                {inspectState.summary.unresolved.length} unresolved reference
                {inspectState.summary.unresolved.length === 1 ? "" : "s"}
              </p>
              <ul className="mt-1 space-y-0.5">
                {inspectState.summary.unresolved.slice(0, 10).map((problem) => (
                  <li key={problem} className="text-xs text-bad-700">
                    {problem}
                  </li>
                ))}
              </ul>
              {inspectState.summary.unresolved.length > 10 ? (
                <p className="mt-1 text-xs text-bad-700">
                  …and {inspectState.summary.unresolved.length - 10} more.
                </p>
              ) : null}
              <p className="mt-2 text-xs text-bad-700">
                The pack must carry these, or they must already be installed.
                Nothing will be imported until it does.
              </p>
            </div>
          ) : null}

          {inspectState.summary.conflicts.length > 0 ? (
            <div className="mt-3 rounded-lg border border-warn-200 bg-warn-50 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-warn-700">
                {inspectState.summary.conflicts.length} conflict
                {inspectState.summary.conflicts.length === 1 ? "" : "s"} with existing content
              </p>
              <ul className="mt-1 space-y-0.5">
                {inspectState.summary.conflicts.slice(0, 10).map((conflict) => (
                  <li
                    key={`${conflict.kind}:${conflict.code}`}
                    className="text-xs text-warn-700"
                  >
                    {conflict.kind} {conflict.code} already exists
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <form action={importAction} className="mt-4">
            <input type="hidden" name="payload" value={inspectState.payload ?? ""} />
            <button
              type="submit"
              disabled={importing || inspectState.summary.unresolved.length > 0}
              className="h-12 w-full rounded-lg bg-clinical-600 text-sm font-semibold text-white disabled:opacity-50"
            >
              {importing ? "Importing…" : "Confirm import"}
            </button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
