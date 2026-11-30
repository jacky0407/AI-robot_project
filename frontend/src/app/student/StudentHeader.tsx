"use client";

// 學生端共用頁首（方案 A）
//   左：系統名稱　中：我的課程／自主探索／個人資料（置中）　右：深淺色、選擇系統、登出（登出在最右）
// 手機寬度：名稱與右側按鈕一列，三個頁籤置中排在下一列，不會擠出橫向捲軸

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import StudentModeTabs, { type StudentTab } from "./StudentModeTabs";
import ThemeToggle from "../ThemeToggle";
import { APP_NAME } from "../brand";
import { A, BODY_FONT, TITLE_FONT } from "../theme";

const sideBtn: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  height: "34px",
  boxSizing: "border-box",
  padding: "0 12px",
  fontSize: "13px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.card,
  color: A.ink,
  cursor: "pointer",
  textDecoration: "none",
  whiteSpace: "nowrap",
  fontFamily: BODY_FONT,
};

export default function StudentHeader({ active }: { active?: StudentTab }) {
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  };

  return (
    <header className="stu-header" style={{ borderBottom: `1px solid ${A.line}`, backgroundColor: A.page, fontFamily: BODY_FONT }}>
      <Link href="/student/courses" className="stu-brand" style={{ fontFamily: TITLE_FONT, fontWeight: 700, fontSize: "16px", color: A.ink, textDecoration: "none", whiteSpace: "nowrap" }}>
        {APP_NAME}
      </Link>
      <div className="stu-tabs">
        <StudentModeTabs active={active} />
      </div>
      <div className="stu-actions" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <ThemeToggle />
        {/* 回到 /portal 選擇其他系統（例如 XR 訪談訓練） */}
        <Link href="/portal" title="回到系統選擇頁" style={sideBtn}>
          選擇系統
        </Link>
        <button onClick={handleSignOut} style={sideBtn}>
          登出
        </button>
      </div>
      <style>{`
        .stu-header {
          display: grid;
          grid-template-columns: 1fr auto 1fr;
          grid-template-areas: "brand tabs actions";
          align-items: center;
          column-gap: 12px;
          padding: 0 20px;
        }
        .stu-brand { grid-area: brand; justify-self: start; }
        .stu-tabs { grid-area: tabs; justify-self: center; align-self: stretch; }
        .stu-actions { grid-area: actions; justify-self: end; }
        @media (max-width: 760px) {
          .stu-header {
            grid-template-columns: auto 1fr;
            grid-template-areas: "brand actions" "tabs tabs";
            padding: 8px 12px 0;
            row-gap: 6px;
          }
        }
        @media (max-width: 400px) {
          .stu-brand { font-size: 14px !important; }
        }
      `}</style>
    </header>
  );
}
