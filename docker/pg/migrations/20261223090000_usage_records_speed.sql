-- 记录模型输出速度指标：仅累计实际产出输出 token 且耗时为正的模型调用。
-- 历史记录保持 NULL，聚合查询用 FILTER 排除，避免稀释平均速度。
ALTER TABLE public.usage_records
  ADD COLUMN IF NOT EXISTS duration_ms bigint CHECK (duration_ms IS NULL OR duration_ms >= 0),
  ADD COLUMN IF NOT EXISTS speed_output_tokens bigint CHECK (speed_output_tokens IS NULL OR speed_output_tokens >= 0);

COMMENT ON COLUMN public.usage_records.duration_ms IS '产出输出 token 的模型调用累计生成耗时（毫秒），用于计算加权平均输出速度（tok/s）。';
COMMENT ON COLUMN public.usage_records.speed_output_tokens IS '与 duration_ms 对应的累计输出 token 数（排除未产出 token 或未计时的调用）。';
