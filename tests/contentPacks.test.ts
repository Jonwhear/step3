/**
 * Portable content packs, including backward compatibility (spec §42-44, §69).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  CURRENT_PACK_SCHEMA_VERSION,
  exportPack,
  importPack,
  migratePackToCurrent,
  PACK_FORMAT,
  summarisePack,
} from "@/domain/content/packs";
import type {
  ActionDefinitionInput,
  CaseTemplateInput,
  ConceptInput,
  ContentSourceInputContent,
  LabDefinitionInput,
  LearningPointContentInput,
  LectureInput,
} from "@/content/schema";
import { DEMO_PACK_ID } from "@/db/seed";
import { closeTestDb, createTestDb, type TestContext } from "./helpers";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestDb();
});

afterEach(() => closeTestDb(ctx));

/** A minimal but complete case, valid against the authoring schema. */
function samplePackCase(code = "PACK-CASE-001"): CaseTemplateInput {
  return {
    code,
    title: "Imported Test Case",
    specialty: "Internal Medicine",
    topic: "Cardiology",
    primaryDiagnosis: "Test diagnosis",
    handoffScript:
      "This is a synthetic handoff script written purely to exercise the import path end to end.",
    dailySignout: "Synthetic daily sign-out.",
    admissionOpening:
      "A synthetic patient presents for the purpose of exercising the pack import path.",
    concepts: [{ code: "CARD.AF.01", weight: 1 }],
    prompts: [
      {
        stage: "ROUNDS",
        promptText: "What is the next best step in this synthetic case?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "The correct option" },
            { key: "b", text: "An incorrect option" },
          ],
          correctKey: "a",
        },
        correctFeedback: "Correct.",
        incorrectFeedback: "Not quite.",
      },
    ],
  };
}

/**
 * A case carrying one of everything, so the import is checked against the
 * whole authoring shape rather than a header and a single prompt.
 */
function fullPackCase(code = "PACK-FULL-001"): CaseTemplateInput {
  return {
    ...samplePackCase(code),
    findings: [
      {
        category: "VITAL",
        label: "Blood pressure",
        value: "82/50",
        units: "mm Hg",
        initiallyVisible: true,
        clinicalRole: "KEY_POSITIVE",
      },
      {
        category: "HISTORY",
        label: "Chest pain",
        value: "Absent",
        clinicalRole: "KEY_NEGATIVE",
      },
    ],
    labs: [{ labCode: "WBC", value: "14.2", collectedLabel: "Hospital day 1" }],
    imaging: [
      {
        studyName: "Chest radiograph",
        modality: "XRAY",
        impression: "No acute cardiopulmonary process.",
      },
    ],
    problems: [
      {
        label: "Synthetic problem",
        isPrimary: true,
        options: [
          { label: "The appropriate plan item", classification: "REQUIRED" },
          { label: "An unnecessary plan item", classification: "UNNECESSARY" },
        ],
      },
    ],
    actionRules: [
      {
        actionCode: "ORDER_CBC",
        classification: "REQUIRED",
        resultText: "WBC 14.2 K/µL.",
      },
    ],
  };
}

function packV2(cases = [samplePackCase()]) {
  return {
    manifest: {
      format: PACK_FORMAT,
      schemaVersion: 2,
      packId: "custom-test-pack",
      name: "Custom Test Pack",
      version: "1.0.0",
      author: "Tests",
      description: "",
    },
    content: {
      // Typed rather than left to inference: an empty literal infers `never[]`,
      // and a test that then fills one in stops type-checking.
      concepts: [] as ConceptInput[],
      actions: [] as ActionDefinitionInput[],
      labDefinitions: [] as LabDefinitionInput[],
      cases,
      lectures: [] as LectureInput[],
      sources: [] as ContentSourceInputContent[],
      learningPoints: [] as LearningPointContentInput[],
    },
  };
}

