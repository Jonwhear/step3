/**
 * Portable content packs (spec §40-44).
 *
 * The engine is General Hospital; a pack is a library of patients that can be
 * authored, exported, shared and re-imported — Anki-style. Two rules matter
 * more than the format itself:
 *
 *  - **Every pack declares `schemaVersion`.** Once a version ships it is never
 *    silently reinterpreted; older versions are brought forward by explicit
 *    migration adapters (§44), never by assuming the newest shape.
 *  - **Import is never blind.** A pack is validated, summarised and confirmed
 *    before a single row is written, and the write is a transaction so a
 *    malformed pack cannot leave a half-imported library behind (§43).
 */

import { z } from "zod";
import { asc, eq, inArray } from "drizzle-orm";
import {
  caseTemplateSchema,
  conceptSchema,
  actionDefinitionSchema,
  labDefinitionSchema,
  lectureSchema,
  contentSourceSchema,
  learningPointContentSchema,
} from "@/content/schema";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import { nowIso } from "@/lib/date";
import { lectureId, writeLectureChildren } from "./writers";

/** The version this build writes. Bump only on a breaking shape change. */
export const CURRENT_PACK_SCHEMA_VERSION = 2;

/** Versions this build can still read, oldest first. */
export const SUPPORTED_PACK_SCHEMA_VERSIONS = [1, 2] as const;

export const PACK_FORMAT = "general-hospital-content-pack";

export const packManifestSchema = z.object({
  format: z.literal(PACK_FORMAT),
  schemaVersion: z.number().int().min(1),
  packId: z.string().min(3),
  name: z.string().min(1),
  version: z.string().default("1.0.0"),
  author: z.string().default(""),
  description: z.string().default(""),
  createdAt: z.string().optional(),
});
export type PackManifest = z.infer<typeof packManifestSchema>;

/**
 * The v2 body. v1 differed only in lacking labs, sources and learning points,
 * so `migratePackToCurrent` fills those with empty collections rather than
 * needing a separate parser.
 */
export const packBodySchema = z.object({
  concepts: z.array(conceptSchema).default([]),
  actions: z.array(actionDefinitionSchema).default([]),
  labDefinitions: z.array(labDefinitionSchema).default([]),
  cases: z.array(caseTemplateSchema).default([]),
  lectures: z.array(lectureSchema).default([]),
  sources: z.array(contentSourceSchema).default([]),
  learningPoints: z.array(learningPointContentSchema).default([]),
});

export const contentPackSchema = z.object({
  manifest: packManifestSchema,
  content: packBodySchema,
});
export type ContentPackFile = z.infer<typeof contentPackSchema>;

/* -------------------------------- migration ------------------------------- */

export interface MigrationNote {
  from: number;
  to: number;
  message: string;
}

export interface MigrationOutcome {
  ok: boolean;
  /** Present when ok. */
  pack?: ContentPackFile;
  notes: MigrationNote[];
  error?: string;
}

/**
 * Brings a pack of any supported version up to the current shape.
 *
 * Adapters are applied in sequence (v1 → v2 → …) so adding a future version
 * means writing one more step rather than revisiting the ones before it.
 */
export function migratePackToCurrent(raw: unknown): MigrationOutcome {
  const notes: MigrationNote[] = [];

  if (typeof raw !== "object" || raw === null) {
    return { ok: false, notes, error: "The pack file is not a JSON object." };
  }

  const envelope = raw as { manifest?: unknown; content?: unknown };
  const manifestResult = packManifestSchema.safeParse(envelope.manifest);
  if (!manifestResult.success) {
    const issue = manifestResult.error.issues[0];
    return {
      ok: false,
      notes,
      error:
        issue?.path.join(".") === "format"
          ? "This file is not a General Hospital content pack."
          : `The pack manifest is invalid: ${issue?.message ?? "unknown problem"}.`,
    };
  }

  const manifest = manifestResult.data;
  const version = manifest.schemaVersion;

  if (!SUPPORTED_PACK_SCHEMA_VERSIONS.includes(version as 1 | 2)) {
    return {
      ok: false,
      notes,
      error:
        version > CURRENT_PACK_SCHEMA_VERSION
          ? `This pack uses schema version ${version}, which is newer than this build understands (${CURRENT_PACK_SCHEMA_VERSION}). Update the application to import it.`
          : `Schema version ${version} is no longer supported. Supported versions: ${SUPPORTED_PACK_SCHEMA_VERSIONS.join(", ")}.`,
    };
  }

  let body: unknown = envelope.content;

  if (version < 2) {
    body = migrateV1ToV2(body);
    notes.push({
      from: 1,
      to: 2,
      message:
        "Version 1 packs carry no laboratory library, sources or learning points; those collections were initialised empty.",
    });
  }

  const bodyResult = packBodySchema.safeParse(body);
  if (!bodyResult.success) {
    const issue = bodyResult.error.issues[0];
    return {
      ok: false,
      notes,
      error: `Pack content is invalid at ${issue?.path.join(".") || "(root)"}: ${issue?.message ?? "unknown problem"}.`,
    };
  }

  return {
    ok: true,
    notes,
    pack: {
      manifest: { ...manifest, schemaVersion: CURRENT_PACK_SCHEMA_VERSION },
      content: bodyResult.data,
    },
  };
}

/** v1 → v2: the new collections simply did not exist. */
function migrateV1ToV2(body: unknown): unknown {
  const source = (typeof body === "object" && body !== null ? body : {}) as Record<
    string,
    unknown
  >;
  return {
    concepts: source.concepts ?? [],
    actions: source.actions ?? [],
    cases: source.cases ?? [],
    lectures: source.lectures ?? [],
    labDefinitions: source.labDefinitions ?? [],
    sources: source.sources ?? [],
    learningPoints: source.learningPoints ?? [],
  };
}

