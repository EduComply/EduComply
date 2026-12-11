-- SCRUM-57 — content submission and Teacher review of video lessons (SCRUM-17 table "video").
--
-- Additive: new enums, two tables, functions and triggers; the video table only gains two
-- triggers (no column changes). Every video has a review row; any content change of the
-- video increments its revision and returns it to DRAFT, so an approval always belongs to the
-- exact revision reviewed. Content waiting for review cannot be edited. Reviews change only
-- while the version is DRAFT; the decision history is append-only.

-- CreateEnum
CREATE TYPE "content_review_state" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED');

-- CreateEnum
CREATE TYPE "content_review_action" AS ENUM ('SUBMITTED', 'APPROVED', 'APPROVED_WITHOUT_REVIEW', 'CHANGES_REQUESTED');

-- CreateTable
CREATE TABLE "video_review" (
    "video_id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "state" "content_review_state" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "submitted_revision" INTEGER,
    "approved_revision" INTEGER,
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "video_review_pkey" PRIMARY KEY ("video_id")
);

-- CreateTable
CREATE TABLE "content_review_event" (
    "id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "action" "content_review_action" NOT NULL,
    "actor_id" UUID NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_review_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "video_review_course_version_id_state_idx" ON "video_review"("course_version_id", "state");

-- CreateIndex
CREATE INDEX "video_review_submitted_by_id_idx" ON "video_review"("submitted_by_id");

-- CreateIndex
CREATE INDEX "content_review_event_video_id_id_idx" ON "content_review_event"("video_id", "id");

-- CreateIndex
CREATE INDEX "content_review_event_course_id_idx" ON "content_review_event"("course_id");

-- AddForeignKey
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_review_event" ADD CONSTRAINT "content_review_event_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_review_event" ADD CONSTRAINT "content_review_event_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════════════════════════ Hand-written rules (keep) ═════════════════════════════

-- ── CHECK constraints: the review fields always describe a consistent state ──
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_revision_chk" CHECK ("revision" > 0);
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_approved_chk"
  CHECK (("state" = 'APPROVED') = ("approved_revision" IS NOT NULL)
         AND ("approved_revision" IS NULL OR "approved_revision" = "revision"));
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_submitted_chk"
  CHECK ("state" <> 'SUBMITTED' OR "submitted_revision" = "revision");
ALTER TABLE "video_review" ADD CONSTRAINT "video_review_submitter_chk"
  CHECK (("submitted_by_id" IS NULL) = ("submitted_at" IS NULL));
ALTER TABLE "content_review_event" ADD CONSTRAINT "content_review_event_revision_chk" CHECK ("revision" > 0);
ALTER TABLE "content_review_event" ADD CONSTRAINT "content_review_event_comment_chk"
  CHECK (("comment" IS NULL OR (btrim("comment") <> '' AND char_length("comment") <= 2000))
         AND ("action" <> 'CHANGES_REQUESTED' OR "comment" IS NOT NULL));

-- ── Every video gets its review row (existing videos too) ──
INSERT INTO "video_review" ("video_id", "course_version_id")
  SELECT "id", "course_version_id" FROM "video";

CREATE FUNCTION "video_review_init"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "video_review" ("video_id", "course_version_id") VALUES (NEW.id, NEW.course_version_id);
  RETURN NULL;
END $$;
CREATE TRIGGER "video_review_init" AFTER INSERT ON "video"
  FOR EACH ROW EXECUTE FUNCTION "video_review_init"();

-- ── A content change of a video: new revision, back to DRAFT; refused while SUBMITTED ──
-- Runs after video_guard (BEFORE triggers fire in name order), so published versions are
-- already refused. Reordering (sequence_order only) is not a content change.
CREATE FUNCTION "video_review_on_edit"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_state TEXT;
BEGIN
  IF (NEW.title, NEW.description, NEW.duration_seconds, NEW.storage_key, NEW.required_watch_percent)
     IS NOT DISTINCT FROM
     (OLD.title, OLD.description, OLD.duration_seconds, OLD.storage_key, OLD.required_watch_percent) THEN
    RETURN NEW;
  END IF;
  SELECT state::text INTO v_state FROM "video_review" WHERE video_id = NEW.id FOR UPDATE;
  IF v_state = 'SUBMITTED' THEN
    RAISE EXCEPTION 'this video is waiting for review and cannot be changed until it is reviewed'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "video_review"
     SET revision = revision + 1, state = 'DRAFT', approved_revision = NULL, updated_at = now()
   WHERE video_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER "video_review_on_edit" BEFORE UPDATE ON "video"
  FOR EACH ROW EXECUTE FUNCTION "video_review_on_edit"();

-- ── video_review: only valid transitions, only while the version is DRAFT ──
CREATE FUNCTION "video_review_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT status::text INTO v_status FROM "course_version"
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.course_version_id ELSE NEW.course_version_id END
    FOR SHARE;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'reviews of a % version are immutable', v_status USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; -- only through the cascade of a draft video
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'DRAFT' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'a review starts as DRAFT revision 1' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.video_id <> OLD.video_id OR NEW.course_version_id <> OLD.course_version_id THEN
    RAISE EXCEPTION 'a review belongs to one video' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.revision = OLD.revision + 1 THEN
    -- a content change (video_review_on_edit)
    IF NEW.state <> 'DRAFT' OR OLD.state = 'SUBMITTED' THEN
      RAISE EXCEPTION 'a new revision starts as DRAFT' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'revisions move forward one at a time' USING ERRCODE = 'check_violation';
  ELSIF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'DRAFT' AND NEW.state IN ('SUBMITTED', 'APPROVED'))
    OR (OLD.state = 'SUBMITTED' AND NEW.state IN ('APPROVED', 'CHANGES_REQUESTED'))) THEN
    RAISE EXCEPTION 'invalid review transition % -> %', OLD.state, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "video_review_guard" BEFORE INSERT OR UPDATE OR DELETE ON "video_review"
  FOR EACH ROW EXECUTE FUNCTION "video_review_guard"();

-- ── content_review_event: append-only ──
CREATE FUNCTION "content_review_event_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'review history is append-only' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "content_review_event_guard" BEFORE UPDATE OR DELETE ON "content_review_event"
  FOR EACH ROW EXECUTE FUNCTION "content_review_event_guard"();
