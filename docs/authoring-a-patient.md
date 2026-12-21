# Authoring a patient for General Hospital

A brief for producing case content that imports cleanly. Self-contained: paste
the whole file into whatever is writing the patients.

The deliverable is **one JSON file** — a content pack — imported at
`/settings/content/packs`. Import validates the whole pack, shows a summary,
and writes it in a single transaction, so a malformed pack changes nothing.

---

## 1. The envelope

```json
{
  "manifest": {
    "format": "general-hospital-content-pack",
    "schemaVersion": 2,
    "packId": "neuro-pack-001",
    "name": "Neurology patients",
    "version": "1.0.0",
    "author": "",
    "description": ""
  },
  "content": {
    "concepts": [],
    "actions": [],
    "labDefinitions": [],
    "cases": [],
    "lectures": [],
    "sources": [],
    "learningPoints": []
  }
}
```

`format` and `schemaVersion` are exact literals. Every collection may be empty
except the ones your cases depend on — see §7.

---

## 2. Enums, verbatim

Anything outside these lists fails validation.

| Field | Allowed values |
|---|---|
| `specialty` (case, concept) | `Internal Medicine` · `Neurology` · `Psychiatry` · `Pediatrics` · `OB/GYN` · `Surgery` · `Emergency Medicine` · `Preventive Care` |
| `findings[].category` | `HISTORY` · `EXAM` · `VITAL` · `LAB` · `IMAGING` · `ECG` · `OTHER` |
| `clinicalRole` (findings, labs, imaging) | `KEY_POSITIVE` · `KEY_NEGATIVE` · `CONTEXT` · `DISTRACTOR` |
| `classification` (action rules, plan options) | `REQUIRED` · `APPROPRIATE` · `OPTIONAL` · `UNNECESSARY` · `CONTRAINDICATED` |
| `prompts[].stage` | `HANDOFF` · `ADMISSION` · `ROUNDS` · `DISCHARGE` |
| `prompts[].responseType` | `MULTIPLE_CHOICE` · `ACTION` · `SHORT_TEXT` · `DIAGNOSIS` · `DISPOSITION` |
| `actions[].category` | `HISTORY` · `EXAM` · `ORDER` · `TREATMENT` · `CONSULT` · `DISPOSITION` |
| `labDefinitions[].category` | `CBC` · `BMP` · `LIVER` · `COAGULATION` · `CARDIAC` · `URINALYSIS` · `OTHER` |
| `imaging[].modality` | `CT` · `XRAY` · `US` · `MRI` · `ECHO` · `NUCLEAR` · `OTHER` |
| `careSetting` | `CLINIC` · `ED` · `INPATIENT` · `ICU` |
| `patientSex` | `M` · `F` |

Classifications are scored `+2 / +1 / 0 / −1 / −3` in that order.

Code formats:

- concept `code`: dotted uppercase, at least two parts — `NEURO.STROKE.01`
- action `actionCode`: `^[A-Z][A-Z0-9_]+$` — `ORDER_CT_HEAD`
- lab `code`: `^[A-Z][A-Z0-9_]*$` — `SODIUM`

---

## 3. A case

```json
{
  "code": "NEURO-001",
  "title": "Acute Ischaemic Stroke",
  "specialty": "Neurology",
  "topic": "Stroke",
  "primaryDiagnosis": "Acute ischaemic stroke in the left MCA territory",
  "difficulty": 3,
  "step3Importance": 5,

  "handoffScript": "Next is a 72-year-old woman who woke with right-sided weakness and aphasia…",
  "dailySignout": "Day 2 post-stroke, on aspirin and a statin, swallow screen passed…",
  "admissionOpening": "A 72-year-old woman is brought in with right-sided weakness…",
  "teachingPoint": "The time last known well, not the time found, starts the thrombolysis clock.",
  "careSetting": "INPATIENT",
  "minimumRoundsBeforeDischarge": 2,

  "patientAgeYears": 72,
  "patientSex": "F",
  "chiefComplaint": "right-sided weakness and difficulty speaking",
  "codeStatus": "Full code",
  "allergies": "No known drug allergies",

  "concepts": [{ "code": "NEURO.STROKE.01", "weight": 1 }],
  "findings": [],
  "labs": [],
  "imaging": [],
  "actionRules": [],
  "problems": [],
  "prompts": []
}
```

