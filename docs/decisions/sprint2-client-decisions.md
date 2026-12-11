# Sprint 2: client decisions (D-7, D-9) and course ownership transfer design (F-05)

Jira: **SCRUM-62** · Owner: Bhagya Ranaweera · Sprint 2 (11 Dec 2026 to 1 Jan 2027)

This file has three parts:

1. The questions to send to the client, ready to paste into an email.
2. A decision log. Fill in each answer when the client replies, and copy it to SCRUM-62 in Jira.
3. The design for the Admin "transfer course ownership" action (review finding F-05), to be built next sprint once D-9 is answered.

Background: `docs/reviews/phase1-phase2-code-review.md`, sections 20 (open decisions) and 21 (F-05).

---

## 1. Questions for the client

> **Subject:** EduComply: six decisions we need from you for Sprint 2
>
> Hello,
>
> While finishing the role and permission update we found a few points that only you can
> decide. Two of them (1 and 2) affect work starting this sprint, so an answer this week
> would help us most.
>
> **1. Course Creator access to future versions (D-7).** When a Teacher gives a Course
> Creator access to the _entire course_, should that access also cover **new versions** of
> the course created later? Today it does ("all modules, now and in future"). The
> alternative is that access stops at the version that existed when it was granted, and the
> Teacher grants it again for each new version.
>
> **2. Who takes over a Teacher's courses (D-9).** When a Teacher leaves or stops being a
> Teacher, their courses can no longer be opened by anyone. We propose that an **Admin can
> transfer a course to another Teacher**, with a reason, and that the transfer is recorded
> in the audit log. Is that acceptable? Should the new owner be any active Teacher, or only
> a Teacher in the same department or team?
>
> **3. REVIEWER accounts (D-1).** A few accounts still have the old Sprint 1 "Reviewer"
> role. Should they become **Admin** or **Learner** accounts?
>
> **4. Access per video (D-5).** Your feedback mentions giving Course Creators access to
> "modules/videos". Is access **per module** enough, or do you need access **per video**?
>
> **5. Notifications on assignment (D-6).** When a Teacher assigns a course to a learner,
> should the learner get a **notification** (email or in-app)?
>
> **6. One organisation or many (D-2).** Will EduComply serve **one institution** for now,
> or should we prepare for several organisations using the same system (SaaS)?
>
> Thank you,
> Bhagya Ranaweera, EduComply team lead

---

## 2. Decision log

Update a row when the client answers. Copy the answer and date into SCRUM-62.

| ID  | Question                                        | Answer  | Date | Affects                                         |
| --- | ----------------------------------------------- | ------- | ---- | ----------------------------------------------- |
| D-7 | Entire-course access covers future versions?    | Pending |      | SCRUM-17 (Himasha), `moduleInScope` in policies |
| D-9 | Admin transfers courses of a departing Teacher? | Pending |      | F-05 design below, Sprint 3                     |
| D-1 | REVIEWER accounts become ADMIN or LEARNER?      | Pending |      | `npm run db:legacy-roles` list, role migration  |
| D-5 | Delegation per video, or per module only?       | Pending |      | SCRUM-17, delegation scope                      |
| D-6 | Notify learners on assignment?                  | Pending |      | SCRUM-20 (januda)                               |
| D-2 | One institution or many (SaaS)?                 | Pending |      | Data model from Sprint 3 on                     |

**After D-7 is answered:** tell Himasha the answer the same day. SCRUM-17 creates new course
versions, and `moduleInScope()` in `backend/src/modules/access/domain/policies.ts` currently
treats `ENTIRE_COURSE` as covering every version.

- If the answer is **yes**, nothing changes.
- If the answer is **no**, an `ENTIRE_COURSE` grant must be pinned to a version. The grant
  then stores `course_version_id`, like `SELECTED_MODULES` does, and the creation of a new
  version leaves existing grants on the old version.

---

## 3. Design: Admin transfers course ownership (F-05)

Status: **proposal, waiting for D-9.** Planned for Sprint 3.

### 3.1 The problem

`course.owner_id` can never change. The `course_guard` trigger rejects any update of it
(`20261205010000_course_access_foundation/migration.sql`, lines 215-218). When a Teacher
loses the TEACHER role or is deactivated:

- the grants they issued are revoked (`revokeAccessOnRoleChange`);
- `authorizeCourse` no longer treats them as the owner, because owners need an authoring role;
- an Admin gets 404 on every course endpoint, by design.

So the course and its whole history become unreachable through the application.

### 3.2 What the Admin does

1. In **User Management**, the Admin opens the departing user. A new panel, **Owned courses**,
   lists their courses: code, title, status and the number of active grants.
2. The Admin presses **Transfer**, picks an active Teacher and writes a reason (required).
3. The course moves to the new Teacher. The old owner, the new owner and the reason are all
   stored and audited.

The Admin sees only the minimum list (code, title, status). This does not give Admins read
access to course content, which stays a separate client decision (D-4).

### 3.3 API

