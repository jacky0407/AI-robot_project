-- ==============================================================================
-- Migration 034：保存上傳的原始檔（#112）
--
-- 原始檔放在 Supabase Storage 的私有 bucket「uploads」，只有後端（service_role）能讀寫；
-- 下載一律由後端檢查權限後產生 5 分鐘有效的連結（backend/api/files.py）。
--
-- stored_files：一列一個檔案。
--   course_material  課程教材：屬於一門課；downloadable = true 時，這門課的學生可以下載
--   tool_reference   機器人的參考檔：屬於一支機器人；只有教師端可以下載
--   chat_attachment  學生在聊天室附的檔：屬於學生本人；只有本人與教師端可以下載
--                    course_id 記這次練習屬於哪門課（自主探索為 NULL），課程封存時一起刪
--
-- storage_deletions：等著從 Storage 刪掉的檔。
--   stored_files 的列不管怎麼被刪（直接刪，或刪課程、機器人、教材、模組、帳號時連帶刪），
--   觸發器都會把路徑記在這裡，後端再去刪 Storage 的檔；刪失敗的留著下次再刪，不會留下沒人管的檔。
--
-- 只給後端（service_role）讀寫。全部可重複執行。
-- ⚠️ 部署順序：先跑這支 migration，再部署後端。
-- ==============================================================================

-- ── 1. 私有 bucket（不設任何 storage.objects 政策 = 只有 service_role 能存取）──────────
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('uploads', 'uploads', false, 20971520)   -- 20 MB，與 core/file_text.py 的 MAX_FILE_BYTES 一致
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit;

-- ── 2. 檔案資料表 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stored_files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('course_material', 'tool_reference', 'chat_attachment')),
    course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE,
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE,
    material_id UUID REFERENCES public.course_materials(id) ON DELETE CASCADE,  -- 取出文字後的教材；只給下載、不給機器人的檔沒有
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,              -- 學生附檔：檔案的主人
    module_id UUID REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    step_id UUID REFERENCES public.module_steps(id) ON DELETE CASCADE,
    uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,         -- 老師帳號刪除後教材保留
    filename TEXT NOT NULL,                  -- 原本的檔名（下載時用）；Storage 的路徑只用 id，不含檔名
    file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'docx', 'pptx', 'text')),
    size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
    char_count INT NOT NULL DEFAULT 0,       -- 取出的文字字數
    storage_path TEXT NOT NULL UNIQUE,
    for_bot BOOLEAN NOT NULL DEFAULT false,      -- 給機器人參考
    downloadable BOOLEAN NOT NULL DEFAULT false, -- 學生可下載（只有課程教材可以開）
    CONSTRAINT stored_files_owner_check CHECK (
        (purpose = 'course_material' AND course_id IS NOT NULL AND tool_id IS NULL AND user_id IS NULL)
        OR (purpose = 'tool_reference' AND tool_id IS NOT NULL AND course_id IS NULL AND user_id IS NULL)
        OR (purpose = 'chat_attachment' AND user_id IS NOT NULL AND module_id IS NOT NULL
            AND step_id IS NOT NULL AND tool_id IS NULL AND material_id IS NULL)
    ),
    CONSTRAINT stored_files_downloadable_check CHECK (NOT downloadable OR purpose = 'course_material')
);

CREATE INDEX IF NOT EXISTS stored_files_course_idx ON public.stored_files (course_id, purpose);
CREATE INDEX IF NOT EXISTS stored_files_tool_idx ON public.stored_files (tool_id);
CREATE INDEX IF NOT EXISTS stored_files_material_idx ON public.stored_files (material_id);
CREATE INDEX IF NOT EXISTS stored_files_user_idx ON public.stored_files (user_id, module_id);

-- ── 3. 等著從 Storage 刪掉的檔 ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.storage_deletions (
    storage_path TEXT PRIMARY KEY,
    requested_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- SECURITY DEFINER：刪帳號是由 Supabase Auth 的資料庫角色發動的，也要寫得進去
CREATE OR REPLACE FUNCTION public.queue_storage_deletion()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.storage_deletions (storage_path) VALUES (OLD.storage_path)
    ON CONFLICT (storage_path) DO NOTHING;
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.queue_storage_deletion() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS stored_files_queue_deletion ON public.stored_files;
CREATE TRIGGER stored_files_queue_deletion
    AFTER DELETE ON public.stored_files
    FOR EACH ROW EXECUTE FUNCTION public.queue_storage_deletion();

-- ── 4. 只給後端 ───────────────────────────────────────────────────────────────
ALTER TABLE public.stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stored_files, public.storage_deletions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stored_files, public.storage_deletions TO service_role;
