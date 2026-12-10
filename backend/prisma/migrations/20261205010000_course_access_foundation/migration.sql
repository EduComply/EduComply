-- Phase 2 — course ownership, versioning and module foundation, delegated Course Creator
-- permissions and payment-ready access entitlements.
--
-- Additive only: new enums, tables, indexes, constraints and triggers. No existing table,
-- column or row is changed or removed. Rollback / recovery: docs/role-permission-update.md.
--
-- Part 1 mirrors schema.prisma (Prisma naming). Part 2 is hand-written: rules Prisma cannot
-- model. When authoring the next migration with `prisma migrate dev --create-only`, review
-- the SQL and keep these objects (never accept a generated DROP of them).

-- ═══ Part 1: enums, tables, keys (generated shape) ═══════════════════════════════════════

CREATE TYPE "course_status" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "course_version_status" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "permission_scope_type" AS ENUM ('ENTIRE_COURSE', 'SELECTED_MODULES');
CREATE TYPE "entitlement_status" AS ENUM ('PENDING', 'ACTIVE', 'EXPIRED', 'REVOKED');
CREATE TYPE "entitlement_source" AS ENUM ('ADMIN_AUTHORIZATION', 'DEVELOPMENT_FIXTURE');

CREATE TABLE "course" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "course_code" VARCHAR(20) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "status" "course_status" NOT NULL DEFAULT 'DRAFT',
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "course_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "course_version" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "status" "course_version_status" NOT NULL DEFAULT 'DRAFT',
    "content_hash" CHAR(64),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "course_version_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "module" (
    "id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "sequence_order" SMALLINT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "module_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "course_creator_permission" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "can_view" BOOLEAN NOT NULL DEFAULT true,
    "can_edit_videos" BOOLEAN NOT NULL DEFAULT false,
    "can_edit_quizzes" BOOLEAN NOT NULL DEFAULT false,
    "can_submit" BOOLEAN NOT NULL DEFAULT false,
    "scope_type" "permission_scope_type" NOT NULL,
    "course_version_id" UUID,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_id" UUID,
    "revocation_reason" TEXT,
    "supersedes_id" UUID,

    CONSTRAINT "course_creator_permission_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "creator_permission_module" (
    "permission_id" UUID NOT NULL,
    "module_id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,

    CONSTRAINT "creator_permission_module_pkey" PRIMARY KEY ("permission_id","module_id")
);

CREATE TABLE "access_entitlement" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "granted_by_id" UUID,
    "source" "entitlement_source" NOT NULL,
    "can_create_course" BOOLEAN NOT NULL,
    "can_publish_course" BOOLEAN NOT NULL,
    "status" "entitlement_status" NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grant_reason" TEXT,
    "activated_at" TIMESTAMPTZ(6),
    "activated_by_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_id" UUID,
    "revocation_reason" TEXT,
    "external_reference" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "access_entitlement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "course_course_code_key" ON "course"("course_code");
CREATE INDEX "course_owner_id_idx" ON "course"("owner_id");
CREATE UNIQUE INDEX "course_version_course_id_version_number_key" ON "course_version"("course_id", "version_number");
CREATE UNIQUE INDEX "course_version_id_course_id_key" ON "course_version"("id", "course_id");
CREATE UNIQUE INDEX "module_course_version_id_sequence_order_key" ON "module"("course_version_id", "sequence_order");
CREATE UNIQUE INDEX "module_id_course_version_id_key" ON "module"("id", "course_version_id");
CREATE UNIQUE INDEX "course_creator_permission_supersedes_id_key" ON "course_creator_permission"("supersedes_id");
CREATE INDEX "course_creator_permission_creator_id_idx" ON "course_creator_permission"("creator_id");
CREATE INDEX "course_creator_permission_course_id_idx" ON "course_creator_permission"("course_id");
CREATE UNIQUE INDEX "course_creator_permission_id_course_version_id_key" ON "course_creator_permission"("id", "course_version_id");
CREATE INDEX "creator_permission_module_module_id_idx" ON "creator_permission_module"("module_id");
CREATE INDEX "access_entitlement_user_id_status_idx" ON "access_entitlement"("user_id", "status");
CREATE INDEX "access_entitlement_status_idx" ON "access_entitlement"("status");