/* --------------------------------- summary -------------------------------- */

export interface PackSummary {
  manifest: PackManifest;
  counts: {
    concepts: number;
    actions: number;
    labDefinitions: number;
    cases: number;
    lectures: number;
    sources: number;
    learningPoints: number;
  };
  /** Content codes already present in the database. */
  conflicts: { kind: string; code: string }[];
  compatible: boolean;
  migrationNotes: MigrationNote[];
  /**
   * Codes the pack names but neither carries nor finds installed. Non-empty
   * means the import will be refused, and the confirmation screen says so
   * before the learner presses the button rather than after.
   */
  unresolved: string[];
}

/**
 * Everything the confirmation screen needs. Read-only: nothing is written by
 * inspecting a pack (spec §43).
 */
export function summarisePack(db: Db, raw: unknown): { ok: false; error: string } | { ok: true; summary: PackSummary; pack: ContentPackFile } {
  const migration = migratePackToCurrent(raw);
  if (!migration.ok || !migration.pack) {
    return { ok: false, error: migration.error ?? "The pack could not be read." };
  }

  const pack = migration.pack;
  const conflicts: { kind: string; code: string }[] = [];

  const existingCaseCodes = new Set(
    db.select({ code: t.caseTemplate.code }).from(t.caseTemplate).all().map((r) => r.code),
  );
  const existingLectureCodes = new Set(
    db.select({ code: t.lecture.code }).from(t.lecture).all().map((r) => r.code),
  );
  const existingConceptCodes = new Set(
    db.select({ code: t.concept.code }).from(t.concept).all().map((r) => r.code),
  );

  for (const c of pack.content.cases) {
    if (existingCaseCodes.has(c.code)) conflicts.push({ kind: "case", code: c.code });
  }
  for (const l of pack.content.lectures) {
    if (existingLectureCodes.has(l.code)) conflicts.push({ kind: "lecture", code: l.code });
  }
  for (const c of pack.content.concepts) {
    if (existingConceptCodes.has(c.code)) conflicts.push({ kind: "concept", code: c.code });
  }

  return {
    ok: true,
    pack,
    summary: {
      unresolved: findUnresolvedReferences(db, pack),
      manifest: pack.manifest,
      counts: {
        concepts: pack.content.concepts.length,
        actions: pack.content.actions.length,
        labDefinitions: pack.content.labDefinitions.length,
        cases: pack.content.cases.length,
        lectures: pack.content.lectures.length,
        sources: pack.content.sources.length,
        learningPoints: pack.content.learningPoints.length,
      },
      conflicts,
      compatible: true,
      migrationNotes: migration.notes,
    },
  };
}

/* --------------------------------- export --------------------------------- */

export interface ExportOptions {
  packId: string;
  name?: string;
  author?: string;
  description?: string;
  version?: string;
}

/**
 * Serialises one pack's content. Reads back through the same authoring shapes
 * the seeder consumes, so an exported pack re-imports into an identical state.
 */
export function exportPack(db: Db, options: ExportOptions): ContentPackFile {
  const packRow = db
    .select()
    .from(t.contentPack)
    .where(eq(t.contentPack.id, options.packId))
    .get();

  const cases = db
    .select()
    .from(t.caseTemplate)
    .where(eq(t.caseTemplate.packId, options.packId))
    .all();

  const caseIds = cases.map((c) => c.id);
  const referenced = collectReferences(db, caseIds);

  const concepts = [...referenced.conceptIds]
    .map((id) => db.select().from(t.concept).where(eq(t.concept.id, id)).get())
    .filter((c): c is t.ConceptRow => Boolean(c))
    .map((c) => ({
      code: c.code,
      name: c.name,
      specialty: c.specialty as never,
      topic: c.topic,
      description: c.description,
      importance: c.importance,
    }));

  // A pack must carry everything its cases name, or re-importing it into a
  // fresh install fails on the first unresolved code. Exporting the cases
  // alone produced a file that only worked on the machine it came from.
  const actions = (
    referenced.actionCodes.size > 0
      ? db
          .select()
          .from(t.actionDefinition)
          .where(inArray(t.actionDefinition.actionCode, [...referenced.actionCodes]))
          .all()
      : []
  ).map((a) => ({
    actionCode: a.actionCode,
    category: a.category as never,
    displayName: a.displayName,
    synonyms: parseJsonArray(a.synonymsJson),
  }));

  const labDefinitions = (
    referenced.labDefinitionIds.size > 0
      ? db
          .select()
          .from(t.labDefinition)
          .where(inArray(t.labDefinition.id, [...referenced.labDefinitionIds]))
          .all()
      : []
  ).map((l) => ({
    code: l.code,
    displayName: l.displayName,
    units: l.units,
    referenceLow: l.referenceLow ?? undefined,
    referenceHigh: l.referenceHigh ?? undefined,
    referenceText: l.referenceText ?? undefined,
    sexSpecificRange: parseSexRange(l.sexSpecificRangeJson),
    category: l.category as never,
    displayOrder: l.displayOrder,
  }));

  return {
    manifest: {
      format: PACK_FORMAT,
      schemaVersion: CURRENT_PACK_SCHEMA_VERSION,
      packId: options.packId,
      name: options.name ?? packRow?.name ?? options.packId,
      version: options.version ?? packRow?.version ?? "1.0.0",
      author: options.author ?? packRow?.author ?? "",
      description: options.description ?? packRow?.description ?? "",
      createdAt: nowIso(),
    },
    content: {
      concepts,
      actions,
      labDefinitions,
      cases: cases.map((c) => exportCase(db, c)),
      lectures: [],
      sources: [],
      learningPoints: [],
    },
  };
}

