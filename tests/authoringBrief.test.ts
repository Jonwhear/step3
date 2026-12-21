/**
 * The authoring brief, checked against the schema it describes.
 *
 * `docs/authoring-a-patient.md` is handed to whoever (or whatever) writes case
 * content, so a mistake in it costs a round trip for every patient authored
 * from it. These tests keep it honest: the worked example really does import,
 * and the enum tables really do match the code.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contentPackSchema } from "@/domain/content/packs";
import { casePromptSchema, caseTemplateSchema } from "@/content/schema";
import {
  CARE_SETTINGS,
  CASE_STAGES,
  CLASSIFICATIONS,
  FINDING_CATEGORIES,
  RESPONSE_TYPES,
} from "@/domain/constants";
import { CONTENT_SPECIALTIES } from "@/config/app";

const BRIEF = readFileSync("docs/authoring-a-patient.md", "utf8");

/** The brief's worked example, assembled from its fragments. */
const EXAMPLE_PACK = {
  manifest: {
    format: "general-hospital-content-pack",
    schemaVersion: 2,
    packId: "neuro-pack-001",
    name: "Neurology patients",
    version: "1.0.0",
    author: "",
    description: "",
  },
  content: {
    concepts: [
      {
        code: "NEURO.STROKE.01",
        name: "Acute ischaemic stroke management",
        specialty: "Neurology",
        topic: "Stroke",
        importance: 5,
      },
    ],
    actions: [
      {
        actionCode: "ORDER_CT_HEAD",
        category: "ORDER",
        displayName: "CT head without contrast",
        synonyms: ["ct head", "head ct", "noncon head ct"],
      },
    ],
    labDefinitions: [
      {
        code: "GLUCOSE",
        displayName: "Glucose",
        units: "mg/dL",
        referenceLow: 70,
        referenceHigh: 100,
        category: "BMP",
      },
    ],
    cases: [
      {
        code: "NEURO-001",
        title: "Acute Ischaemic Stroke",
        specialty: "Neurology",
        topic: "Stroke",
        primaryDiagnosis: "Acute ischaemic stroke in the left MCA territory",
        difficulty: 3,
        step3Importance: 5,
        handoffScript:
          "Next is a 72-year-old woman who woke with right-sided weakness and aphasia…",
        dailySignout:
          "Day 2 post-stroke, on aspirin and a statin, swallow screen passed…",
        admissionOpening:
          "A 72-year-old woman is brought in with right-sided weakness…",
        teachingPoint:
          "The time last known well, not the time found, starts the thrombolysis clock.",
        careSetting: "INPATIENT",
        minimumRoundsBeforeDischarge: 2,
        patientAgeYears: 72,
        patientSex: "F",
        chiefComplaint: "right-sided weakness and difficulty speaking",
        codeStatus: "Full code",
        allergies: "No known drug allergies",
        concepts: [{ code: "NEURO.STROKE.01", weight: 1 }],
        findings: [
          {
            category: "EXAM",
            label: "Neurological examination",
            value: "Right facial droop, right arm drift, expressive aphasia",
            initiallyVisible: true,
            clinicalRole: "KEY_POSITIVE",
          },
        ],
        labs: [
          {
            labCode: "GLUCOSE",
            value: "104",
            collectedLabel: "On arrival",
            clinicalRole: "CONTEXT",
          },
        ],
        imaging: [
          {
            studyName: "CT head without contrast",
            modality: "CT",
            performedLabel: "Hospital day 1",
            impression:
              "No haemorrhage. Early loss of grey-white differentiation…",
            findingsText: "",
            clinicalRole: "KEY_POSITIVE",
          },
        ],
        actionRules: [
          {
            actionCode: "ORDER_CT_HEAD",
            classification: "REQUIRED",
            resultText: "No acute haemorrhage.",
            feedbackText: "Imaging comes before thrombolysis, to exclude bleed.",
            conceptCode: "NEURO.STROKE.01",
          },
        ],
        problems: [
          {
            label: "Acute ischaemic stroke",
            assessmentText: "Left MCA territory infarct, last known well 06:00.",
            isPrimary: true,
            isExpected: true,
            conceptCode: "NEURO.STROKE.01",
            options: [
              {
                label: "Permissive hypertension for 24 hours",
                classification: "REQUIRED",
                feedbackText: "Lowering pressure early worsens penumbral perfusion.",
              },
              {
                label: "Aspirin 325 mg once haemorrhage is excluded",
                classification: "REQUIRED",
                feedbackText: "",
              },
              {
                label: "Swallow screen before anything by mouth",
                classification: "REQUIRED",
                feedbackText: "",
              },
              {
                label: "Nifedipine to normalise the blood pressure",
                classification: "CONTRAINDICATED",
                feedbackText: "Abrupt lowering extends the infarct.",
              },
            ],
          },
        ],
        prompts: [
          {
            stage: "ROUNDS",
            promptText: "Her blood pressure is 186/98. What is the right response?",
            responseType: "MULTIPLE_CHOICE",
            answerConfig: {
              kind: "MULTIPLE_CHOICE",
              choices: [
                { key: "a", text: "Permit it and recheck in an hour" },
                { key: "b", text: "Start a nicardipine infusion to reach 120/80" },
              ],
              correctKey: "a",
            },
            correctFeedback: "Permissive hypertension maintains penumbral flow.",
            incorrectFeedback: "Lowering pressure acutely extends the infarct.",
            conceptCode: "NEURO.STROKE.01",
          },
          {
            stage: "DISCHARGE",
            promptText: "What completes her discharge?",
            responseType: "MULTIPLE_CHOICE",
            answerConfig: {
              kind: "MULTIPLE_CHOICE",
              choices: [
                { key: "a", text: "Antiplatelet, statin, and rehabilitation follow-up" },
                { key: "b", text: "Repeat CT before she leaves" },
              ],
              correctKey: "a",
            },
            correctFeedback: "",
            incorrectFeedback: "",
          },
        ],
      },
    ],
    lectures: [],
    sources: [],
    learningPoints: [],
  },
};

