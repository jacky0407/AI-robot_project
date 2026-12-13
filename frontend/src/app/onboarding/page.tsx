"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { ApiError, apiFetch } from "@/utils/api";
import { DEFAULT_AFTER_LOGIN, safeNext } from "@/utils/redirect";
import { APP_NAME, APP_NAME_ZH } from "../brand";
import { A, BODY_FONT, BTN_PRIMARY, CARD, TITLE_FONT } from "../theme";
import ThemeToggle from "../ThemeToggle";
import { PrivacyNoticeBox } from "@/components/PrivacyNotice";
import { ResearchConsentChoice, ResearchConsentExplain } from "@/components/ResearchConsent";

// 職業選項（value 會存進 profiles.profession，可自行增減）
const PROFESSIONS = [
  { value: "preschool_teacher", label: "學前教師" },
  { value: "special_ed_teacher", label: "特教教師" },
  { value: "early_intervention", label: "早療專業人員" },
  { value: "student", label: "師資培育／相關科系學生" },
  { value: "other", label: "其他" },
];

const inputStyle: React.CSSProperties = {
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

// useSearchParams() 必須包在 <Suspense> 裡，否則 next build 預先產生頁面時會失敗
export default function OnboardingPage() {
  return (
    <Suspense fallback={null}>
      <OnboardingForm />
    </Suspense>
  );
}

function OnboardingForm() {
  const router = useRouter();
  // 填完後回到原本要去的頁面（例如從 XR 被導來），否則到系統選擇頁
  const next = safeNext(useSearchParams().get("next"));
  const supabase = createClient();

  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [profession, setProfession] = useState("preschool_teacher");
  const [agreeTerms, setAgreeTerms] = useState(false);
  // 研究資料使用同意（#120）：可以不同意，但要明確選一個（null = 還沒選）
  const [researchConsent, setResearchConsent] = useState<boolean | null>(null);
  const [agreeNoPii, setAgreeNoPii] = useState(false);
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // 載入目前登入者，並預填姓名（Google 會提供名字）
  useEffect(() => {
    const load = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace("/");
        return;
      }

      setEmail(user.email ?? "");

      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .single();

      const meta = user.user_metadata ?? {};
      setFullName(profile?.full_name || meta.full_name || meta.name || "");
      setReady(true);
    };

    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canSubmit = fullName.trim().length > 0 && agreeTerms && researchConsent !== null && agreeNoPii && !submitting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setSubmitting(true);
    setErrorMsg("");

    // 先存研究同意，再完成註冊。選「不同意」時存不成功也沒關係（預設就是不同意），照樣完成註冊
    try {
      await apiFetch("/api/me/research-consent", { method: "PUT", body: JSON.stringify({ consented: researchConsent }) });
    } catch (err) {
      if (researchConsent) {
        setErrorMsg(`無法儲存研究同意：${err instanceof ApiError ? err.message : "連不到伺服器"}。請稍後再試，或先選「不同意」，之後再到個人資料修改。`);
        setSubmitting(false);
        return;
      }
    }

    // 由資料庫函式完成註冊：更新姓名、職業、同意時間，並標記註冊完成
    const { error } = await supabase.rpc("complete_registration", {
      p_full_name: fullName.trim(),
      p_profession: profession,
    });

    if (error) {
      setErrorMsg("儲存失敗：" + error.message);
      setSubmitting(false);
      return;
    }

    router.push(next ?? DEFAULT_AFTER_LOGIN);
    router.refresh();
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  };

  if (!ready) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: A.page, color: A.muted, fontFamily: BODY_FONT }}>
        載入中...
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT, padding: "24px" }}>
      <div style={{ position: "fixed", top: "16px", right: "16px" }}>
        <ThemeToggle />
      </div>
      <div style={{ ...CARD, width: "100%", maxWidth: "440px", padding: "32px 28px" }}>
        <span style={{ padding: "4px 12px", fontSize: "12px", borderRadius: "9999px", backgroundColor: A.page, border: `1px solid ${A.line}`, color: A.ink2 }}>
          {APP_NAME}・{APP_NAME_ZH}
        </span>

        <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "16px 0 6px 0" }}>完成註冊</h1>
        <p style={{ fontSize: "14px", color: A.muted, margin: "0 0 20px 0", lineHeight: 1.6 }}>
          已使用 <span style={{ color: A.ink2 }}>{email}</span> 建立帳號，請補充基本資料並同意相關條款後開始使用。
        </p>

        {errorMsg && (
          <div style={{ marginBottom: "16px", padding: "10px 14px", borderRadius: "6px", backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}`, color: A.ink, fontSize: "14px" }}>
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "14px", color: A.ink2 }}>
            姓名 / 稱呼
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="請輸入您的姓名"
              style={inputStyle}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "14px", color: A.ink2 }}>
            職業 / 身分
            <select
              value={profession}
              onChange={(e) => setProfession(e.target.value)}
              style={inputStyle}
            >
              {PROFESSIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          {/* 個資提醒（PRI-001）：註冊時完整說明，並要勾選才能完成註冊 */}
          <PrivacyNoticeBox />
          <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "14px", color: A.ink2, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={agreeNoPii}
              onChange={(e) => setAgreeNoPii(e.target.checked)}
              style={{ marginTop: "3px", accentColor: A.primary }}
            />
            我了解不可輸入或上傳可以認出個人的資料，描述案例時會使用化名
          </label>

          <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "14px", color: A.ink2, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={agreeTerms}
              onChange={(e) => setAgreeTerms(e.target.checked)}
              style={{ marginTop: "3px", accentColor: A.primary }}
            />
            我已閱讀並同意《服務條款》
          </label>

          <fieldset style={{ margin: 0, padding: "12px 14px", border: `1px solid ${A.line}`, borderRadius: "8px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <legend style={{ padding: "0 6px", fontSize: "14px", fontWeight: 600, color: A.ink }}>研究資料使用（可以不同意）</legend>
            <ResearchConsentExplain />
            <ResearchConsentChoice value={researchConsent} onChange={setResearchConsent} />
          </fieldset>

          <button
            type="submit"
            disabled={!canSubmit}
            style={{ ...BTN_PRIMARY, marginTop: "6px", minHeight: "44px", cursor: canSubmit ? "pointer" : "not-allowed", opacity: canSubmit ? 1 : 0.5 }}
          >
            {submitting ? "處理中..." : "完成註冊並進入系統"}
          </button>
        </form>

        <div style={{ marginTop: "16px", textAlign: "center" }}>
          <button
            type="button"
            onClick={handleSignOut}
            style={{ background: "none", border: "none", color: A.muted, fontSize: "13px", cursor: "pointer", textDecoration: "underline" }}
          >
            取消並登出
          </button>
        </div>
      </div>
    </div>
  );
}