/** Every concept, action and lab these cases name, by id or code. */
function collectReferences(
  db: Db,
  caseIds: string[],
): { conceptIds: Set<string>; actionCodes: Set<string>; labDefinitionIds: Set<string> } {
  const conceptIds = new Set<string>();
  const actionCodes = new Set<string>();
  const labDefinitionIds = new Set<string>();
  if (caseIds.length === 0) return { conceptIds, actionCodes, labDefinitionIds };

  const add = (set: Set<string>, value: string | null | undefined) => {
    if (value) set.add(value);
  };

  for (const link of db
    .select()
    .from(t.caseConcept)
    .where(inArray(t.caseConcept.caseId, caseIds))
    .all()) {
    add(conceptIds, link.conceptId);
  }

  for (const rule of db
    .select()
    .from(t.caseActionRule)
    .where(inArray(t.caseActionRule.caseId, caseIds))
    .all()) {
    add(conceptIds, rule.conceptId);
    add(actionCodes, rule.actionCode);
  }

  for (const prompt of db
    .select()
    .from(t.casePrompt)
    .where(inArray(t.casePrompt.caseId, caseIds))
    .all()) {
    add(conceptIds, prompt.conceptId);
    // An ACTION prompt's options are action codes like any other.
    try {
      const config = JSON.parse(prompt.answerConfigJson) as { kind?: string; options?: unknown };
      if (config.kind === "ACTION" && Array.isArray(config.options)) {
        for (const option of config.options) {
          if (typeof option === "string") add(actionCodes, option);
        }
      }
    } catch {
      // A config we cannot parse cannot be mined for codes; the case itself
      // is exported as stored either way.
    }
  }

  const problems = db
    .select()
    .from(t.caseProblem)
    .where(inArray(t.caseProblem.caseId, caseIds))
    .all();
  for (const problem of problems) add(conceptIds, problem.conceptId);

  if (problems.length > 0) {
    for (const option of db
      .select()
      .from(t.caseProblemOption)
      .where(inArray(t.caseProblemOption.problemId, problems.map((p) => p.id)))
      .all()) {
      add(conceptIds, option.conceptId);
      add(actionCodes, option.actionCode);
    }
  }

  for (const finding of db
    .select()
    .from(t.caseFinding)
    .where(inArray(t.caseFinding.caseId, caseIds))
    .all()) {
    add(actionCodes, finding.triggerActionCode);
  }

  for (const lab of db
    .select()
    .from(t.caseLabResult)
    .where(inArray(t.caseLabResult.caseId, caseIds))
    .all()) {
    add(actionCodes, lab.triggerActionCode);
    add(labDefinitionIds, lab.labDefinitionId);
  }

  for (const study of db
    .select()
    .from(t.caseImagingResult)
    .where(inArray(t.caseImagingResult.caseId, caseIds))
    .all()) {
    add(actionCodes, study.triggerActionCode);
  }

  return { conceptIds, actionCodes, labDefinitionIds };
}

function parseJsonArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseSexRange(
  json: string | null,
): { male: { low: number; high: number }; female: { low: number; high: number } } | undefined {
  if (!json) return undefined;
  try {
    return JSON.parse(json) as { male: { low: number; high: number }; female: { low: number; high: number } };
  } catch {
    return undefined;
  }
}

