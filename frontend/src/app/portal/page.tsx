// /portal：登入後選擇要進入哪個系統（本平台、XR 小組的系統，之後可能還有其他系統）
// 系統清單在 ./systems.ts。這頁在伺服器端判斷登入狀態與身分，不需要 middleware 也能擋住未登入的人。

import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import SignOutButton from "./SignOutButton";
import { systemsFor } from "./systems";
import { APP_NAME, APP_TITLE } from "../brand";
import { A, BODY_FONT, CARD, TITLE_FONT } from "../theme";
import ThemeToggle from "../ThemeToggle";

export const metadata = { title: `選擇系統｜${APP_TITLE}` };

export default async function PortalPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/");

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, role, registration_completed")
    .eq("id", user.id)
    .single();
  if (!profile?.registration_completed) redirect("/onboarding");

  const portalUser = { isStaff: profile.role === "owner" || profile.role === "assistant" };
  const displayName = profile.full_name || user.email;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
          minHeight: "56px",
          padding: "8px 20px",
          boxSizing: "border-box",
          borderBottom: `1px solid ${A.line}`,
          backgroundColor: A.page,
        }}
      >
        <span style={{ fontFamily: TITLE_FONT, fontWeight: 700, fontSize: "16px" }}>{APP_NAME}</span>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginLeft: "auto" }}>
          <span style={{ fontSize: "14px", color: A.ink2 }}>
            {displayName}
            <span style={{ marginLeft: "8px", fontSize: "12px", padding: "2px 9px", borderRadius: "9999px", backgroundColor: A.primarySoft, color: A.primary }}>
              {portalUser.isStaff ? "教師／人員" : "學生"}
            </span>
          </span>
          <ThemeToggle />
          <SignOutButton />
        </div>
      </header>

      <main style={{ maxWidth: "960px", margin: "0 auto", padding: "56px 24px" }}>
        <div style={{ textAlign: "center", marginBottom: "40px" }}>
          <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 8px 0" }}>請選擇要進入的系統</h1>
          <p style={{ fontSize: "14px", color: A.muted, margin: 0 }}>同一組帳號可以使用以下所有系統，不用重新登入</p>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))", gap: "16px" }}>
          {systemsFor(portalUser).map((sys) => {
            const enabled = sys.enabled ? sys.enabled() : true;
            const card = (
              <div
                className={enabled ? "sys-card" : undefined}
                style={{
                  ...CARD,
                  height: "100%",
                  minHeight: "170px",
                  boxSizing: "border-box",
                  padding: "24px",
                  // 方案 A 不用各系統自己的顏色與裝飾圖示：能進入的左邊一條主色
                  borderLeft: `3px solid ${enabled ? A.primary : A.faint}`,
                  cursor: enabled ? "pointer" : "not-allowed",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <span style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, color: enabled ? A.ink : A.muted }}>{sys.name}</span>
                <span style={{ fontSize: "14px", color: A.muted, lineHeight: 1.7 }}>{sys.description}</span>
                <span style={{ marginTop: "auto", fontSize: "13px", fontWeight: 700, color: enabled ? A.primary : A.muted }}>
                  {enabled ? "進入 →" : sys.disabledReason || "尚未開放"}
                </span>
              </div>
            );

            if (enabled && sys.fullPageLoad) {
              return (
                <a key={sys.id} href={sys.href} style={{ textDecoration: "none" }}>
                  {card}
                </a>
              );
            }
            return enabled ? (
              <Link key={sys.id} href={sys.href} style={{ textDecoration: "none" }}>
                {card}
              </Link>
            ) : (
              <div key={sys.id} aria-disabled="true">
                {card}
              </div>
            );
          })}
        </div>
      </main>
      <style>{`
        .sys-card { transition: transform 0.15s, box-shadow 0.15s; }
        .sys-card:hover { transform: translateY(-2px); box-shadow: inset 0 0 0 999px ${A.hover}; }
      `}</style>
    </div>
  );
}
