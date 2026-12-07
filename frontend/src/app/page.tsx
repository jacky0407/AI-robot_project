"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/utils/supabase/client";
import { DEFAULT_AFTER_LOGIN, safeNext, withNext } from "@/utils/redirect";
import { APP_ICON, HERO } from "./brand";
import { A, BODY_FONT, BTN_PRIMARY, BTN_SECONDARY, CARD, TITLE_FONT } from "./theme";
import ThemeToggle from "./ThemeToggle";
import { LoginStylePicker, useLoginStyle } from "./LoginStyles";

const CALLBACK_ERRORS: Record<string, string> = {
  link_expired: "驗證連結已失效或已被使用。若你已點過驗證信，請直接登入；否則請重新註冊以取得新的驗證信。",
  profile: "無法讀取使用者資料，請稍後再試或聯絡管理員",
  auth: "登入驗證失敗，請再試一次",
  // 帳號被停用、去識別化或待刪除（#87）：middleware 登出後帶到這裡
  account_disabled: "此帳號已停用，無法登入。如有疑問請聯絡老師或平台管理者。",
};


const inputStyle: React.CSSProperties = {
  boxSizing: "border-box",
  minHeight: "44px",
  padding: "10px 12px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: "14px",
};

export default function Home() {
  return (
    <Suspense fallback={null}>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  // 介面風格預覽：切換選單只在登入頁，選了全站套用
  const [loginStyle, setLoginStyle] = useLoginStyle();
  const router = useRouter();
  const searchParams = useSearchParams();
  // 被導來登入前原本要去的頁面（例如 XR 系統的 /xr/）；登入後回到那裡，否則到系統選擇頁
  const next = safeNext(searchParams.get("next"));
  // Google 登入、註冊驗證信回來時經過 /auth/callback，要把 next 一起帶過去
  const callbackUrl = () => `${window.location.origin}${withNext("/auth/callback", next)}`;
  const [isLoginMode, setIsLoginMode] = useState(true);

  const [formData, setFormData] = useState({
    name: "",
    email: "",
    password: "",
  });

  const supabase = createClient();
  const [googleLoading, setGoogleLoading] = useState(false);
  const [authError, setAuthError] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // 登入後的去向：身分一律以資料庫 profiles.role 為準，不需要在登入前選身分
  // （學生、教師在 /portal 會看到各自可用的系統，/admin 由 middleware 擋非教師）
  const redirectAfterLogin = async (userId: string) => {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("registration_completed")
      .eq("id", userId)
      .single();

    if (error || !profile) {
      setAuthError("無法讀取使用者資料，請稍後再試或聯絡管理員");
      return false;
    }

    if (!profile.registration_completed) {
      router.push(withNext("/onboarding", next));
      return true;
    }

    router.push(next ?? DEFAULT_AFTER_LOGIN);
    return true;
  };

  const [existingUser, setExistingUser] = useState<{ id: string; email: string } | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (user) setExistingUser({ id: user.id, email: user.email ?? "" });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleContinue = async () => {
    if (existingUser) await redirectAfterLogin(existingUser.id);
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setExistingUser(null);
  };

  const callbackError = CALLBACK_ERRORS[searchParams.get("error") ?? ""] ?? "";
  const shownError = authError || callbackError;

  const handleGoogleLogin = async () => {
    setGoogleLoading(true);
    setAuthError("");

    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: callbackUrl(),
        queryParams: { prompt: "select_account" },
      },
    });

    if (error) {
      setAuthError("Google 登入失敗：" + error.message);
      setGoogleLoading(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setAuthError("");
    setInfoMsg("");

    if (isLoginMode) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: formData.email,
        password: formData.password,
      });

      if (error || !data.user) {
        const msg = error?.message ?? "請再試一次";
        // 停用的帳號在 Supabase 被封鎖登入（#87）
        if (msg.toLowerCase().includes("banned")) {
          setAuthError(CALLBACK_ERRORS.account_disabled);
          setSubmitting(false);
          return;
        }
        setAuthError(
          "登入失敗：" +
            msg +
            (msg.includes("Invalid login credentials")
              ? "（信箱或密碼錯誤；若此信箱是用 Google 註冊的，請改按上方「使用 Google 帳號登入」）"
              : "")
        );
        setSubmitting(false);
        return;
      }

      const ok = await redirectAfterLogin(data.user.id);
      if (!ok) setSubmitting(false);
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email: formData.email,
      password: formData.password,
      options: {
        data: { full_name: formData.name },
        emailRedirectTo: callbackUrl(),
      },
    });

    if (error) {
      setAuthError(
        error.message.toLowerCase().includes("already registered")
          ? "此信箱已經註冊過。若當初是用 Google 註冊，請按上方「使用 Google 帳號」登入。"
          : "註冊失敗：" + error.message
      );
      setSubmitting(false);
      return;
    }

    if (data.user && data.user.identities && data.user.identities.length === 0) {
      setAuthError("此信箱已經註冊過。若當初是用 Google 註冊，請按上方「使用 Google 帳號」登入。");
      setSubmitting(false);
      return;
    }

    if (data.session && data.user) {
      const ok = await redirectAfterLogin(data.user.id);
      if (!ok) setSubmitting(false);
      return;
    }

    setInfoMsg("註冊成功！請到信箱點擊驗證連結，完成後再回來登入。");
    setIsLoginMode(true);
    setSubmitting(false);
  };

  return (
    // 風格預覽（LoginStyles.tsx）：選擇掛在 <html data-style>，全站套用；切換選單只放在登入頁
    <div
      className="login-root"
      style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT, padding: "64px 24px 24px", boxSizing: "border-box" }}
    >
      {/* 右上角：風格切換（只有登入頁有，選了全站套用）＋深淺色 */}
      <div style={{ position: "fixed", top: "16px", right: "16px", zIndex: 10, display: "flex", alignItems: "center", gap: "8px" }}>
        <LoginStylePicker value={loginStyle} onChange={setLoginStyle} />
        <ThemeToggle />
      </div>
      {/* 品牌區（依團隊提供的圖）：圖示＋英文名稱、中文名稱、副標、分隔線、英文標語、中文標語；字級隨螢幕寬度縮放 */}
      <div className="login-hero" style={{ width: "100%", maxWidth: "640px", textAlign: "center", marginBottom: "36px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "clamp(10px, 3vw, 18px)" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={APP_ICON} alt="" className="hero-icon" style={{ width: "clamp(40px, 11vw, 64px)", height: "auto", flexShrink: 0 }} />
          <span className="hero-name" style={{ fontFamily: BODY_FONT, fontSize: "clamp(34px, 10vw, 56px)", fontWeight: 700, letterSpacing: "-0.01em", lineHeight: 1.1, color: A.ink }}>
            {HERO.name}
          </span>
        </div>
        <h1 style={{ fontFamily: BODY_FONT, fontSize: "clamp(26px, 8vw, 42px)", fontWeight: 900, letterSpacing: "0.04em", margin: "clamp(14px, 3vw, 22px) 0 0", color: A.ink, lineHeight: 1.3 }}>
          {HERO.title}
        </h1>
        <p style={{ fontSize: "clamp(17px, 4.8vw, 26px)", color: A.muted, margin: "clamp(8px, 2vw, 14px) 0 0", lineHeight: 1.5 }}>{HERO.subtitle}</p>
        <hr className="hero-rule" style={{ border: "none", borderTop: `1px solid ${A.line}`, margin: "clamp(20px, 5vw, 32px) 0" }} />
        <p lang="en" style={{ fontSize: "clamp(20px, 5.6vw, 30px)", fontWeight: 700, fontStyle: "italic", color: A.ink, margin: 0, lineHeight: 1.3 }}>
          {HERO.motto}
        </p>
        <p style={{ fontSize: "clamp(16px, 4.4vw, 23px)", color: A.muted, margin: "clamp(10px, 2.5vw, 16px) 0 0", lineHeight: 1.6 }}>
          {/* 窄螢幕在逗號後換行，不會把「讓專業」拆開 */}
          {HERO.slogan.split(/(?<=，)/).map((part) => (
            <span key={part} style={{ display: "inline-block" }}>
              {part}
            </span>
          ))}
        </p>
      </div>

      {existingUser && (
        <div className="login-note" style={{ width: "100%", maxWidth: "380px", marginBottom: "16px", padding: "12px 14px", borderRadius: "6px", backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}`, color: A.ink, fontSize: "14px" }}>
          <div style={{ marginBottom: "8px" }}>目前已登入：{existingUser.email}</div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              onClick={handleContinue}
              className="login-btn-primary"
              style={{ ...BTN_PRIMARY, padding: "7px 14px", fontSize: "13px" }}
            >
              繼續使用
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="login-btn-secondary"
              style={{ ...BTN_SECONDARY, padding: "7px 14px", fontSize: "13px", fontWeight: 500 }}
            >
              登出
            </button>
          </div>
        </div>
      )}

      {shownError && (
        <div className="login-note" role="alert" style={{ width: "100%", maxWidth: "380px", marginBottom: "16px", padding: "10px 14px", borderRadius: "6px", backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}`, color: A.ink, fontSize: "14px" }}>
          {shownError}
        </div>
      )}

      {infoMsg && (
        <div className="login-note" role="status" style={{ width: "100%", maxWidth: "380px", marginBottom: "16px", padding: "10px 14px", borderRadius: "6px", backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}`, color: A.ink, fontSize: "14px" }}>
          {infoMsg}
        </div>
      )}

      <div className="login-card" style={{ ...CARD, width: "100%", maxWidth: "380px", boxSizing: "border-box", padding: "0 28px 28px", overflow: "hidden" }}>
        {/* 登入／註冊頁籤：跟學生頁首一樣，直角方框、目前的用主色字＋底線 */}
        <div style={{ display: "flex", margin: "0 -28px 20px", borderBottom: `1px solid ${A.line}` }}>
          {[
            { label: "登入", value: true },
            { label: "註冊", value: false },
          ].map((tab) => (
            <button
              key={tab.label}
              type="button"
              onClick={() => {
                setIsLoginMode(tab.value);
                setAuthError("");
                setInfoMsg("");
              }}
              style={{
                flex: 1,
                minHeight: "48px",
                border: "none",
                fontSize: "15px",
                fontWeight: 700,
                cursor: "pointer",
                color: isLoginMode === tab.value ? A.primary : A.muted,
                boxShadow: isLoginMode === tab.value ? `inset 0 -3px 0 ${A.primary}` : "none",
              }}
              className="auth-tab"
              aria-pressed={isLoginMode === tab.value}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <style>{`.auth-tab { background-color: transparent; transition: background-color 0.15s; } .auth-tab:hover { background-color: ${A.hover}; }`}</style>

        <h2 style={{ fontFamily: TITLE_FONT, fontSize: "20px", fontWeight: 700, margin: "0 0 16px 0" }}>
          {isLoginMode ? "登入您的帳號" : "註冊新帳號"}
        </h2>

        {!isLoginMode && (
          <p style={{ fontSize: "13px", color: A.muted, margin: "0 0 16px 0", lineHeight: 1.7 }}>
            新帳號預設為學生身分。教師／工作人員註冊後，請聯絡管理員開通後台權限。
          </p>
        )}

        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={googleLoading}
          className="login-google"
          style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", minHeight: "44px", padding: "10px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontWeight: 700, fontSize: "14px", cursor: googleLoading ? "not-allowed" : "pointer", opacity: googleLoading ? 0.5 : 1 }}
        >
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          {googleLoading ? "跳轉中..." : isLoginMode ? "使用 Google 帳號登入" : "使用 Google 帳號註冊"}
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "12px", margin: "16px 0", fontSize: "12px", color: A.muted }}>
          <div style={{ flex: 1, height: "1px", backgroundColor: A.line }} />
          或使用電子郵件
          <div style={{ flex: 1, height: "1px", backgroundColor: A.line }} />
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {!isLoginMode && (
            <input
              type="text"
              name="name"
              required
              placeholder="姓名 / 稱呼"
              value={formData.name}
              onChange={handleChange}
              className="login-input"
              style={inputStyle}
            />
          )}

          <input
            type="email"
            name="email"
            required
            placeholder="電子信箱 (Email)"
            value={formData.email}
            onChange={handleChange}
            className="login-input"
            style={inputStyle}
          />

          <div>
            <input
              type="password"
              name="password"
              required
              placeholder="密碼"
              value={formData.password}
              onChange={handleChange}
              className="login-input"
              style={{ ...inputStyle, width: "100%" }}
            />
            {/* 忘記密碼連結 */}
            {isLoginMode && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "6px" }}>
                <Link
                  href={`/forgot-password?email=${encodeURIComponent(formData.email)}`}
                  style={{ fontSize: "13px", color: A.primary, textDecoration: "none" }}
                >
                  忘記密碼？
                </Link>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="login-btn-primary"
            style={{ ...BTN_PRIMARY, marginTop: "8px", minHeight: "44px", opacity: submitting ? 0.5 : 1 }}
          >
            {submitting ? "處理中..." : isLoginMode ? "登入並進入系統" : "建立帳號"}
          </button>
        </form>

        <div style={{ marginTop: "16px", textAlign: "center", fontSize: "13px", color: A.muted }}>
          <button
            onClick={() => setIsLoginMode(!isLoginMode)}
            style={{ background: "none", border: "none", color: A.primary, cursor: "pointer", textDecoration: "underline" }}
          >
            {isLoginMode ? "還沒有帳號？前往註冊 →" : "← 已有帳號？返回登入"}
          </button>
        </div>
      </div>
    </div>
  );
}