function exportCase(db: Db, row: t.CaseTemplateRow) {
  const concepts = db
    .select()
    .from(t.caseConcept)
    .where(eq(t.caseConcept.caseId, row.id))
    .all();
  const conceptCodeById = new Map(
    db.select().from(t.concept).all().map((c) => [c.id, c.code]),
  );

  const findings = db
    .select()
    .from(t.caseFinding)
    .where(eq(t.caseFinding.caseId, row.id))
    .all();
  const rules = db
    .select()
    .from(t.caseActionRule)
    .where(eq(t.caseActionRule.caseId, row.id))
    .all();
  const prompts = db
    .select()
    .from(t.casePrompt)
    .where(eq(t.casePrompt.caseId, row.id))
    .all();
  const labs = db
    .select()
    .from(t.caseLabResult)
    .where(eq(t.caseLabResult.caseId, row.id))
    .all();
  const labCodeById = new Map(
    db.select().from(t.labDefinition).all().map((l) => [l.id, l.code]),
  );
  const imaging = db
    .select()
    .from(t.caseImagingResult)
    .where(eq(t.caseImagingResult.caseId, row.id))
    .all();
  const problems = db
    .select()
    .from(t.caseProblem)
    .where(eq(t.caseProblem.caseId, row.id))
    .orderBy(asc(t.caseProblem.displayOrder))
    .all();
  const optionsByProblem = new Map<string, t.CaseProblemOptionRow[]>();
  for (const problem of problems) {
    optionsByProblem.set(
      problem.id,
      db
        .select()
        .from(t.caseProblemOption)
        .where(eq(t.caseProblemOption.problemId, problem.id))
        .orderBy(asc(t.caseProblemOption.displayOrder))
        .all(),
    );
  }

  return {
    code: row.code,
    title: row.title,
    specialty: row.specialty as never,
    topic: row.topic,
    primaryDiagnosis: row.primaryDiagnosis,
    difficulty: row.difficulty,
    step3Importance: row.step3Importance,
    handoffScript: row.handoffScript,
    dailySignout: row.dailySignout,
    careSetting: row.careSetting as never,
    admissionOpening: row.admissionOpening,
    teachingPoint: row.teachingPoint,
    minimumRoundsBeforeDischarge: row.minimumRoundsBeforeDischarge,
    patientAgeYears: row.patientAgeYears ?? undefined,
    patientSex: (row.patientSex as "M" | "F" | null) ?? undefined,
    chiefComplaint: row.chiefComplaint,
    codeStatus: row.codeStatus,
    allergies: row.allergies,
    concepts: concepts.map((c) => ({
      code: conceptCodeById.get(c.conceptId) ?? c.conceptId,
      weight: c.weight,
    })),
    findings: findings.map((f) => ({
      category: f.category as never,
      label: f.label,
      value: f.value,
      units: f.units ?? undefined,
      referenceRange: f.referenceRange ?? undefined,
      triggerActionCode: f.triggerActionCode ?? undefined,
      initiallyVisible: f.initiallyVisible,
      clinicalRole: f.clinicalRole as never,
      onDay: f.onDay,
      imageAssetPath: f.imageAssetPath ?? undefined,
    })),
    actionRules: rules.map((r) => ({
      actionCode: r.actionCode,
      classification: r.classification as never,
      resultText: r.resultText,
      feedbackText: r.feedbackText,
      conceptCode: r.conceptId ? conceptCodeById.get(r.conceptId) : undefined,
    })),
    prompts: prompts.map((p) => ({
      stage: p.stage as never,
      promptText: p.promptText,
      responseType: p.responseType as never,
      answerConfig: JSON.parse(p.answerConfigJson) as never,
      correctFeedback: p.correctFeedback,
      incorrectFeedback: p.incorrectFeedback,
      conceptCode: p.conceptId ? conceptCodeById.get(p.conceptId) : undefined,
      onDay: p.onDay ?? undefined,
      difficulty: p.difficulty ?? undefined,
      whyCorrect: p.whyCorrect,
      whyOthersWrong: p.whyOthersWrong,
      caseEvidence: p.caseEvidence,
      detailedExplanation: p.detailedExplanation,
    })),
    labs: labs.map((l) => ({
      labCode: labCodeById.get(l.labDefinitionId) ?? l.labDefinitionId,
      value: l.value,
      flag: l.flag as never,
      triggerActionCode: l.triggerActionCode ?? undefined,
      collectedLabel: l.collectedLabel,
      clinicalRole: l.clinicalRole as never,
      onDay: l.onDay,
    })),
    imaging: imaging.map((i) => ({
      studyName: i.studyName,
      modality: i.modality as never,
      performedLabel: i.performedLabel,
      impression: i.impression,
      findingsText: i.findingsText,
      triggerActionCode: i.triggerActionCode ?? undefined,
      imageAssetPath: i.imageAssetPath ?? undefined,
      thumbnailAssetPath: i.thumbnailAssetPath ?? undefined,
      clinicalRole: i.clinicalRole as never,
      onDay: i.onDay,
    })),
    // Exported in full: an export that dropped the problem list produced a
    // pack that imported as a different case from the one it came from.
    problems: problems.map((problem) => ({
      label: problem.label,
      assessmentText: problem.assessmentText,
      isPrimary: problem.isPrimary,
      isExpected: problem.isExpected,
      conceptCode: problem.conceptId ? conceptCodeById.get(problem.conceptId) : undefined,
      options: optionsByProblem
        .get(problem.id)
        ?.map((option) => ({
          label: option.label,
          classification: option.classification as never,
          actionCode: option.actionCode ?? undefined,
          feedbackText: option.feedbackText,
          conceptCode: option.conceptId ? conceptCodeById.get(option.conceptId) : undefined,
        })) ?? [],
    })),
  };
}

/* --------------------------------- import --------------------------------- */

export interface ImportResult {
  ok: boolean;
  error?: string;
  imported: {
    concepts: number;
    actions: number;
    labDefinitions: number;
    cases: number;
    lectures: number;
    /** A lecture without these imports as a header with no body. */
    lectureSections: number;
    /* Case children. A case without these imports as an empty shell. */
    findings: number;
    labResults: number;
    imagingStudies: number;
    problems: number;
    actionRules: number;
    prompts: number;
    sources: number;
    learningPoints: number;
  };
  packId?: string;
}

const EMPTY_IMPORT_COUNTS: ImportResult["imported"] = {
  concepts: 0,
  actions: 0,
  labDefinitions: 0,
  cases: 0,
  lectures: 0,
  lectureSections: 0,
  findings: 0,
  labResults: 0,
  imagingStudies: 0,
  problems: 0,
  actionRules: 0,
  prompts: 0,
  sources: 0,
  learningPoints: 0,
};

/**
 * Codes a case points at that must already exist, or arrive in the same pack.
 *
 * Checked before the transaction opens so an unresolvable reference is reported
 * as a sentence the author can act on, rather than surfacing as a rolled-back
 * constraint error. These columns carry no SQL foreign key, so without this a
 * bad code would import silently and only fail in front of a learner.
 */
/**
 * Every code a pack's cases name, by kind.
 *
 * Collected from the authoring shapes rather than from rows, because this runs
 * before anything is written. The point is to refuse a pack at the door rather
 * than let it import "successfully" and leave every case unusable.
 */
