-- 扩展供应商协议封闭枚举以支持 comfyui 工作流线协议。
ALTER TABLE public.provider_instances DROP CONSTRAINT IF EXISTS provider_instances_protocol_check;
ALTER TABLE public.provider_instances ADD CONSTRAINT provider_instances_protocol_check
  CHECK (protocol IN ('openai-compatible', 'anthropic', 'gemini', 'google-image', 'replicate', 'volces', 'metaso', 'grsai', 'apimart', 'dify-engine', 'comfyui'));
