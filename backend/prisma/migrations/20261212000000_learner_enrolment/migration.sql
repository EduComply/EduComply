-- SCRUM-20 — Teachers assign published courses to learners, with an in-app notification.
--
-- Additive: new enums, tables, functions and triggers; no existing row, column or trigger
-- changes. An enrolment pins the EXACT published course version (Architecture V2.1): the
-- version is never replaced, even when a newer version is published. At most one active
-- enrolment per learner and course (partial unique index). Rows are never deleted.
-- Publishing itself is SCRUM-58; this migration only reads the published state.

-- CreateEnum
CREATE TYPE "enrolment_status" AS ENUM ('ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "notification_type" AS ENUM ('COURSE_ASSIGNED');

-- CreateTable
CREATE TABLE "enrolment" (
    "id" UUID NOT NULL,
    "learner_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "assigned_by_id" UUID NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "enrolment_status" NOT NULL DEFAULT 'ASSIGNED',
    "ended_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "enrolment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "notification_type" NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "course_id" UUID,
    "enrolment_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(6),

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "enrolment_learner_id_idx" ON "enrolment"("learner_id");

-- CreateIndex
CREATE INDEX "enrolment_course_id_idx" ON "enrolment"("course_id");

-- CreateIndex
CREATE INDEX "enrolment_course_version_id_idx" ON "enrolment"("course_version_id");

-- CreateIndex
CREATE INDEX "notification_user_id_id_idx" ON "notification"("user_id", "id");

-- AddForeignKey
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_learner_id_fkey" FOREIGN KEY ("learner_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_course_version_id_course_id_fkey" FOREIGN KEY ("course_version_id", "course_id") REFERENCES "course_version"("id", "course_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_enrolment_id_fkey" FOREIGN KEY ("enrolment_id") REFERENCES "enrolment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════════════════════════ Hand-written rules (keep) ═════════════════════════════

-- ── CHECK constraints ──
-- COMPLETED and WITHDRAWN end the enrolment; the other states are active.
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_ended_chk"
  CHECK (("status" IN ('COMPLETED', 'WITHDRAWN')) = ("ended_at" IS NOT NULL));
ALTER TABLE "notification" ADD CONSTRAINT "notification_text_chk"
  CHECK (btrim("title") <> '' AND btrim("body") <> '');

-- One active enrolment per learner and course (a concurrent duplicate fails here).
CREATE UNIQUE INDEX "enrolment_active_key" ON "enrolment"("learner_id", "course_id")
  WHERE "ended_at" IS NULL;

CREATE INDEX "notification_user_unread_idx" ON "notification"("user_id") WHERE "read_at" IS NULL;

-- ── enrolment: only the owner assigns active LEARNERs to a PUBLISHED version; the pinned
--    version and the assignment facts never change; rows are never deleted ──
CREATE FUNCTION "enrolment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l RECORD; c RECORD; v_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'enrolments are never deleted (withdraw instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.learner_id <> OLD.learner_id OR NEW.course_id <> OLD.course_id
       OR NEW.course_version_id <> OLD.course_version_id
       OR NEW.assigned_by_id <> OLD.assigned_by_id OR NEW.assigned_at <> OLD.assigned_at THEN
      RAISE EXCEPTION 'an enrolment keeps its learner, course, pinned version and assignment'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'an ended enrolment is read-only' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'ASSIGNED' AND OLD.status <> 'ASSIGNED' THEN
      RAISE EXCEPTION 'an enrolment cannot return to ASSIGNED' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW.status <> 'ASSIGNED' OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'an enrolment starts ASSIGNED' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO l FROM "ec_user_role"(NEW.learner_id);
  IF l.role_name IS DISTINCT FROM 'LEARNER' OR NOT l.active THEN
    RAISE EXCEPTION 'only active LEARNER accounts can be assigned' USING ERRCODE = 'check_violation';
  END IF;
  SELECT owner_id, status::text AS status INTO c FROM "course" WHERE id = NEW.course_id FOR SHARE;
  IF c.status IS DISTINCT FROM 'PUBLISHED' THEN
    RAISE EXCEPTION 'only published courses can be assigned' USING ERRCODE = 'check_violation';
  END IF;
  IF c.owner_id <> NEW.assigned_by_id THEN
    RAISE EXCEPTION 'only the course owner assigns learners' USING ERRCODE = 'check_violation';
  END IF;
  SELECT status::text INTO v_status FROM "course_version" WHERE id = NEW.course_version_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'PUBLISHED' THEN
    RAISE EXCEPTION 'learners are assigned to a PUBLISHED version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "enrolment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "enrolment"
  FOR EACH ROW EXECUTE FUNCTION "enrolment_guard"();

-- ── notification: content immutable; read_at can be set once; never deleted ──
CREATE FUNCTION "notification_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_learner UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notifications are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.user_id, NEW.type, NEW.title, NEW.body, NEW.created_at)
         IS DISTINCT FROM (OLD.user_id, OLD.type, OLD.title, OLD.body, OLD.created_at)
       OR NEW.course_id IS DISTINCT FROM OLD.course_id
       OR NEW.enrolment_id IS DISTINCT FROM OLD.enrolment_id
       OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at)
       OR (OLD.read_at IS NULL AND NEW.read_at IS NULL) THEN
      RAISE EXCEPTION 'a notification can only be marked read (once)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW.read_at IS NOT NULL THEN
    RAISE EXCEPTION 'a notification starts unread' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.enrolment_id IS NOT NULL THEN
    SELECT learner_id INTO v_learner FROM "enrolment" WHERE id = NEW.enrolment_id;
    IF v_learner IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'an assignment notification goes to the assigned learner' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "notification_guard" BEFORE INSERT OR UPDATE OR DELETE ON "notification"
  FOR EACH ROW EXECUTE FUNCTION "notification_guard"();