function collectPackReferences(pack: ContentPackFile): {
  concepts: Map<string, Set<string>>;
  labs: Map<string, Set<string>>;
  actions: Map<string, Set<string>>;
} {
  const concepts = new Map<string, Set<string>>();
  const labs = new Map<string, Set<string>>();
  const actions = new Map<string, Set<string>>();

  const note = (into: Map<string, Set<string>>, code: string | undefined | null, by: string) => {
    if (!code) return;
    const cases = into.get(code) ?? new Set<string>();
    cases.add(by);
    into.set(code, cases);
  };

  for (const c of pack.content.cases) {
    for (const link of c.concepts) note(concepts, link.code, c.code);

    for (const finding of c.findings ?? []) {
      note(actions, finding.triggerActionCode, c.code);
    }
    for (const lab of c.labs ?? []) {
      note(labs, lab.labCode, c.code);
      note(actions, lab.triggerActionCode, c.code);
    }
    for (const study of c.imaging ?? []) {
      note(actions, study.triggerActionCode, c.code);
    }
    for (const rule of c.actionRules ?? []) {
      note(actions, rule.actionCode, c.code);
      note(concepts, rule.conceptCode, c.code);
    }
    for (const problem of c.problems ?? []) {
      note(concepts, problem.conceptCode, c.code);
      for (const option of problem.options) {
        note(actions, option.actionCode, c.code);
        note(concepts, option.conceptCode, c.code);
      }
    }
    for (const prompt of c.prompts) {
      note(concepts, prompt.conceptCode, c.code);
      // An ACTION prompt's options and answers are action codes like any other.
      const config = prompt.answerConfig;
      if (config.kind === "ACTION") {
        for (const option of config.options) note(actions, option, c.code);
        for (const answer of config.correctActionCodes) note(actions, answer, c.code);
      }
    }
  }

  for (const lecture of pack.content.lectures) {
    for (const code of lecture.conceptCodes) note(concepts, code, lecture.code);
  }

  return { concepts, labs, actions };
}

/**
 * Refuses a pack that names something it does not carry and the installation
 * does not have.
 *
 * Action codes matter as much as concepts and labs, and for a while they were
 * not checked. A pack that carried one action and assumed the demo library
 * held the other forty-five imported without complaint and left every case
 * failing validation — on an installation with no demo content, which is a
 * real configuration and not an edge case.
 */
function findUnresolvedReferences(db: Db, pack: ContentPackFile): string[] {
  const referenced = collectPackReferences(pack);

  const known = <T extends { code?: string; actionCode?: string }>(
    carried: Iterable<string>,
    installed: T[],
    field: (row: T) => string,
  ): Set<string> => {
    const set = new Set(carried);
    for (const row of installed) set.add(field(row));
    return set;
  };

  const conceptCodes = known(
    pack.content.concepts.map((c) => c.code),
    db.select({ code: t.concept.code }).from(t.concept).all(),
    (r) => r.code,
  );
  const labCodes = known(
    pack.content.labDefinitions.map((l) => l.code),
    db.select({ code: t.labDefinition.code }).from(t.labDefinition).all(),
    (r) => r.code,
  );
  const actionCodes = known(
    pack.content.actions.map((a) => a.actionCode),
    db.select({ actionCode: t.actionDefinition.actionCode }).from(t.actionDefinition).all(),
    (r) => r.actionCode,
  );

  const problems: string[] = [];
  const report = (
    referencedCodes: Map<string, Set<string>>,
    available: Set<string>,
    describe: (code: string, cases: string) => string,
  ) => {
    for (const [code, cases] of referencedCodes) {
      if (available.has(code)) continue;
      const named = [...cases].sort();
      const where =
        named.length > 3 ? `${named.slice(0, 3).join(", ")} and ${named.length - 3} more` : named.join(", ");
      problems.push(describe(code, where));
    }
  };

  // Reported once per missing code rather than once per use: a pack missing
  // forty actions produced hundreds of lines saying the same few things.
  report(
    referenced.concepts,
    conceptCodes,
    (code, where) =>
      `Concept "${code}" is neither in this pack nor already installed (used by ${where}).`,
  );
  report(
    referenced.labs,
    labCodes,
    (code, where) =>
      `Laboratory code "${code}" is neither in this pack nor in the laboratory library (used by ${where}).`,
  );
  report(
    referenced.actions,
    actionCodes,
    (code, where) =>
      `Action "${code}" is neither in this pack nor in the action library (used by ${where}).`,
  );

  return problems;
}

/**
 * Writes a validated pack. Everything happens in one transaction so a failure
 * partway through leaves the library exactly as it was (spec §43).
 *
 * Imported cases arrive as DRAFT: content that has not been reviewed in this
 * installation must not walk straight onto a learner's service (spec §7).
 */
