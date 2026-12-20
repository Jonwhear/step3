/**
 * The monitor rail (spec V4) — the board as a bedside instrument.
 *
 * Three ideas carry it, and they are the reasons this won over a grid of
 * cards:
 *
 *  - **The numbers are on the board.** An app whose job is noticing an
 *    abnormal value should not keep the values one tap away. Vitals sit on
 *    the row, flagged against the central ranges, and nothing else on the
 *    screen is allowed to be amber.
 *  - **State lives on the left edge.** A glance down the rail tells you who
 *    needs you without reading a word, which is what a central station is
 *    for and what a row of badges never achieves.
 *  - **Density over decoration.** No cards, no radius, no shadow — hairlines
 *    and a tabular grid, so twenty patients read as easily as six.
 *
 * Empty beds are one quiet line at the bottom rather than ten boxes of
 * nothing.
 */

import Link from "next/link";
import { SectionHeading } from "@/components/ui";
import { encounterDayLabel } from "@/domain/constants";
import type { CensusBed } from "@/domain/rooms";
import type { PanelPatient, PanelVital } from "@/server/session";

/** The edge colour is the state. Settled patients get the quietest line. */
function edgeClass(patient: PanelPatient): string {
  if (patient.roundsDueToday) return "bg-warn-700";
  if (patient.state === "PENDING_HANDOFF" || patient.state === "PENDING_ADMISSION") {
    return "bg-clinical-600";
  }
  if (patient.state === "DISCHARGE_ELIGIBLE") return "bg-good-700";
  return "bg-ink-300";
}

function stateWord(patient: PanelPatient): string {
  if (patient.roundsDueToday) return "rounds due";
  if (patient.state === "PENDING_ADMISSION") return "admission waiting";
  if (patient.state === "PENDING_HANDOFF") {
    return patient.careSetting === "CLINIC" ? "new referral" : "new overnight";
  }
  if (patient.state === "DISCHARGE_ELIGIBLE") return "discharge ready";
  return "seen today";
}

const FLAG_CLASS: Record<PanelVital["flag"], string> = {
  NORMAL: "text-ink-800",
  LOW: "text-warn-700",
  HIGH: "text-warn-700",
  CRITICAL_LOW: "text-bad-700",
  CRITICAL_HIGH: "text-bad-700",
};

function Vitals({ vitals }: { vitals: PanelVital[] }) {
  if (vitals.length === 0) return null;
  return (
    <span className="flex shrink-0 items-baseline gap-3 sm:gap-4">
      {vitals.map((vital, index) => (
        <span
          key={vital.short}
          /* Two readings fit a phone; the third waits for the room. */
          className={`text-right ${index > 1 ? "hidden sm:block" : ""}`}
        >
          <span
            className={`block text-sm leading-tight tabular-nums ${FLAG_CLASS[vital.flag]}`}
          >
            {vital.value}
          </span>
          <span className="block text-[9px] uppercase tracking-[0.12em] text-ink-400">
            {vital.short}
          </span>
        </span>
      ))}
    </span>
  );
}

function Row({ roomNumber, patient }: { roomNumber: string; patient: PanelPatient }) {
  return (
    <li>
      <Link
        href={`/patients/${patient.id}`}
        className="tap flex items-center gap-3 border-b border-ink-100 py-2.5 pl-3 transition-colors hover:bg-surface-muted"
      >
        <span
          aria-hidden="true"
          className={`-ml-3 h-10 w-[3px] shrink-0 ${edgeClass(patient)}`}
        />
        <span className="w-12 shrink-0 text-sm tabular-nums text-ink-600">{roomNumber}</span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-ink-900">{patient.patientName}</span>
          <span className="block truncate text-[10px] uppercase tracking-[0.08em] text-ink-500">
            {patient.diagnosis ?? "Undifferentiated — workup pending"} ·{" "}
            {encounterDayLabel(patient.careSetting, patient.hospitalDay)} · {stateWord(patient)}
          </span>
        </span>

        <Vitals vitals={patient.vitals} />
      </Link>
    </li>
  );
}

export function MonitorRail({
  beds,
  offFloor,
  unitLabel,
  action,
}: {
  beds: readonly CensusBed<PanelPatient>[];
  offFloor: readonly PanelPatient[];
  unitLabel: string;
  action?: React.ReactNode;
}) {
  const occupied = beds.filter((bed) => bed.patient !== null);
  const open = beds.filter((bed) => bed.patient === null);
  const due = occupied.filter((bed) => bed.patient?.roundsDueToday).length;

  return (
    <div>
      <SectionHeading action={action}>
        {unitLabel} · {occupied.length}/{beds.length} occupied
        {due > 0 ? ` · ${due} due` : ""}
      </SectionHeading>

      <div className="border-y border-ink-200 bg-surface">
        <ul>
          {occupied.map((bed) =>
            bed.patient ? (
              <Row key={bed.roomId} roomNumber={bed.roomNumber} patient={bed.patient} />
            ) : null,
          )}
          {offFloor.map((patient) => (
            <Row key={patient.id} roomNumber={patient.roomNumber} patient={patient} />
          ))}
        </ul>

        {open.length > 0 ? (
          <p className="px-3 py-2 text-[10px] uppercase tracking-[0.12em] text-ink-400">
            {open.length} vacant — {open.map((bed) => bed.roomNumber).join(" ")}
          </p>
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] uppercase tracking-[0.1em] text-ink-400">
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2 bg-warn-700" />
          rounds due
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2 bg-clinical-600" />
          new
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2 bg-good-700" />
          discharge ready
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2 bg-ink-300" />
          settled
        </span>
      </div>
    </div>
  );
}
