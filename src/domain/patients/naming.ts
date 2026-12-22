/**
 * Naming a synthetic patient.
 *
 * One picker, because there were three — the scheduler, the bootstrap and the
 * emergency department each had their own copy of the same loop, and fixing
 * one of them would have left the other two naming patients against their own
 * case's prose.
 *
 * The name matches the case's sex, and its age band where the case states one.
 * It is deterministic in the seed, so the same profile on the same date always
 * produces the same roster, and it never collides with a name already on
 * service.
 */

import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import { DEMO_PATIENT_NAMES, nameCandidates } from "@/content/demo/patientNames";
import { seededUnit } from "@/lib/seededRandom";
import type { IsoDate } from "@/lib/date";
import { USER_ID } from "@/domain/profile";

export interface NameRequest {
  caseId: string;
  today: IsoDate;
  /** Names already taken on this service. The chosen name is added to it. */
  used: Set<string>;
  /** Distinguishes the schedulers' seeds from one another, as before. */
  salt: string;
  userId: string;
}

/**
 * A name for a patient of this case, or "Patient" if every pool is exhausted —
 * which cannot happen with a service smaller than the roster.
 */
export function pickPatientName(db: Db, request: NameRequest): string {
  const template = db
    .select({
      patientSex: t.caseTemplate.patientSex,
      patientAgeYears: t.caseTemplate.patientAgeYears,
    })
    .from(t.caseTemplate)
    .where(eq(t.caseTemplate.id, request.caseId))
    .get();

  const base = seededUnit(request.userId, request.today, request.caseId, request.salt);

  for (const pool of nameCandidates(template?.patientSex, template?.patientAgeYears)) {
    const start = Math.floor(base * pool.length);
    for (let offset = 0; offset < pool.length; offset += 1) {
      const candidate = pool[(start + offset) % pool.length];
      if (!candidate || request.used.has(candidate.name)) continue;
      request.used.add(candidate.name);
      return candidate.name;
    }
  }

  return "Patient";
}

export interface RenameResult {
  renamed: { from: string; to: string }[];
  checked: number;
}

/**
 * Renames patients whose name contradicts their case.
 *
 * A repair, not a routine: names were assigned from a flat pool before they
 * carried a sex, so a service built then can hold a Margaret whose every stem
 * says "he". Nothing identifies a patient by name — the chart, the plan and
 * the record are all keyed by id — so a rename is safe, but it is still a
 * surprise mid-stay, which is why it is something the learner asks for rather
 * than something that happens to them.
 */
export function renameMismatchedPatients(db: Db, today: IsoDate): RenameResult {
  const patients = db
    .select()
    .from(t.patientInstance)
    .where(eq(t.patientInstance.userId, USER_ID))
    .all()
    .filter((p) => p.state !== "DISCHARGED" && p.state !== "ARCHIVED");

  const used = new Set(patients.map((p) => p.patientName));
  const result: RenameResult = { renamed: [], checked: patients.length };

  for (const patient of patients) {
    const template = db
      .select({ patientSex: t.caseTemplate.patientSex })
      .from(t.caseTemplate)
      .where(eq(t.caseTemplate.id, patient.caseId))
      .get();
    const sex = template?.patientSex;
    if (sex !== "M" && sex !== "F") continue;

    const current = DEMO_PATIENT_NAMES.find((n) => n.name === patient.patientName);
    // A name we do not recognise was not ours to choose, so it is not ours
    // to change either.
    if (!current || current.sex === sex) continue;

    used.delete(patient.patientName);
    const replacement = pickPatientName(db, {
      caseId: patient.caseId,
      today,
      used,
      salt: "repair",
      userId: USER_ID,
    });
    if (replacement === "Patient") {
      used.add(patient.patientName);
      continue;
    }

    db.update(t.patientInstance)
      .set({ patientName: replacement })
      .where(eq(t.patientInstance.id, patient.id))
      .run();
    result.renamed.push({ from: patient.patientName, to: replacement });
  }

  return result;
}