export function importPack(db: Db, raw: unknown): ImportResult {
  const empty = { ...EMPTY_IMPORT_COUNTS };
  const inspection = summarisePack(db, raw);
  if (!inspection.ok) return { ok: false, error: inspection.error, imported: empty };

  const { pack } = inspection;

  const unresolved = findUnresolvedReferences(db, pack);
  if (unresolved.length) {
    // Capped: a pack missing forty actions should say what is wrong, not fill
    // the screen with it.
    const shown = unresolved.slice(0, 8).join(" ");
    const rest =
      unresolved.length > 8 ? ` …and ${unresolved.length - 8} further unresolved codes.` : "";
    return {
      ok: false,
      error: `Nothing was imported. ${shown}${rest}`,
      imported: empty,
    };
  }

  const counts = { ...empty };

  try {
    db.transaction((tx) => {
      tx.insert(t.contentPack)
        .values({
          id: pack.manifest.packId,
          name: pack.manifest.name,
          description: pack.manifest.description,
          author: pack.manifest.author,
          version: pack.manifest.version,
          schemaVersion: CURRENT_PACK_SCHEMA_VERSION,
          isBuiltin: false,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        })
        .onConflictDoUpdate({
          target: t.contentPack.id,
          set: {
            name: pack.manifest.name,
            version: pack.manifest.version,
            updatedAt: nowIso(),
          },
        })
        .run();

      for (const concept of pack.content.concepts) {
        tx.insert(t.concept)
          .values({
            id: `concept:${concept.code}`,
            code: concept.code,
            name: concept.name,
            specialty: concept.specialty,
            topic: concept.topic,
            description: concept.description ?? "",
            importance: concept.importance ?? 3,
            isDemo: false,
            contentOrigin: "IMPORTED",
          })
          .onConflictDoNothing()
          .run();
        counts.concepts += 1;
      }

      for (const action of pack.content.actions) {
        tx.insert(t.actionDefinition)
          .values({
            id: `action:${action.actionCode}`,
            actionCode: action.actionCode,
            category: action.category,
            displayName: action.displayName,
            synonymsJson: JSON.stringify(action.synonyms ?? []),
            isDemo: false,
            contentOrigin: "IMPORTED",
          })
          .onConflictDoNothing()
          .run();
        counts.actions += 1;
      }

      for (const lab of pack.content.labDefinitions) {
        tx.insert(t.labDefinition)
          .values({
            id: `lab:${lab.code}`,
            code: lab.code,
            displayName: lab.displayName,
            units: lab.units ?? "",
            referenceLow: lab.referenceLow ?? null,
            referenceHigh: lab.referenceHigh ?? null,
            referenceText: lab.referenceText ?? null,
            sexSpecificRangeJson: lab.sexSpecificRange
              ? JSON.stringify(lab.sexSpecificRange)
              : null,
            category: lab.category,
            displayOrder: lab.displayOrder ?? 0,
            isDemo: false,
            contentOrigin: "IMPORTED",
          })
          .onConflictDoNothing()
          .run();
        counts.labDefinitions += 1;
      }

      for (const caseInput of pack.content.cases) {
        const caseId = `case:${caseInput.code}`;
        tx.insert(t.caseTemplate)
          .values({
            id: caseId,
            code: caseInput.code,
            title: caseInput.title,
            specialty: caseInput.specialty,
            topic: caseInput.topic,
            primaryDiagnosis: caseInput.primaryDiagnosis,
            difficulty: caseInput.difficulty ?? 3,
            step3Importance: caseInput.step3Importance ?? 3,
            handoffScript: caseInput.handoffScript,
            dailySignout: caseInput.dailySignout,
            careSetting: caseInput.careSetting ?? "INPATIENT",
            admissionOpening: caseInput.admissionOpening,
            teachingPoint: caseInput.teachingPoint ?? "",
            minimumRoundsBeforeDischarge: caseInput.minimumRoundsBeforeDischarge ?? 2,
            patientAgeYears: caseInput.patientAgeYears ?? null,
            patientSex: caseInput.patientSex ?? null,
            chiefComplaint: caseInput.chiefComplaint ?? "",
            codeStatus: caseInput.codeStatus ?? "",
            allergies: caseInput.allergies ?? "",
            // Imported content is unreviewed here, whatever it claimed
            // elsewhere: publishing is a decision made in this installation.
            status: "DRAFT",
            reviewStatus: "UNREVIEWED",
            packId: pack.manifest.packId,
            createdBy: "import",
            isDemo: false,
            contentOrigin: "IMPORTED",
            createdAt: nowIso(),
            updatedAt: nowIso(),
          })
          .onConflictDoUpdate({
            target: t.caseTemplate.id,
            // Re-importing a corrected pack has to correct the case, not just
            // its title. The child rows are already deleted and rewritten
            // below; leaving the header at its old values would mean a fixed
            // diagnosis, opening line or care setting was silently ignored.
            set: {
              title: caseInput.title,
              specialty: caseInput.specialty,
              topic: caseInput.topic,
              primaryDiagnosis: caseInput.primaryDiagnosis,
              difficulty: caseInput.difficulty ?? 3,
              step3Importance: caseInput.step3Importance ?? 3,
              handoffScript: caseInput.handoffScript,
              dailySignout: caseInput.dailySignout,
              careSetting: caseInput.careSetting ?? "INPATIENT",
              admissionOpening: caseInput.admissionOpening,
              teachingPoint: caseInput.teachingPoint ?? "",
              minimumRoundsBeforeDischarge: caseInput.minimumRoundsBeforeDischarge ?? 2,
              patientAgeYears: caseInput.patientAgeYears ?? null,
              patientSex: caseInput.patientSex ?? null,
              chiefComplaint: caseInput.chiefComplaint ?? "",
              codeStatus: caseInput.codeStatus ?? "",
              allergies: caseInput.allergies ?? "",
              updatedAt: nowIso(),
              status: "DRAFT",
              reviewStatus: "UNREVIEWED",
            },
          })
          .run();
        counts.cases += 1;

        /*
         * Case children (spec §13-16, §21). A case is nothing without these:
         * importing only the header row produced a patient with no prompts,
         * no chart and no labs.
         *
         * Replaced wholesale, like the seeder does, so re-importing a corrected
         * pack updates a case rather than layering a second copy of its chart
         * on top of the first. Row ids and ordering mirror `seedDemoContent`
         * exactly; the two writers should be folded together rather than
         * allowed to drift.
         */
        tx.delete(t.caseConcept).where(eq(t.caseConcept.caseId, caseId)).run();
        tx.delete(t.caseFinding).where(eq(t.caseFinding.caseId, caseId)).run();
        tx.delete(t.caseActionRule).where(eq(t.caseActionRule.caseId, caseId)).run();
        tx.delete(t.casePrompt).where(eq(t.casePrompt.caseId, caseId)).run();
        tx.delete(t.caseLabResult).where(eq(t.caseLabResult.caseId, caseId)).run();
        tx.delete(t.caseImagingResult).where(eq(t.caseImagingResult.caseId, caseId)).run();

        const existingProblemIds = tx
          .select({ id: t.caseProblem.id })
          .from(t.caseProblem)
          .where(eq(t.caseProblem.caseId, caseId))
          .all()
          .map((r) => r.id);
        if (existingProblemIds.length) {
          tx.delete(t.caseProblemOption)
            .where(inArray(t.caseProblemOption.problemId, existingProblemIds))
            .run();
        }
        tx.delete(t.caseProblem).where(eq(t.caseProblem.caseId, caseId)).run();

        for (const link of caseInput.concepts) {
          tx.insert(t.caseConcept)
            .values({
              caseId,
              conceptId: `concept:${link.code}`,
              weight: link.weight,
            })
            .run();
        }

        caseInput.findings.forEach((finding, index) => {
          tx.insert(t.caseFinding)
            .values({
              id: `${caseId}:finding:${index}`,
              caseId,
              category: finding.category,
              label: finding.label,
              value: finding.value,
              units: finding.units ?? null,
              referenceRange: finding.referenceRange ?? null,
              triggerActionCode: finding.triggerActionCode ?? null,
              initiallyVisible: finding.initiallyVisible,
              onDay: finding.onDay,
              imageAssetPath: finding.imageAssetPath ?? null,
              displayOrder: index,
              clinicalRole: finding.clinicalRole,
            })
            .run();
          counts.findings += 1;
        });

        caseInput.labs.forEach((lab, index) => {
          tx.insert(t.caseLabResult)
            .values({
              id: `${caseId}:lab:${index}`,
              caseId,
              labDefinitionId: `lab:${lab.labCode}`,
              value: lab.value,
              // Left NORMAL when unset: the display layer derives the real flag
              // from the central range, so it can never disagree with it.
              flag: lab.flag ?? "NORMAL",
              triggerActionCode: lab.triggerActionCode ?? null,
              collectedLabel: lab.collectedLabel,
              clinicalRole: lab.clinicalRole,
              onDay: lab.onDay,
              displayOrder: index,
            })
            .run();
          counts.labResults += 1;
        });

        caseInput.imaging.forEach((study, index) => {
          tx.insert(t.caseImagingResult)
            .values({
              id: `${caseId}:imaging:${index}`,
              caseId,
              studyName: study.studyName,
              modality: study.modality,
              performedLabel: study.performedLabel,
              impression: study.impression,
              findingsText: study.findingsText,
              triggerActionCode: study.triggerActionCode ?? null,
              imageAssetPath: study.imageAssetPath ?? null,
              thumbnailAssetPath: study.thumbnailAssetPath ?? null,
              clinicalRole: study.clinicalRole,
              onDay: study.onDay,
              displayOrder: index,
            })
            .run();
          counts.imagingStudies += 1;
        });

        caseInput.problems.forEach((problem, pIndex) => {
          const problemId = `${caseId}:problem:${pIndex}`;
          tx.insert(t.caseProblem)
            .values({
              id: problemId,
              caseId,
              label: problem.label,
              assessmentText: problem.assessmentText,
              isPrimary: problem.isPrimary,
              isExpected: problem.isExpected,
              conceptId: problem.conceptCode ? `concept:${problem.conceptCode}` : null,
              displayOrder: pIndex,
            })
            .run();
          counts.problems += 1;

          problem.options.forEach((option, oIndex) => {
            tx.insert(t.caseProblemOption)
              .values({
                id: `${problemId}:option:${oIndex}`,
                problemId,
                label: option.label,
                classification: option.classification,
                actionCode: option.actionCode ?? null,
                feedbackText: option.feedbackText,
                conceptId: option.conceptCode ? `concept:${option.conceptCode}` : null,
                displayOrder: oIndex,
              })
              .run();
          });
        });

        for (const rule of caseInput.actionRules) {
          tx.insert(t.caseActionRule)
            .values({
              id: `${caseId}:rule:${rule.actionCode}`,
              caseId,
              actionCode: rule.actionCode,
              classification: rule.classification,
              resultText: rule.resultText,
              feedbackText: rule.feedbackText,
              conceptId: rule.conceptCode ? `concept:${rule.conceptCode}` : null,
            })
            .run();
          counts.actionRules += 1;
        }

        // Sequence numbers are assigned per stage in declaration order.
        const stageCounters = new Map<string, number>();
        caseInput.prompts.forEach((prompt, index) => {
          const seq = stageCounters.get(prompt.stage) ?? 0;
          stageCounters.set(prompt.stage, seq + 1);
          tx.insert(t.casePrompt)
            .values({
              id: `${caseId}:prompt:${index}`,
              caseId,
              stage: prompt.stage,
              sequence: seq,
              promptText: prompt.promptText,
              responseType: prompt.responseType,
              answerConfigJson: JSON.stringify(prompt.answerConfig),
              correctFeedback: prompt.correctFeedback,
              incorrectFeedback: prompt.incorrectFeedback,
              conceptId: prompt.conceptCode ? `concept:${prompt.conceptCode}` : null,
              onDay: prompt.onDay ?? null,
              difficulty: prompt.difficulty ?? null,
              whyCorrect: prompt.whyCorrect,
              whyOthersWrong: prompt.whyOthersWrong,
              caseEvidence: prompt.caseEvidence,
              detailedExplanation: prompt.detailedExplanation,
            })
            .run();
          counts.prompts += 1;
        });
      }

      for (const lectureInput of pack.content.lectures) {
        const id = lectureId(lectureInput.code);
        tx.insert(t.lecture)
          .values({
            id,
            code: lectureInput.code,
            title: lectureInput.title,
            specialty: lectureInput.specialty,
            topic: lectureInput.topic,
            lectureType: lectureInput.lectureType,
            summary: lectureInput.summary,
            audioScript: JSON.stringify(lectureInput.audioScript),
            keyPointsJson: JSON.stringify(lectureInput.keyPoints),
            estimatedMinutes: lectureInput.estimatedMinutes ?? 5,
            isDemo: false,
            contentOrigin: "IMPORTED",
          })
          .onConflictDoUpdate({
            target: t.lecture.id,
            set: {
              title: lectureInput.title,
              specialty: lectureInput.specialty,
              topic: lectureInput.topic,
              lectureType: lectureInput.lectureType,
              summary: lectureInput.summary,
              audioScript: JSON.stringify(lectureInput.audioScript),
              keyPointsJson: JSON.stringify(lectureInput.keyPoints),
              estimatedMinutes: lectureInput.estimatedMinutes ?? 5,
            },
          })
          .run();
        counts.lectures += 1;
        // Sections and concept links, which this used to skip: an imported
        // lecture arrived as a header with no body and nothing said so.
        counts.lectureSections += writeLectureChildren(tx, id, lectureInput);
      }

      /*
       * Sources and learning points (spec §8-10). These carry the provenance
       * of imported material — which question or guideline a patient came from
       * — so dropping them would leave content in the library that cannot be
       * traced back to anything.
       */
      for (const source of pack.content.sources) {
        const sourceId = `source:${source.code}`;
        tx.insert(t.contentSource)
          .values({
            id: sourceId,
            sourceType: source.sourceType,
            title: source.title,
            sourceIdentifier: source.sourceIdentifier,
            section: source.section,
            subsection: source.subsection,
            notes: source.notes,
            version: source.version,
            isDemo: false,
            packId: pack.manifest.packId,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          })
          .onConflictDoUpdate({
            target: t.contentSource.id,
            set: {
              title: source.title,
              sourceIdentifier: source.sourceIdentifier,
              section: source.section,
              subsection: source.subsection,
              notes: source.notes,
              updatedAt: nowIso(),
            },
          })
          .run();
        counts.sources += 1;

        source.fragments.forEach((fragment, index) => {
          tx.insert(t.sourceFragment)
            .values({
              id: `frg_${sourceId}_${index}`,
              contentSourceId: sourceId,
              fragmentIndex: index,
              label: fragment.label,
              rawText: fragment.rawText,
              normalizedText: fragment.rawText.toLowerCase().replace(/\s+/g, " ").trim(),
              createdAt: nowIso(),
              updatedAt: nowIso(),
            })
            .onConflictDoUpdate({
              target: t.sourceFragment.id,
              set: { label: fragment.label, rawText: fragment.rawText, updatedAt: nowIso() },
            })
            .run();
        });
      }

      for (const point of pack.content.learningPoints) {
        const pointId = `lp:${point.code}`;
        const sourceId = point.sourceCode ? `source:${point.sourceCode}` : null;
        tx.insert(t.learningPoint)
          .values({
            id: pointId,
            code: point.code,
            title: point.title,
            description: point.description,
            specialty: point.specialty,
            topic: point.topic,
            importance: point.importance,
            contentSourceId: sourceId,
            sourceFragmentId:
              sourceId && point.sourceFragmentIndex !== undefined
                ? `frg_${sourceId}_${point.sourceFragmentIndex}`
                : null,
            status: "UNPROCESSED",
            // Unreviewed for the same reason imported cases arrive as DRAFT:
            // review is a decision made in this installation (spec §7).
            reviewStatus: "UNREVIEWED",
            canonicalLearningPointId: null,
            isCanonical: true,
            packId: pack.manifest.packId,
            isDemo: false,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          })
          .onConflictDoUpdate({
            target: t.learningPoint.id,
            set: {
              title: point.title,
              description: point.description,
              specialty: point.specialty,
              topic: point.topic,
              importance: point.importance,
              contentSourceId: sourceId,
              updatedAt: nowIso(),
            },
          })
          .run();
        counts.learningPoints += 1;

        // Rebuilt wholesale so removing a code from a pack actually removes the
        // claim that the point is covered there.
        tx.delete(t.learningPointMapping)
          .where(eq(t.learningPointMapping.learningPointId, pointId))
          .run();

        for (const caseCode of point.caseCodes) {
          const mappedCaseId = `case:${caseCode}`;
          tx.insert(t.learningPointMapping)
            .values({
              id: `lpm:${point.code}:case:${caseCode}`,
              learningPointId: pointId,
              entityType: "CASE",
              entityId: mappedCaseId,
              caseId: mappedCaseId,
              lectureId: null,
              notes: "",
              createdAt: nowIso(),
            })
            .onConflictDoNothing()
            .run();

          // Also record the graded prompts inside that case, which is what
          // turns "present in a patient" into "actually tested" for the audit.
          for (const prompt of tx
            .select({ id: t.casePrompt.id })
            .from(t.casePrompt)
            .where(eq(t.casePrompt.caseId, mappedCaseId))
            .all()) {
            tx.insert(t.learningPointMapping)
              .values({
                id: `lpm:${point.code}:prompt:${prompt.id}`,
                learningPointId: pointId,
                entityType: "CASE_PROMPT",
                entityId: prompt.id,
                caseId: mappedCaseId,
                lectureId: null,
                notes: "",
                createdAt: nowIso(),
              })
              .onConflictDoNothing()
              .run();
          }
        }

        for (const lectureCode of point.lectureCodes) {
          const mappedLectureId = `lecture:${lectureCode}`;
          tx.insert(t.learningPointMapping)
            .values({
              id: `lpm:${point.code}:lecture:${lectureCode}`,
              learningPointId: pointId,
              entityType: "LECTURE",
              entityId: mappedLectureId,
              caseId: null,
              lectureId: mappedLectureId,
              notes: "",
              createdAt: nowIso(),
            })
            .onConflictDoNothing()
            .run();
        }
      }
    });
  } catch (cause) {
    return {
      ok: false,
      error: `Import failed and was rolled back: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      imported: empty,
    };
  }

  return { ok: true, imported: counts, packId: pack.manifest.packId };
}

export function listContentPacks(db: Db): t.ContentPackRow[] {
  return db.select().from(t.contentPack).all();
}
