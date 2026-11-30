-- ==============================================================================
-- Migration 032：評分量表 3～7 級（老師 2026-11-30 要求）
--
-- ai_tools.scale_type 多三種：3_point、6_point、7_point（原本有 4_point、5_point、100_point、pass_fail）。
-- 只放寬允許的值，既有機器人的量表不變。可重複執行。
-- ==============================================================================

ALTER TABLE public.ai_tools DROP CONSTRAINT IF EXISTS ai_tools_scale_type_check;
ALTER TABLE public.ai_tools ADD CONSTRAINT ai_tools_scale_type_check CHECK (scale_type IN (
    '3_point', '4_point', '5_point', '6_point', '7_point', '100_point', 'pass_fail'
));

COMMENT ON COLUMN public.ai_tools.scale_type IS
    '評分量表：3_point～7_point（3～7 級）| 100_point | pass_fail';
