-- 补齐上下文检查的字符计数列与 Task 删除清理。
--
-- 20261115085024 的草稿版先于提交被本机库执行（16:56 落库，17:20 提交时文件已增加
-- input_characters / output_characters 与删除触发器）。该迁移已按实际执行内容固定，
-- 差额由本迁移补齐；已含这些对象的库重复执行也不会失败。

ALTER TABLE public.context_model_requests
  ADD COLUMN IF NOT EXISTS input_characters integer,
  ADD COLUMN IF NOT EXISTS output_characters integer;

UPDATE public.context_model_requests
SET input_characters = char_length(input_text)
WHERE input_characters IS NULL;

UPDATE public.context_model_requests
SET output_characters = char_length(output_text)
WHERE output_characters IS NULL AND output_text IS NOT NULL;

ALTER TABLE public.context_model_requests
  ALTER COLUMN input_characters SET NOT NULL;

ALTER TABLE public.context_model_requests
  DROP CONSTRAINT IF EXISTS context_model_requests_input_characters_check;
ALTER TABLE public.context_model_requests
  ADD CONSTRAINT context_model_requests_input_characters_check
  CHECK (input_characters >= 0);

ALTER TABLE public.context_model_requests
  DROP CONSTRAINT IF EXISTS context_model_requests_output_characters_check;
ALTER TABLE public.context_model_requests
  ADD CONSTRAINT context_model_requests_output_characters_check
  CHECK (output_characters >= 0);

CREATE OR REPLACE FUNCTION public.clear_deleted_task_context_requests() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    DELETE FROM public.context_model_requests WHERE task_id=NEW.id AND instance_id=NEW.instance_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS clear_deleted_task_context_requests ON public.code_ui_sessions;
CREATE TRIGGER clear_deleted_task_context_requests
AFTER UPDATE OF deleted_at ON public.code_ui_sessions
FOR EACH ROW EXECUTE FUNCTION public.clear_deleted_task_context_requests();
