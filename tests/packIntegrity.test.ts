/**
 * What a pack is allowed to assume about the installation it lands in.
 *
 * Nothing. An installation with no demo content is a real configuration — it
 * is what you get when you clear the demo library and import your own — and a
 * pack that quietly relies on the demo seed being present behaves completely
 * differently there. These tests run against an empty database for that
 * reason, because a seeded one hides exactly this class of bug.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { importPack, summarisePack, PACK_FORMAT } from "@/domain/content/packs";
import { listCaseSummaries, publishValidDrafts } from "@/domain/content/cases";
import type {
  ActionDefinitionInput,
  CaseTemplateInput,
  ConceptInput,
  LabDefinitionInput,
  LectureInput,
} from "@/content/schema";
import { closeTestDb, createTestDb, type TestContext } from "./helpers";

let ctx: TestContext;

/** No demo content: every code a pack names must come from the pack itself. */
beforeEach(() => {
  ctx = createTestDb(false);
});

afterEach(() => closeTestDb(ctx));

const CONCEPT: ConceptInput = {
  code: "TEST.CONCEPT.01",
  name: "A synthetic concept",
  specialty: "Internal Medicine",
  topic: "Testing",
  description: "",
  importance: 3,
};

const ACTION: ActionDefinitionInput = {
  actionCode: "ORDER_TEST_PANEL",
  category: "ORDER",
  displayName: "Test panel",
  synonyms: ["test panel"],
};

const LAB: LabDefinitionInput = {
  code: "TESTLAB",
  displayName: "Test analyte",
  units: "mg/dL",
  referenceLow: 1,
  referenceHigh: 2,
  category: "OTHER",
  displayOrder: 0,
};

/** A case that names the action in every place a code can hide. */
function caseNaming(actionCode: string, code = "PACK-ACTIONS-001"): CaseTemplateInput {
  return {
    code,
    title: "A case that references an action",
    specialty: "Internal Medicine",
    topic: "Testing",
    primaryDiagnosis: "Test diagnosis",
    handoffScript: "A synthetic handoff written to exercise reference checking end to end.",
    dailySignout: "Synthetic daily sign-out.",
    admissionOpening: "A synthetic patient admitted to exercise reference checking.",
    concepts: [{ code: CONCEPT.code, weight: 1 }],
    findings: [
      {
        category: "LAB",
        label: "Test panel",
        value: "Pending",
        triggerActionCode: actionCode,
      },
    ],
    actionRules: [
      { actionCode, classification: "REQUIRED", resultText: "The panel is normal." },
    ],
    prompts: [
      {
        stage: "ROUNDS",
        promptText: "Which of these should be ordered this morning?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "The test panel" },
            { key: "b", text: "Nothing" },
          ],
          correctKey: "a",
        },
      },
      {
        stage: "DISCHARGE",
        promptText: "What needs arranging before discharge?",
        responseType: "MULTIPLE_CHOICE",
        answerConfig: {
          kind: "MULTIPLE_CHOICE",
          choices: [
            { key: "a", text: "Follow-up" },
            { key: "b", text: "Nothing" },
          ],
          correctKey: "a",
        },
      },
    ],
  };
}

function pack(content: {
  cases?: CaseTemplateInput[];
  actions?: ActionDefinitionInput[];
  concepts?: ConceptInput[];
  labDefinitions?: LabDefinitionInput[];
  lectures?: LectureInput[];
}) {
  return {
    manifest: {
      format: PACK_FORMAT,
      schemaVersion: 2,
      packId: "integrity-pack",
      name: "Integrity pack",
      version: "1.0.0",
      author: "Tests",
      description: "",
    },
    content: {
      concepts: content.concepts ?? [CONCEPT],
      actions: content.actions ?? [],
      labDefinitions: content.labDefinitions ?? [],
      cases: content.cases ?? [],
      lectures: content.lectures ?? [],
      sources: [],
      learningPoints: [],
    },
  };
}

