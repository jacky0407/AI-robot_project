-- ==============================================================================
-- Migration 037：問題回報與管理者處理（#91，需求說明書 PRI-003、學生端「問題回報」）
--
-- problem_reports    使用者回報的問題（技術、內容、個資、AI 不當回覆），可以指出是哪一則訊息／作答／表單填答
-- content_flags      管理者對某一則內容的處理：遮蔽（原文換掉、不能復原）、排除研究匯出
--
-- 遮蔽、刪除、排除研究匯出都由後端（backend/core/problem_reports.py）執行並寫進操作紀錄；
-- 研究用匯出（/api/export/research）會跳過 content_flags.research_excluded 的內容。
-- 兩張表只給後端（service_role）讀寫。全部可重複執行；需要 027（courses 已存在即可）之後執行。
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.problem_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,   -- 帳號刪除後回報照樣保留
    course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,      -- 在哪門課發生（自主探索為 NULL）
    category TEXT NOT NULL CHECK (category IN ('technical', 'content', 'privacy', 'ai_response')),
    description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 2000),  -- 送出前已檢查不含個資
    target_type TEXT CHECK (target_type IN ('chat_message', 'attempt', 'form_response')),
    target_id UUID,                                                       -- 不設外鍵：內容被刪除後回報仍保留
    page TEXT CHECK (char_length(page) <= 300),                           -- 回報時所在的頁面路徑（不含網址參數）
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'dismissed')),
    resolution_note TEXT CHECK (char_length(resolution_note) <= 2000),   -- 處理結果（回報者看得到）
    handled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    handled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT problem_reports_target_pair CHECK ((target_type IS NULL) = (target_id IS NULL))
);

CREATE INDEX IF NOT EXISTS problem_reports_status_idx ON public.problem_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS problem_reports_course_idx ON public.problem_reports (course_id, status);
CREATE INDEX IF NOT EXISTS problem_reports_reporter_idx ON public.problem_reports (reporter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.content_flags (
    target_type TEXT NOT NULL CHECK (target_type IN ('chat_message', 'attempt', 'form_response')),
    target_id UUID NOT NULL,
    research_excluded BOOLEAN NOT NULL DEFAULT false,   -- true：研究用匯出不含這筆
    masked_at TIMESTAMPTZ,                              -- 有值：原文已換成「已遮蔽」，不能復原
    report_id UUID REFERENCES public.problem_reports(id) ON DELETE SET NULL,
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (target_type, target_id)
);

CREATE INDEX IF NOT EXISTS content_flags_excluded_idx ON public.content_flags (target_type) WHERE research_excluded;

ALTER TABLE public.problem_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_flags ENABLE ROW LEVEL SECURITY;
-- 不建立任何政策：anon / authenticated 讀不到，只有 service_role 可以存取
REVOKE ALL ON public.problem_reports FROM anon, authenticated;
REVOKE ALL ON public.content_flags FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.problem_reports, public.content_flags TO service_role;