### careSetting

Where the encounter happens. Optional, defaulting to `INPATIENT`, so content
written before the field existed is unaffected.

**Set `CLINIC` for an ambulatory workup.** It is not cosmetic: a clinic patient
is given a clinic slot rather than a ward bed, is grouped under Clinic on the
service screen instead of the floor, and counts visits rather than hospital
days. Writing a clinic workup as an admission so it fits the ward would teach
the wrong shape of encounter.

`ED` and `ICU` are accepted and labelled, but today they are placed exactly as
`INPATIENT` is — their own units are the extension point, not built yet. Use
them when that is what the content is; the placement will follow.

Minimum lengths that bite: `handoffScript` and `admissionOpening` need 20
characters, `dailySignout` 10, `title`/`primaryDiagnosis` 3, `code` 3.
`difficulty` and `step3Importance` are integers 1–5.

### findings

Narrative chart data. `initiallyVisible: true` shows it from the door;
otherwise it stays hidden until the action in `triggerActionCode` is taken.

```json
{ "category": "EXAM", "label": "Neurological examination",
  "value": "Right facial droop, right arm drift, expressive aphasia",
  "initiallyVisible": true, "clinicalRole": "KEY_POSITIVE" }
```

### labs

Structured results. `labCode` must match a `labDefinitions` entry. Omit `flag`
and the seeder derives it from the reference range — prefer that.

```json
{ "labCode": "GLUCOSE", "value": "104", "collectedLabel": "On arrival",
  "clinicalRole": "CONTEXT" }
```

### imaging

```json
{ "studyName": "CT head without contrast", "modality": "CT",
  "performedLabel": "Hospital day 1",
  "impression": "No haemorrhage. Early loss of grey-white differentiation…",
  "findingsText": "", "clinicalRole": "KEY_POSITIVE" }
```

### actionRules

What happens when the learner orders something. `resultText` is the
deterministic result — the engine never invents one. Any action without a rule
returns *"No case-specific abnormality is defined for this test."*

```json
{ "actionCode": "ORDER_CT_HEAD", "classification": "REQUIRED",
  "resultText": "No acute haemorrhage.",
  "feedbackText": "Imaging comes before thrombolysis, to exclude bleed.",
  "conceptCode": "NEURO.STROKE.01" }
```

### problems

**This is what drives the daily note, so it matters most.** Each problem needs
**at least two** options. The learner is given the diagnosis and chooses the
management, so the options are the exercise: include the right ones, the
unnecessary ones and at least one that is actually harmful.

```json
{
  "label": "Acute ischaemic stroke",
  "assessmentText": "Left MCA territory infarct, last known well 06:00.",
  "isPrimary": true,
  "isExpected": true,
  "conceptCode": "NEURO.STROKE.01",
  "options": [
    { "label": "Permissive hypertension for 24 hours", "classification": "REQUIRED",
      "feedbackText": "Lowering pressure early worsens penumbral perfusion." },
    { "label": "Aspirin 325 mg once haemorrhage is excluded", "classification": "REQUIRED",
      "feedbackText": "" },
    { "label": "Swallow screen before anything by mouth", "classification": "REQUIRED",
      "feedbackText": "" },
    { "label": "Nifedipine to normalise the blood pressure", "classification": "CONTRAINDICATED",
      "feedbackText": "Abrupt lowering extends the infarct." }
  ]
}
```

Problems with `isExpected: false` are plausible-but-wrong additions the learner
should *not* put on the list.

Order matters: the admitting problem comes first, and each later problem joins
the list on a later hospital day, arriving badged "New today" with its
management unchosen.

### prompts

```json
{
  "stage": "ROUNDS",
  "promptText": "Her blood pressure is 186/98. What is the right response?",
  "responseType": "MULTIPLE_CHOICE",
  "answerConfig": {
    "kind": "MULTIPLE_CHOICE",
    "choices": [
      { "key": "a", "text": "Permit it and recheck in an hour",
        "why": "Perfusion of the penumbra depends on systemic pressure." },
      { "key": "b", "text": "Start a nicardipine infusion to reach 120/80",
        "why": "Dropping the pressure acutely extends the infarct." }
    ],
    "correctKey": "a"
  },
  "correctFeedback": "Permissive hypertension maintains penumbral flow.",
  "incorrectFeedback": "Lowering pressure acutely extends the infarct.",
  "conceptCode": "NEURO.STROKE.01",
  "whyCorrect": "",
  "whyOthersWrong": "",
  "caseEvidence": "",
  "detailedExplanation": ""
}
```

