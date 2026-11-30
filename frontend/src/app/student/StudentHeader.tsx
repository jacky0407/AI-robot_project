"use client";

// 學生端共用頁首（方案 A）：模式切換、個人資料、深淺色、登出
// 手機寬度時自動換行，不會擠出橫向捲軸

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import StudentModeTabs from "./StudentModeTabs";
import ThemeToggle from "../ThemeToggle";
import { A, BODY_FONT } from "../theme";

export default function StudentHeader() {
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  };

  return (
    <header
      style={{
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "10px",
        padding: "12px 20px",
        borderBottom: `1px solid ${A.line}`,
        backgroundColor: A.page,
        fontFamily: BODY_FONT,
      }}
    >
      <StudentModeTabs />
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginLeft: "auto" }}>
        <Link href="/student/profile" style={{ fontSize: "13px", color: A.ink2, textDecoration: "none", padding: "6px 8px" }}>
          個人資料
        </Link>
        <ThemeToggle />
        <button
          onClick={handleSignOut}
          style={{ padding: "7px 12px", fontSize: "13px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.card, color: A.ink, cursor: "pointer" }}
        >
          登出
        </button>
      </div>
    </header>
  );
}
