-- Review fix F-02 — development-fixture entitlements must never reach a shared or production
-- database, whatever NODE_ENV the operator's shell happens to have.
--
-- Adds a single-row "deployment_environment" marker that defaults to 'production' (fail-safe:
-- every existing database, including the shared Neon database, becomes 'production'), and
-- makes the access_entitlement trigger refuse source DEVELOPMENT_FIXTURE unless the database
-- has been explicitly marked 'development' or 'test' (npm run db:set-environment, audited).
--
-- Additive: no existing row or column changes. ae_guard is replaced with the same body plus
-- one check. Rollback: docs/runbooks/rollback-role-permission-update.sql.

CREATE TABLE "deployment_environment" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "name" VARCHAR(20) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_environment_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "deployment_environment" ADD CONSTRAINT "deployment_environment_single_row_chk"
  CHECK ("id" = 1);
ALTER TABLE "deployment_environment" ADD CONSTRAINT "deployment_environment_name_chk"
  CHECK ("name" IN ('development', 'test', 'production'));

INSERT INTO "deployment_environment" ("id", "name") VALUES (1, 'production')
ON CONFLICT ("id") DO NOTHING;

-- The marker can be changed (audited script) but never removed: a missing row would otherwise
-- be the easiest way to switch the guard off.
CREATE FUNCTION "deployment_environment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deployment_environment cannot be deleted or truncated (update it instead)'
    USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "deployment_environment_no_delete" BEFORE DELETE ON "deployment_environment"
  FOR EACH ROW EXECUTE FUNCTION "deployment_environment_guard"();
CREATE TRIGGER "deployment_environment_no_truncate" BEFORE TRUNCATE ON "deployment_environment"
  FOR EACH STATEMENT EXECUTE FUNCTION "deployment_environment_guard"();

-- Fail-safe read: anything unexpected counts as production.
CREATE FUNCTION "ec_deployment_environment"() RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT "name"::text FROM "deployment_environment" WHERE "id" = 1), 'production')
$$;

-- ── access_entitlement: as in 20261205010000, plus the development-fixture check ──
CREATE OR REPLACE FUNCTION "ae_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE u RECORD; env TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'entitlements are never deleted (history)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PENDING', 'ACTIVE') THEN
      RAISE EXCEPTION 'an entitlement starts PENDING or ACTIVE' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.source = 'DEVELOPMENT_FIXTURE' THEN
      env := "ec_deployment_environment"();
      IF env NOT IN ('development', 'test') THEN
        RAISE EXCEPTION 'development-fixture entitlements are disabled in this database (deployment_environment = %)', env
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    SELECT * INTO u FROM "ec_user_role"(NEW.user_id);
    IF u.role_name IS NULL OR u.role_name NOT IN ('TEACHER', 'COURSE_CREATOR') THEN
      RAISE EXCEPTION 'only TEACHER and COURSE_CREATOR accounts can hold an entitlement' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE
  IF (NEW.user_id, NEW.source, NEW.can_create_course, NEW.can_publish_course, NEW.valid_from,
      NEW.expires_at, NEW.granted_at, NEW.grant_reason)
     IS DISTINCT FROM
     (OLD.user_id, OLD.source, OLD.can_create_course, OLD.can_publish_course, OLD.valid_from,
      OLD.expires_at, OLD.granted_at, OLD.grant_reason)
     OR NEW.granted_by_id IS DISTINCT FROM OLD.granted_by_id THEN
    RAISE EXCEPTION 'entitlement terms are immutable (grant a new entitlement instead)' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REVOKED'))
    OR (OLD.status = 'ACTIVE'  AND NEW.status IN ('EXPIRED', 'REVOKED'))) THEN
    RAISE EXCEPTION 'invalid entitlement transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('EXPIRED', 'REVOKED') AND ROW(NEW.*) IS DISTINCT FROM ROW(OLD.*) THEN
    RAISE EXCEPTION 'a % entitlement is immutable', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'EXPIRED' AND (OLD.expires_at IS NULL OR OLD.expires_at > now()) THEN
    RAISE EXCEPTION 'an entitlement can only expire after expires_at' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
