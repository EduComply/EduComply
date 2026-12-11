# Learner assignment and notifications (SCRUM-20): contract for SCRUM-58 and the UI

Status: implemented on `feature/SCRUM-20-learner-assignments`. Endpoints are in
`docs/openapi.yaml` (tag `Enrolments`, `x-implementation: sprint-2`).

## What SCRUM-58 (publishing) must provide

Assignment reads only the state that publishing writes; it does not publish anything.

- `course.status = 'PUBLISHED'` (policy `learner.assign` refuses other states with 403).
- Exactly one `course_version` with `status = 'PUBLISHED'` per published course. Assignment
  pins that version (the highest `version_number` if there were ever several). When a new
  version is published, the previous one becomes `ARCHIVED`: existing enrolments keep their
  version, new assignments get the new one.
- A course marked PUBLISHED without a published version answers 409 `NO_PUBLISHED_VERSION`.

## Data model (migration `20261212000000_learner_enrolment`)

| Table          | Key facts                                                                                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enrolment`    | learner, course, exact `course_version_id` (composite FK with `course_id`), `assigned_by_id`, `assigned_at`, `status` (ASSIGNED, IN_PROGRESS, COMPLETED, WITHDRAWN), `ended_at`. One active (`ended_at IS NULL`) enrolment per learner and course. |
| `notification` | user, type `COURSE_ASSIGNED`, title, body, optional course and enrolment. Content immutable; `read_at` is set once.                                                                                                                                |

Database guarantees (trigger `enrolment_guard`): only active LEARNER accounts; only PUBLISHED
courses and versions; `assigned_by` is the course owner; learner, course, pinned version and
assignment time never change; ended enrolments are read-only; nothing is deleted.

## Endpoints for the UI (Figma "Learner Assignments", "Assign Course", "Assign Success", "Assign - No Learners Selected")

| Screen need                 | Endpoint                                                |
| --------------------------- | ------------------------------------------------------- |
| Pick learners               | `GET /learners?q=` (entitled owners only)               |
| Assign (one or many)        | `POST /courses/{courseId}/assignments` `{ learnerIds }` |
| Assigned learners of course | `GET /courses/{courseId}/assignments`                   |
| Learner "My Courses"        | `GET /me/courses`                                       |
| Notifications list / badge  | `GET /me/notifications` (`unreadCount`)                 |
| Mark read                   | `POST /me/notifications/{id}/read`                      |

"No learners selected" is a client-side state; the API also refuses an empty list (400).
`POST …/assignments` answers 201 with `assigned` and `alreadyAssigned`, or 200 when every
learner was already assigned (a retry is safe and sends no second notification).

## Decisions taken (to confirm with the team)

1. **Bulk is all-or-nothing on invalid learners** (422 lists the ids), but **already-assigned
   learners are skipped**, not an error. A retry after a timeout is therefore safe.
2. **Independent Course Creators** may assign learners to their own published courses: this
   is the existing, tested `learner.assign` policy. The brief says "owning Teacher"; Course
   Creators that are only _delegates_ can never assign (403).
3. **Notification text** is `You have been assigned <course title>` with title
   `Course assigned`, stored as written (a later course rename does not change old ones).
4. **Learner directory** `GET /learners` (new system action `learner.directory`) shows active
   learners' name and email to entitled course owners, like `/course-creators` does for
   delegation. Confirm this is acceptable for the institution.
5. A learner's role change does not end their enrolments (out of scope; decide with SCRUM-62).
