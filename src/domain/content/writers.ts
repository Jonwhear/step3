/**
 * Child-row writers shared by the demo seeder and the pack importer.
 *
 * The two used to write the same tables from two places, and they drifted:
 * the seeder wrote a lecture's sections and concept links, the importer wrote
 * only the header, so an imported lecture had no body and nothing said so.
 * A shared writer is the fix — whoever adds a column adds it once.
 */

import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as t from "@/db/schema";
import type { LectureInput } from "@/content/schema";

/** The id convention both callers use, in one place. */
export function lectureId(code: string): string {
  return `lecture:${code}`;
}

export function conceptId(code: string): string {
  return `concept:${code}`;
}

/**
 * Replaces a lecture's sections and concept links.
 *
 * Structured sections when the lecture authors them; otherwise one section per
 * script paragraph with no heading, which the player renders as "Part N".
 * Either way the audio path is identical (spec §17).
 *
 * Returns the number of sections written, which both callers report.
 */
export function writeLectureChildren(
  db: Db,
  id: string,
  lecture: Pick<LectureInput, "conceptCodes" | "audioScript"> & {
    sections?: LectureInput["sections"];
  },
): number {
  db.delete(t.lectureConcept).where(eq(t.lectureConcept.lectureId, id)).run();
  for (const code of lecture.conceptCodes) {
    db.insert(t.lectureConcept)
      .values({ lectureId: id, conceptId: conceptId(code) })
      .onConflictDoNothing()
      .run();
  }

  db.delete(t.lectureSection).where(eq(t.lectureSection.lectureId, id)).run();

  const sections = lecture.sections?.length
    ? lecture.sections.map((s) => ({
        heading: s.heading,
        body: s.body,
        mediaType: s.mediaType ?? null,
        mediaAssetPath: s.mediaAssetPath ?? null,
        caption: s.caption ?? null,
        altText: s.altText ?? null,
      }))
    : (lecture.audioScript ?? []).map((body) => ({
        heading: "",
        body,
        mediaType: null,
        mediaAssetPath: null,
        caption: null,
        altText: null,
      }));

  sections.forEach((section, index) => {
    db.insert(t.lectureSection)
      .values({
        id: `${id}:section:${index}`,
        lectureId: id,
        heading: section.heading,
        body: section.body,
        displayOrder: index,
        ttsOrder: index,
        mediaType: section.mediaType,
        mediaAssetPath: section.mediaAssetPath,
        caption: section.caption,
        altText: section.altText,
      })
      .run();
  });

  return sections.length;
}
