# Question banks (SCRUM-18): contract for SCRUM-19, SCRUM-59 and SCRUM-60

Status: implemented on `feature/SCRUM-18-question-bank`. Endpoints are in `docs/openapi.yaml`
(tag `QuestionBanks`, `x-implementation: sprint-2`). This note is what dependent work needs.

## Data model (migration `20261211000000_question_bank`)

| Table               | Key facts                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `question_bank`     | Owned by one course (`course_id`). Several banks per course. Active names unique per course (case-insensitive). Never deleted: `archived_at` is one-way and makes the bank read-only.                         |
| `question`          | Stable id: **reference this** from quizzes (SCRUM-59) and checkpoints (SCRUM-60). `(bank_id, course_id)` is a composite FK, so a question can never sit in another course's bank. `retired_at` is one-way.    |
| `question_revision` | Append-only content: `type`, `prompt`, `topic` (≤ 100), `difficulty` (`question_difficulty`), `explanation`, `options` JSON. Numbered 1, 2, 3 … per question; `question.current_revision` names the live one. |

`options` is `[{ id, text, isCorrect, feedback }]` (2–8). The database checks it per type:
SINGLE_CHOICE exactly one correct, MULTIPLE_CHOICE at least one, TRUE_FALSE exactly
`"True"`, `"False"` in that order with one correct; ids and texts unique. Option ids are new
for every revision.

## Rules for consumers

- **Published versions:** pin `(question_id, revision_number)` when a course version is
  published (SCRUM-58). Revisions never change, so the pinned content stays exactly as it was
  even after later edits or retirement. Draft quizzes may follow `current_revision`.
- **Retired questions** stay readable (old revisions) but are not offered for new quizzes:
  list endpoints hide them unless `includeRetired=true`.
- **SCRUM-19 selection rules** match on the current revision's `topic` (case-insensitive) and
  `difficulty`. `GET /courses/{courseId}/question-banks/{bankId}` returns active-question
  counts by topic and difficulty (`stats`) to validate rules against.
- **Learners never get an answer key.** Use `toLearnerQuestion` from
  `backend/src/modules/questionBanks/domain/question.ts` (allowlist: id, revision, type,
  prompt, option id + text). Staff endpoints return `AdminQuestion` with answer keys.

## Shared enum with SCRUM-19

`question_difficulty` (EASY/MEDIUM/HARD) is also created by SCRUM-19's migration
`20261210160350_assessment_config`. This migration creates it only if it does not exist
(`DO … EXCEPTION WHEN duplicate_object`). If SCRUM-18 merges **first**, SCRUM-19's
`CREATE TYPE` must become idempotent the same way before it merges. In `schema.prisma` keep a
single `enum QuestionDifficulty` when the two branches are merged.

After both are merged, add the foreign key
`assessment_config.question_bank_id → question_bank(id)` (SCRUM-19 left it out on purpose),
and check that the bank belongs to the version's course.

## Who may do what (`backend/src/modules/access/domain/policies.ts`)

| Actor                                                    | Read (`question_bank.view`) | Change (`content.edit_quizzes`, course level) |
| -------------------------------------------------------- | --------------------------- | --------------------------------------------- |
| Course owner (Teacher / Independent Creator)             | yes                         | with an effective course-creation entitlement |
| Delegate, ENTIRE_COURSE grant with "edit quizzes"        | yes                         | yes                                           |
| Delegate without "edit quizzes", or SELECTED_MODULES     | 403                         | 403                                           |
| Admin, Learner, unrelated Teacher/Creator, revoked grant | 404                         | 404                                           |

Archived courses: readable by the owner, never changeable (403).

## Open decisions (team / client)

1. SELECTED_MODULES delegates who edit a lesson's quiz (SCRUM-59) may need to _pick_ questions
   from the course bank. Today they cannot read banks (conservative). Decide whether
   `question_bank.view` should allow them read-only access.
2. Whether a question may be retired while a published version uses it (allowed today: the
   published version keeps its pinned revision).
3. Whether archiving a bank must be refused while a DRAFT assessment config refers to it (needs
   the SCRUM-19 foreign key first).
