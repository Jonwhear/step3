import Link from "next/link";
import { AppHeader } from "@/components/layout/AppHeader";
import { PageShell } from "@/components/layout/PageShell";
import { Badge, Card, Disclosure, ProgressBar, SectionHeading } from "@/components/ui";
import {
  buildCoverageTotals,
  buildDifficultyMix,
  describeLearningPointCoverage,
  listLearningPoints,
} from "@/domain/content/provenance";
import {
  refreshCoverageAction,
  setLearningPointReviewAction,
} from "@/app/settings/content/actions";
import { db } from "@/server/db";

export const dynamic = "force-dynamic";

/**
 * Content coverage audit (spec §10, §45).
 *
 * For every learning point: where it came from, which patients test it, which
 * lectures teach it, and whether a human has checked it. The question it
 * exists to answer is "what did consolidation quietly drop?" — so the unmapped
 * points are the point of the page, and they are listed first.
 */
export default async function CoveragePage() {
  const database = db();
  const totals = buildCoverageTotals(database);
  const mix = buildDifficultyMix(database);

  const points = listLearningPoints(database)
    .map((point) => describeLearningPointCoverage(database, point.id))
    .filter((row): row is NonNullable<typeof row> => row !== null);

  // Unmapped first: an audit that buries its findings below the good news is
  // not doing its job.
  const rank = (status: string) =>
    status === "UNPROCESSED" ? 0 : status === "PARTIALLY_MAPPED" ? 1 : status === "EXCLUDED" ? 3 : 2;
  points.sort(
    (a, b) =>
      rank(a.point.status) - rank(b.point.status) || a.point.code.localeCompare(b.point.code),
  );

  return (
    <>
      <AppHeader subtitle="Coverage audit" />
      <PageShell>
        <Link href="/settings/content" className="text-xs font-medium text-clinical-600">
          ‹ Content library
        </Link>
        <h1 className="mt-3 text-lg font-semibold text-ink-900">Content coverage audit</h1>
        <p className="mt-1 text-sm text-ink-500">
          Where each learning point came from, and where it is actually tested.
          A point nothing maps to is a point the library teaches nowhere.
        </p>

        {/* --------------------------- question mix --------------------------- */}
        {mix.total > 0 ? (
          <section className="mt-4">
            <SectionHeading>Question difficulty, as authored</SectionHeading>
            <Card className="p-4">
              <div className="flex items-end gap-1.5">
                {mix.levels.map((count, index) => {
                  const tallest = Math.max(...mix.levels, 1);
                  return (
                    <div key={index} className="flex-1 text-center">
                      <div
                        className="mx-auto w-full rounded-t bg-clinical-500"
                        style={{ height: `${Math.round((count / tallest) * 72) + 2}px` }}
                        aria-hidden="true"
                      />
                      <p className="mt-1 font-mono text-[11px] tabular-nums text-ink-700">
                        {count}
                      </p>
                      <p className="font-mono text-[10px] text-ink-400">{index + 1}</p>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 border-t border-ink-100 pt-2 text-xs text-ink-500">
                {mix.total} question{mix.total === 1 ? "" : "s"}
                {mix.untagged > 0 ? (
                  <>
                    {" · "}
                    {mix.untagged} untagged, treated as 3
                  </>
                ) : null}
                . A bank that is all one level is a bank you outgrow.
              </p>
            </Card>
          </section>
        ) : null}

        {/* ------------------------------ totals ------------------------------ */}
        <section className="mt-4">
          <SectionHeading>Across {totals.total} learning points</SectionHeading>
          <Card className="space-y-4 p-4">
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-ink-700">Reachable through a patient</span>
                <span className="text-sm font-semibold tabular-nums text-ink-900">
                  {totals.patientCoveragePercent}%
                </span>
              </div>
              <div className="mt-1">
                <ProgressBar
                  percent={totals.patientCoveragePercent}
                  label="Patient coverage"
                />
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-ink-700">Reachable through a lecture</span>
                <span className="text-sm font-semibold tabular-nums text-ink-900">
                  {totals.lectureCoveragePercent}%
                </span>
              </div>
              <div className="mt-1">
                <ProgressBar
                  percent={totals.lectureCoveragePercent}
                  label="Lecture coverage"
                />
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-ink-100 pt-3 text-sm sm:grid-cols-3">
              {[
                ["Fully mapped", totals.fullyMapped],
                ["Partially mapped", totals.partiallyMapped],
                ["Unmapped", totals.unmapped],
                ["Excluded", totals.excluded],
                ["Reviewed", totals.reviewed],
                ["Needs correction", totals.needsCorrection],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex justify-between gap-3">
                  <dt className="text-ink-500">{label}</dt>
                  <dd className="tabular-nums text-ink-900">{value}</dd>
                </div>
              ))}
            </dl>

            <form action={refreshCoverageAction} className="border-t border-ink-100 pt-3">
              <button
                type="submit"
                className="h-11 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700"
              >
                Recompute mapping status
              </button>
              <p className="mt-1.5 text-center text-xs text-ink-400">
                Re-derives each point&apos;s status from the mappings that exist now.
              </p>
            </form>
          </Card>
        </section>

        {/* ------------------------------ the points -------------------------- */}
        <section className="mt-6">
          <SectionHeading>Every point, unmapped first</SectionHeading>
          {points.length === 0 ? (
            <Card className="p-4">
              <p className="text-sm text-ink-500">
                No learning points have been extracted yet. They arrive with a
                content pack, or are authored alongside a source.
              </p>
            </Card>
          ) : (
            <div className="space-y-2">
              {points.map(({ point, source, fragmentLabel, cases, lectures, testedBy }) => {
                const unmapped = cases.length === 0 && lectures.length === 0;
                return (
                  <Card key={point.id} className="overflow-hidden">
                    <div className="flex items-start justify-between gap-3 border-b border-ink-200 bg-surface-muted px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink-900">{point.title}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-ink-400">
                          {point.code}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1">
                        {point.status === "EXCLUDED" ? (
                          <Badge tone="neutral">Excluded</Badge>
                        ) : unmapped ? (
                          <Badge tone="warn">Tested nowhere</Badge>
                        ) : (
                          <Badge tone="good">
                            {cases.length + lectures.length} mapping
                            {cases.length + lectures.length === 1 ? "" : "s"}
                          </Badge>
                        )}
                        {point.reviewStatus === "REVIEWED" ? (
                          <Badge tone="good">Reviewed</Badge>
                        ) : point.reviewStatus === "NEEDS_CORRECTION" ? (
                          <Badge tone="bad">Needs correction</Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className="space-y-2 px-4 py-3">
                      <p className="text-xs text-ink-500">
                        <span className="font-medium text-ink-600">From:</span>{" "}
                        {source
                          ? [source.title, source.identifier, source.section, fragmentLabel]
                              .filter(Boolean)
                              .join(" · ")
                          : "no source recorded"}
                      </p>

                      <p className="text-xs text-ink-500">
                        <span className="font-medium text-ink-600">Patients:</span>{" "}
                        {cases.length > 0
                          ? cases.map((c) => c.code).join(", ")
                          : "none — this point is not tested by any patient"}
                      </p>

                      <p className="text-xs text-ink-500">
                        <span className="font-medium text-ink-600">Lectures:</span>{" "}
                        {lectures.length > 0
                          ? lectures.map((l) => l.code).join(", ")
                          : "none"}
                      </p>

                      {testedBy.length > 0 ? (
                        <Disclosure summary={`How it is tested (${testedBy.length})`}>
                          <ul className="space-y-0.5">
                            {testedBy.map((entry) => (
                              <li key={entry} className="text-xs text-ink-600">
                                {entry}
                              </li>
                            ))}
                          </ul>
                        </Disclosure>
                      ) : null}

                      {cases.length > 0 ? (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {cases.map((c) => (
                            <Link
                              key={c.id}
                              href={`/settings/content/cases/${c.id}`}
                              className="tap inline-flex h-8 items-center rounded-md border border-ink-200 px-2 text-xs text-ink-700"
                            >
                              {c.title}
                            </Link>
                          ))}
                        </div>
                      ) : null}

                      <form
                        action={setLearningPointReviewAction}
                        className="flex gap-2 border-t border-ink-100 pt-2"
                      >
                        <input type="hidden" name="pointId" value={point.id} />
                        <button
                          type="submit"
                          name="reviewStatus"
                          value="REVIEWED"
                          className="tap h-8 flex-1 rounded-md border border-ink-200 text-xs font-medium text-ink-700"
                        >
                          Mark reviewed
                        </button>
                        <button
                          type="submit"
                          name="reviewStatus"
                          value="NEEDS_CORRECTION"
                          className="tap h-8 flex-1 rounded-md border border-ink-200 text-xs font-medium text-ink-700"
                        >
                          Needs correction
                        </button>
                      </form>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      </PageShell>
    </>
  );
}
