"use client";

// 學生：個人資料
//   1. 基本資料（唯讀）：profiles 只能讀自己（migrations/006），學生不能直接改；
//      complete_registration() 會覆蓋 terms_accepted_at（研究同意紀錄），所以不拿來當「修改資料」用
//   2. 修改密碼：Supabase Auth 的 updateUser，現在就能用
//   3. 自備 Gemini API Key：依「邀請碼與自備金鑰設計提案」的 /api/me/api-key（PUT／GET／DELETE）
//      後端尚未實作時 GET 會回 404，畫面顯示「尚未開放」；後端完成後不用改前端就會啟用
//   4. 研究資料使用同意：可以同意或撤回（#120，/api/me/research-consent）
//
// 金鑰安全（提案「自備金鑰的安全要求」的前端部分）：
//   - 只透過 PUT 的 body 送出，不放網址、不存 localStorage／sessionStorage／cookie、不 console.log
//   - 送出後立刻清空輸入框；畫面只顯示後端回傳的末 4 碼（key_hint），永不顯示完整金鑰

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import { ApiError, apiFetch } from "@/utils/api";
import StudentHeader from "../StudentHeader";
import ResearchConsentSection from "./ResearchConsentSection";
import { A, BODY_FONT, BTN_PRIMARY, BTN_SECONDARY, CARD, TITLE_FONT } from "../../theme";

type Profile = {
  full_name: string | null;
  email: string;
  role: string | null;
  profession: string | null;
  terms_accepted_at: string | null;
  created_at: string;
};

// GET /api/me/api-key 的回應（提案：永不回傳金鑰本身）
type KeyStatus = { has_key: boolean; key_hint: string | null; verified_at: string | null };
// null = 讀取中；"unavailable" = 後端還沒有這個 API
type KeyState = KeyStatus | "unavailable" | { error: string } | null;

const ROLE_LABEL: Record<string, string> = {
  owner: "教師（課程負責人）",
  assistant: "助教／工作人員",
  student: "學生（正式課程）",
  explorer: "自主探索使用者",
};

// 與 /onboarding 的選項一致
const PROFESSION_LABEL: Record<string, string> = {
  preschool_teacher: "學前教師",
  special_ed_teacher: "特教教師",
  early_intervention: "早療專業人員",
  student: "師資培育／相關科系學生",
  other: "其他",
};

const MIN_PASSWORD_LENGTH = 6; // Supabase Auth 預設的最短密碼長度

const section: React.CSSProperties = { ...CARD, padding: "22px 24px" };
const input: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "10px 12px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: "14px",
  minHeight: "44px",
};
const primaryBtn: React.CSSProperties = { ...BTN_PRIMARY, minHeight: "44px" };
const ghostBtn: React.CSSProperties = { ...BTN_SECONDARY, fontWeight: 500, minHeight: "40px" };
const h2: React.CSSProperties = { fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: "0 0 8px 0" };
const note = (ok: boolean): React.CSSProperties => ({ margin: "10px 0 0", fontSize: "14px", color: ok ? A.primary : A.bad });

const fmtDateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-TW", { hour12: false }) : "—");

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: "12px", padding: "10px 0", borderBottom: `1px solid ${A.line}`, fontSize: "14px" }}>
      <span style={{ color: A.muted }}>{label}</span>
      <span style={{ color: A.ink, wordBreak: "break-all" }}>{children}</span>
    </div>
  );
}

