-- ==============================================================================
-- Migration 035：登入 token 帶上角色（user_role），給 XR 訪談訓練系統用
--
-- XR 小組的系統掛在本站 /xr、/xr-api 底下，和本站共用登入（同一個 Supabase 專案）。
-- 他們的前端與後端從 Supabase 登入 token 的 claims 讀 user_role 來分流：
--   student → 只開放訪談模擬器；owner / assistant → 另外開放督導後台與匯出。
-- 這個 migration 建立 Supabase 的 Custom Access Token Hook，每次發 token（登入、更新 token）時，
-- 從 public.profiles 讀角色，寫進 claims 的 user_role。
--
-- user_role 的值就是 profiles.role（owner / assistant / student / explorer）。
-- 以下情況寫 null，XR 端應視為沒有權限：
--   - 找不到 profiles 列
--   - 還沒完成註冊（registration_completed = false）
--   - 帳號不是 active（停用、去識別化、待刪除；migration 027）
--
-- ⚠️ 跑完還要到 Supabase 後台啟用（只跑 SQL 不會生效）：
--   Authentication → Hooks → Customize Access Token (JWT) Claims hook
--   → Postgres → 選 public.custom_access_token_hook → 啟用
--   詳見 docs/SETUP.md「和 XR 系統聯調」。
--
-- 角色改了以後，要等使用者的 token 更新（預設最多 1 小時）或重新登入，user_role 才會跟著變。
-- 本站的前後端不讀這個 claim，照舊查 profiles，不受影響。
--
-- 原本的整合方案文件把這支叫 009_role_claim.sql、之後改叫 012，兩個編號都已被用掉，改用 035。
-- 全部可重複執行。
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.custom_access_token_hook(event JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    claims JSONB;
    v_role TEXT;
BEGIN
    SELECT p.role
      INTO v_role
      FROM public.profiles AS p
     WHERE p.id = (event->>'user_id')::UUID
       AND p.registration_completed IS TRUE
       AND p.account_status = 'active';

    claims := COALESCE(event->'claims', '{}'::JSONB);

    IF v_role IS NOT NULL THEN
        claims := jsonb_set(claims, '{user_role}', to_jsonb(v_role));
    ELSE
        claims := jsonb_set(claims, '{user_role}', 'null'::JSONB);
    END IF;

    RETURN jsonb_set(event, '{claims}', claims);
END;
$$;

COMMENT ON FUNCTION public.custom_access_token_hook(JSONB) IS
    'Supabase Custom Access Token Hook：把 profiles.role 寫進 token 的 user_role（migration 035，給 XR 系統用）';

-- 只有 Supabase 的登入服務（supabase_auth_admin）可以執行；前端與一般角色不能呼叫
GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(JSONB) TO supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.custom_access_token_hook(JSONB) FROM authenticated, anon, PUBLIC;

-- hook 以 supabase_auth_admin 身分讀 profiles：給讀取權限，並加一條只給它的 RLS 政策
GRANT SELECT ON TABLE public.profiles TO supabase_auth_admin;

DROP POLICY IF EXISTS "auth admin can read profiles for token hook" ON public.profiles;
CREATE POLICY "auth admin can read profiles for token hook" ON public.profiles
    FOR SELECT TO supabase_auth_admin
    USING (true);
