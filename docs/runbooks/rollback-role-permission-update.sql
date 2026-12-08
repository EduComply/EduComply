-- RECOVERY ONLY — reverses migrations 20261206000000, 20261205010000 and 20261205000000.
-- Run only after a backup / Neon branch, and only if Phase 2 must be withdrawn.
-- Refuses to continue if any Phase 2 data or TEACHER / COURSE_CREATOR user exists, so it can
-- never silently destroy records. Afterwards delete the three rows from _prisma_migrations
-- (see docs/role-permission-update.md §6) and deploy the previous application version.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "course") OR EXISTS (SELECT 1 FROM "access_entitlement") THEN
    RAISE EXCEPTION 'Phase 2 data exists (courses or entitlements): export it first; rollback aborted';
  END IF;
  IF EXISTS (SELECT 1 FROM "user" u JOIN "role" r ON r.id = u.role_id
             WHERE r.name IN ('TEACHER', 'COURSE_CREATOR')) THEN
    RAISE EXCEPTION 'Users hold TEACHER or COURSE_CREATOR: reassign them first; rollback aborted';
  END IF;
END $$;
DROP TABLE "creator_permission_module", "course_creator_permission", "module",
  "course_version", "course", "access_entitlement", "deployment_environment";
DROP FUNCTION "course_guard"(), "course_version_guard"(), "module_guard"(), "ccp_guard"(),
  "ccp_require_modules"(), "cpm_guard"(), "ae_guard"(), "ec_user_role"(UUID),
  "deployment_environment_guard"(), "ec_deployment_environment"();
DROP TYPE "course_status", "course_version_status", "permission_scope_type",
  "entitlement_status", "entitlement_source";
DELETE FROM "role" WHERE "name" IN ('TEACHER', 'COURSE_CREATOR');
UPDATE "role" SET "description" = 'Monitoring flag review, reports and audit' WHERE "name" = 'REVIEWER';
UPDATE "role" SET "description" = 'Content, users, enrolments and settings' WHERE "name" = 'ADMIN';
UPDATE "role" SET "description" = 'Own enrolments, playback, attempts and certificates' WHERE "name" = 'LEARNER';
COMMIT;
