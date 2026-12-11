# Content submission and Teacher review (SCRUM-57)

Status: **implemented** on `feature/SCRUM-57-content-review`, built on the SCRUM-17 video
lesson table (`video`). Endpoints are in `docs/openapi.yaml` (tag `ContentReview`,
`x-implementation: sprint-2`).

## State machine

```
DRAFT ──submit──▶ SUBMITTED ──approve──────────▶ APPROVED
  ▲                   └──request changes──▶ CHANGES_REQUESTED
  └──────── edit (from APPROVED or CHANGES_REQUESTED) ────────┘
```

| Rule                                                                                         | Error                      |
| -------------------------------------------------------------------------------------------- | -------------------------- |
| Every content change of a video increments its revision and returns it to DRAFT              | —                          |
| A video waiting for review cannot be edited (enforced by PostgreSQL)                         | 409 (database conflict)    |
| Only DRAFT can be submitted (CHANGES_REQUESTED must be edited first)                         | 409 `NOT_SUBMITTABLE`      |
| Only SUBMITTED can be reviewed                                                               | 409 `NOT_SUBMITTED`        |
| Submit and review name the revision they saw; it must still be current                       | 409 `STALE_REVISION`       |
| Request changes needs a comment (≤ 2000 characters); approve takes an optional one           | 422 `COMMENT_REQUIRED`     |
| Owners skip review: the owning Teacher's or an Independent Creator's submit approves at once | —                          |
| Reviews change only while the version is DRAFT                                               | 409 `VERSION_NOT_EDITABLE` |

"Content change" means `title`, `description`, `duration_seconds`, `storage_key` or
`required_watch_percent`. Reordering videos is not a content change.

## Endpoints

| Method and path                   | Policy                | Notes                                                          |
| --------------------------------- | --------------------- | -------------------------------------------------------------- |
| `POST /videos/{videoId}/submit`   | `content.submit`      | `{ revision }`                                                 |
| `POST /videos/{videoId}/review`   | `content.review`      | `{ revision, decision: APPROVE \| REQUEST_CHANGES, comment? }` |
| `GET /videos/{videoId}/reviews`   | `module.view`         | Status and full history with comments                          |
| `GET /courses/{courseId}/reviews` | `content.review`      | Teacher's queue; `?state=` (default SUBMITTED, or ALL)         |
| `GET /me/submissions`             | `submission.list_own` | Course Creator's own submissions, with the Teacher's feedback  |

Who: a delegate with "can submit" inside the delegated modules (outside → 404, without the
flag → 403), or the owner with an entitlement, submits. Only the owning Teacher reviews.
Delegates and Independent Creators get 403; Admins, Learners and other users get 404.

## Persistence (migration `20261213000000_content_review`)

- `video_review`: one row per video (created by trigger `video_review_init`; removed with a
  deleted draft video). Holds `state`, `revision`, `submitted_revision`, `approved_revision`,
  submitter and time. CHECK constraints keep it consistent; trigger `video_review_guard` allows
  only valid transitions and only while the version is DRAFT.
- Trigger `video_review_on_edit` on `video` bumps the revision on a content change, and refuses
  the change while the video is SUBMITTED.
- `content_review_event`: append-only history of every submission and decision, with comments.
- The `video` table gains only these triggers; none of its columns change.

## Concurrency and audit

Submit and review lock, in one transaction:

1. the course, the actor's and owner's user rows, and the actor's grant (FOR SHARE, the F-01
   pattern);
2. then the version, the video and its review row (FOR UPDATE, the same course → version →
   video order as SCRUM-17's edits).

A concurrent edit either commits first (the review then fails with STALE_REVISION) or is
refused while the video is SUBMITTED. A committed race test proves an approval never covers
content the Teacher did not see.

Audit events, in the same transaction: `content.submitted`, `content.approved`,
`content.approved_without_review` and `content.changes_requested`. Refusals write
`authz.denied`.

## For SCRUM-58 (publishing): plug-in for `reviewBlockers`

`publishService.ts` already has an empty `reviewBlockers()`. After both branches are merged:

```ts
import { reviewBlockersOf } from '../../contentReview/application/contentReviewService.js';
// in loadContent: const reviews = await db.listVersionReviews([version.id]);
// in blockersOf:  ...reviewBlockersOf(videos, reviews, ownerRole)
```

It returns `CONTENT_NOT_APPROVED` for every video of a Teacher-owned course that is not
APPROVED at its current revision. Independent Creators' courses never need review. The
publish use case needs a store that offers `listVersionReviews` (`ContentReviewReader`).

## Decisions taken (to confirm with the team)

1. Edits while SUBMITTED are **locked** until the Teacher reviews.
2. The owning Teacher's own submit approves at once (the Teacher is the reviewer).
3. **New draft versions need re-approval:** videos copied into a new draft version start as
   DRAFT revision 1 (a new version is new content to sign off).
4. The approve comment is optional.
5. Sensitive segments (SCRUM-61) keep their own approval; they are not part of a video's
   content revision.
