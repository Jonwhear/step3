/**
 * Care setting: content that happens in clinic should read as clinic.
 *
 * The point of the field is not a label. It is that a clinic workup written as
 * an admission — a ward bed, a room number, a hospital day — is clinically
 * false, and the learner reading it would be learning the wrong shape of
 * encounter. These tests pin the behaviour that stops that happening.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { caseTemplateSchema } from "@/content/schema";
import {
  BEDDED_CARE_SETTINGS,
  CARE_SETTINGS,
  encounterDayLabel,
} from "@/domain/constants";
import { listActivePanel } from "@/domain/patients";
import { countAvailableInpatientRooms, reconcilePatientRooms } from "@/domain/rooms";
import { runDailyScheduler } from "@/domain/scheduler";
import { closeTestDb, createTestDb, seedProfile, type TestContext } from "./helpers";

const TODAY = "2026-09-08";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestDb();
  seedProfile(ctx, { studyStartDate: TODAY });
});

afterEach(() => closeTestDb(ctx));

/** Makes every published case a clinic case, so the scheduler must place one. */
function makeEverythingClinic() {
  ctx.handle.sqlite.prepare("UPDATE case_template SET care_setting = 'CLINIC'").run();
}

describe("the field itself", () => {
  it("defaults to an inpatient admission, so existing content is unchanged", () => {
    const parsed = caseTemplateSchema.parse({
      code: "X-001",
      title: "A case authored before the field existed",
      specialty: "Internal Medicine",
      topic: "Cardiology",
      primaryDiagnosis: "Something",
      handoffScript: "A twenty character handoff script, at least.",
      dailySignout: "Ten chars.",
      admissionOpening: "A twenty character admission opening, at least.",
      concepts: [{ code: "DEMO.CONCEPT.01", weight: 1 }],
      prompts: [
        {
          stage: "ROUNDS",
          promptText: "A question?",
          responseType: "MULTIPLE_CHOICE",
          answerConfig: {
            kind: "MULTIPLE_CHOICE",
            choices: [
              { key: "a", text: "One" },
              { key: "b", text: "Two" },
            ],
            correctKey: "a",
          },
        },
      ],
    });
    expect(parsed.careSetting).toBe("INPATIENT");
  });

  it("rejects a setting the app does not model", () => {
    expect(CARE_SETTINGS).toContain("CLINIC");
    expect(CARE_SETTINGS).not.toContain("TELEHEALTH");
  });

  it("counts a clinic visit as a visit, not a hospital day", () => {
    expect(encounterDayLabel("CLINIC", 3)).toBe("Visit 3");
    expect(encounterDayLabel("INPATIENT", 3)).toBe("Hospital day 3");
    expect(encounterDayLabel("ICU", 1)).toBe("Hospital day 1");
  });

  it("beds every setting except clinic", () => {
    expect(BEDDED_CARE_SETTINGS).not.toContain("CLINIC");
    expect(BEDDED_CARE_SETTINGS).toContain("INPATIENT");
  });

  it("is carried by the database with the old default", () => {
    const row = ctx.db.select().from(schema.caseTemplate).limit(1).all()[0];
    expect(row?.careSetting).toBe("INPATIENT");
  });
});

describe("placing a clinic patient", () => {
  it("gives them a clinic slot instead of a ward bed", () => {
    makeEverythingClinic();
    runDailyScheduler(ctx.db, { today: TODAY });

    const panel = listActivePanel(ctx.db);
    expect(panel.length).toBeGreaterThan(0);
    for (const patient of panel) {
      expect(patient.roomId).toBeNull();
      expect(patient.locationType).toBe("CLINIC");
      expect(patient.roomNumber).toMatch(/^Clinic \d+$/);
    }
  });

  it("does not consume a bed somebody admitted would need", () => {
    makeEverythingClinic();
    const before = countAvailableInpatientRooms(ctx.db);

    runDailyScheduler(ctx.db, { today: TODAY });

    expect(countAvailableInpatientRooms(ctx.db)).toBe(before);
    expect(listActivePanel(ctx.db).length).toBeGreaterThan(0);
  });

  it("numbers slots so two patients are never in the same one", () => {
    makeEverythingClinic();
    runDailyScheduler(ctx.db, { today: TODAY });

    const slots = listActivePanel(ctx.db).map((p) => p.roomNumber);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it("is not handed a ward bed by the room backfill", () => {
    // The backfill exists for V1 patients that predate the floor map. It must
    // not quietly admit a clinic patient to make the data look tidy.
    makeEverythingClinic();
    runDailyScheduler(ctx.db, { today: TODAY });

    expect(reconcilePatientRooms(ctx.db)).toBe(0);
    for (const patient of listActivePanel(ctx.db)) {
      expect(patient.roomId).toBeNull();
      expect(patient.roomNumber).toMatch(/^Clinic \d+$/);
    }
  });

  it("still puts an inpatient case in a bed", () => {
    runDailyScheduler(ctx.db, { today: TODAY });
    const panel = listActivePanel(ctx.db);
    expect(panel.length).toBeGreaterThan(0);
    for (const patient of panel) {
      expect(patient.roomId).not.toBeNull();
      expect(patient.locationType).toBe("INPATIENT");
    }
  });
});

describe("care setting survives a pack round trip", () => {
  it("is exported and imported rather than reset to the default", async () => {
    const { exportPack, importPack } = await import("@/domain/content/packs");
    const { DEMO_PACK_ID } = await import("@/db/seed");

    const target = ctx.db.select().from(schema.caseTemplate).limit(1).all()[0];
    if (!target) throw new Error("fixture: no case seeded");
    ctx.db
      .update(schema.caseTemplate)
      .set({ careSetting: "CLINIC", packId: DEMO_PACK_ID })
      .where(eq(schema.caseTemplate.id, target.id))
      .run();

    const pack = exportPack(ctx.db, { packId: DEMO_PACK_ID });
    const exported = pack.content.cases.find((c) => c.code === target.code);
    expect(exported?.careSetting).toBe("CLINIC");

    // Wipe the setting, then re-import the pack over it.
    ctx.db
      .update(schema.caseTemplate)
      .set({ careSetting: "INPATIENT" })
      .where(eq(schema.caseTemplate.id, target.id))
      .run();

    const result = importPack(ctx.db, pack);
    expect(result.ok).toBe(true);

    const reloaded = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.id, target.id))
      .get();
    expect(reloaded?.careSetting).toBe("CLINIC");
  });
});