/** A v1 pack: the older shape, with none of the v2 collections. */
function packV1() {
  return {
    manifest: {
      format: PACK_FORMAT,
      schemaVersion: 1,
      packId: "legacy-pack",
      name: "Legacy Pack",
      version: "0.9.0",
      author: "Tests",
    },
    content: {
      concepts: [],
      actions: [],
      cases: [samplePackCase("LEGACY-CASE-001")],
      lectures: [],
    },
  };
}

describe("pack migration", () => {
  it("accepts a current-version pack unchanged", () => {
    const result = migratePackToCurrent(packV2());
    expect(result.ok).toBe(true);
    expect(result.pack?.manifest.schemaVersion).toBe(CURRENT_PACK_SCHEMA_VERSION);
    expect(result.notes).toEqual([]);
  });

  it("migrates a version 1 pack forward and says what it did", () => {
    const result = migratePackToCurrent(packV1());

    expect(result.ok).toBe(true);
    expect(result.pack?.manifest.schemaVersion).toBe(CURRENT_PACK_SCHEMA_VERSION);
    expect(result.pack?.content.cases.length).toBe(1);
    // The collections v1 never had are initialised, not invented.
    expect(result.pack?.content.labDefinitions).toEqual([]);
    expect(result.pack?.content.learningPoints).toEqual([]);
    expect(result.notes.length).toBe(1);
    expect(result.notes[0]?.from).toBe(1);
  });

  it("rejects a pack from a newer build with a clear explanation", () => {
    const future = packV2();
    future.manifest.schemaVersion = CURRENT_PACK_SCHEMA_VERSION + 5;

    const result = migratePackToCurrent(future);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/newer than this build/i);
  });

  it("rejects a file that is not a content pack", () => {
    const result = migratePackToCurrent({ manifest: { format: "something-else" } });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not a General Hospital content pack/i);
  });

  it("rejects malformed content rather than importing part of it", () => {
    const broken = packV2();
    // A case with no prompts cannot satisfy the authoring schema.
    (broken.content.cases[0] as { prompts: unknown[] }).prompts = [];

    const result = migratePackToCurrent(broken);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Pack content is invalid/i);
  });
});

describe("pack summary", () => {
  it("counts what would be imported without writing anything", () => {
    const before = ctx.db.select().from(schema.caseTemplate).all().length;
    const inspection = summarisePack(ctx.db, packV2());

    expect(inspection.ok).toBe(true);
    if (!inspection.ok) return;
    expect(inspection.summary.counts.cases).toBe(1);
    expect(ctx.db.select().from(schema.caseTemplate).all().length).toBe(before);
  });

  it("detects a code that already exists", () => {
    const clashing = packV2([samplePackCase("DEMO-CARD-001")]);
    const inspection = summarisePack(ctx.db, clashing);

    expect(inspection.ok).toBe(true);
    if (!inspection.ok) return;
    expect(inspection.summary.conflicts).toContainEqual({
      kind: "case",
      code: "DEMO-CARD-001",
    });
  });
});

describe("pack import", () => {
  it("imports a valid pack", () => {
    const result = importPack(ctx.db, packV2());

    expect(result.ok).toBe(true);
    expect(result.imported.cases).toBe(1);

    const imported = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.code, "PACK-CASE-001"))
      .get();
    expect(imported).toBeTruthy();
    expect(imported?.packId).toBe("custom-test-pack");
  });

  it("imports cases as drafts so unreviewed content never reaches a learner", () => {
    importPack(ctx.db, packV2());
    const imported = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.code, "PACK-CASE-001"))
      .get();

    expect(imported?.status).toBe("DRAFT");
    expect(imported?.reviewStatus).toBe("UNREVIEWED");
  });

  it("imports a migrated v1 pack", () => {
    const result = importPack(ctx.db, packV1());
    expect(result.ok).toBe(true);

    const imported = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.code, "LEGACY-CASE-001"))
      .get();
    expect(imported).toBeTruthy();
  });

  it("writes nothing at all when the pack is malformed", () => {
    const before = ctx.db.select().from(schema.caseTemplate).all().length;
    const packCount = ctx.db.select().from(schema.contentPack).all().length;

    const result = importPack(ctx.db, { manifest: { format: "wrong" }, content: {} });

    expect(result.ok).toBe(false);
    expect(ctx.db.select().from(schema.caseTemplate).all().length).toBe(before);
    expect(ctx.db.select().from(schema.contentPack).all().length).toBe(packCount);
  });

  it("handles a duplicate id safely on re-import", () => {
    importPack(ctx.db, packV2());
    const afterFirst = ctx.db.select().from(schema.caseTemplate).all().length;

    const second = importPack(ctx.db, packV2());
    expect(second.ok).toBe(true);
    // Re-importing updates in place rather than creating a second copy.
    expect(ctx.db.select().from(schema.caseTemplate).all().length).toBe(afterFirst);
  });

  it("does not disturb the demo pack", () => {
    importPack(ctx.db, packV2());

    const demoCases = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.packId, DEMO_PACK_ID))
      .all();
    expect(demoCases.length).toBe(20);
    expect(demoCases.every((c) => c.status === "PUBLISHED")).toBe(true);
  });
});