export default function StudentProfilePage() {
  const [supabase] = useState(() => createClient());

  const [profile, setProfile] = useState<Profile | null>(null);
  const [provider, setProvider] = useState<string>("email");
  const [loadError, setLoadError] = useState("");

  // 修改密碼
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // 自備金鑰
  const [keyState, setKeyState] = useState<KeyState>(null);
  const [keyInput, setKeyInput] = useState("");
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [keyMsg, setKeyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!active || !user) return;
      // Google 帳號沒有本站密碼；identities 有 email 才能改密碼
      const providers = (user.identities ?? []).map((i) => i.provider);
      setProvider(providers.includes("email") ? "email" : providers[0] ?? "email");
      const { data, error } = await supabase
        .from("profiles")
        .select("full_name, email, role, profession, terms_accepted_at, created_at")
        .eq("id", user.id)
        .single();
      if (!active) return;
      if (error || !data) setLoadError("無法讀取個人資料，請重新整理或聯絡管理員。");
      else setProfile(data as Profile);
    });
    return () => {
      active = false;
    };
  }, [supabase]);

  const loadKey = useCallback(
    () =>
      apiFetch<{ data: KeyStatus }>("/api/me/api-key").then(
      (res) => setKeyState(res.data),
      (err) => {
        // 404 = 後端還沒有 /api/me/api-key（提案尚未實作）
        if (err instanceof ApiError && err.status === 404) setKeyState("unavailable");
        else setKeyState({ error: err instanceof ApiError ? err.message : "連不到後端，請確認 FastAPI 已啟動。" });
      }
    ),
    []
  );

  useEffect(() => {
    loadKey();
  }, [loadKey]);

  const handlePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordMsg(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setPasswordMsg({ ok: false, text: `密碼至少需要 ${MIN_PASSWORD_LENGTH} 個字元` });
      return;
    }
    if (password !== confirmPassword) {
      setPasswordMsg({ ok: false, text: "兩次輸入的密碼不一致" });
      return;
    }
    setSavingPassword(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSavingPassword(false);
    setPassword("");
    setConfirmPassword("");
    if (error) {
      // 專案若開啟「Secure password change」，太久以前登入的人需要重新登入才能改
      const needsReauth = /reauth|recent/i.test(error.message);
      setPasswordMsg({ ok: false, text: needsReauth ? "為了安全，請先登出再重新登入後修改密碼。" : `修改失敗：${error.message}` });
      return;
    }
    setPasswordMsg({ ok: true, text: "密碼已更新，下次登入請使用新密碼。" });
  };

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = keyInput.trim();
    // 送出前就清空輸入框，金鑰只存在這次請求的 body 裡
    setKeyInput("");
    if (!key) return;
    setSavingKey(true);
    setKeyMsg(null);
    try {
      await apiFetch("/api/me/api-key", { method: "PUT", body: JSON.stringify({ api_key: key }) });
      setKeyMsg({ ok: true, text: "金鑰已驗證並儲存。用「自備金鑰」邀請碼加入的課程，作答會使用你自己的金鑰、不限次數。" });
      setShowKeyForm(false);
      await loadKey();
    } catch (err) {
      // 錯誤訊息只顯示後端說明，不把輸入的金鑰帶回畫面
      setKeyMsg({ ok: false, text: err instanceof ApiError ? `無法儲存：${err.message}` : "連不到後端，請稍後再試。" });
    } finally {
      setSavingKey(false);
    }
  };

  const handleDeleteKey = async () => {
    if (!confirm("確定要刪除你的金鑰嗎？刪除後，用「自備金鑰」邀請碼加入的課程將無法作答，直到重新填寫。")) return;
    setSavingKey(true);
    setKeyMsg(null);
    try {
      await apiFetch("/api/me/api-key", { method: "DELETE" });
      setKeyMsg({ ok: true, text: "已刪除金鑰。" });
      await loadKey();
    } catch (err) {
      setKeyMsg({ ok: false, text: err instanceof ApiError ? `刪除失敗：${err.message}` : "連不到後端，請稍後再試。" });
    } finally {
      setSavingKey(false);
    }
  };

  const keyUnavailable = keyState === "unavailable";
  const keyStatus = keyState && typeof keyState === "object" && "has_key" in keyState ? keyState : null;
  const keyError = keyState && typeof keyState === "object" && "error" in keyState ? keyState.error : "";

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <StudentHeader />

      <main style={{ maxWidth: "720px", margin: "32px auto 48px", padding: "0 20px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <div>
          <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 6px 0" }}>個人資料</h1>
          <p style={{ fontSize: "14px", color: A.muted, margin: 0 }}>查看帳號資料、修改密碼、設定自己的 Gemini 金鑰與研究資料使用。</p>
        </div>

        {/* 1. 基本資料（唯讀） */}
        <section style={section}>
          <h2 style={h2}>基本資料</h2>
          {loadError && <p style={note(false)}>{loadError}</p>}
          {!profile && !loadError && <p style={{ fontSize: "13px", color: A.muted }}>載入中…</p>}
          {profile && (
            <>
              <Row label="姓名">{profile.full_name || "（未填）"}</Row>
              <Row label="電子信箱">{profile.email}</Row>
              <Row label="身分">{ROLE_LABEL[profile.role ?? ""] ?? profile.role ?? "—"}</Row>
              <Row label="職業">{PROFESSION_LABEL[profile.profession ?? ""] ?? profile.profession ?? "—"}</Row>
              <Row label="登入方式">{provider === "google" ? "Google 帳號" : "電子信箱與密碼"}</Row>
              <Row label="同意條款時間">{fmtDateTime(profile.terms_accepted_at)}</Row>
              <p style={{ fontSize: "12px", color: A.muted, margin: "12px 0 0" }}>
                姓名、職業目前無法自行修改；如需更正請聯絡老師。身分由管理員設定。
              </p>
            </>
          )}
        </section>

        {/* 2. 修改密碼 */}
        <section style={section}>
          <h2 style={h2}>修改密碼</h2>
          {provider === "google" ? (
            <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>你使用 Google 帳號登入，沒有本站密碼，請到 Google 帳戶管理密碼。</p>
          ) : (
            <form onSubmit={handlePassword} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <input type="password" autoComplete="new-password" placeholder="新密碼" value={password} onChange={(e) => setPassword(e.target.value)} style={input} />
              <input
                type="password"
                autoComplete="new-password"
                placeholder="再輸入一次新密碼"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                style={input}
              />
              <div>
                <button type="submit" disabled={savingPassword || !password} style={{ ...primaryBtn, opacity: savingPassword || !password ? 0.5 : 1 }}>
                  {savingPassword ? "更新中…" : "更新密碼"}
                </button>
              </div>
              {passwordMsg && <p style={note(passwordMsg.ok)}>{passwordMsg.text}</p>}
            </form>
          )}
        </section>

        {/* 3. 自備 Gemini API Key */}
        <section style={{ ...section, opacity: keyUnavailable ? 0.7 : 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", marginBottom: "8px" }}>
            <h2 style={{ ...h2, margin: 0 }}>我的 Gemini API Key</h2>
            {keyUnavailable && (
              <span style={{ fontSize: "12px", padding: "2px 10px", borderRadius: "9999px", color: A.warn, backgroundColor: A.warnSoft }}>尚未開放</span>
            )}
            {keyStatus?.has_key && (
              <span style={{ fontSize: "12px", padding: "2px 10px", borderRadius: "9999px", color: A.primary, backgroundColor: A.primarySoft }}>使用中</span>
            )}
          </div>

          <p style={{ fontSize: "14px", color: A.ink2, margin: "0 0 12px", lineHeight: 1.7 }}>
            填入自己的金鑰後，作答評分會使用你的 Google 帳號額度，不受平台每日次數限制；部分課程要求一定要填。
          </p>
          <ul style={{ fontSize: "13px", color: A.muted, margin: "0 0 16px", paddingLeft: "18px", lineHeight: 1.8, listStyle: "disc" }}>
            <li>
              到{" "}
              <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer" style={{ color: A.primary }}>
                Google AI Studio
              </a>{" "}
              建立金鑰。費用由你的 Google 帳號負擔，建議先在 Google Cloud 設定預算上限。
            </li>
            <li>未綁定帳單的免費金鑰，Google 可能會把送出的內容用於改進其產品；請勿在作答中寫入可辨識個人的資料。</li>
            <li>金鑰會加密保存，任何人（包含老師）都看不到完整內容，你可以隨時刪除。</li>
          </ul>

          {keyState === null && <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>讀取中…</p>}
          {keyUnavailable && (
            <p style={{ fontSize: "14px", color: A.ink, margin: 0, padding: "10px 14px", borderRadius: "6px", backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>此功能還在開發中，目前作答一律使用平台額度。開放後就可以在這裡填寫。</p>
          )}
          {keyError && <p style={note(false)}>{keyError}</p>}

          {keyStatus && (
            <>
              {keyStatus.has_key && !showKeyForm && (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", padding: "12px 14px", borderRadius: "6px", backgroundColor: A.page, border: `1px solid ${A.line}` }}>
                  <div style={{ fontSize: "13px" }}>
                    <code style={{ fontSize: "14px", letterSpacing: "1px", color: A.primary, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}>{keyStatus.key_hint ?? "AIza…"}</code>
                    <div style={{ fontSize: "12px", color: A.muted, marginTop: "4px" }}>最後驗證：{fmtDateTime(keyStatus.verified_at)}</div>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button type="button" onClick={() => setShowKeyForm(true)} disabled={savingKey} style={ghostBtn}>
                      更換金鑰
                    </button>
                    <button type="button" onClick={handleDeleteKey} disabled={savingKey} style={{ ...ghostBtn, color: A.bad }}>
                      刪除
                    </button>
                  </div>
                </div>
              )}

              {(!keyStatus.has_key || showKeyForm) && (
                <form onSubmit={handleSaveKey} style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <input
                    type="password"
                    name="gemini-api-key"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="貼上你的 Gemini API Key（AIza 開頭）"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    style={{ ...input, flex: 1, minWidth: "220px" }}
                  />
                  <button type="submit" disabled={savingKey || !keyInput.trim()} style={{ ...primaryBtn, opacity: savingKey || !keyInput.trim() ? 0.5 : 1 }}>
                    {savingKey ? "驗證中…" : "驗證並儲存"}
                  </button>
                  {showKeyForm && (
                    <button type="button" onClick={() => setShowKeyForm(false)} style={ghostBtn}>
                      取消
                    </button>
                  )}
                </form>
              )}
            </>
          )}

          {/* 後端還沒好時也把欄位畫出來（停用），讓大家知道會長什麼樣子 */}
          {keyUnavailable && (
            <div style={{ display: "flex", gap: "8px", marginTop: "14px", flexWrap: "wrap" }}>
              <input type="password" disabled placeholder="貼上你的 Gemini API Key（AIza 開頭）" style={{ ...input, flex: 1, minWidth: "220px", cursor: "not-allowed" }} />
              <button type="button" disabled style={{ ...primaryBtn, opacity: 0.4, cursor: "not-allowed" }}>
                驗證並儲存
              </button>
            </div>
          )}

          {keyMsg && <p style={note(keyMsg.ok)}>{keyMsg.text}</p>}
        </section>

        {/* 4. 研究資料使用同意 */}
        <ResearchConsentSection sectionStyle={section} h2Style={h2} />

      </main>
    </div>
  );
}
