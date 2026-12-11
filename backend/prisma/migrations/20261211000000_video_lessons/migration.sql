-- Sprint 2, SCRUM-17: video lessons inside modules of a course version (ER v4 VIDEO).
-- Additive only: one table, indexes, constraints and a guard trigger. Rollback:
--   DROP TRIGGER "video_guard" ON "video"; DROP FUNCTION "video_guard"(); DROP TABLE "video";

-- CreateTable
CREATE TABLE "video" (
    "id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "module_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "sequence_order" SMALLINT NOT NULL,
    "duration_seconds" INTEGER,
    "storage_key" VARCHAR(500),
    "required_watch_percent" SMALLINT NOT NULL DEFAULT 100,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "video_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "video_course_version_id_idx" ON "video"("course_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "video_module_id_sequence_order_key" ON "video"("module_id", "sequence_order");

-- AddForeignKey
ALTER TABLE "video" ADD CONSTRAINT "video_module_id_course_version_id_fkey" FOREIGN KEY ("module_id", "course_version_id") REFERENCES "module"("id", "course_version_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video" ADD CONSTRAINT "video_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── CHECK constraints (not expressible in Prisma) ──
ALTER TABLE "video" ADD CONSTRAINT "video_title_not_blank_chk" CHECK (btrim("title") <> '');
ALTER TABLE "video" ADD CONSTRAINT "video_sequence_order_chk" CHECK ("sequence_order" > 0);
ALTER TABLE "video" ADD CONSTRAINT "video_required_watch_percent_chk"
  CHECK ("required_watch_percent" BETWEEN 1 AND 100);
ALTER TABLE "video" ADD CONSTRAINT "video_duration_chk"
  CHECK ("duration_seconds" IS NULL OR "duration_seconds" > 0);
ALTER TABLE "video" ADD CONSTRAINT "video_storage_key_not_blank_chk"
  CHECK ("storage_key" IS NULL OR btrim("storage_key") <> '');

-- ── Guard: videos of a PUBLISHED or ARCHIVED version are immutable (same rule as modules) ──
CREATE FUNCTION "video_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = OLD.course_version_id FOR SHARE;
    IF v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'videos of a % version are immutable', v_status USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.course_version_id <> OLD.course_version_id OR NEW.module_id <> OLD.module_id THEN
      RAISE EXCEPTION 'a video cannot move to another module or version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = NEW.course_version_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'videos can only be added to a DRAFT version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "video_guard" BEFORE INSERT OR UPDATE OR DELETE ON "video"
  FOR EACH ROW EXECUTE FUNCTION "video_guard"();
