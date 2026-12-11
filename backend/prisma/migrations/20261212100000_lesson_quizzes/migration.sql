-- Sprint 2, SCRUM-59: pre-video and post-video quizzes of a video lesson.
-- Needs migrations 20261211000000_video_lessons (SCRUM-17) and 20261211000000_question_bank
-- (SCRUM-18). Additive only: one enum, one table, constraints and a guard trigger. Rollback:
--   DROP TRIGGER "lesson_quiz_guard" ON "lesson_quiz_question"; DROP FUNCTION "lesson_quiz_guard"();
--   DROP TABLE "lesson_quiz_question"; DROP TYPE "lesson_quiz_kind";

-- CreateEnum
CREATE TYPE "lesson_quiz_kind" AS ENUM ('PRE', 'POST');

-- CreateTable
CREATE TABLE "lesson_quiz_question" (
    "id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "kind" "lesson_quiz_kind" NOT NULL,
    "question_id" UUID NOT NULL,
    "sequence_order" SMALLINT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_quiz_question_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lesson_quiz_question_question_id_idx" ON "lesson_quiz_question"("question_id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_quiz_question_video_id_kind_question_id_key" ON "lesson_quiz_question"("video_id", "kind", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_quiz_question_video_id_kind_sequence_order_key" ON "lesson_quiz_question"("video_id", "kind", "sequence_order");

-- AddForeignKey
ALTER TABLE "lesson_quiz_question" ADD CONSTRAINT "lesson_quiz_question_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_quiz_question" ADD CONSTRAINT "lesson_quiz_question_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_quiz_question" ADD CONSTRAINT "lesson_quiz_question_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── CHECK constraints (not expressible in Prisma) ──
ALTER TABLE "lesson_quiz_question" ADD CONSTRAINT "lesson_quiz_question_order_chk"
  CHECK ("sequence_order" BETWEEN 1 AND 20);

-- ── Guard: quiz questions change only while the lesson's version is DRAFT; a question must
--    belong to the lesson's course, not be retired, and sit in an active bank. ──
CREATE FUNCTION "lesson_quiz_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT; v_course UUID; q RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT cv.status::text INTO v_status
      FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
     WHERE v.id = OLD.video_id FOR SHARE OF cv;
    -- NULL when the video itself is being deleted (cascade from a DRAFT version).
    IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'quizzes of a % version are immutable', v_status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.video_id <> OLD.video_id OR NEW.question_id <> OLD.question_id
                           OR NEW.kind <> OLD.kind) THEN
    RAISE EXCEPTION 'a quiz question cannot move; delete and add it instead' USING ERRCODE = 'check_violation';
  END IF;
  SELECT cv.status::text, cv.course_id INTO v_status, v_course
    FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
   WHERE v.id = NEW.video_id FOR SHARE OF cv;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'quizzes can only change in a DRAFT version' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT qn.course_id, qn.retired_at, b.archived_at INTO q
      FROM "question" qn JOIN "question_bank" b ON b.id = qn.bank_id
     WHERE qn.id = NEW.question_id;
    IF q.course_id IS DISTINCT FROM v_course THEN
      RAISE EXCEPTION 'a quiz question must come from the lesson''s course' USING ERRCODE = 'check_violation';
    END IF;
    IF q.retired_at IS NOT NULL OR q.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'retired questions and archived banks cannot be added' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "lesson_quiz_guard" BEFORE INSERT OR UPDATE OR DELETE ON "lesson_quiz_question"
  FOR EACH ROW EXECUTE FUNCTION "lesson_quiz_guard"();
