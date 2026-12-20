import Link from "next/link";
import { redirect } from "next/navigation";
import { INPATIENT_UNIT } from "@/config/hospital";
import { Card, SectionHeading } from "@/components/ui";
import { AppHeader } from "@/components/layout/AppHeader";
import { PageShell } from "@/components/layout/PageShell";
import { CensusBoard } from "@/components/hospital/CensusBoard";
import { MonitorRail } from "@/components/hospital/MonitorRail";
import { buildProgressSummary } from "@/domain/progress";
import { getPreferences } from "@/domain/settings";
import { loadDailySession } from "@/server/session";
import { db } from "@/server/db";
import { formatCompactDate, formatLongDate } from "@/lib/date";

export const dynamic = "force-dynamic";

/** Home / Service — the central screen. Patients are the interface. */
export default function HomePage() {
  const session = loadDailySession();
  if (!session.onboarded) redirect("/onboarding");

  const progress = buildProgressSummary(db(), session.today);
  const { appearance } = getPreferences(db());
  const skin = appearance.skin;

  const work = [
    {
      href: "/handoff",
      label: "Handoff",
      detail:
        session.pendingHandoff.length > 0
          ? `${session.pendingHandoff.length} new patient${session.pendingHandoff.length === 1 ? "" : "s"}`
          : `${session.panel.length} sign-out${session.panel.length === 1 ? "" : "s"}`,
      urgent: session.pendingHandoff.length > 0,
    },
    {
      href: "/rounds",
      label: "Rounds",
      detail:
        session.roundsDue.length > 0
          ? `${session.roundsDue.length} patient${session.roundsDue.length === 1 ? "" : "s"}`
          : "All seen today",
      urgent: session.roundsDue.length > 0,
    },
    {
      href: "/admissions",
      label: "Admissions",
      detail:
        session.pendingAdmission.length > 0
          ? `${session.pendingAdmission.length} waiting`
          : "None waiting",
      urgent: session.pendingAdmission.length > 0,
    },
  ];

  return (
    <>
      <AppHeader
        subtitle={
          <>
            {/* The full date where it fits; an unambiguous short one where it
                does not, rather than a truncated "Saturday, Septem…". */}
            <span className="hidden sm:inline">{formatLongDate(session.today)}</span>
            <span className="sm:hidden">{formatCompactDate(session.today)}</span>
            {` · ${session.rotation.serviceLabel}`}
          </>
        }
      />
      <PageShell width="wide">
        {session.rotation.isOffService ? (
          <p className="rounded-xl border border-ink-200 bg-ink-50 p-3 text-xs text-ink-500">
            Outside your rotation schedule — general service today.
          </p>
        ) : null}

        {/* --- returning after time away ---------------------------------- */}
        {session.daysAway !== null && session.daysAway >= 2 ? (
          <div className="rounded-xl border border-clinical-200 bg-clinical-50 p-3 text-sm text-clinical-700">
            Welcome back — your service has been re-paced.
          </div>
        ) : null}

        {/* --- today's work, as a strip rather than a stack ---------------- */}
        <nav className="mt-4 grid grid-cols-3 gap-2 first:mt-0">
          {work.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="tap rounded-xl border border-ink-200 bg-surface px-3 py-2.5 shadow-[0_1px_2px_rgba(20,27,38,0.04)]"
            >
              <span className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500">
                {item.label}
              </span>
              <span
                className={`mt-0.5 block text-sm ${
                  item.urgent ? "font-medium text-clinical-600" : "text-ink-400"
                }`}
              >
                {item.detail}
              </span>
            </Link>
          ))}
        </nav>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* --- the service, as the ward ------------------------------------ */}
        <section className="lg:col-span-2">
          {session.emptyServiceReason ? (
            // Spec §66: never an unexplained empty service.
            <>
              <SectionHeading>Your service</SectionHeading>
              <Card className="p-6 text-center">
                <p className="text-sm font-medium text-ink-800">
                  {session.emptyServiceReason.title}
                </p>
                <p className="mx-auto mt-1 max-w-md text-sm text-ink-500">
                  {session.emptyServiceReason.body}
                </p>
                {session.emptyServiceReason.action ? (
                  <Link
                    href={session.emptyServiceReason.action.href}
                    className="mt-4 inline-flex h-11 items-center rounded-lg border border-ink-200 px-4 text-sm font-medium text-ink-700"
                  >
                    {session.emptyServiceReason.action.label}
                  </Link>
                ) : null}
              </Card>
            </>
          ) : (
            (() => {
              const board = {
                beds: session.census,
                offFloor: session.offFloor,
                unitLabel: INPATIENT_UNIT,
                action: (
                  <Link href="/patients" className="text-xs font-medium text-clinical-600">
                    History ›
                  </Link>
                ),
              };
              // The skin chooses the board: the rail is a different shape, not
              // a recolour of the same one.
              return skin === "monitor" ? <MonitorRail {...board} /> : <CensusBoard {...board} />;
            })()
          )}
        </section>

        {/* --- subtle progress -------------------------------------------- */}
        <section>
          <SectionHeading
            action={
              <Link href="/progress" className="text-xs font-medium text-clinical-600">
                Details ›
              </Link>
            }
          >
            Progress
          </SectionHeading>
          <Card className="divide-y divide-ink-100">
            {[
              {
                label: "Patients",
                value: progress.patientsCompleted,
                of: progress.targetPatientCount,
              },
              {
                label: "Concepts",
                value: progress.conceptsIntroduced,
                of: progress.conceptsTotal,
              },
              { label: "Days to Step 3", value: progress.daysUntilStep3, of: null },
            ].map((stat) => (
              <div key={stat.label} className="flex items-baseline justify-between gap-3 px-4 py-2.5">
                <span className="text-sm text-ink-600">{stat.label}</span>
                <span className="font-mono text-sm tabular-nums text-ink-900">
                  {stat.value}
                  {stat.of === null ? null : (
                    <span className="text-ink-400">/{stat.of}</span>
                  )}
                </span>
              </div>
            ))}
            <p className="px-4 py-2.5 text-xs text-ink-500">{progress.pace.label}</p>
          </Card>
        </section>
        </div>
      </PageShell>
    </>
  );
}
