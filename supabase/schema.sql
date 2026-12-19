-- ==============================================================================
-- 1. 啟用擴充套件
-- ==============================================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS vector;

-- 台灣時間的今天（資料庫時區是 UTC，不要用 CURRENT_DATE 判斷期限；migration 012）
CREATE OR REPLACE FUNCTION public.today_taipei()
RETURNS date LANGUAGE sql STABLE AS $$
    SELECT (now() AT TIME ZONE 'Asia/Taipei')::date;
$$;

-- ==============================================================================
-- 2. 帳號與權限模組 (Profiles, Courses, Permissions)
-- ==============================================================================

-- 使用者基本資料 (綁定 Supabase Auth)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    full_name TEXT,
    role TEXT CHECK (role IN ('owner', 'assistant', 'student', 'explorer')) DEFAULT 'student',
    is_active BOOLEAN DEFAULT true,
    profession TEXT,                                   -- 職業 / 身分（/onboarding 填寫）
    registration_completed BOOLEAN NOT NULL DEFAULT false, -- 是否已完成 /onboarding；false 時 middleware 導回 /onboarding
    terms_accepted_at TIMESTAMPTZ,                     -- 同意服務條款與隱私權政策的時間
    -- 帳號狀態（migration 027，#87）：active / disabled 停用 / deidentified 去識別化 / pending_deletion 待刪除（30 天回收期）
    -- is_active 與它同步（account_status = 'active' 才是 true），後端 core/auth.py 看 is_active
    account_status TEXT NOT NULL DEFAULT 'active'
        CONSTRAINT profiles_account_status_check CHECK (account_status IN ('active', 'disabled', 'deidentified', 'pending_deletion')),
    status_reason TEXT,                                -- 停用、去識別化、刪除的原因
    status_changed_at TIMESTAMPTZ,
    status_changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    deletion_scheduled_for TIMESTAMPTZ,                -- 待刪除：這個時間之後才能真正刪除
    status_before_deletion TEXT,                       -- 申請刪除前的狀態，30 天內復原時回到這個狀態
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);
-- complete_registration() 定義在 supabase/migrations/004_registration.sql
-- profiles 的 RLS 規則（只能讀自己、不能改 role）見本檔第 8 節

-- 課程表 (正式課程模式)
CREATE TABLE IF NOT EXISTS public.courses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    description TEXT,
    invite_code TEXT UNIQUE,                -- 已停用（migration 013 起改用 course_invite_codes）
    require_approval BOOLEAN DEFAULT false, -- 加入是否需審核
    is_archived BOOLEAN DEFAULT false,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    monthly_ai_budget_usd NUMERIC(10, 2)   -- 每月 AI 費用上限（美元，平台金鑰；空白 = 不限，migration 028）
);

