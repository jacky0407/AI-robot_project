"use client";

// 學生端頁首中間的三個頁籤：我的課程、自主探索、個人資料
//   我的課程（正式課程模式）：用邀請碼加入課程，練習老師指派的模組，不限次數，由老師最終判定
//   自主探索：自己申請模組，老師核准後在期限內使用，每天有次數上限，AI 回饋僅供參考
// 作答區（/student/modules）同時服務兩種模式，由頁面用 active 指定要亮哪一個

import Link from "next/link";
import { usePathname } from "next/navigation";
import { A } from "../theme";

export type StudentTab = "courses" | "explore" | "profile";

const TABS: { key: StudentTab; href: string; label: string; hint: string }[] = [
  { key: "courses", href: "/student/courses", label: "我的課程", hint: "正式課程：加入老師的課程" },
  { key: "explore", href: "/student/explore", label: "自主探索", hint: "自己申請模組練習" },
  { key: "profile", href: "/student/profile", label: "個人資料", hint: "姓名、密碼、API 金鑰" },
];

export default function StudentModeTabs({ active }: { active?: StudentTab }) {
  const pathname = usePathname();
  const current = active ?? TABS.find((t) => pathname.startsWith(t.href))?.key;
  return (
    <nav
      aria-label="學生功能"
      style={{ display: "flex", alignItems: "center", gap: "4px", padding: "4px", borderRadius: "10px", backgroundColor: A.card, border: `1px solid ${A.line}` }}
    >
      {TABS.map((t) => {
        const on = current === t.key;
        return (
          <Link
            key={t.key}
            href={t.href}
            title={t.hint}
            aria-current={on ? "page" : undefined}
            style={{
              padding: "7px 16px",
              borderRadius: "8px",
              fontSize: "14px",
              fontWeight: 700,
              textDecoration: "none",
              whiteSpace: "nowrap",
              backgroundColor: on ? A.primary : "transparent",
              color: on ? A.onPrimary : A.ink2,
            }}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