describe("a pack that names an action it does not carry", () => {
  it("is refused at the door rather than leaving every case broken", () => {
    const result = importPack(ctx.db, pack({ cases: [caseNaming(ACTION.actionCode)] }));

    expect(result.ok).toBe(false);
    expect(result.error).toContain("ORDER_TEST_PANEL");
    expect(result.error).toContain("action library");
    // Nothing partially written.
    expect(ctx.db.select().from(schema.caseTemplate).all()).toHaveLength(0);
  });

  it("says so in the preview, before the confirm button exists", () => {
    const inspection = summarisePack(ctx.db, pack({ cases: [caseNaming(ACTION.actionCode)] }));
    if (!inspection.ok) throw new Error(inspection.error);
    expect(inspection.summary.unresolved.join(" ")).toContain("ORDER_TEST_PANEL");
  });

  it("imports once the pack carries it", () => {
    const result = importPack(
      ctx.db,
      pack({ cases: [caseNaming(ACTION.actionCode)], actions: [ACTION] }),
    );
    expect(result.error ?? null).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.imported.cases).toBe(1);
  });

  it("accepts an action the installation already has", () => {
    importPack(ctx.db, pack({ actions: [ACTION], cases: [] }));
    const result = importPack(ctx.db, pack({ cases: [caseNaming(ACTION.actionCode)] }));
    expect(result.ok).toBe(true);
  });

  it("names each missing code once, not once per use", () => {
    // Three cases, all naming the same two missing actions.
    const cases = ["A", "B", "C"].map((suffix) => {
      const template = caseNaming("MISSING_ONE", `PACK-MULTI-${suffix}`);
      template.actionRules = [
        { actionCode: "MISSING_ONE", classification: "REQUIRED", resultText: "x" },
        { actionCode: "MISSING_TWO", classification: "APPROPRIATE", resultText: "y" },
      ];
      return template;
    });

    const inspection = summarisePack(ctx.db, pack({ cases }));
    if (!inspection.ok) throw new Error(inspection.error);
    expect(inspection.summary.unresolved).toHaveLength(2);
    // …and it says where, so the author can find them.
    expect(inspection.summary.unresolved.join(" ")).toContain("PACK-MULTI-A");
  });
});

