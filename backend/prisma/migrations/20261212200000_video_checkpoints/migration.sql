-- Sprint 2, SCRUM-60: embedded checkpoint questions at video timestamps.
-- Needs migrations 20261211000000_video_lessons (SCRUM-17) and 20261211000000_question_bank
-- (SCRUM-18). Additive only: one table, constraints and two triggers. Rollback:
--   DROP TRIGGER "video_duration_covers_checkpoints" ON "video";
--   DROP FUNCTION "video_duration_covers_checkpoints"();
--   DROP TRIGGER "checkpoint_guard" ON "video_checkpoint"; DROP FUNCTION "checkpoint_guard"();
--   DROP TABLE "video_checkpoint";

-- CreateTable
CREATE TABLE "video_checkpoint" (
    "id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "timestamp_seconds" INTEGER NOT NULL,
    "replay_from_seconds" INTEGER NOT NULL,
    "question_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "video_checkpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "video_checkpoint_question_id_idx" ON "video_checkpoint"("question_id");

-- CreateIndex
CREATE UNIQUE INDEX "video_checkpoint_video_id_timestamp_seconds_key" ON "video_checkpoint"("video_id", "timestamp_seconds");

-- AddForeignKey
ALTER TABLE "video_checkpoint" ADD CONSTRAINT "video_checkpoint_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_checkpoint" ADD CONSTRAINT "video_checkpoint_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_checkpoint" ADD CONSTRAINT "video_checkpoint_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── CHECK constraints (not expressible in Prisma) ──
-- replay-from < timestamp (the replay starts before the question).
ALTER TABLE "video_checkpoint" ADD CONSTRAINT "video_checkpoint_times_chk"
  CHECK ("replay_from_seconds" >= 0 AND "replay_from_seconds" < "timestamp_seconds");

-- ── Guard: checkpoints change only while the lesson's version is DRAFT, stay on their lesson,
--    lie within the lesson's duration (which must be known), and ask an active question of the
--    lesson's course from an active bank. ──
CREATE FUNCTION "checkpoint_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT; v_course UUID; v_duration INTEGER; q RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT cv.status::text INTO v_status
      FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
     WHERE v.id = OLD.video_id FOR SHARE OF cv;
    -- NULL when the video itself is being deleted (cascade from a DRAFT version).
    IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'checkpoints of a % version are immutable', v_status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.video_id <> OLD.video_id THEN
    RAISE EXCEPTION 'a checkpoint cannot move to another lesson' USING ERRCODE = 'check_violation';
  END IF;
  SELECT cv.status::text, cv.course_id, v.duration_seconds INTO v_status, v_course, v_duration
    FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
   WHERE v.id = NEW.video_id FOR SHARE OF cv;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'checkpoints can only change in a DRAFT version' USING ERRCODE = 'check_violation';
  END IF;
  IF v_duration IS NULL OR NEW.timestamp_seconds > v_duration THEN
    RAISE EXCEPTION 'a checkpoint must lie within the lesson duration' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.question_id <> OLD.question_id THEN
    SELECT qn.course_id, qn.retired_at, b.archived_at INTO q
      FROM "question" qn JOIN "question_bank" b ON b.id = qn.bank_id
     WHERE qn.id = NEW.question_id;
    IF q.course_id IS DISTINCT FROM v_course THEN
      RAISE EXCEPTION 'a checkpoint question must come from the lesson''s course' USING ERRCODE = 'check_violation';
    END IF;
    IF q.retired_at IS NOT NULL OR q.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'retired questions and archived banks cannot be used' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "checkpoint_guard" BEFORE INSERT OR UPDATE OR DELETE ON "video_checkpoint"
  FOR EACH ROW EXECUTE FUNCTION "checkpoint_guard"();

-- ── A lesson's duration cannot be cleared or shortened below its last checkpoint ──
CREATE FUNCTION "video_duration_covers_checkpoints"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_max INTEGER;
BEGIN
  SELECT max(timestamp_seconds) INTO v_max FROM "video_checkpoint" WHERE video_id = NEW.id;
  IF v_max IS NOT NULL AND (NEW.duration_seconds IS NULL OR NEW.duration_seconds < v_max) THEN
    RAISE EXCEPTION 'the lesson has a checkpoint at % seconds', v_max USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "video_duration_covers_checkpoints" BEFORE UPDATE OF "duration_seconds" ON "video"
  FOR EACH ROW EXECUTE FUNCTION "video_duration_covers_checkpoints"();