describe("pack import writes the whole case, not just its header", () => {
  /** Every child row belonging to an imported case, by table. */
  function childrenOf(caseCode: string) {
    const caseId = `case:${caseCode}`;
    const problems = ctx.db
      .select()
      .from(schema.caseProblem)
      .where(eq(schema.caseProblem.caseId, caseId))
      .all();
    return {
      concepts: ctx.db
        .select()
        .from(schema.caseConcept)
        .where(eq(schema.caseConcept.caseId, caseId))
        .all(),
      findings: ctx.db
        .select()
        .from(schema.caseFinding)
        .where(eq(schema.caseFinding.caseId, caseId))
        .all(),
      labs: ctx.db
        .select()
        .from(schema.caseLabResult)
        .where(eq(schema.caseLabResult.caseId, caseId))
        .all(),
      imaging: ctx.db
        .select()
        .from(schema.caseImagingResult)
        .where(eq(schema.caseImagingResult.caseId, caseId))
        .all(),
      problems,
      options: problems.flatMap((p) =>
        ctx.db
          .select()
          .from(schema.caseProblemOption)
          .where(eq(schema.caseProblemOption.problemId, p.id))
          .all(),
      ),
      actionRules: ctx.db
        .select()
        .from(schema.caseActionRule)
        .where(eq(schema.caseActionRule.caseId, caseId))
        .all(),
      prompts: ctx.db
        .select()
        .from(schema.casePrompt)
        .where(eq(schema.casePrompt.caseId, caseId))
        .all(),
    };
  }

  it("writes prompts, so an imported patient is actually playable", () => {
    const result = importPack(ctx.db, packV2([fullPackCase()]));
    expect(result.ok).toBe(true);

    const prompts = childrenOf("PACK-FULL-001").prompts;
    expect(prompts.length).toBe(1);
    expect(prompts[0]?.promptText).toMatch(/next best step/);
    // The answer configuration has to survive, or the prompt cannot be scored.
    expect(JSON.parse(prompts[0]?.answerConfigJson ?? "{}")).toMatchObject({
      kind: "MULTIPLE_CHOICE",
      correctKey: "a",
    });
    expect(result.imported.prompts).toBe(1);
  });

  it("writes the chart: findings, labs, imaging, problems and rules", () => {
    const result = importPack(ctx.db, packV2([fullPackCase()]));
    const children = childrenOf("PACK-FULL-001");

    expect(children.findings.length).toBe(2);
    expect(children.labs.length).toBe(1);
    expect(children.imaging.length).toBe(1);
    expect(children.problems.length).toBe(1);
    expect(children.options.length).toBe(2);
    expect(children.actionRules.length).toBe(1);
    expect(children.concepts.length).toBe(1);

    expect(result.imported).toMatchObject({
      findings: 2,
      labResults: 1,
      imagingStudies: 1,
      problems: 1,
      actionRules: 1,
    });
  });

  it("preserves authored ordering and clinical roles", () => {
    importPack(ctx.db, packV2([fullPackCase()]));
    const findings = childrenOf("PACK-FULL-001").findings.sort(
      (a, b) => a.displayOrder - b.displayOrder,
    );

    expect(findings.map((f) => f.label)).toEqual(["Blood pressure", "Chest pain"]);
    expect(findings.map((f) => f.clinicalRole)).toEqual(["KEY_POSITIVE", "KEY_NEGATIVE"]);
    expect(findings[0]?.initiallyVisible).toBe(true);
    // Unset by the author: the display layer derives the real flag.
    expect(findings[1]?.initiallyVisible).toBe(false);
  });

  it("resolves a lab reference to the central library", () => {
    importPack(ctx.db, packV2([fullPackCase()]));
    const lab = childrenOf("PACK-FULL-001").labs[0];

    expect(lab?.labDefinitionId).toBe("lab:WBC");
    expect(lab?.value).toBe("14.2");
  });

  it("corrects the case header on re-import, not only its title", () => {
    const original = fullPackCase();
    expect(importPack(ctx.db, packV2([original])).ok).toBe(true);

    const corrected = fullPackCase();
    corrected.primaryDiagnosis = "A corrected diagnosis";
    corrected.admissionOpening =
      "A corrected opening line, long enough to satisfy the schema.";
    corrected.careSetting = "CLINIC";
    expect(importPack(ctx.db, packV2([corrected])).ok).toBe(true);

    const row = ctx.db
      .select()
      .from(schema.caseTemplate)
      .where(eq(schema.caseTemplate.code, original.code))
      .get();

    // Shipping a corrected pack has to actually correct the patient; an
    // update that only touched the title would silently drop the fix.
    expect(row?.primaryDiagnosis).toBe("A corrected diagnosis");
    expect(row?.admissionOpening).toBe(corrected.admissionOpening);
    expect(row?.careSetting).toBe("CLINIC");
  });

  it("replaces children on re-import instead of stacking a second chart", () => {
    importPack(ctx.db, packV2([fullPackCase()]));
    const corrected = fullPackCase();
    corrected.findings = (corrected.findings ?? []).slice(0, 1);

    const second = importPack(ctx.db, packV2([corrected]));
    expect(second.ok).toBe(true);

    const children = childrenOf("PACK-FULL-001");
    expect(children.findings.length).toBe(1);
    expect(children.prompts.length).toBe(1);
    expect(children.options.length).toBe(2);
  });

  it("round-trips the demo pack with its prompts intact", () => {
    const exported = exportPack(ctx.db, { packId: DEMO_PACK_ID });
    exported.manifest.packId = "round-trip-pack";
    const source = exported.content.cases.find((c) => c.prompts.length > 0);
    expect(source).toBeTruthy();

    const result = importPack(ctx.db, JSON.parse(JSON.stringify(exported)));
    expect(result.ok).toBe(true);
    expect(result.imported.prompts).toBeGreaterThan(0);
    expect(childrenOf(source!.code).prompts.length).toBe(source!.prompts.length);
  });
});

