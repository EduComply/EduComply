-- SCRUM-19 — final-assessment settings per course version: pass mark, attempts, and how
-- questions are drawn from the question bank (count, RANDOM or FIXED, per topic/difficulty).
--
-- Additive: two new tables and two enums; no existing row, column or trigger changes.
-- Settings follow published-version immutability: they can be created, changed or removed
-- only while their course version is DRAFT (trigger assessment_config_guard below).
-- question_bank_id has no foreign key yet; SCRUM-18 adds it together with question_bank.

-- CreateEnum
CREATE TYPE "assessment_selection_mode" AS ENUM ('RANDOM', 'FIXED');

-- CreateEnum
CREATE TYPE "question_difficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');

-- CreateTable
CREATE TABLE "assessment_config" (
    "id" UUID NOT NULL,
    "course_version_id" UUID NOT NULL,
    "pass_mark_percent" SMALLINT NOT NULL,
    "max_attempts" SMALLINT NOT NULL,
    "question_count" SMALLINT NOT NULL,
    "selection_mode" "assessment_selection_mode" NOT NULL DEFAULT 'RANDOM',
    "question_bank_id" UUID,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "assessment_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_selection_rule" (
    "id" UUID NOT NULL,
    "assessment_config_id" UUID NOT NULL,
    "sequence_order" SMALLINT NOT NULL,
    "topic" VARCHAR(100),
    "difficulty" "question_difficulty",
    "question_count" SMALLINT NOT NULL,

    CONSTRAINT "assessment_selection_rule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assessment_config_course_version_id_key" ON "assessment_config"("course_version_id");

-- CreateIndex
CREATE INDEX "assessment_config_updated_by_id_idx" ON "assessment_config"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_selection_rule_assessment_config_id_sequence_ord_key" ON "assessment_selection_rule"("assessment_config_id", "sequence_order");

-- AddForeignKey
ALTER TABLE "assessment_config" ADD CONSTRAINT "assessment_config_course_version_id_fkey" FOREIGN KEY ("course_version_id") REFERENCES "course_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_config" ADD CONSTRAINT "assessment_config_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_selection_rule" ADD CONSTRAINT "assessment_selection_rule_assessment_config_id_fkey" FOREIGN KEY ("assessment_config_id") REFERENCES "assessment_config"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── CHECK constraints (the API validates the same ranges) ──
ALTER TABLE "assessment_config" ADD CONSTRAINT "assessment_config_pass_mark_chk"
  CHECK ("pass_mark_percent" BETWEEN 0 AND 100);
ALTER TABLE "assessment_config" ADD CONSTRAINT "assessment_config_max_attempts_chk"
  CHECK ("max_attempts" BETWEEN 1 AND 100);
ALTER TABLE "assessment_config" ADD CONSTRAINT "assessment_config_question_count_chk"
  CHECK ("question_count" BETWEEN 1 AND 500);
ALTER TABLE "assessment_selection_rule" ADD CONSTRAINT "assessment_selection_rule_count_chk"
  CHECK ("question_count" BETWEEN 1 AND 500);
ALTER TABLE "assessment_selection_rule" ADD CONSTRAINT "assessment_selection_rule_sequence_chk"
  CHECK ("sequence_order" > 0);
ALTER TABLE "assessment_selection_rule" ADD CONSTRAINT "assessment_selection_rule_target_chk"
  CHECK ("topic" IS NOT NULL OR "difficulty" IS NOT NULL);
ALTER TABLE "assessment_selection_rule" ADD CONSTRAINT "assessment_selection_rule_topic_not_blank_chk"
  CHECK ("topic" IS NULL OR btrim("topic") <> '');

-- ── assessment_config: only a DRAFT version's settings can be added, changed or removed ──
CREATE FUNCTION "assessment_config_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = OLD.course_version_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'assessment settings of a % version are immutable (create a new draft version)', v_status
        USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.course_version_id <> OLD.course_version_id THEN
      RAISE EXCEPTION 'assessment settings cannot move to another version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT status::text INTO v_status FROM "course_version" WHERE id = NEW.course_version_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'assessment settings can only be added to a DRAFT version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "assessment_config_guard" BEFORE INSERT OR UPDATE OR DELETE ON "assessment_config"
  FOR EACH ROW EXECUTE FUNCTION "assessment_config_guard"();

-- ── assessment_selection_rule: same rule, through the owning config's version ──
CREATE FUNCTION "assessment_selection_rule_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT v.status::text INTO v_status
  FROM "assessment_config" c JOIN "course_version" v ON v.id = c.course_version_id
  WHERE c.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.assessment_config_id ELSE NEW.assessment_config_id END
  FOR SHARE OF v;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'selection rules of a non-DRAFT version are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.assessment_config_id <> OLD.assessment_config_id THEN
    RAISE EXCEPTION 'a selection rule cannot move to another assessment' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "assessment_selection_rule_guard" BEFORE INSERT OR UPDATE OR DELETE ON "assessment_selection_rule"
  FOR EACH ROW EXECUTE FUNCTION "assessment_selection_rule_guard"();
