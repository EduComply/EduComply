# Content submission and Teacher review (SCRUM-57): design and contract

Status: **partly implemented.** The review state machine is built and tested
(`backend/src/modules/contentReview/domain/reviewWorkflow.ts`). Persistence and endpoints
wait for the video lesson table of SCRUM-17 (Himasha): reviews belong to lessons, and this
item must not create a competing lesson schema. This note is the contract both sides build
against.

## State machine (implemented)

```
DRAFT ──submit──▶ SUBMITTED ──approve──────────▶ APPROVED
  ▲                   └──request changes──▶ CHANGES_REQUESTED
  └──────── edit (from APPROVED or CHANGES_REQUESTED) ────────┘
```

| Rule                                                                                                            | Error                      |
| --------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Every content change increments `revision` and returns the lesson to DRAFT (clears approval)                    | —                          |
| SUBMITTED content cannot be edited until reviewed (proposed default, decision 1)                                | 409 `CONTENT_UNDER_REVIEW` |
| Only DRAFT can be submitted (CHANGES_REQUESTED must be edited first)                                            | 409 `NOT_SUBMITTABLE`      |
| Only SUBMITTED can be reviewed                                                                                  | 409 `NOT_SUBMITTED`        |
| Submit and review name the revision they saw; it must still be current                                          | 409 `STALE_REVISION`       |
| Request changes needs a comment (≤ 2000 characters); approve takes an optional one                              | 422 `COMMENT_REQUIRED`     |
| Owners skip review: on submit, an Independent Creator's or the owning Teacher's own content is approved at once | —                          |

`isPublishable(content, ownerRole)` is the publish check for **SCRUM-58**: on a
Teacher-owned course every lesson must be APPROVED **at its current revision**; courses of
Independent Course Creators need no review.

## Who (existing policies in `access/domain/policies.ts`, already tested)

- Submit: `content.submit` with the lesson's module — a delegate with "can submit" inside the
  delegated modules (outside → 404, without the flag → 403), or the owner with an entitlement.
- Review: `content.review` — only the owning **Teacher** (no entitlement needed; archived
  course → 403). Delegates 403, Independent Creators 403 (they have nothing to review),
  Admins, Learners and other users 404.

## Proposed persistence (to add with or after the SCRUM-17 lesson table)

Columns on the lesson table (owned by SCRUM-17):

| Column               | Type                                                                        | Notes                                                                     |
| -------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `review_state`       | enum `content_review_state` (DRAFT, SUBMITTED, APPROVED, CHANGES_REQUESTED) | default DRAFT                                                             |
| `revision`           | integer > 0                                                                 | +1 on every content UPDATE (trigger)                                      |
| `submitted_revision` | integer, nullable                                                           |                                                                           |
| `approved_revision`  | integer, nullable                                                           | CHECK: non-null ⇔ `review_state = 'APPROVED'`, and then equals `revision` |

New table owned by SCRUM-57, append-only (history of every decision):

```
content_review(
  id uuid pk, lesson_id uuid fk → lesson, lesson_revision int,
  action  enum (SUBMITTED, APPROVED, APPROVED_WITHOUT_REVIEW, CHANGES_REQUESTED),
  actor_id uuid fk → user, comment text null, created_at timestamptz
)
```

Database guarantees to add with it: a trigger that bumps `revision` and resets
`review_state` to DRAFT on any content change (so even a direct UPDATE cannot keep a stale
approval); `content_review` rows never updated or deleted; a lesson in a PUBLISHED version is
immutable (already the rule for modules — the lesson table must follow it).

## Proposed endpoints (planned in `docs/openapi.yaml`, tag `ContentReview`)

| Method and path                                   | Policy                                     | Body / result                                                  |
| ------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `POST /lessons/{lessonId}/submit`                 | `content.submit`                           | `{ revision }` → lesson review status                          |
| `POST /lessons/{lessonId}/review`                 | `content.review`                           | `{ revision, decision: APPROVE \| REQUEST_CHANGES, comment? }` |
| `GET /courses/{courseId}/reviews?state=SUBMITTED` | `content.review`                           | Teacher's queue for one course                                 |
| `GET /me/submissions`                             | new `submission.list_own` (COURSE_CREATOR) | The creator's own submissions and feedback                     |
| `GET /lessons/{lessonId}/reviews`                 | `module.view`                              | Review history (comments) of one lesson                        |

All bodies `z.strictObject`; status, reviewer and submitter are never taken from the client.

## Concurrency and audit (same pattern as SCRUM-18 / F-01)

Submit and review run in one transaction that locks the course, the actor's and owner's user
rows and the actor's grant FOR SHARE, then the lesson row FOR UPDATE, re-checks the policy and
the revision, writes the new state, a `content_review` row and the audit event
(`content.submitted`, `content.approved`, `content.changes_requested`). A concurrent edit
either waits for the review (and then returns the lesson to DRAFT) or commits first (and the
review fails with `STALE_REVISION`). A revoked grant or a role change during submit is handled
by the FOR SHARE locks.

## SCRUM-61 (sensitive segments)

Segments have their own states (DRAFT, SUBMITTED, APPROVED, REJECTED) and use
`content.review` for approval. They should reuse the same rules (revision-exact approval,
comment on rejection) but keep their own enum; do not assume the lesson states.

## Open decisions (team)

1. **Edits while SUBMITTED:** locked until reviewed (implemented default), or allowed and the
   submission is withdrawn back to DRAFT?
2. **Teacher's own edits on a Teacher course:** approved on submit (implemented), or should the
   Teacher's own content be publishable without any submit step?
3. **Revision identity:** a `revision` counter on the lesson row (proposed) versus SCRUM-17's
   versioning of lessons inside course versions (D-7). Agree with Himasha before migrating.
4. **Approve comment:** optional (implemented) or required?