describe("pack import rejects references it cannot resolve", () => {
  it("names an unknown laboratory code and writes nothing", () => {
    const broken = fullPackCase();
    broken.labs = [{ labCode: "NOT_A_LAB", value: "1", collectedLabel: "" }];

    const before = ctx.db.select().from(schema.caseTemplate).all().length;
    const result = importPack(ctx.db, packV2([broken]));

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/NOT_A_LAB/);
    expect(result.error).toMatch(/laboratory library/i);
    expect(ctx.db.select().from(schema.caseTemplate).all().length).toBe(before);
  });

  it("names an unknown concept code and writes nothing", () => {
    const broken = fullPackCase();
    broken.concepts = [{ code: "NOPE.MISSING.01", weight: 1 }];

    const before = ctx.db.select().from(schema.caseTemplate).all().length;
    const result = importPack(ctx.db, packV2([broken]));

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/NOPE\.MISSING\.01/);
    expect(ctx.db.select().from(schema.caseTemplate).all().length).toBe(before);
  });

  it("accepts a reference that the same pack supplies", () => {
    const pack = packV2([fullPackCase()]);
    pack.content.cases[0]!.concepts = [{ code: "NEW.CONCEPT.01", weight: 1 }];
    pack.content.concepts = [
      {
        code: "NEW.CONCEPT.01",
        name: "A concept arriving with its own pack",
        specialty: "Internal Medicine",
        topic: "Cardiology",
      },
    ];

    const result = importPack(ctx.db, pack);
    expect(result.ok).toBe(true);
    expect(result.imported.concepts).toBe(1);
  });
});