ALTER TABLE "course" ADD CONSTRAINT "course_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course" ADD CONSTRAINT "course_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_version" ADD CONSTRAINT "course_version_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_version" ADD CONSTRAINT "course_version_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "module" ADD CONSTRAINT "module_course_version_id_fkey" FOREIGN KEY ("course_version_id") REFERENCES "course_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "module" ADD CONSTRAINT "module_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_course_version_id_fkey" FOREIGN KEY ("course_version_id") REFERENCES "course_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "course_creator_permission_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "course_creator_permission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "creator_permission_module" ADD CONSTRAINT "creator_permission_module_permission_id_course_version_id_fkey" FOREIGN KEY ("permission_id", "course_version_id") REFERENCES "course_creator_permission"("id", "course_version_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "creator_permission_module" ADD CONSTRAINT "creator_permission_module_module_id_course_version_id_fkey" FOREIGN KEY ("module_id", "course_version_id") REFERENCES "module"("id", "course_version_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "access_entitlement" ADD CONSTRAINT "access_entitlement_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "access_entitlement" ADD CONSTRAINT "access_entitlement_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "access_entitlement" ADD CONSTRAINT "access_entitlement_activated_by_id_fkey" FOREIGN KEY ("activated_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "access_entitlement" ADD CONSTRAINT "access_entitlement_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ Part 2: hand-written integrity rules ════════════════════════════════════════════════

-- ── CHECK constraints ──
ALTER TABLE "course" ADD CONSTRAINT "course_code_format_chk"
  CHECK ("course_code" ~ '^[A-Z0-9][A-Z0-9-]{2,19}$');
ALTER TABLE "course" ADD CONSTRAINT "course_title_not_blank_chk" CHECK (btrim("title") <> '');
ALTER TABLE "course" ADD CONSTRAINT "course_archived_at_chk"
  CHECK (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL));

ALTER TABLE "course_version" ADD CONSTRAINT "course_version_number_chk" CHECK ("version_number" > 0);
ALTER TABLE "course_version" ADD CONSTRAINT "course_version_published_chk"
  CHECK ("status" = 'DRAFT' OR ("published_at" IS NOT NULL AND "content_hash" IS NOT NULL));

ALTER TABLE "module" ADD CONSTRAINT "module_sequence_order_chk" CHECK ("sequence_order" > 0);
ALTER TABLE "module" ADD CONSTRAINT "module_title_not_blank_chk" CHECK (btrim("title") <> '');

-- Every grant includes view; a SELECTED_MODULES scope is pinned to exactly one version and an
-- ENTIRE_COURSE scope to none; revocation details only on revoked rows.
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "ccp_can_view_chk" CHECK ("can_view");
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "ccp_scope_version_chk"
  CHECK (("scope_type" = 'SELECTED_MODULES') = ("course_version_id" IS NOT NULL));
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "ccp_revocation_chk"
  CHECK ("revoked_at" IS NOT NULL OR ("revoked_by_id" IS NULL AND "revocation_reason" IS NULL));
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "ccp_not_self_chk"
  CHECK ("creator_id" <> "granted_by_id");
ALTER TABLE "course_creator_permission" ADD CONSTRAINT "ccp_supersedes_not_self_chk"
  CHECK ("supersedes_id" IS NULL OR "supersedes_id" <> "id");

ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_some_permission_chk"
  CHECK ("can_create_course" OR "can_publish_course");
ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_publish_needs_create_chk"
  CHECK (NOT "can_publish_course" OR "can_create_course");
ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_validity_chk"
  CHECK ("expires_at" IS NULL OR "expires_at" > "valid_from");
ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_revoked_chk"
  CHECK (("status" = 'REVOKED') = ("revoked_at" IS NOT NULL));
ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_activated_chk"
  CHECK ("status" <> 'ACTIVE' OR "activated_at" IS NOT NULL);