describe("codes hiding below the top level", () => {
  it("checks a concept named only by a prompt", () => {
    const template = caseNaming(ACTION.actionCode);
    template.prompts[0]!.conceptCode = "NOWHERE.AT.ALL";

    const result = importPack(ctx.db, pack({ cases: [template], actions: [ACTION] }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("NOWHERE.AT.ALL");
  });

  it("checks an action named only by a plan option", () => {
    const template = caseNaming(ACTION.actionCode);
    template.problems = [
      {
        label: "A problem",
        isPrimary: true,
        options: [
          { label: "Order the hidden thing", classification: "REQUIRED", actionCode: "HIDDEN" },
          { label: "Do nothing", classification: "UNNECESSARY" },
        ],
      },
    ];

    const result = importPack(ctx.db, pack({ cases: [template], actions: [ACTION] }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("HIDDEN");
  });

  it("checks an action named only by an ACTION prompt's options", () => {
    const template = caseNaming(ACTION.actionCode);
    template.prompts[0] = {
      stage: "ROUNDS",
      promptText: "Which of these would you order now?",
      responseType: "ACTION",
      answerConfig: {
        kind: "ACTION",
        options: [ACTION.actionCode, "ORDER_SOMETHING_ELSE"],
        correctActionCodes: [ACTION.actionCode],
      },
    };

    const result = importPack(ctx.db, pack({ cases: [template], actions: [ACTION] }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("ORDER_SOMETHING_ELSE");
  });
});

describe("publishing a batch", () => {
  /** Valid, and one that imports but cannot be published. */
  function twoCases(): CaseTemplateInput[] {
    const good = caseNaming(ACTION.actionCode, "PACK-GOOD-001");
    const bad = caseNaming(ACTION.actionCode, "PACK-BAD-001");
    // A vital with nothing in it: the pack schema accepts the string, the
    // case validator does not accept the case. Imports, cannot be published.
    bad.findings = [
      { category: "VITAL", label: "Blood pressure", value: " ", initiallyVisible: true },
    ];
    return [good, bad];
  }

  it("publishes what validates and leaves the rest named", () => {
    const imported = importPack(
      ctx.db,
      pack({ cases: twoCases(), actions: [ACTION], labDefinitions: [LAB] }),
    );
    expect(imported.ok).toBe(true);

    // Imported content arrives as draft, which is why nothing reaches the
    // service until this runs.
    expect(listCaseSummaries(ctx.db).every((c) => c.status === "DRAFT")).toBe(true);

    const result = publishValidDrafts(ctx.db, { packId: "integrity-pack" });
    expect(result.published).toBe(1);
    expect(result.blocked.map((b) => b.code)).toEqual(["PACK-BAD-001"]);
    expect(result.blocked[0]?.errorCount).toBeGreaterThan(0);

    const byCode = new Map(listCaseSummaries(ctx.db).map((c) => [c.code, c.status]));
    expect(byCode.get("PACK-GOOD-001")).toBe("PUBLISHED");
    expect(byCode.get("PACK-BAD-001")).toBe("DRAFT");
  });

  it("leaves other packs alone when given a pack id", () => {
    importPack(ctx.db, pack({ cases: twoCases(), actions: [ACTION] }));
    const result = publishValidDrafts(ctx.db, { packId: "a-pack-that-does-not-exist" });
    expect(result.published).toBe(0);
    expect(listCaseSummaries(ctx.db).every((c) => c.status === "DRAFT")).toBe(true);
  });
});

describe("importing a lecture", () => {
  const LECTURE: LectureInput = {
    code: "TEST-LECTURE-001",
    title: "A synthetic lecture",
    specialty: "Internal Medicine",
    topic: "Testing",
    lectureType: "CORE_LECTURE",
    summary: "A synthetic summary long enough to satisfy the authoring schema.",
    audioScript: [
      "The first paragraph of a synthetic script, long enough to be accepted.",
      "The second paragraph of a synthetic script, long enough to be accepted.",
    ],
    keyPoints: ["The first key point.", "The second key point."],
    estimatedMinutes: 5,
    conceptCodes: [CONCEPT.code],
  };

  it("writes its body, not just its header", () => {
    const result = importPack(ctx.db, pack({ lectures: [LECTURE] }));
    expect(result.ok).toBe(true);
    expect(result.imported.lectureSections).toBe(2);

    const id = "lecture:TEST-LECTURE-001";
    const sections = ctx.db
      .select()
      .from(schema.lectureSection)
      .where(eq(schema.lectureSection.lectureId, id))
      .all();
    expect(sections.map((s) => s.body)).toEqual(LECTURE.audioScript);

    const links = ctx.db
      .select()
      .from(schema.lectureConcept)
      .where(eq(schema.lectureConcept.lectureId, id))
      .all();
    expect(links.map((l) => l.conceptId)).toEqual([`concept:${CONCEPT.code}`]);
  });

  it("prefers authored sections over the flat script", () => {
    const result = importPack(
      ctx.db,
      pack({
        lectures: [
          {
            ...LECTURE,
            sections: [
              {
                heading: "Mechanism",
                body: "A structured section body, long enough to be accepted.",
              },
            ],
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    const sections = ctx.db
      .select()
      .from(schema.lectureSection)
      .where(eq(schema.lectureSection.lectureId, "lecture:TEST-LECTURE-001"))
      .all();
    expect(sections).toHaveLength(1);
    expect(sections[0]?.heading).toBe("Mechanism");
  });

  it("refuses a lecture whose concept is nowhere", () => {
    const result = importPack(
      ctx.db,
      pack({ lectures: [{ ...LECTURE, conceptCodes: ["NOT.A.CONCEPT"] }] }),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("NOT.A.CONCEPT");
  });
});