| Method and path                                       | Action (policies.ts)        | Notes                                                                                      |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /api/v1/admin/users/{userId}/owned-courses`      | `course.transfer_ownership` | Minimal list only. 404 if the user does not exist.                                         |
| `POST /api/v1/courses/{courseId}/ownership-transfers` | `course.transfer_ownership` | Body `z.strictObject({ newOwnerId: uuid, reason: 1..500 })`. 201 with the transfer record. |

- `course.transfer_ownership` is a new **system** action in `SYSTEM_ACTIONS`, allowed for
  `ADMIN` only. No role checks go in routers or React.
- The old owner is read from the database, never from the request body.

### 3.4 Data model

A new append-only table records every transfer:

```sql
CREATE TABLE "course_ownership_transfer" (
  "id"                UUID PRIMARY KEY,
  "course_id"         UUID NOT NULL REFERENCES "course"("id") ON DELETE RESTRICT,
  "from_owner_id"     UUID NOT NULL REFERENCES "user"("id")   ON DELETE RESTRICT,
  "to_owner_id"       UUID NOT NULL REFERENCES "user"("id")   ON DELETE RESTRICT,
  "transferred_by_id" UUID NOT NULL REFERENCES "user"("id")   ON DELETE RESTRICT,
  "reason"            VARCHAR(500) NOT NULL,
  "transferred_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "txid"              BIGINT NOT NULL DEFAULT txid_current(),
  CONSTRAINT "cot_new_owner_chk" CHECK ("from_owner_id" <> "to_owner_id"),
  CONSTRAINT "cot_reason_not_blank_chk" CHECK (btrim("reason") <> '')
);
```

A trigger rejects `UPDATE` and `DELETE` on this table, so history can't be rewritten.

### 3.5 The controlled way past `course_guard`

`course_guard` allows `owner_id` to change **only if a matching transfer row was inserted in
the same database transaction**:

```sql
IF NEW.owner_id <> OLD.owner_id THEN
  IF NOT EXISTS (
    SELECT 1 FROM "course_ownership_transfer"
    WHERE course_id = NEW.id
      AND from_owner_id = OLD.owner_id
      AND to_owner_id = NEW.owner_id
      AND txid = txid_current()
  ) THEN
    RAISE EXCEPTION 'course ownership changes only through an ownership transfer'
      USING ERRCODE = 'check_violation';
  END IF;
  -- the new owner must be an active TEACHER (same check as on INSERT)
END IF;
-- created_by_id stays immutable: it records who created the course
```

This is safer than the session-flag idea in the review. Any database connection could set a
session flag, but nobody can fake `txid_current()`, and the transfer row is also the audit
record.

### 3.6 Use case: `AccessService.transferCourseOwnership`

All of this runs in **one transaction**:

1. `lockCourse(courseId)` with `FOR UPDATE`. 404 if missing. 409 `COURSE_ARCHIVED` if archived.
2. `lockUsersForShare([oldOwner, newOwner, admin])`. The new owner must be an active TEACHER
   (422 `INVALID_NEW_OWNER`), and the actor must still be an active ADMIN.
3. Insert the `course_ownership_transfer` row, then update `course.owner_id`.
4. **Revoke every active Course Creator grant on the course** with the reason
   `OWNERSHIP_TRANSFERRED`, and write a `creator_permission.revoked` audit event for each.
   The grants were issued by the old owner, `ccp_guard` requires the grantor to be the owner,
   and the new owner did not choose these people. The new owner sees the revoked list and
   can grant access again in one click.
5. Write the audit event `course.ownership_transferred` with metadata `{ fromOwnerId,
toOwnerId, reason, transferId, revokedPermissionIds }`.

Draft versions, modules and submitted content stay as they are, and the new owner reviews
them from now on. Published versions are not touched.

### 3.7 Open points for the client (with D-9)

- May an **independent Course Creator's** courses be transferred too, and to whom (another
  Course Creator, or a Teacher)? This design covers Teacher-owned courses only.
- Should a transfer be **required before** an Admin can remove the TEACHER role from someone
  who still owns courses? The alternative is a warning: "This user owns 4 courses. Transfer
  them first?"

### 3.8 Tests to write

- **Policies (unit):** only an active ADMIN holds `course.transfer_ownership`.
- **Service (unit, memory store):** the transfer moves ownership, revokes grants, audits, and
  rejects an archived course, an inactive or non-Teacher new owner, and a same-owner transfer.
- **HTTP:** 403 for non-admins, 400 for unknown body fields (`ownerId`, `fromOwnerId`), 201
  for an Admin.
- **DB:** a direct `UPDATE course SET owner_id` is still rejected; a transfer row in another
  transaction does not unlock the update; the transfer table rejects UPDATE and DELETE.
- **Regression (from the review):** after a transfer the new owner has access, the old owner
  gets 404, and the audit entry exists.

### 3.9 Estimate

About 5 story points: a migration with the table and trigger change, one use case, two
endpoints, an Admin UI panel, and tests.
