-- SCRUM-18 — reusable question banks owned by a course.
--
-- Additive: new enums, tables, functions and triggers; no existing row, column or trigger
-- changes. Questions keep a stable id (what quizzes and checkpoints will reference) and
-- append-only revisions, so a published course version can pin the exact content it used.
-- Nothing is ever deleted: banks are archived and questions retired (one-way).
--
-- question_difficulty is shared with SCRUM-19 (assessment selection rules). It is created
-- idempotently so this migration and 20261210160350_assessment_config can be applied in
-- either order. The foreign key assessment_config.question_bank_id -> question_bank is added
-- once both are merged (it needs both tables).
-- CreateEnum
CREATE TYPE "question_type" AS ENUM ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE');

-- CreateEnum (shared with SCRUM-19: created only if its migration has not created it yet)
DO $$ BEGIN
  CREATE TYPE "question_difficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE "question_bank" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "created_by_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ(6),
    "archived_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "question_bank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question" (
    "id" UUID NOT NULL,
    "bank_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "current_revision" INTEGER NOT NULL,
    "created_by_id" UUID NOT NULL,
    "retired_at" TIMESTAMPTZ(6),
    "retired_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "question_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question_revision" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "revision_number" INTEGER NOT NULL,
    "type" "question_type" NOT NULL,
    "prompt" TEXT NOT NULL,
    "topic" VARCHAR(100),
    "difficulty" "question_difficulty" NOT NULL,
    "explanation" TEXT,
    "options" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_revision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "question_bank_course_id_idx" ON "question_bank"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "question_bank_id_course_id_key" ON "question_bank"("id", "course_id");

-- CreateIndex
CREATE INDEX "question_bank_id_idx" ON "question"("bank_id");

-- CreateIndex
CREATE INDEX "question_course_id_idx" ON "question"("course_id");

-- CreateIndex
CREATE INDEX "question_revision_topic_idx" ON "question_revision"("topic");

-- CreateIndex
CREATE UNIQUE INDEX "question_revision_question_id_revision_number_key" ON "question_revision"("question_id", "revision_number");

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_archived_by_id_fkey" FOREIGN KEY ("archived_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question" ADD CONSTRAINT "question_bank_id_course_id_fkey" FOREIGN KEY ("bank_id", "course_id") REFERENCES "question_bank"("id", "course_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question" ADD CONSTRAINT "question_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question" ADD CONSTRAINT "question_retired_by_id_fkey" FOREIGN KEY ("retired_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════════════════════════ Hand-written rules (keep) ═════════════════════════════

-- ── CHECK constraints (the API validates the same rules first) ──
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_name_not_blank_chk" CHECK (btrim("name") <> '');
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_archived_chk"
  CHECK (("archived_at" IS NULL) = ("archived_by_id" IS NULL));
ALTER TABLE "question" ADD CONSTRAINT "question_current_revision_chk" CHECK ("current_revision" > 0);
ALTER TABLE "question" ADD CONSTRAINT "question_retired_chk"
  CHECK (("retired_at" IS NULL) = ("retired_by_id" IS NULL));
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_number_chk" CHECK ("revision_number" > 0);
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_prompt_chk"
  CHECK (btrim("prompt") <> '' AND char_length("prompt") <= 2000);
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_topic_not_blank_chk"
  CHECK ("topic" IS NULL OR btrim("topic") <> '');
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_explanation_chk"
  CHECK ("explanation" IS NULL OR char_length("explanation") <= 2000);

-- One active bank per name (case-insensitive) within a course; archived names can be reused.
CREATE UNIQUE INDEX "question_bank_active_name_key" ON "question_bank"("course_id", lower("name"))
  WHERE "archived_at" IS NULL;

