# Design: Admin transfers course ownership (F-05)

Jira: **SCRUM-62** · Status: **proposal**, planned for Sprint 3.

Background: `docs/reviews/phase1-phase2-code-review.md`, finding F-05.

## 1. The problem

`course.owner_id` can never change. The `course_guard` trigger rejects any update of it
(`20261205010000_course_access_foundation/migration.sql`, lines 215-218). When a Teacher
loses the TEACHER role or is deactivated:

- the grants they issued are revoked (`revokeAccessOnRoleChange`);
- `authorizeCourse` no longer treats them as the owner, because owners need an authoring role;
- an Admin gets 404 on every course endpoint, by design.

So the course and its whole history become unreachable through the application.

## 2. What the Admin does

1. In **User Management**, the Admin opens the departing user. A new panel, **Owned courses**,
   lists their courses: code, title, status and the number of active grants.
2. The Admin presses **Transfer**, picks an active Teacher and writes a reason (required).
3. The course moves to the new Teacher. The old owner, the new owner and the reason are all
   stored and audited.

The Admin sees only the minimum list (code, title, status). This does not give Admins read
access to course content.

## 3. API

| Method and path                                       | Action (policies.ts)        | Notes                                                                                      |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /api/v1/admin/users/{userId}/owned-courses`      | `course.transfer_ownership` | Minimal list only. 404 if the user does not exist.                                         |
| `POST /api/v1/courses/{courseId}/ownership-transfers` | `course.transfer_ownership` | Body `z.strictObject({ newOwnerId: uuid, reason: 1..500 })`. 201 with the transfer record. |

- `course.transfer_ownership` is a new **system** action in `SYSTEM_ACTIONS`, allowed for
  `ADMIN` only. No role checks go in routers or React.
- The old owner is read from the database, never from the request body.

## 4. Data model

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

## 5. The controlled way past `course_guard`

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

## 6. Use case: `AccessService.transferCourseOwnership`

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

## 7. Tests to write

- **Policies (unit):** only an active ADMIN holds `course.transfer_ownership`.
- **Service (unit, memory store):** the transfer moves ownership, revokes grants, audits, and
  rejects an archived course, an inactive or non-Teacher new owner, and a same-owner transfer.
- **HTTP:** 403 for non-admins, 400 for unknown body fields (`ownerId`, `fromOwnerId`), 201
  for an Admin.
- **DB:** a direct `UPDATE course SET owner_id` is still rejected; a transfer row in another
  transaction does not unlock the update; the transfer table rejects UPDATE and DELETE.
- **Regression (from the review):** after a transfer the new owner has access, the old owner
  gets 404, and the audit entry exists.

## 8. Estimate

About 5 story points: a migration with the table and trigger change, one use case, two
endpoints, an Admin UI panel, and tests.