describe("the authoring brief's worked example", () => {
  it("is a pack the importer accepts", () => {
    const result = contentPackSchema.safeParse(EXAMPLE_PACK);
    const problems = result.success
      ? []
      : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    expect(problems).toEqual([]);
  });

  it("carries every concept, action and lab its case references", () => {
    const [template] = EXAMPLE_PACK.content.cases;
    if (!template) throw new Error("the example has no case");

    const concepts = new Set(EXAMPLE_PACK.content.concepts.map((c) => c.code));
    const actions = new Set(EXAMPLE_PACK.content.actions.map((a) => a.actionCode));
    const labs = new Set(EXAMPLE_PACK.content.labDefinitions.map((l) => l.code));

    for (const link of template.concepts) expect(concepts).toContain(link.code);
    for (const rule of template.actionRules) expect(actions).toContain(rule.actionCode);
    for (const lab of template.labs) expect(labs).toContain(lab.labCode);
  });

  it("satisfies the rules the brief says fail an import", () => {
    const parsed = caseTemplateSchema.parse(EXAMPLE_PACK.content.cases[0]);
    const stages = new Set(parsed.prompts.map((p) => p.stage));
    expect(stages.has("ROUNDS")).toBe(true);
    expect(stages.has("DISCHARGE")).toBe(true);
    expect(parsed.concepts.length).toBeGreaterThan(0);
    for (const problem of parsed.problems) {
      expect(problem.options.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("the brief's enum tables", () => {
  /** Quoted values drift the moment someone adds an enum member. */
  const quoted = (heading: string) => {
    const row = BRIEF.split("\n").find((line) => line.startsWith(`| ${heading}`));
    if (!row) throw new Error(`no table row for "${heading}"`);
    // `| field | `A` · `B` · `C` |` — the values live in the second cell, and
    // are separated by "·" because some of them contain spaces.
    const values = row.split("|")[2] ?? "";
    return new Set(
      values
        .split("·")
        .map((token) => token.replace(/`/g, "").trim())
        .filter(Boolean),
    );
  };

  it("lists the specialties the app accepts", () => {
    expect(quoted("`specialty`")).toEqual(
      new Set(CONTENT_SPECIALTIES.map(String)),
    );
  });

  it("lists the care settings the app accepts", () => {
    expect(quoted("`careSetting`")).toEqual(new Set(CARE_SETTINGS.map(String)));
  });

  it("lists the finding categories the app accepts", () => {
    expect(quoted("`findings[].category`")).toEqual(
      new Set(FINDING_CATEGORIES.map(String)),
    );
  });

  it("lists the classifications the app accepts", () => {
    expect(quoted("`classification`")).toEqual(new Set(CLASSIFICATIONS.map(String)));
  });

  it("lists the prompt stages and response types the app accepts", () => {
    expect(quoted("`prompts[].stage`")).toEqual(new Set(CASE_STAGES.map(String)));
    expect(quoted("`prompts[].responseType`")).toEqual(
      new Set(RESPONSE_TYPES.map(String)),
    );
  });
});

describe("what the brief promises the author", () => {
  it("documents the per-option rationale the app renders", () => {
    // The brief tells authors to write `choices[].why`; if the schema ever
    // stopped accepting it, every pack written to the brief would fail.
    expect(BRIEF).toContain("choices[].why");
    const parsed = casePromptSchema.safeParse({
      stage: "ROUNDS",
      promptText: "Which of these is the next step?",
      responseType: "MULTIPLE_CHOICE",
      answerConfig: {
        kind: "MULTIPLE_CHOICE",
        choices: [
          { key: "a", text: "Blood cultures first", why: "They are sterilised by the dose." },
          { key: "b", text: "Antibiotics first", why: "Only when access would delay them." },
        ],
        correctKey: "a",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("tells the author that choice order is not theirs to control", () => {
    // The app shuffles, so position-dependent options would be broken content.
    expect(BRIEF).toMatch(/shuffles the options/);
    expect(BRIEF).toMatch(/all of the above/i);
  });

  it("says when the teaching point appears, since it is no longer up front", () => {
    expect(BRIEF).toMatch(/not\s*\n?\s*shown at all until the learner has worked a full day/);
  });
});

describe("the brief's day-indexed and media fields", () => {
  it("documents onDay, and the schema takes it everywhere the brief says", () => {
    expect(BRIEF).toContain("### onDay");
    const parsed = caseTemplateSchema.safeParse({
      ...EXAMPLE_PACK.content.cases[0],
      findings: [
        { category: "VITAL", label: "Heart rate", value: "78", initiallyVisible: true },
        { category: "VITAL", label: "Heart rate", value: "112", initiallyVisible: true, onDay: 3 },
      ],
      labs: [{ labCode: "CR", value: "1.9", onDay: 3 }],
      imaging: [
        { studyName: "Renal ultrasound", modality: "US", impression: "Hydronephrosis.", onDay: 3 },
      ],
    });
    expect(parsed.success ? [] : parsed.error.issues.map((i) => i.path.join("."))).toEqual([]);
  });

  it("documents a prompt's day and difficulty, and both parse", () => {
    expect(BRIEF).toContain("#### `onDay` and `difficulty`");
    const parsed = casePromptSchema.safeParse({
      stage: "ROUNDS",
      promptText: "The creatinine has risen. What explains it?",
      responseType: "MULTIPLE_CHOICE",
      answerConfig: {
        kind: "MULTIPLE_CHOICE",
        choices: [
          { key: "a", text: "Obstruction" },
          { key: "b", text: "Nothing has changed" },
        ],
        correctKey: "a",
      },
      onDay: 3,
      difficulty: 4,
    });
    expect(parsed.success).toBe(true);
    // Untagged stays untagged rather than silently becoming a 3.
    const untagged = casePromptSchema.parse({
      stage: "ROUNDS",
      promptText: "A question with no difficulty stated at all.",
      responseType: "MULTIPLE_CHOICE",
      answerConfig: {
        kind: "MULTIPLE_CHOICE",
        choices: [
          { key: "a", text: "One" },
          { key: "b", text: "Two" },
        ],
        correctKey: "a",
      },
    });
    expect(untagged.difficulty).toBeUndefined();
  });

  it("documents where images are served from, and names the fields that exist", () => {
    expect(BRIEF).toContain("findings[].imageAssetPath");
    expect(BRIEF).toContain("public/findings/");
    expect(BRIEF).toContain("public/imaging/");
    const parsed = caseTemplateSchema.safeParse({
      ...EXAMPLE_PACK.content.cases[0],
      findings: [
        {
          category: "ECG",
          label: "12-lead ECG",
          value: "Sinus tachycardia at 112",
          initiallyVisible: true,
          imageAssetPath: "ecg/sinus-tach-112.png",
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