ALTER TABLE "access_entitlement" ADD CONSTRAINT "ae_admin_source_chk"
  CHECK ("source" <> 'ADMIN_AUTHORIZATION' OR "granted_by_id" IS NOT NULL);

-- ── Partial unique indexes ──
-- At most one DRAFT version per course (edits after publishing create a new draft).
CREATE UNIQUE INDEX "course_version_one_draft_key" ON "course_version"("course_id")
  WHERE "status" = 'DRAFT';
-- ER v4 UK1 (partial): one active delegated grant per Course Creator and course.
CREATE UNIQUE INDEX "course_creator_permission_active_key"
  ON "course_creator_permission"("course_id", "creator_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "course_creator_permission_active_creator_idx"
  ON "course_creator_permission"("creator_id") WHERE "revoked_at" IS NULL;
-- One open (PENDING or ACTIVE) entitlement per user; history rows are unlimited.
CREATE UNIQUE INDEX "access_entitlement_open_key" ON "access_entitlement"("user_id")
  WHERE "status" IN ('PENDING', 'ACTIVE');

-- ── Helper ──
CREATE FUNCTION "ec_user_role"(p_user UUID, OUT role_name TEXT, OUT active BOOLEAN)
LANGUAGE sql STABLE AS $$
  SELECT r.name::text, u.is_active FROM "user" u JOIN "role" r ON r.id = u.role_id WHERE u.id = p_user
$$;

-- ── course: owner must be an active TEACHER or COURSE_CREATOR; ownership is immutable ──
CREATE FUNCTION "course_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'course rows are never deleted (archive instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.owner_id <> OLD.owner_id OR NEW.created_by_id <> OLD.created_by_id THEN
      RAISE EXCEPTION 'course ownership cannot be changed here' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'ARCHIVED' AND NEW.status <> 'ARCHIVED' THEN
      RAISE EXCEPTION 'an archived course cannot be reopened' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO o FROM "ec_user_role"(NEW.owner_id);
  IF o.role_name IS NULL OR o.role_name NOT IN ('TEACHER', 'COURSE_CREATOR') OR NOT o.active THEN
    RAISE EXCEPTION 'course owner must be an active TEACHER or COURSE_CREATOR' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_guard" BEFORE INSERT OR UPDATE OR DELETE ON "course"
  FOR EACH ROW EXECUTE FUNCTION "course_guard"();

-- ── course_version: a PUBLISHED version is immutable (Architecture V2.1) ──
CREATE FUNCTION "course_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'a % course version cannot be deleted', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.course_id <> OLD.course_id OR NEW.version_number <> OLD.version_number THEN
    RAISE EXCEPTION 'version identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'PUBLISHED' THEN
    IF NEW.status <> 'ARCHIVED'
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.description IS DISTINCT FROM OLD.description
       OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
       OR NEW.published_at IS DISTINCT FROM OLD.published_at
       OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id THEN
      RAISE EXCEPTION 'a published course version is immutable (create a new draft version)' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'an archived course version is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_version_guard" BEFORE UPDATE OR DELETE ON "course_version"
  FOR EACH ROW EXECUTE FUNCTION "course_version_guard"();

-- ── module: only DRAFT versions can gain, change or lose modules ──
CREATE FUNCTION "module_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = OLD.course_version_id FOR SHARE;
    IF v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'modules of a % version are immutable', v_status USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.course_version_id <> OLD.course_version_id THEN
      RAISE EXCEPTION 'a module cannot move to another version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = NEW.course_version_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'modules can only be added to a DRAFT version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "module_guard" BEFORE INSERT OR UPDATE OR DELETE ON "module"
  FOR EACH ROW EXECUTE FUNCTION "module_guard"();

-- ── course_creator_permission: who may grant to whom; rows are append-only except revocation ──
CREATE FUNCTION "ccp_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c RECORD; g RECORD; r RECORD; v_course UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'delegated permissions are never deleted (revoke instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'a revoked permission is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.revoked_at IS NULL
       OR (NEW.course_id, NEW.creator_id, NEW.granted_by_id, NEW.can_view, NEW.can_edit_videos,
           NEW.can_edit_quizzes, NEW.can_submit, NEW.scope_type, NEW.granted_at)
          IS DISTINCT FROM
          (OLD.course_id, OLD.creator_id, OLD.granted_by_id, OLD.can_view, OLD.can_edit_videos,
           OLD.can_edit_quizzes, OLD.can_submit, OLD.scope_type, OLD.granted_at)
       OR NEW.course_version_id IS DISTINCT FROM OLD.course_version_id
       OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id THEN
      RAISE EXCEPTION 'a permission can only be revoked; changes create a new grant' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'a permission must be inserted active' USING ERRCODE = 'check_violation';
  END IF;
  SELECT owner_id, status::text AS status INTO c FROM "course" WHERE id = NEW.course_id FOR SHARE;
  IF c.status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'cannot delegate an archived course' USING ERRCODE = 'check_violation';
  END IF;
  IF c.owner_id IS DISTINCT FROM NEW.granted_by_id THEN
    RAISE EXCEPTION 'only the course owner can grant permissions' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO g FROM "ec_user_role"(NEW.granted_by_id);
  IF g.role_name IS DISTINCT FROM 'TEACHER' OR NOT g.active THEN
    RAISE EXCEPTION 'only an active TEACHER can delegate' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO r FROM "ec_user_role"(NEW.creator_id);
  IF r.role_name IS DISTINCT FROM 'COURSE_CREATOR' OR NOT r.active THEN
    RAISE EXCEPTION 'the recipient must be an active COURSE_CREATOR' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.course_version_id IS NOT NULL THEN
    SELECT course_id INTO v_course FROM "course_version" WHERE id = NEW.course_version_id;
    IF v_course IS DISTINCT FROM NEW.course_id THEN
      RAISE EXCEPTION 'the scoped version belongs to another course' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "course_creator_permission" p
       WHERE p.id = NEW.supersedes_id AND p.course_id = NEW.course_id
         AND p.creator_id = NEW.creator_id AND p.revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'supersedes_id must name a revoked grant of the same course and creator' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ccp_guard" BEFORE INSERT OR UPDATE OR DELETE ON "course_creator_permission"
  FOR EACH ROW EXECUTE FUNCTION "ccp_guard"();

-- SELECTED_MODULES needs at least one module, checked at COMMIT (deferred) so the grant and
-- its modules can be inserted in one transaction.
CREATE FUNCTION "ccp_require_modules"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scope_type = 'SELECTED_MODULES' AND NEW.revoked_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM "creator_permission_module" m WHERE m.permission_id = NEW.id) THEN
    RAISE EXCEPTION 'a SELECTED_MODULES permission needs at least one module' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "ccp_require_modules" AFTER INSERT ON "course_creator_permission"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ccp_require_modules"();

-- creator_permission_module: rows belong to an active SELECTED_MODULES grant; append-only.
CREATE FUNCTION "cpm_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'permission modules are immutable (supersede the grant instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT scope_type::text AS scope_type, revoked_at INTO p FROM "course_creator_permission" WHERE id = NEW.permission_id;
  IF p.scope_type IS DISTINCT FROM 'SELECTED_MODULES' OR p.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'modules can only be added to an active SELECTED_MODULES grant' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "cpm_guard" BEFORE INSERT OR UPDATE OR DELETE ON "creator_permission_module"
  FOR EACH ROW EXECUTE FUNCTION "cpm_guard"();

-- ── access_entitlement: eligible role at grant time, valid transitions, history kept ──
CREATE FUNCTION "ae_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE u RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'entitlements are never deleted (history)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PENDING', 'ACTIVE') THEN
      RAISE EXCEPTION 'an entitlement starts PENDING or ACTIVE' USING ERRCODE = 'check_violation';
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
CREATE TRIGGER "ae_guard" BEFORE INSERT OR UPDATE OR DELETE ON "access_entitlement"
  FOR EACH ROW EXECUTE FUNCTION "ae_guard"();