-- 課程邀請碼：一門課多組，各自的可用日期與方案（migration 013）
CREATE TABLE IF NOT EXISTS public.course_invite_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    code TEXT UNIQUE NOT NULL,
    plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'self_key')), -- free 平台金鑰每日次數 / self_key 學生自備金鑰
    daily_quota INT CHECK (daily_quota BETWEEN 1 AND 1000),
    access_until DATE NOT NULL,             -- 用這組碼加入的學生可以用到這天（台灣時間，當天仍可用）
    is_active BOOLEAN NOT NULL DEFAULT true, -- false = 老師手動停用，不能再用它加入
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    CONSTRAINT course_invite_codes_quota_by_plan CHECK (
        (plan = 'free' AND daily_quota IS NOT NULL) OR (plan = 'self_key' AND daily_quota IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS course_invite_codes_course_id_idx ON public.course_invite_codes (course_id);

-- 課程成員關聯表
CREATE TABLE IF NOT EXISTS public.course_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    status TEXT CHECK (status IN ('active', 'pending', 'rejected', 'removed')) DEFAULT 'active', -- rejected 見 migrations/007
    joined_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    -- 用哪組邀請碼加入，決定方案、每日次數與可用日期；NULL = 後台直接加入，不限期、不限次數（migration 013）
    invite_code_id UUID REFERENCES public.course_invite_codes(id) ON DELETE SET NULL,
    used_today INT NOT NULL DEFAULT 0,     -- 課程免費方案今天已用次數；扣額度用 consume_course_quota()
    used_date DATE,                        -- used_today 是哪一天（台灣時間）的次數
    UNIQUE(course_id, user_id)
);

-- 自主探索者權限與每日額度表（一筆 = 一次申請）
-- 申請的對象（migration 025，#86）：module_id 有值 = 申請模組（新的申請）；tool_id 有值 = 舊的申請機器人；
-- 兩欄都是 NULL = 全部機器人（只能從後台設定）
CREATE TABLE IF NOT EXISTS public.tool_permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    tool_id UUID, -- 舊的機器人申請；沒有外鍵
    daily_quota INT DEFAULT 10,
    used_today INT DEFAULT 0,
    used_date DATE,                        -- used_today 是哪一天（台灣時間）的次數；扣額度用 consume_tool_quota()，見 migrations/008
    start_date DATE DEFAULT public.today_taipei(), -- 台灣時間（migration 012）
    expire_date DATE,
    status TEXT CHECK (status IN ('pending', 'approved', 'rejected', 'expired')) DEFAULT 'pending',
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- ==============================================================================
-- 3. 類 GPTs 工具與案例模組 (AI Tools & Cases)
-- ==============================================================================

-- AI 能力機器人本體 (支援多版本不可覆寫)
CREATE TABLE IF NOT EXISTS public.ai_tools (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    domain TEXT NOT NULL,                  -- 專業領域 (如: 學前IEP, IFSP, 正向行為支持)
    target_competency TEXT NOT NULL,       -- 目標能力
    role_instruction TEXT NOT NULL,        -- AI 角色與目標
    system_prompt TEXT NOT NULL,           -- 詳細系統指令
    teaching_strategy JSONB DEFAULT '{}'::jsonb, -- 教學策略 (引導時點、提示層級設定)
    rubric_criteria JSONB DEFAULT '[]'::jsonb,   -- Rubric 評分規準與構面（max_score 為配分/權重）
    scale_type TEXT CONSTRAINT ai_tools_scale_type_check CHECK (scale_type IN ('3_point', '4_point', '5_point', '6_point', '7_point', '100_point', 'pass_fail')) DEFAULT '4_point',  -- 3～7 級：migration 032
    error_taxonomy JSONB DEFAULT '[]'::jsonb,    -- 錯誤分類定義
    max_cost_limit FLOAT DEFAULT 0.5,      -- 單次任務成本上限 ($)
    version INT NOT NULL DEFAULT 1,        -- 每次修改 + 1，每一版的內容存在 ai_tool_versions（migration 022）
    status TEXT CHECK (status IN ('draft', 'published', 'paused', 'archived')) DEFAULT 'draft',
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    updated_at TIMESTAMPTZ,                -- 最後修改時間與修改者（migration 022）
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);
-- 新增、修改一律走後端 API（backend/api/teacher.py），前端不能直接寫

-- 機器人每一版的完整內容，不覆蓋（migration 022，只給 service_role）
-- 查某次評分當時的規準：WHERE tool_id = … AND version = ai_evaluations.tool_version
CREATE TABLE IF NOT EXISTS public.ai_tool_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tool_id UUID NOT NULL REFERENCES public.ai_tools(id) ON DELETE CASCADE,
    version INT NOT NULL,
    snapshot JSONB NOT NULL,               -- 這一版 ai_tools 整列的內容
    edited_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    UNIQUE (tool_id, version)
);

-- 虛構教學案例表 (嚴禁真實個資)
CREATE TABLE IF NOT EXISTS public.tool_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    difficulty TEXT CHECK (difficulty IN ('basic', 'intermediate', 'advanced')) DEFAULT 'basic',
    case_background TEXT NOT NULL,         -- 案例背景
    known_info JSONB DEFAULT '{}'::jsonb,  -- AI 掌握的背景資訊與揭露條件
    is_synthetic BOOLEAN DEFAULT true,     -- 標記為合成/虛構案例
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- ==============================================================================
-- 4. 模組編排與跨步驟流程 (Pipeline & Steps)
-- ==============================================================================

-- 培訓模組 (如: 學前IEP逐步撰寫模組)
CREATE TABLE IF NOT EXISTS public.learning_modules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    description TEXT,
    domain TEXT NOT NULL,
    is_published BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 自主探索申請的模組（migration 025）：learning_modules 建好之後才能加外鍵，所以放在這裡
-- 模組被刪除時申請一起刪：若 SET NULL 會變成「tool_id、module_id 都是 NULL = 全部機器人」
ALTER TABLE public.tool_permissions
    ADD COLUMN IF NOT EXISTS module_id UUID REFERENCES public.learning_modules(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS tool_permissions_user_status_idx ON public.tool_permissions (user_id, status);

-- 模組步驟編排 (定義 1~9 步驟、前置解鎖與資料傳遞)
CREATE TABLE IF NOT EXISTS public.module_steps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    module_id UUID NOT NULL REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    tool_id UUID NOT NULL REFERENCES public.ai_tools(id) ON DELETE RESTRICT,
    step_order INT NOT NULL,               -- 步驟順序 (1 ~ 9)
    step_title TEXT NOT NULL,              -- 步驟名稱 (如: 步驟1 案例資料整理)
    is_required BOOLEAN DEFAULT true,
    pass_score INT DEFAULT 70,             -- 通過分數門檻
    require_teacher_review BOOLEAN DEFAULT false, -- 是否為教師強制審核點
    pass_forward_keys JSONB DEFAULT '[]'::jsonb,  -- 需傳給下一步的欄位 key
    is_active BOOLEAN NOT NULL DEFAULT true, -- false = 已停用：學生看不到、不能作答，作答保留（migration 010）
    pass_mode TEXT NOT NULL DEFAULT 'score' CHECK (pass_mode IN ('score', 'complete', 'teacher_review')), -- 怎麼算通過（migration 019）
    step_type TEXT NOT NULL DEFAULT 'chat' CHECK (step_type IN ('answer', 'chat')), -- 作答關卡／聊天室（migration 020）；030 起全部是聊天室的階段
    tool_version INT,                      -- NULL = 跟著機器人最新版；有值 = 停在這一版，內容查 ai_tool_versions（migration 024）
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    UNIQUE(module_id, step_order)
);