describe("pack import keeps provenance", () => {
  function packWithProvenance() {
    const pack = packV2([fullPackCase()]);
    pack.content.sources = [
      {
        code: "SRC-TEST-001",
        sourceType: "UWORLD",
        title: "Synthetic source for the import test",
        sourceIdentifier: "Item 1",
        fragments: [{ label: "Stem", rawText: "A synthetic question stem." }],
      },
    ];
    pack.content.learningPoints = [
      {
        code: "LP-TEST-001",
        title: "A synthetic teaching point",
        sourceCode: "SRC-TEST-001",
        sourceFragmentIndex: 0,
        caseCodes: ["PACK-FULL-001"],
      },
    ];
    return pack;
  }

  it("imports sources with their fragments", () => {
    const result = importPack(ctx.db, packWithProvenance());
    expect(result.ok).toBe(true);
    expect(result.imported.sources).toBe(1);

    const source = ctx.db
      .select()
      .from(schema.contentSource)
      .where(eq(schema.contentSource.id, "source:SRC-TEST-001"))
      .get();
    expect(source?.sourceType).toBe("UWORLD");
    expect(source?.isDemo).toBe(false);

    const fragments = ctx.db
      .select()
      .from(schema.sourceFragment)
      .where(eq(schema.sourceFragment.contentSourceId, "source:SRC-TEST-001"))
      .all();
    expect(fragments.length).toBe(1);
    expect(fragments[0]?.rawText).toBe("A synthetic question stem.");
  });

  it("links a learning point to its source and to the case that tests it", () => {
    importPack(ctx.db, packWithProvenance());

    const point = ctx.db
      .select()
      .from(schema.learningPoint)
      .where(eq(schema.learningPoint.code, "LP-TEST-001"))
      .get();
    expect(point?.contentSourceId).toBe("source:SRC-TEST-001");
    expect(point?.sourceFragmentId).toBe("frg_source:SRC-TEST-001_0");
    // Imported content is unreviewed here, like the cases it arrives with.
    expect(point?.reviewStatus).toBe("UNREVIEWED");

    const mappings = ctx.db
      .select()
      .from(schema.learningPointMapping)
      .where(eq(schema.learningPointMapping.learningPointId, "lp:LP-TEST-001"))
      .all();
    expect(mappings.some((m) => m.entityType === "CASE")).toBe(true);
    // The prompt mapping is what turns "in a patient" into "actually tested".
    expect(mappings.some((m) => m.entityType === "CASE_PROMPT")).toBe(true);
  });
});

describe("pack export", () => {
  it("exports the builtin pack in the current format", () => {
    const exported = exportPack(ctx.db, { packId: DEMO_PACK_ID });

    expect(exported.manifest.format).toBe(PACK_FORMAT);
    expect(exported.manifest.schemaVersion).toBe(CURRENT_PACK_SCHEMA_VERSION);
    expect(exported.content.cases.length).toBe(20);
  });

  it("round-trips: an export re-imports cleanly", () => {
    const exported = exportPack(ctx.db, { packId: DEMO_PACK_ID });
    // Re-badge it so it does not collide with the builtin pack row.
    exported.manifest.packId = "round-trip-pack";
    exported.manifest.name = "Round Trip";

    const inspection = summarisePack(ctx.db, JSON.parse(JSON.stringify(exported)));
    expect(inspection.ok).toBe(true);
    if (!inspection.ok) return;
    expect(inspection.summary.counts.cases).toBe(20);
  });
});
