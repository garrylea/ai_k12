-- 2026-12-17：做题入口 freeform_tutor / freeform_judge 增加 deepseek-flash 备选（与 AI 讲一讲/辅线答疑统一云端主备回退）。
-- 幂等：仅当对应 (scene, '*') 行存在且 fallback 为空时补 fallback；不覆盖运营已配置的其它备选。
UPDATE llm_routes
   SET fallback_model_key = 'deepseek-flash'
 WHERE scene IN ('freeform_tutor', 'freeform_judge')
   AND subject = '*'
   AND (fallback_model_key IS NULL OR fallback_model_key = '');