-- 課程 ↔ 模組 指派：課程中 active 的成員看得到被指派的模組
-- 指派制的 RLS 規則與判斷函式見本檔第 8 節（來源 migrations 005、010、012、013）
CREATE TABLE IF NOT EXISTS public.course_modules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    module_id UUID NOT NULL REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    assigned_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    UNIQUE (course_id, module_id)
);

-- ==============================================================================
-- 5. 學習歷程、多次嘗試與評量 (Attempts, Evaluations, Logs)
-- ==============================================================================

-- 練習 Session：前端產生 id，第一次送出作答時由後端建立（migration 009，只給 service_role）
CREATE TABLE IF NOT EXISTS public.practice_sessions (
    id UUID PRIMARY KEY,                   -- 由前端產生（crypto.randomUUID()），所以沒有 DEFAULT
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    last_active_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 學生作答嘗試紀錄 (支援反覆練習與版本對比)
CREATE TABLE IF NOT EXISTS public.step_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    module_id UUID NOT NULL REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    step_id UUID NOT NULL REFERENCES public.module_steps(id) ON DELETE CASCADE,
    case_id UUID REFERENCES public.tool_cases(id) ON DELETE SET NULL,
    attempt_number INT DEFAULT 1,          -- 第幾次嘗試 (1, 2, 3...)
    user_input_content TEXT NOT NULL,      -- 學生獨立作答內容 / 結構化輸出
    structured_data JSONB DEFAULT '{}'::jsonb, -- 結構化欄位 (傳遞給下一步用)
    status TEXT CHECK (status IN ('draft', 'submitted', 'passed', 'revision_required')) DEFAULT 'draft',
    tutor_action TEXT CHECK (tutor_action IN ('evaluate', 'give_hint', 'encourage', 'escalate')), -- TutorAgent 決策；escalate 會進教師複核佇列
    session_id UUID REFERENCES public.practice_sessions(id) ON DELETE SET NULL, -- 屬於哪一次練習（migration 009）
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- AI 依 Rubric 初評結果 (構面分數、總分、證據、錯誤分類)
CREATE TABLE IF NOT EXISTS public.ai_evaluations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES public.step_attempts(id) ON DELETE CASCADE,
    total_score INT,
    dimension_scores JSONB NOT NULL,       -- 各構面分數 (JSON 陣列/物件)
    evidence_text TEXT,                    -- AI 引用的學生作答原文證據
    detected_errors JSONB DEFAULT '[]'::jsonb, -- 偵測到的錯誤類型清單
    feedback_text TEXT NOT NULL,           -- AI 正向具體回饋
    confidence FLOAT,                      -- AI 對本次評分的自評信心值 0~1
    needs_teacher_review BOOLEAN DEFAULT false, -- confidence 過低時為 true
    suggested_next_step TEXT,              -- 建議下一步
    ai_cost FLOAT DEFAULT 0.0,             -- 單次呼叫估算成本
    memory_snapshot JSONB,                 -- 回饋當時參考的記憶（文字 + 摘要），migration 015
    tool_version INT,                      -- 評分當時的機器人版本，內容查 ai_tool_versions（migration 022）
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 教師最終複核判定 (與 AI 初評分離保存)
CREATE TABLE IF NOT EXISTS public.teacher_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES public.step_attempts(id) ON DELETE CASCADE,
    -- 老師帳號被刪除時判定保留（migration 027 從 CASCADE 改成 SET NULL，避免連帶刪掉學生的研究資料）
    teacher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    decision TEXT CHECK (decision IN ('accept_ai', 'modify', 'override', 'request_retry')) NOT NULL,
    final_score INT,
    final_feedback TEXT,
    is_published BOOLEAN DEFAULT false,    -- 是否已發布給學生看見
    reviewed_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 分層提示使用紀錄 (記錄學生在何時用了第幾層提示)
CREATE TABLE IF NOT EXISTS public.prompt_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES public.step_attempts(id) ON DELETE CASCADE,
    hint_level INT NOT NULL,               -- 提示層級 (1:重新思考, 2:方向, 3:結構, 4:局部範例...)
    hint_content TEXT NOT NULL,            -- 提示內容
    hint_trigger TEXT CHECK (hint_trigger IN ('score_below_threshold', 'student_request')), -- 自動給 or 學生主動要
    hint_source TEXT CHECK (hint_source IN ('teacher', 'generated')),  -- 教授撰寫 or AI 依 Rubric 生成
    student_reaction TEXT,                 -- 學生查看後的反應或下一步
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- ==============================================================================
-- 6. 表單與研究倫理 (Forms & Ethics)
-- ==============================================================================

-- 工具專屬表單 (前後測、質性反思題；#80，migration 029)：一列 = 一份表單的一個版本
-- 修改 = 新增一列（同 form_key、version + 1），舊版 is_active = false；舊的填答指向舊版，題目不變
CREATE TABLE IF NOT EXISTS public.forms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    form_key UUID NOT NULL DEFAULT gen_random_uuid(),  -- 同一份表單所有版本共用
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    trigger_timing TEXT DEFAULT 'after_feedback' CONSTRAINT forms_trigger_timing_check CHECK (trigger_timing IN (
        'pre_practice', 'post_practice', 'after_feedback', 'post_revision', 'every_n_attempts', 'teacher_release'
    )),
    trigger_every_n INT,                   -- every_n_attempts 的 N
    released_at TIMESTAMPTZ,               -- teacher_release：教師發布時間
    is_required BOOLEAN NOT NULL DEFAULT false,  -- 必填（不能略過）
    gate TEXT NOT NULL DEFAULT 'none' CONSTRAINT forms_gate_check CHECK (gate IN ('none', 'completion', 'full_feedback')),
    schema_json JSONB NOT NULL,            -- {"questions": [...]}：單選、複選、量尺、簡答、長文字（core/tool_forms.py）
    version INT NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    CONSTRAINT forms_every_n_check CHECK (
        trigger_timing <> 'every_n_attempts' OR (trigger_every_n IS NOT NULL AND trigger_every_n >= 1)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS forms_key_version_idx ON public.forms (form_key, version);
CREATE INDEX IF NOT EXISTS forms_tool_active_idx ON public.forms (tool_id, is_active);

-- 學生表單填答紀錄（一列 = 一次填答或略過）
CREATE TABLE IF NOT EXISTS public.form_responses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    form_id UUID NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,  -- 填答當時的那一版
    form_key UUID,
    form_version INT,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE SET NULL,
    step_id UUID REFERENCES public.module_steps(id) ON DELETE SET NULL,
    module_id UUID REFERENCES public.learning_modules(id) ON DELETE SET NULL,
    course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,     -- 自主探索為 NULL
    attempt_id UUID REFERENCES public.step_attempts(id) ON DELETE SET NULL,
    ai_evaluation_id UUID REFERENCES public.ai_evaluations(id) ON DELETE SET NULL,
    ai_total_score INT,                    -- 填答當時那次作答的 AI 總分
    timing TEXT,                           -- 出現的時點（同 forms.trigger_timing）
    skipped BOOLEAN NOT NULL DEFAULT false,
    responses JSONB NOT NULL,              -- {"answers": {題目 id: 答案}, "na": [選不適用的題目 id]}
    submitted_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);
CREATE INDEX IF NOT EXISTS form_responses_user_step_idx ON public.form_responses (user_id, step_id, form_key);
CREATE INDEX IF NOT EXISTS form_responses_form_idx ON public.form_responses (form_id);
CREATE INDEX IF NOT EXISTS form_responses_module_idx ON public.form_responses (module_id);

-- 學習者側寫：每位學生 × 模組，每次更新新增一列（version + 1），不覆蓋（migration 015）
-- 只放程式計算的數字與錯誤代碼，不放學生原文；只給 service_role 存取（見第 8 節）
CREATE TABLE IF NOT EXISTS public.learner_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    module_id UUID NOT NULL REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    version INT NOT NULL,
    profile JSONB NOT NULL,
    source_attempt_id UUID REFERENCES public.step_attempts(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    UNIQUE (user_id, module_id, version)
);
CREATE INDEX IF NOT EXISTS learner_profiles_latest_idx
    ON public.learner_profiles (user_id, module_id, version DESC);

-- 學生自備 Gemini 金鑰：後端以 API_KEY_ENCRYPTION_KEY（Fernet）加密後寫入，只給 service_role 存取（migration 017）
CREATE TABLE IF NOT EXISTS public.user_api_keys (
    user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    encrypted_key TEXT NOT NULL,
    key_hint TEXT NOT NULL,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 資料匯出稽核紀錄（migration 018）：誰、何時、哪門課、什麼條件、幾筆；只給 service_role
CREATE TABLE IF NOT EXISTS public.export_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exported_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('teaching', 'research')),
    course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
    params JSONB NOT NULL DEFAULT '{}'::jsonb,
    row_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- 多機器人聊天室（migration 020）：聊天室裡可對話的機器人；評分機器人是 module_steps.tool_id
-- 一個模組一個聊天室（migration 030）：step_id 有值 = 只在這個階段出場；module_id 有值 = 整個模組共用
CREATE TABLE IF NOT EXISTS public.chat_room_bots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    step_id UUID REFERENCES public.module_steps(id) ON DELETE CASCADE,
    module_id UUID REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    tool_id UUID NOT NULL REFERENCES public.ai_tools(id) ON DELETE RESTRICT,
    display_name TEXT NOT NULL,            -- 聊天室裡顯示的名字，學生用 @名字 指名
    when_to_use TEXT NOT NULL DEFAULT '',  -- 給調度員看：學生說什麼時該它出場
    sort_order INT NOT NULL DEFAULT 0,
    use_materials BOOLEAN NOT NULL DEFAULT false,  -- 學習助教：回答前先查教材（migration 021）
    tool_version INT,                      -- NULL = 跟著機器人最新版；有值 = 停在這一版（migration 024）
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    UNIQUE (step_id, tool_id),
    UNIQUE (step_id, display_name),
    CONSTRAINT chat_room_bots_scope_check CHECK ((step_id IS NULL) <> (module_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_room_bots_module_tool_idx
    ON public.chat_room_bots (module_id, tool_id) WHERE module_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chat_room_bots_module_name_idx
    ON public.chat_room_bots (module_id, display_name) WHERE module_id IS NOT NULL;

-- 聊天室對話（migration 020）：誰說的、由哪個機器人回答、為什麼是它；只給 service_role
CREATE TABLE IF NOT EXISTS public.chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    module_id UUID NOT NULL REFERENCES public.learning_modules(id) ON DELETE CASCADE,
    step_id UUID NOT NULL REFERENCES public.module_steps(id) ON DELETE CASCADE,
    session_id UUID REFERENCES public.practice_sessions(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('student', 'bot')),
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE SET NULL,
    bot_name TEXT,
    content TEXT NOT NULL,
    routing JSONB,                          -- {"by": "mention" | "router" | "only_bot" | "evaluate", "reason": "..."}
    attachment JSONB,                       -- 學生附檔 {"name", "type", "chars", "text"}，原始檔不保存（migration 031）
    attempt_id UUID REFERENCES public.step_attempts(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_thread_idx ON public.chat_messages (user_id, step_id, created_at);
CREATE INDEX IF NOT EXISTS chat_messages_module_thread_idx ON public.chat_messages (user_id, module_id, created_at);  -- 030

-- 學習助教的教材庫（migration 021，RAG）：老師的教材切段與向量；只給 service_role（pgvector 見檔案開頭）
-- 機器人的參考檔（migration 031）：同兩張表，tool_id 有值；course_id 與 tool_id 剛好一個有值
CREATE TABLE IF NOT EXISTS public.course_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE,
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'text',   -- text：貼上或 .txt/.md；pdf/docx/pptx 由 #66 的上傳流程補上
    char_count INT NOT NULL DEFAULT 0,
    chunk_count INT NOT NULL DEFAULT 0,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    visible_to_students BOOLEAN NOT NULL DEFAULT false,  -- 學生可以在課程頁「教材」看（migration 033）
    content TEXT,                                        -- 教材全文，給學生看（033；之前的教材由切段拼回）
    CONSTRAINT course_materials_owner_check CHECK ((course_id IS NULL) <> (tool_id IS NULL))
);
CREATE INDEX IF NOT EXISTS course_materials_tool_idx ON public.course_materials (tool_id);
CREATE INDEX IF NOT EXISTS course_materials_course_visible_idx ON public.course_materials (course_id, visible_to_students);  -- 033

CREATE TABLE IF NOT EXISTS public.material_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    material_id UUID NOT NULL REFERENCES public.course_materials(id) ON DELETE CASCADE,
    course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE,  -- 冗餘一份，搜尋時直接過濾
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE CASCADE,   -- 機器人的參考檔（031）
    chunk_index INT NOT NULL,
    content TEXT NOT NULL,
    embedding vector(768) NOT NULL,
    UNIQUE (material_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS material_chunks_course_idx ON public.material_chunks (course_id);
CREATE INDEX IF NOT EXISTS material_chunks_tool_idx ON public.material_chunks (tool_id);

-- 搜尋：只搜指定課程的教材（不跨課程），依餘弦相似度由高到低
CREATE OR REPLACE FUNCTION public.match_material_chunks(
    p_course_ids UUID[],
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
    WHERE c.course_id = ANY (p_course_ids)
    ORDER BY c.embedding <=> p_query
    LIMIT GREATEST(1, LEAST(p_match_count, 20));
$$;

-- 搜尋：只搜指定機器人的參考檔（migration 031）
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

-- AI 用量與費用（migration 028，#81）：每次 AI 呼叫一列；只給 service_role
CREATE TABLE IF NOT EXISTS public.ai_usage_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,      -- 自主探索時為 NULL
    module_id UUID REFERENCES public.learning_modules(id) ON DELETE SET NULL,
    step_id UUID REFERENCES public.module_steps(id) ON DELETE SET NULL,
    tool_id UUID REFERENCES public.ai_tools(id) ON DELETE SET NULL,
    access_mode TEXT,                       -- course / permission / self_key / staff / teacher
    key_source TEXT NOT NULL DEFAULT 'platform' CHECK (key_source IN ('platform', 'student')),
    feature TEXT NOT NULL,                  -- score_dimension / synthesize / chat_bot / embedding …
    model TEXT,
    input_tokens INT NOT NULL DEFAULT 0,
    output_tokens INT NOT NULL DEFAULT 0,   -- 含思考 token
    cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    latency_ms INT,
    success BOOLEAN NOT NULL DEFAULT true,
    error TEXT
);

CREATE INDEX IF NOT EXISTS ai_usage_logs_course_month_idx ON public.ai_usage_logs (course_id, created_at);
CREATE INDEX IF NOT EXISTS ai_usage_logs_created_idx ON public.ai_usage_logs (created_at);

-- 一段期間內平台金鑰的費用合計（course_id 為 NULL = 自主探索，不分課程）
CREATE OR REPLACE FUNCTION public.ai_usage_total(p_course_id UUID, p_since TIMESTAMPTZ, p_autonomous BOOLEAN DEFAULT false)
RETURNS NUMERIC
LANGUAGE sql STABLE
SET search_path = public
AS $$
    SELECT COALESCE(SUM(cost_usd), 0)
    FROM public.ai_usage_logs
    WHERE created_at >= p_since
      AND key_source = 'platform'
      AND (
        (p_autonomous AND access_mode = 'permission')
        OR (NOT p_autonomous AND course_id = p_course_id)
      );
$$;

-- 用量明細：依日期、功能、模型、機器人、金鑰來源分組（老師後台的「AI 用量」）
CREATE OR REPLACE FUNCTION public.ai_usage_summary(p_course_id UUID, p_since TIMESTAMPTZ, p_until TIMESTAMPTZ)
RETURNS TABLE (day DATE, feature TEXT, model TEXT, tool_id UUID, key_source TEXT,
               calls BIGINT, failed BIGINT, input_tokens BIGINT, output_tokens BIGINT, cost_usd NUMERIC)
LANGUAGE sql STABLE
SET search_path = public
AS $$
    SELECT (created_at AT TIME ZONE 'Asia/Taipei')::date, feature, model, tool_id, key_source,
           COUNT(*), COUNT(*) FILTER (WHERE NOT success), SUM(input_tokens), SUM(output_tokens), SUM(cost_usd)
    FROM public.ai_usage_logs
    WHERE course_id = p_course_id AND created_at >= p_since AND created_at < p_until
    GROUP BY 1, 2, 3, 4, 5;
$$;

-- 機器人與模組的範本（migration 023，#89）：存成範本當時的完整內容，跟正式的機器人、模組分開；只給 service_role
CREATE TABLE IF NOT EXISTS public.templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('tool', 'module')),
    title TEXT NOT NULL,
    description TEXT,
    content JSONB NOT NULL,                -- tool：機器人教學內容；module：模組資料與關卡清單（關卡指向現有的機器人）
    source_id UUID,                        -- 從哪支機器人／哪個模組存的；不設外鍵，原本的被刪掉範本照樣留著
    source_version INT,                    -- 機器人範本：存的是第幾版
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);
CREATE INDEX IF NOT EXISTS templates_kind_idx ON public.templates (kind, created_at);

-- 操作稽核紀錄（migration 026，#90）：教師端誰、在什麼時間、做了什麼（backend/core/audit.py）
-- 只能新增：service_role 只有 SELECT / INSERT，觸發器再擋 UPDATE / DELETE / TRUNCATE；
-- actor_id 不設外鍵（帳號刪除時不能去改舊紀錄）；detail 不放學生作答原文或個資
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID,
    actor_role TEXT,
    action TEXT NOT NULL,                  -- 例如 tool.update、review.judge、export.research
    target_type TEXT,
    target_id TEXT,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON public.audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON public.audit_logs (action, created_at DESC);

CREATE OR REPLACE FUNCTION public.audit_logs_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '操作紀錄（audit_logs）只能新增，不能修改或刪除';
END;
$$;
DROP TRIGGER IF EXISTS audit_logs_no_update_delete ON public.audit_logs;
CREATE TRIGGER audit_logs_no_update_delete
    BEFORE UPDATE OR DELETE ON public.audit_logs
    FOR EACH ROW EXECUTE FUNCTION public.audit_logs_append_only();
DROP TRIGGER IF EXISTS audit_logs_no_truncate ON public.audit_logs;
CREATE TRIGGER audit_logs_no_truncate
    BEFORE TRUNCATE ON public.audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION public.audit_logs_append_only();
-- 權限：只給 service_role 讀與新增（資料表權限其他都在 migrations/002，這張表例外寫在這裡）
REVOKE ALL ON public.audit_logs FROM anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.audit_logs TO service_role;

-- 研究倫理知情同意與匿名編號對照表
CREATE TABLE IF NOT EXISTS public.research_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    anonymous_research_id TEXT UNIQUE NOT NULL, -- 隨機匿名研究編號 (如: SPED-2026-X892)
    consent_version TEXT NOT NULL,
    is_consented BOOLEAN DEFAULT false,
    consented_at TIMESTAMPTZ,
    withdrawn_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- ==============================================================================
-- 7. 自動觸發器：註冊自動同步 profiles & 生成匿名研究編號
-- ==============================================================================
-- 新帳號一律是 student：raw_user_meta_data 是使用者註冊時自己送來的資料（anon key 公開），
-- 不能拿來決定角色，否則任何人都能註冊成 owner。教師身分只能由後台或後端設定（migration 014）
CREATE OR REPLACE FUNCTION public.handle_new_platform_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- 1. 建立 profile：角色固定為 student，不讀 raw_user_meta_data 的 role
    INSERT INTO public.profiles (id, email, full_name, role)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
        'student'
    );

    -- 2. 自動預先配置一組隨機匿名研究編號
    INSERT INTO public.research_consents (user_id, anonymous_research_id, consent_version, is_consented)
    VALUES (
        NEW.id,
        'SPED-' || SUBSTRING(gen_random_uuid()::text, 1, 8),
        'v1.0',
        false
    );

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_platform_user();

-- ==============================================================================
-- 8. 權限（RLS）：學生只看得到被指派的內容
--
-- 這一節是 migrations 005、006、010、012、013、022、025 的「最終版本」，讓只跑 schema.sql 的新資料庫
-- 也有完整的權限規則（docs/KNOWN_GAPS.md #9）。已經有資料庫的人照樣跑 migrations 即可，
-- 兩邊內容相同、全部可重複執行。⚠️ 之後改權限規則，migration 和這裡要一起改。
--
-- 指派規則（兩種任一成立就看得到）：
--   1. 課程指派：模組指派給課程（course_modules），學生是該課程 active 成員，
--      且加入時用的邀請碼可用日期未過（台灣時間）
--   2. 逐位核准：tool_permissions 核准這支機器人（tool_id 為 NULL = 全部），且在期限內（台灣時間）
--   教師（owner / assistant）看得到全部。後端用 service_role，不受 RLS 限制，另在 API 層檢查。
--
-- 資料表權限（GRANT）在 migrations/002_api_grants.sql，仍然要跑。
-- ==============================================================================

-- ── 所有資料表開啟 RLS（沒有政策的表 = 前端一律讀不到，只有後端 service_role 能讀寫）──
ALTER TABLE public.profiles            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_members      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_permissions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tools            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tool_versions    ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取（migration 022）
ALTER TABLE public.tool_cases          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_modules    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_steps        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_modules      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practice_sessions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.step_attempts       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_evaluations      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_reviews     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prompt_logs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forms               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_responses      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_consents   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learner_profiles    ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.user_api_keys       ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.export_logs         ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.chat_room_bots      ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.chat_messages       ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.course_materials    ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.material_chunks     ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.ai_usage_logs       ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取
ALTER TABLE public.templates           ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可存取（migration 023）
ALTER TABLE public.audit_logs          ENABLE ROW LEVEL SECURITY;  -- 不建政策：只有 service_role 可讀與新增（migration 026）

-- ── 判斷函式（SECURITY DEFINER：查指派資料時不受那些表本身的 RLS 限制）────────────

-- 目前登入者是不是教師或助教
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid() AND role IN ('owner', 'assistant')
    );
$$;

-- 模組是否透過課程指派給目前登入者（模組已發布、課程未封存、成員 active、邀請碼可用日期未過）
CREATE OR REPLACE FUNCTION public.module_assigned_via_course(p_module_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.course_modules cm
        JOIN public.courses c ON c.id = cm.course_id AND NOT c.is_archived
        JOIN public.course_members mem ON mem.course_id = cm.course_id
        JOIN public.learning_modules m ON m.id = cm.module_id AND m.is_published
        LEFT JOIN public.course_invite_codes ic ON ic.id = mem.invite_code_id
        WHERE cm.module_id = p_module_id
          AND mem.user_id = auth.uid()
          AND mem.status = 'active'
          AND (mem.invite_code_id IS NULL OR ic.access_until >= public.today_taipei())
    );
$$;

-- 目前登入者是否有這支機器人的有效核准（tool_id 為 NULL = 全部機器人；到期日當天仍可使用）
CREATE OR REPLACE FUNCTION public.has_tool_permission(p_tool_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.tool_permissions tp
        WHERE tp.user_id = auth.uid()
          AND tp.status = 'approved'
          -- 兩欄都是 NULL 才是「全部機器人」；模組申請（module_id 有值）不算（migration 025）
          AND (tp.tool_id = p_tool_id OR (tp.tool_id IS NULL AND tp.module_id IS NULL))
          AND (tp.start_date IS NULL OR tp.start_date <= public.today_taipei())
          AND (tp.expire_date IS NULL OR tp.expire_date >= public.today_taipei())
    );
$$;

-- 以下三個函式把「跨表查詢」包進 SECURITY DEFINER，
-- 避免 learning_modules ↔ module_steps 的政策互相查詢造成無限遞迴

-- 有沒有被核准使用這個模組（自主探索申請模組，migration 025）
CREATE OR REPLACE FUNCTION public.has_module_permission(p_module_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.tool_permissions tp
        WHERE tp.user_id = auth.uid()
          AND tp.status = 'approved'
          AND tp.module_id = p_module_id
          AND (tp.start_date IS NULL OR tp.start_date <= public.today_taipei())
          AND (tp.expire_date IS NULL OR tp.expire_date >= public.today_taipei())
    );
$$;

-- 模組已發布，且（被核准使用這個模組，或其中有被核准的機器人）
CREATE OR REPLACE FUNCTION public.module_visible_via_permission(p_module_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.learning_modules m
        WHERE m.id = p_module_id
          AND m.is_published
          AND (
              public.has_module_permission(m.id)
              OR EXISTS (
                  SELECT 1 FROM public.module_steps s
                  WHERE s.module_id = m.id AND public.has_tool_permission(s.tool_id)
              )
          )
    );
$$;

-- 模組是否已發布
CREATE OR REPLACE FUNCTION public.module_is_published(p_module_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.learning_modules WHERE id = p_module_id AND is_published);
$$;

-- 機器人是否出現在課程指派給登入者的模組裡
CREATE OR REPLACE FUNCTION public.tool_in_assigned_module(p_tool_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.module_steps s
        WHERE s.tool_id = p_tool_id
          AND public.module_assigned_via_course(s.module_id)
    );
$$;

-- 機器人是否出現在登入者被核准的模組裡（啟用中的關卡，migration 025）
CREATE OR REPLACE FUNCTION public.tool_in_permitted_module(p_tool_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.module_steps s
        WHERE s.tool_id = p_tool_id
          AND s.is_active
          AND public.module_is_published(s.module_id)
          AND public.has_module_permission(s.module_id)
    );
$$;

REVOKE EXECUTE ON FUNCTION public.today_taipei() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_staff() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.module_assigned_via_course(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_tool_permission(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.module_visible_via_permission(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.module_is_published(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.tool_in_assigned_module(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_module_permission(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.tool_in_permitted_module(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.today_taipei() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.module_assigned_via_course(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_tool_permission(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.module_visible_via_permission(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.module_is_published(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tool_in_assigned_module(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_module_permission(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tool_in_permitted_module(uuid) TO authenticated;

-- ── profiles：只能讀自己那一列，不能新增、修改、刪除（角色只能由後台或後端改；migration 006）──
DROP POLICY IF EXISTS "users can read own profile" ON public.profiles;
CREATE POLICY "users can read own profile" ON public.profiles
    FOR SELECT TO authenticated
    USING (id = auth.uid());

-- 登入 token 的 user_role（給 XR 系統用）：hook 以 supabase_auth_admin 身分讀 profiles（migration 035）。
-- 函式 custom_access_token_hook() 定義在 supabase/migrations/035_role_claim.sql，跑完還要到後台啟用。
DROP POLICY IF EXISTS "auth admin can read profiles for token hook" ON public.profiles;
CREATE POLICY "auth admin can read profiles for token hook" ON public.profiles
    FOR SELECT TO supabase_auth_admin
    USING (true);

-- ── course_modules：教師看全部；學生看自己課程的指派 ─────────────────────────
DROP POLICY IF EXISTS "read course assignments" ON public.course_modules;
CREATE POLICY "read course assignments" ON public.course_modules
    FOR SELECT TO authenticated
    USING (public.is_staff() OR public.module_assigned_via_course(module_id));

-- ── 模組步驟：課程指派的模組全部步驟、核准的模組（025）全部步驟，或有核准的機器人所在步驟；學生看不到停用的步驟（migration 010）──
DROP POLICY IF EXISTS "read assigned steps" ON public.module_steps;
CREATE POLICY "read assigned steps" ON public.module_steps
    FOR SELECT TO authenticated
    USING (
        public.is_staff()
        OR (
            is_active
            AND (
                public.module_assigned_via_course(module_id)
                OR (public.has_tool_permission(tool_id) AND public.module_is_published(module_id))
                OR (public.has_module_permission(module_id) AND public.module_is_published(module_id))
            )
        )
    );

-- ── 學習模組：看得到其中任一步驟就看得到模組 ─────────────────────────────
DROP POLICY IF EXISTS "read assigned modules" ON public.learning_modules;
CREATE POLICY "read assigned modules" ON public.learning_modules
    FOR SELECT TO authenticated
    USING (
        public.is_staff()
        OR public.module_assigned_via_course(id)
        OR public.module_visible_via_permission(id)
    );

-- ── AI 機器人：已發布，且（逐位核准、出現在課程指派的模組裡，或在核准的模組裡）──────
-- 新增、修改不開放前端，一律走後端 API（migration 022 拿掉了 005 的 "staff create tools"）
DROP POLICY IF EXISTS "read assigned tools" ON public.ai_tools;
CREATE POLICY "read assigned tools" ON public.ai_tools
    FOR SELECT TO authenticated
    USING (
        public.is_staff()
        OR (
            status = 'published'
            AND (
                public.has_tool_permission(id)
                OR public.tool_in_assigned_module(id)
                OR public.tool_in_permitted_module(id)  -- 核准的模組裡的機器人（migration 025）
            )
        )
    );

DROP POLICY IF EXISTS "staff create tools" ON public.ai_tools;

-- ── 案例：目前沒有和機器人綁定，登入者都可讀 ──────────────────────────────
DROP POLICY IF EXISTS "read cases" ON public.tool_cases;
CREATE POLICY "read cases" ON public.tool_cases
    FOR SELECT TO authenticated
    USING (true);

-- ── 作答紀錄：只能讀自己的，教師可讀全部 ─────────────────────────────────
DROP POLICY IF EXISTS "read own attempts" ON public.step_attempts;
CREATE POLICY "read own attempts" ON public.step_attempts
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.is_staff());