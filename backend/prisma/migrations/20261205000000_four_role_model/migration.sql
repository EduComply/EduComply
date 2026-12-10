-- Phase 1 — four-role model (ADMIN, TEACHER, COURSE_CREATOR, LEARNER).
--
-- Data-only, additive and idempotent:
--   * adds the TEACHER and COURSE_CREATOR role rows if they do not exist;
--   * refreshes role descriptions (REVIEWER is marked as a legacy, non-assignable role);
--   * never deletes, renames or re-numbers a role and never touches "user", so existing
--     users, their role assignments, identities, audit events and primary keys are kept.
-- Existing REVIEWER accounts are NOT reassigned (no automatic promotion or demotion).
-- Run `npm run db:legacy-roles` to list them for an explicit, audited decision.
--
-- Rollback / recovery: see docs/role-permission-update.md §Migrations. While no user holds
-- TEACHER or COURSE_CREATOR, the two rows can be removed safely; the ON DELETE RESTRICT
-- foreign key on user.role_id prevents removing a role that is still assigned.

INSERT INTO "role" ("name", "description") VALUES
  ('ADMIN', 'Users, roles, account status, access entitlements and system audit'),
  ('TEACHER', 'Own courses, Course Creator delegation, content review and own learners'),
  ('COURSE_CREATOR', 'Delegated course content and, with an entitlement, own independent courses'),
  ('LEARNER', 'Own assigned courses, progress, attempts and certificates')
ON CONFLICT ("name") DO UPDATE SET "description" = EXCLUDED."description";

-- Only refresh the description of an existing REVIEWER row; never create it on a fresh database
-- (fresh databases get it from the idempotent seed, which keeps reference data in one place).
UPDATE "role"
SET "description" = 'Legacy (Sprint 1): read-only monitoring, reports and audit. Not assignable.'
WHERE "name" = 'REVIEWER';