-- ── Answer keys: options must match the question type ──
-- options: 2–8 objects { id, text, isCorrect, feedback? } with unique ids and texts.
-- SINGLE_CHOICE: exactly one correct. MULTIPLE_CHOICE: at least one correct.
-- TRUE_FALSE: exactly "True" then "False", one of them correct.
CREATE FUNCTION "question_options_valid"(p_type "question_type", p_options JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  n INT; n_correct INT; n_ids INT; n_texts INT; e JSONB; texts TEXT[];
BEGIN
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' THEN RETURN FALSE; END IF;
  n := jsonb_array_length(p_options);
  IF n < 2 OR n > 8 THEN RETURN FALSE; END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_options) LOOP
    IF jsonb_typeof(e) <> 'object'
       OR jsonb_typeof(e -> 'id') IS DISTINCT FROM 'string' OR btrim(e ->> 'id') = ''
       OR jsonb_typeof(e -> 'text') IS DISTINCT FROM 'string' OR btrim(e ->> 'text') = ''
       OR char_length(e ->> 'text') > 500
       OR jsonb_typeof(e -> 'isCorrect') IS DISTINCT FROM 'boolean'
       OR (e -> 'feedback' IS NOT NULL
           AND jsonb_typeof(e -> 'feedback') NOT IN ('string', 'null'))
       OR char_length(COALESCE(e ->> 'feedback', '')) > 1000
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(e) k
                  WHERE k NOT IN ('id', 'text', 'isCorrect', 'feedback'))
    THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  SELECT count(*) FILTER (WHERE (x ->> 'isCorrect')::boolean),
         count(DISTINCT x ->> 'id'),
         count(DISTINCT lower(btrim(x ->> 'text'))),
         array_agg(x ->> 'text' ORDER BY ord)
    INTO n_correct, n_ids, n_texts, texts
    FROM jsonb_array_elements(p_options) WITH ORDINALITY AS t(x, ord);
  IF n_ids <> n OR n_texts <> n THEN RETURN FALSE; END IF;
  RETURN CASE p_type
    WHEN 'SINGLE_CHOICE' THEN n_correct = 1
    WHEN 'MULTIPLE_CHOICE' THEN n_correct >= 1
    WHEN 'TRUE_FALSE' THEN n = 2 AND n_correct = 1 AND texts = ARRAY['True', 'False']
    ELSE FALSE
  END;
END $$;
ALTER TABLE "question_revision" ADD CONSTRAINT "question_revision_options_chk"
  CHECK ("question_options_valid"("type", "options"));

-- ── question_bank: never deleted; archiving is one-way and makes the bank read-only ──
CREATE FUNCTION "question_bank_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'question banks are never deleted (archive instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.course_id <> OLD.course_id OR NEW.created_by_id <> OLD.created_by_id THEN
      RAISE EXCEPTION 'a question bank cannot move to another course' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'an archived question bank is read-only' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'a question bank must be inserted active' USING ERRCODE = 'check_violation';
  END IF;
  SELECT status::text INTO v_status FROM "course" WHERE id = NEW.course_id FOR SHARE;
  IF v_status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'an archived course cannot get new question banks' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "question_bank_guard" BEFORE INSERT OR UPDATE OR DELETE ON "question_bank"
  FOR EACH ROW EXECUTE FUNCTION "question_bank_guard"();

-- ── question: never deleted; identity fixed; retiring is one-way; archived banks read-only ──
CREATE FUNCTION "question_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_archived TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'questions are never deleted (retire instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT archived_at INTO v_archived FROM "question_bank" WHERE id = NEW.bank_id FOR SHARE;
  IF v_archived IS NOT NULL THEN
    RAISE EXCEPTION 'the question bank is archived (read-only)' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.retired_at IS NOT NULL OR NEW.current_revision <> 1 THEN
      RAISE EXCEPTION 'a question starts active at revision 1' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.bank_id <> OLD.bank_id OR NEW.course_id <> OLD.course_id
     OR NEW.created_by_id <> OLD.created_by_id THEN
    RAISE EXCEPTION 'question identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.retired_at IS NOT NULL THEN
    RAISE EXCEPTION 'a retired question is read-only' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.current_revision < OLD.current_revision THEN
    RAISE EXCEPTION 'current_revision only moves forward' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "question_guard" BEFORE INSERT OR UPDATE OR DELETE ON "question"
  FOR EACH ROW EXECUTE FUNCTION "question_guard"();

-- At commit, current_revision must name an existing revision of the question.
CREATE FUNCTION "question_current_revision_exists"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "question_revision"
                 WHERE question_id = NEW.id AND revision_number = NEW.current_revision) THEN
    RAISE EXCEPTION 'question % has no revision %', NEW.id, NEW.current_revision
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "question_current_revision_exists"
  AFTER INSERT OR UPDATE ON "question" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "question_current_revision_exists"();

-- ── question_revision: append-only; numbered 1, 2, 3 …; never for retired or archived ──
CREATE FUNCTION "question_revision_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_retired TIMESTAMPTZ; v_archived TIMESTAMPTZ; v_max INT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'question revisions are immutable (add a new revision)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT q.retired_at, b.archived_at INTO v_retired, v_archived
    FROM "question" q JOIN "question_bank" b ON b.id = q.bank_id
    WHERE q.id = NEW.question_id FOR SHARE OF q, b;
  IF v_retired IS NOT NULL OR v_archived IS NOT NULL THEN
    RAISE EXCEPTION 'a retired question or archived bank cannot be revised' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max(revision_number) INTO v_max FROM "question_revision" WHERE question_id = NEW.question_id;
  IF NEW.revision_number <> COALESCE(v_max, 0) + 1 THEN
    RAISE EXCEPTION 'revisions are numbered consecutively (expected %)', COALESCE(v_max, 0) + 1
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "question_revision_guard" BEFORE INSERT OR UPDATE OR DELETE ON "question_revision"
  FOR EACH ROW EXECUTE FUNCTION "question_revision_guard"();