`answerConfig.kind` must match `responseType`. The five shapes:

| kind | fields |
|---|---|
| `MULTIPLE_CHOICE` / `DIAGNOSIS` / `DISPOSITION` | `choices` (≥2, unique keys), `correctKey` matching exactly one |
| `ACTION` | `options` (≥2 action codes), `correctActionCodes` (≥1, all present in `options`) |
| `SHORT_TEXT` | `acceptedAnswers` (≥1), optional `suggestions` |

The four `why…` fields are the layered explanation shown after answering. All
optional; absent sections simply don't render.

#### `choices[].why` — one line per option

Optional, and the single best thing you can add. After answering, the app
re-renders the option list marked up, each with its own line: the learner
reads why *the one they picked* was wrong instead of hunting for it in a
paragraph about all four. A prompt with no `why` anywhere falls back to the
`whyOthersWrong` paragraph, so older packs keep working unchanged.

Write one sentence per option, including the correct one. Name the mechanism
or the rule, not the verdict: "Dropping the pressure acutely extends the
infarct" teaches; "this is incorrect" does not.

#### Choice order does not matter

The app shuffles the options, seeded per patient, so do not bother arranging
them and do not worry that the answer is always first — it will not be. The
consequence: **no option may depend on its position.** No "all of the above",
no "both A and B", no "none of these".

#### How many `ROUNDS` prompts to write

One per hospital day you want to be busy. A question is spent once answered
and is never asked again, so three rounds prompts means three days with a
question. After that the patient has **quiet days**, which are deliberate: the
app fills them with a spaced-repetition question drawn from an earlier patient
whose concept has come round again. Two or three good questions beat five
padded ones.

`conceptCode` is what feeds that spacing engine. A prompt without one still
works, but it never comes back for review, so tag every prompt.

---

## 4. The difficulty bar

This is the part that decides whether the app is worth using. Aim at the
standard of a good commercial Step 3 question: **the selection should require
thought, not recognition.** Shorter stems are fine — better, in fact — but the
discrimination must be real.

**A question is at the bar when:**

- Every distractor is something a reasonable resident would actually consider
  on this patient. If you can delete an option without changing the difficulty,
  it was filler.
- The discriminating fact is *in the case data*, not in the stem. The learner
  should have to look at the potassium, the pressure or the film.
- The stem states findings, not conclusions. "Bicarbonate 10, anion gap 25"
  asks something; "she is in a severe anion-gap acidosis" has answered it.
- Two options are defensible and one is better. The split is about timing,
  sequence, threshold, or what to do *first* — the things Step 3 actually
  tests.

**A question is below the bar when:**

- One option is obviously absurd ("Discharge home on arrival" against a septic
  patient). Grading is not improved by a free throw.
- It asks for a definition or a number that is simply recalled.
- The stem gives the diagnosis away and then asks for the diagnosis.
- It is a vocabulary test for a guideline nobody consults at 2am.

Prefer management, sequencing and monitoring questions over naming ones, and
write about *this* patient — "her creatinine has risen to 1.9 overnight", not
"in acute kidney injury, which of the following…".

---

## 5. Rules that fail the import

- at least one concept, with a code that resolves
- at least one prompt, **including at least one `ROUNDS` prompt and one
  `DISCHARGE` prompt** — without them the case generates no work
- `correctKey` matches exactly one choice; no duplicate choice keys
- every `problems[].options` array has ≥2 entries
- every referenced `conceptCode`, `actionCode` and `labCode` resolves (§7)
- `patientAgeYears` between 0 and 120; `patientSex` is `M` or `F`
- every vital has a value; every imaging study has an impression

---

## 6. Where the text appears

Worth knowing, because each piece is read in a different place:

- `handoffScript` — read aloud at morning handoff when the patient is new
- `admissionOpening` — the one-liner an ED admission opens with; the chart's
  Presentation section also shows it
- `dailySignout` — the Summary tab's "Overnight sign-out", every day after; a
  clinic case shows it as "Last visit" instead
