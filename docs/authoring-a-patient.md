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

### patientSex and patientAgeYears — set both

Technically optional. In practice **always write them**, because the app now
names the patient from them.

A synthetic patient is given a name from a roster, and the roster is filtered
by the case's stated sex and age band. A case that leaves `patientSex` unset
gets a name from the whole roster, so about half the time the chart is headed
"Margaret Lewis" above prose that says "he" — which reads as a bug in the app
and undermines everything else on the screen. `patientAgeYears` under 13 picks
a child's name, and the chart header shows the age.

The case validator warns when either is missing, and says so more loudly when
the case's own prose uses gendered pronouns.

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

`imageAssetPath` attaches a picture of the finding itself — an ECG strip, a
photograph. See §8.

```json
{ "category": "ECG", "label": "12-lead ECG", "value": "Sinus tachycardia at 112",
  "imageAssetPath": "ecg/sinus-tach-112.png", "initiallyVisible": true }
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

`imageAssetPath` and `thumbnailAssetPath` attach the film. See §8.

### onDay — a patient who changes overnight

Findings, labs and imaging each take an optional `onDay` (default 1): the
hospital day from which that value applies. **Write the same thing twice with
a later day and the later one supersedes it** — matched on `category` + `label`
for a finding, on `labCode` for a lab, on `studyName` for a study.

```json
"labs": [
  { "labCode": "CR", "value": "0.8", "collectedLabel": "Admission" },
  { "labCode": "CR", "value": "1.9", "collectedLabel": "Hospital day 3",
    "onDay": 3 }
]
```

The chart shows 0.8 until day 3 and 1.9 from then on, and the trend disclosure
under the value shows the learner what they were shown earlier. Nothing is
interpolated: a day with no new value keeps the last one written.

This is the difference between a patient worth staying with and a snapshot you
work once. The patients worth writing are the ones where something *happens*:
a creatinine that climbs, a fever that breaks, a repeat film that changes the
plan. Pair a changed value with a `prompts[].onDay` question about it.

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
  "onDay": 2,
  "difficulty": 4,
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

#### `onDay` and `difficulty`

Both optional, both new.

`onDay` is the hospital day a question **becomes** askable — not the only day
it can be asked, so a learner who skips a day does not lose it. Use it for a
question that only makes sense once something has happened: the culture is
back, the creatinine has climbed, the repeat film is in. On the day it
unlocks it jumps the queue, because it was written for the state the patient
is in right now. Pair it with an `onDay` on the data it is about.

`difficulty` is 1 (recall) to 5 (hard discrimination). A patient's questions
are asked easiest-first, so the day-1 question is the orientation one and the
discrimination comes later in the stay. Omit it and the question is treated as
a 3 but reported as untagged on the coverage page, so the library's mix stays
honest.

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
- `patientAgeYears` between 0 and 120; `patientSex` is `M` or `F` (both
  optional, but a case missing either gets a validation warning — see §3)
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

**This is now enforced, not advice.** An import is refused outright if a pack
names a concept, action or lab code it neither carries nor finds installed,
and the check runs on *Check pack* so you see it before the confirm button.
Action codes are collected from everywhere they can hide:
`findings[].triggerActionCode`, `labs[].triggerActionCode`,
`imaging[].triggerActionCode`, `actionRules[].actionCode`,
`problems[].options[].actionCode`, and an ACTION prompt's `options` and
`correctActionCodes`. Concepts likewise, including the ones named only by a
prompt, an action rule, a problem or a plan option.

**Do not assume the demo library is installed.** An installation with no demo
content is a real configuration, and a pack that relies on the bundled actions
being there will refuse to import on one. Carry what you name.

---

## 8. Images

Reading the strip is the skill; a sentence describing it is a different and
easier question. Two fields attach one:

| Field | Served from | Example value |
|---|---|---|
| `findings[].imageAssetPath` | `public/findings/` | `"ecg/nstemi-lateral.png"` |
| `imaging[].imageAssetPath` | `public/imaging/` | `"cxr/rll-consolidation.png"` |
| `imaging[].thumbnailAssetPath` | `public/imaging/` | `"cxr/rll-thumb.png"` |

A path is relative to its folder; an absolute path or a full URL passes
through unchanged. **Ship the images separately from the JSON** — drop them
into the folders above. The pack imports fine before they arrive: a missing
file renders nothing rather than a broken frame, so the authored text still
stands on its own.

Write the text so it does. An image is an addition to a finding, never a
replacement for its value — a learner with images off, or a file that never
arrived, must still be able to answer the question.

**Only your own images, or ones you hold a licence for.** Not figures,
radiographs or tracings from a question bank, textbook or journal. The media
folders are gitignored for that reason: those files stay on the machine and
are never committed.

---

## 9. Three things not to do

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

## 10. Loading it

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

## 11. What changed, for authors who have written packs already

Nothing here breaks an existing pack. Every change is additive, and packs
written before these notes import and run exactly as they did.

**From the first revision**

- **`choices[].why`** (§3). One line per option, shown in the marked-up option
  list after answering. Without it the app falls back to the `whyOthersWrong`
  paragraph, as before. Still the highest-value thing to add.
- **Choice order is shuffled by the app**, seeded per patient. Stop arranging
  options, and never write one that depends on its position.
- **A rounds question is asked once and never repeated.** Write one per
  hospital day you want busy; two or three strong ones beat five.
- **Quiet days are a feature.** With no question left and every problem
  decided, the app fills the day with a spaced-repetition question from an
  earlier patient whose concept has come round again. That needs a
  `conceptCode` on the prompt, so tag every prompt.
- **`teachingPoint` appears only after a full day's work**, and never at
  handoff. Write it as what to carry away (§6).
- **§4 is the difficulty bar.** The part worth reading twice.

**New in this revision**

- **Write `patientSex` and `patientAgeYears` on every case** (§3). They now
  choose the patient's name. Leaving them out is what produced charts headed
  by a woman's name above a man's story. A missing one is a validation
  warning.

- **Unresolved action codes now refuse an import**, the way concepts and labs
  already did (§7). A pack that named forty actions it did not carry used to
  import "successfully" and leave every case failing validation. Each missing
  code is reported once, with the cases that use it, in the *Check pack*
  preview.
- **Imported lectures get their body.** The importer wrote the lecture header
  and neither its sections nor its concept links, so an imported lecture was
  an empty shell. The seeder and the importer now share one writer.
- **Publish a whole batch at once.** After importing, the summary says how
  many cases arrived as drafts and that a draft never reaches the service, and
  offers to publish every one that validates; the content library offers the
  same. The validation gate is unchanged — anything that fails stays a draft
  and is named.

- **`onDay` on findings, labs and imaging** (§3). Write a value again with a
  later day and it supersedes the earlier one, so a creatinine can climb. The
  default is 1, which is what all existing content is.
- **`onDay` on a prompt** (§3). The day a question becomes askable, for one
  that only makes sense after something has happened. It jumps the queue on
  the day it unlocks.
- **`difficulty` on a prompt** (§3). 1–5; questions are asked easiest-first.
  Untagged is reported as untagged rather than silently counted as a 3.
- **Images** (§8). `findings[].imageAssetPath` for ECG strips and
  photographs, `imaging[].imageAssetPath` for films. The files ship separately
  and a missing one renders nothing.
- **Exported packs are now complete.** Exporting from the app carries the
  problem lists, action definitions and lab definitions the cases reference,
  so an exported pack re-imports into a fresh install. It did not before.
