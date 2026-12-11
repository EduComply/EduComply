-- Sprint 2, SCRUM-61: sensitive video segments with warning text and Teacher approval.
-- Additive only: one enum, one table, constraints and two triggers. Needs the btree_gist
-- extension (available on Neon) for the no-overlap exclusion constraint. Rollback:
--   DROP TRIGGER "video_duration_covers_segments" ON "video";
--   DROP FUNCTION "video_duration_covers_segments"();
--   DROP TRIGGER "segment_guard" ON "video_segment"; DROP FUNCTION "segment_guard"();
--   DROP TABLE "video_segment"; DROP TYPE "segment_status";

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "segment_status" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "video_segment" (
    "id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "start_seconds" INTEGER NOT NULL,
    "end_seconds" INTEGER NOT NULL,
    "warning_text" VARCHAR(500) NOT NULL,
    "status" "segment_status" NOT NULL DEFAULT 'DRAFT',
    "review_comment" VARCHAR(1000),
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "video_segment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "video_segment_video_id_start_seconds_idx" ON "video_segment"("video_id", "start_seconds");

-- AddForeignKey
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── CHECK and exclusion constraints (not expressible in Prisma) ──
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_range_chk"
  CHECK ("start_seconds" >= 0 AND "end_seconds" > "start_seconds");
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_warning_not_blank_chk"
  CHECK (btrim("warning_text") <> '');
-- approved_by / approved_at are set exactly when the segment is APPROVED.
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_approval_chk" CHECK (
  ("status" = 'APPROVED') = ("approved_by_id" IS NOT NULL AND "approved_at" IS NOT NULL)
  AND ("approved_by_id" IS NULL) = ("approved_at" IS NULL)
);
-- Segments of one video never overlap ([start, end) ranges; touching ends are allowed).
ALTER TABLE "video_segment" ADD CONSTRAINT "video_segment_no_overlap_excl"
  EXCLUDE USING gist ("video_id" WITH =, int4range("start_seconds", "end_seconds") WITH &&);

-- ── Guard: segments change only while the lesson's version is DRAFT, stay on their video and
--    end within the lesson's duration (which must be known). ──
CREATE FUNCTION "segment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT; v_duration INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT cv.status::text INTO v_status
      FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
     WHERE v.id = OLD.video_id FOR SHARE OF cv;
    -- v_status is NULL when the video itself is being deleted (cascade from a DRAFT version).
    IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'segments of a % version are immutable', v_status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.video_id <> OLD.video_id THEN
    RAISE EXCEPTION 'a segment cannot move to another video' USING ERRCODE = 'check_violation';
  END IF;
  SELECT cv.status::text, v.duration_seconds INTO v_status, v_duration
    FROM "video" v JOIN "course_version" cv ON cv.id = v.course_version_id
   WHERE v.id = NEW.video_id FOR SHARE OF cv;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'segments can only change in a DRAFT version' USING ERRCODE = 'check_violation';
  END IF;
  IF v_duration IS NULL OR NEW.end_seconds > v_duration THEN
    RAISE EXCEPTION 'a segment must end within the lesson duration' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "segment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "video_segment"
  FOR EACH ROW EXECUTE FUNCTION "segment_guard"();

-- ── A lesson's duration cannot be cleared or shortened below its last segment ──
CREATE FUNCTION "video_duration_covers_segments"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_max INTEGER;
BEGIN
  SELECT max(end_seconds) INTO v_max FROM "video_segment" WHERE video_id = NEW.id;
  IF v_max IS NOT NULL AND (NEW.duration_seconds IS NULL OR NEW.duration_seconds < v_max) THEN
    RAISE EXCEPTION 'the lesson has segments up to % seconds', v_max USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "video_duration_covers_segments" BEFORE UPDATE OF "duration_seconds" ON "video"
  FOR EACH ROW EXECUTE FUNCTION "video_duration_covers_segments"();
