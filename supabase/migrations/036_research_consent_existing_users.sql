-- ==============================================================================
-- Migration 036：研究同意上線前已註冊的帳號，一律設為同意（#120）
--
-- 背景：#120 之前，註冊頁的《隱私權政策》勾選沒有寫進資料庫，所有人的 research_consents.is_consented 都是 false。
-- 這些帳號都是內部工作人員（2026-12-14 確認），直接設為同意，研究匯出才拿得到資料。
--
-- 只改「還沒用新流程做過選擇」的人：
--   - consent_version 還是註冊觸發器給的 'v1.0'（新流程一律寫 core/research_consent.py 的 CONSENT_VERSION）
--   - 沒有同意過、也沒有撤回過
--   - 已經完成註冊
-- 所以之後才註冊、在註冊頁選了「不同意」的人不會被改到；重複執行也不會改到任何人。
--
-- consent_version 記成 'v1.0-internal'：看得出是管理者統一設定，不是本人在畫面上勾選的。
-- 本人之後仍然可以在個人資料頁撤回。
-- ==============================================================================

UPDATE public.research_consents AS rc
SET is_consented = true,
    consented_at = NOW(),
    consent_version = 'v1.0-internal'
FROM public.profiles AS p
WHERE p.id = rc.user_id
  AND p.registration_completed IS TRUE
  AND rc.consent_version = 'v1.0'
  AND rc.is_consented IS NOT TRUE
  AND rc.consented_at IS NULL
  AND rc.withdrawn_at IS NULL;

-- 檢查：執行後看一下改了哪些人（應該都是內部工作人員）
-- SELECT p.email, p.role, rc.anonymous_research_id, rc.consent_version, rc.consented_at
--   FROM public.research_consents rc JOIN public.profiles p ON p.id = rc.user_id
--  WHERE rc.consent_version = 'v1.0-internal';
