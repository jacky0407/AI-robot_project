-- ==============================================================================
-- Migration 033：學生可以查看老師核准的課程教材
--
-- 老師上傳課程教材時要選「學生可不可以看」；選可以的，學生在課程頁的「教材」看得到全文。
--   visible_to_students：學生可以看（預設 false：舊教材維持只給學習助教查）
--   content：教材全文（取出的文字，已過個資檢查）。之前的教材沒有這欄，顯示時由切段拼回
--
-- 只給後端（service_role）讀寫；學生透過 /api/courses/{id}/student-materials 讀，後端檢查是否為課程成員。
-- 全部可重複執行。
-- ==============================================================================

ALTER TABLE public.course_materials
    ADD COLUMN IF NOT EXISTS visible_to_students BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.course_materials
    ADD COLUMN IF NOT EXISTS content TEXT;

CREATE INDEX IF NOT EXISTS course_materials_course_visible_idx
    ON public.course_materials (course_id, visible_to_students);
