-- ==============================================================================
-- Migration 031：機器人的參考檔、學生在聊天室附檔（#112，老師 2026-11-29 要求）
--
-- 這一支先做「不用保存原始檔」的部分（原始檔的 Storage 與下載由 #112 另外做）：
--
-- 機器人的參考檔：老師上傳到某支機器人，只有這支機器人回答與評分時查得到。
--   沿用課程教材的兩張表（取文字 → 個資檢查 → 切段 → 向量），多一個 tool_id：
--   course_materials / material_chunks 的 course_id 與 tool_id 剛好一個有值。
--   搜尋：match_tool_chunks（只搜指定機器人的參考檔，不跨機器人）
--
-- 學生在聊天室附檔：chat_messages.attachment = {"name", "type", "chars", "text"}
--   text 是取出的文字（已過個資檢查）；原始檔不保存。
--
-- 只給後端（service_role）讀寫。全部可重複執行。
-- ==============================================================================

ALTER TABLE public.course_materials ALTER COLUMN course_id DROP NOT NULL;
ALTER TABLE public.course_materials
    ADD COLUMN IF NOT EXISTS tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE;

ALTER TABLE public.material_chunks ALTER COLUMN course_id DROP NOT NULL;
ALTER TABLE public.material_chunks
    ADD COLUMN IF NOT EXISTS tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'course_materials_owner_check') THEN
        ALTER TABLE public.course_materials
            ADD CONSTRAINT course_materials_owner_check CHECK ((course_id IS NULL) <> (tool_id IS NULL));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS course_materials_tool_idx ON public.course_materials (tool_id);
CREATE INDEX IF NOT EXISTS material_chunks_tool_idx ON public.material_chunks (tool_id);

-- 搜尋：只搜指定機器人的參考檔，依餘弦相似度由高到低
CREATE OR REPLACE FUNCTION public.match_tool_chunks(
    p_tool_ids UUID[],
    p_query vector(768),
    p_match_count INT DEFAULT 5
)
RETURNS TABLE (chunk_id UUID, material_id UUID, title TEXT, chunk_index INT, content TEXT, similarity FLOAT)
LANGUAGE sql STABLE
SET search_path = public
AS $$
    SELECT c.id, c.material_id, m.title, c.chunk_index, c.content, 1 - (c.embedding <=> p_query) AS similarity
    FROM public.material_chunks c
    JOIN public.course_materials m ON m.id = c.material_id
    WHERE c.tool_id = ANY (p_tool_ids)
    ORDER BY c.embedding <=> p_query
    LIMIT GREATEST(1, LEAST(p_match_count, 20));
$$;

REVOKE ALL ON FUNCTION public.match_tool_chunks(UUID[], vector, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_tool_chunks(UUID[], vector, INT) TO service_role;

ALTER TABLE public.chat_messages
    ADD COLUMN IF NOT EXISTS attachment JSONB;  -- 學生附檔：{"name", "type", "chars", "text"}，原始檔不保存
