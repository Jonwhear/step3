/**
 * The roster synthetic patients are named from.
 *
 * Names carry a sex and an age band because the case's prose does. A case
 * written about a man says "he" in every stem, and calling that patient
 * Margaret Lewis makes the whole chart read as a mistake — which it was: the
 * pool used to be a flat list, so roughly half of every batch was named
 * against its own content, and the header said "72 F" above a Joseph.
 *
 * Nothing here is clinical. It only decides what the patient is called.
 */

export type NameSex = "M" | "F";

export interface PatientName {
  name: string;
  sex: NameSex;
  /** Suits a child; adults are never given one of these. */
  child?: boolean;
}

/** Below this age a patient is named from the child set. */
export const CHILD_NAME_MAX_AGE = 13;

export const DEMO_PATIENT_NAMES: readonly PatientName[] = [
  /* --- women ----------------------------------------------------------- */
  { name: "Margaret Lewis", sex: "F" },
  { name: "Teresa Moore", sex: "F" },
  { name: "Linda Parker", sex: "F" },
  { name: "Sarah Reed", sex: "F" },
  { name: "Patricia Nguyen", sex: "F" },
  { name: "Emily Foster", sex: "F" },
  { name: "Rachel Kim", sex: "F" },
  { name: "Karen Bell", sex: "F" },
  { name: "Olivia Harris", sex: "F" },
  { name: "Maria Lopez", sex: "F" },
  { name: "Deborah Shaw", sex: "F" },
  { name: "Angela Boateng", sex: "F" },
  { name: "Helen Vasquez", sex: "F" },
  { name: "Nadia Haddad", sex: "F" },
  { name: "Frances Doyle", sex: "F" },
  { name: "Priya Raman", sex: "F" },

  /* --- men ------------------------------------------------------------- */
  { name: "Robert Hill", sex: "M" },
  { name: "James Carter", sex: "M" },
  { name: "Michael Evans", sex: "M" },
  { name: "Daniel Brooks", sex: "M" },
  { name: "Anthony Rivera", sex: "M" },
  { name: "David Morgan", sex: "M" },
  { name: "Samuel Wright", sex: "M" },
  { name: "Thomas Price", sex: "M" },
  { name: "Joseph Clark", sex: "M" },
  { name: "William Adams", sex: "M" },
  { name: "Harold Vance", sex: "M" },
  { name: "Marcus Bell", sex: "M" },
  { name: "Eduardo Salas", sex: "M" },
  { name: "Omar Farouk", sex: "M" },
  { name: "Kenneth Ward", sex: "M" },
  { name: "Victor Osei", sex: "M" },

  /* --- children -------------------------------------------------------- */
  { name: "Lily Carter", sex: "F", child: true },
  { name: "Ava Mitchell", sex: "F", child: true },
  { name: "Maya Fletcher", sex: "F", child: true },
  { name: "Ruby Nakamura", sex: "F", child: true },
  { name: "Isla Donnelly", sex: "F", child: true },
  { name: "Zara Mensah", sex: "F", child: true },
  { name: "Noah Pereira", sex: "M", child: true },
  { name: "Eli Sandoval", sex: "M", child: true },
  { name: "Theo Jenkins", sex: "M", child: true },
  { name: "Caleb Ortiz", sex: "M", child: true },
  { name: "Arjun Patel", sex: "M", child: true },
  { name: "Milo Fraser", sex: "M", child: true },
];

/**
 * The names that suit a patient of this sex and age, most specific first.
 *
 * Returns progressively wider pools rather than one list, so a caller takes
 * the best fit available and still has somewhere to go when a long service
 * has used every matching name. It never returns an empty array.
 */
export function nameCandidates(
  sex: string | null | undefined,
  ageYears: number | null | undefined,
): readonly (readonly PatientName[])[] {
  const wantsChild = typeof ageYears === "number" && ageYears < CHILD_NAME_MAX_AGE;
  const matchesSex = (entry: PatientName) => sex !== "M" && sex !== "F" ? true : entry.sex === sex;

  const exact = DEMO_PATIENT_NAMES.filter(
    (entry) => matchesSex(entry) && Boolean(entry.child) === wantsChild,
  );
  const rightSex = DEMO_PATIENT_NAMES.filter(matchesSex);

  // Age is a softer constraint than sex: an adult name on a teenager reads
  // oddly, a man's name on a woman's chart reads as an error.
  return [exact, rightSex, DEMO_PATIENT_NAMES].filter((pool) => pool.length > 0);
}