- `teachingPoint` — hidden behind a small affordance on Summary, and **not
  shown at all until the learner has worked a full day on the patient**. It is
  a consolidation line, not a hint: write what they should carry away having
  already made the decisions, and never anything that gives the case away. No
  coaching *about* the learner, either — "the bowel history is the reason this
  happened, and it is easy to skip when a child looks this unwell" both spoils
  the case and talks down to them. "Bowel and bladder function separates cord
  compression from mechanical back pain" says the same thing and teaches.
- `problems[].assessmentText` — the "Course" line under each problem in the
  hospital course

---

## 7. Carry what you reference

The importer writes concepts, actions and lab definitions *before* cases, and
skips any that already exist. So the safe rule is simple: **the pack carries
every concept, action and lab definition its cases mention.** Duplicates are
harmless; dangling references are not.

```json
"concepts": [
  { "code": "NEURO.STROKE.01", "name": "Acute ischaemic stroke management",
    "specialty": "Neurology", "topic": "Stroke", "importance": 5 }
],
"actions": [
  { "actionCode": "ORDER_CT_HEAD", "category": "ORDER",
    "displayName": "CT head without contrast",
    "synonyms": ["ct head", "head ct", "noncon head ct"] }
],
"labDefinitions": [
  { "code": "GLUCOSE", "displayName": "Glucose", "units": "mg/dL",
    "referenceLow": 70, "referenceHigh": 100, "category": "BMP" }
]
```

`synonyms` are lowercase spoken forms the speech matcher accepts.

---

## 8. Three things not to do

**Don't invent clinical data.** Every value a patient shows must be in the case
file. The engine has no fallback that makes something up — that is the whole
point of the deterministic design.

**Don't copy explanation text from a question bank.** Derived teaching in your
own words is the deliverable; verbatim proprietary explanations are not, and
the app's own rules say so. The same goes for stems: write the patient, don't
transcribe the question.

**Don't write like a narrator.** The app's prose problem is a particular
register — explaining the teaching while telling the story, flattering the
reader, or hedging. Concretely:

- No meta-commentary on the learner or the question: "this is easy to miss",
  "many residents forget", "the key here is", "importantly", "it is worth
  noting".
- No giving away the answer inside the stem or the opening line. State
  findings; let the reasoning be the learner's.
- No padded transitions: "In this scenario, given the clinical picture
  described above…". Cut to the fact.
- Clinical register, not essay register. "Creatinine 1.9, up from 0.8" beats
  "her renal function has shown a concerning deterioration".
- One idea per sentence, and stop when the idea is finished.

---

## 9. Loading it

1. Save the pack as `.json`.
2. Open `/settings/content/packs` and **drag the file onto the drop zone** (or
   click to pick it). It is checked as soon as it lands; pasting the JSON still
   works if you would rather.
3. Read the summary it shows you, then confirm.
4. Check `/settings/content` — the case should be listed, and
   `/settings/content/coverage` shows what it covers.

If a case arrives with validation errors it imports as a draft and won't be
scheduled until the errors are cleared; the case detail page lists them.

---

## 10. What changed, for authors who have written packs already

Nothing here breaks an existing pack. Every change is additive, and packs
written before these notes import and run exactly as they did.

- **`choices[].why` is new** (§3, prompts). One line per option, shown in the
  marked-up option list after answering. Without it the app falls back to the
  `whyOthersWrong` paragraph, as before. This is the highest-value thing to
  add to new content.
- **Choice order is now shuffled by the app**, seeded per patient. Stop
  arranging options, and never write one that depends on its position.
- **A rounds question is asked once and never repeated.** Write one per
  hospital day you want to be busy; two or three strong ones beat five.
  Running out is fine — see below.
- **Quiet days are a feature.** When a patient has no question left and every
  problem has a management decision recorded, the app fills the day with a
  spaced-repetition question drawn from an earlier patient whose concept has
  come round again. That only works for prompts that carry a `conceptCode`,
  so tag every prompt.
- **`teachingPoint` appears only after a full day's work** on the patient, and
  is no longer read out at handoff. Write it as what to carry away, not as a
  hint, and never let it give the case away (§6).
- **§4 is the difficulty bar.** It is the part worth reading twice.
