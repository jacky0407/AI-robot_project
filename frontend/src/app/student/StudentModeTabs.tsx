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
      style={{ display: "flex", alignItems: "stretch", height: "100%" }}
    >
      {TABS.map((t) => {
        const on = current === t.key;
        return (
          <Link
            key={t.key}
            href={t.href}
            title={t.hint}
            aria-current={on ? "page" : undefined}
            className="stu-tab"
            style={{
              display: "flex",
              alignItems: "center",
              padding: "0 22px",
              fontSize: "16px",
              fontWeight: 700,
              textDecoration: "none",
              whiteSpace: "nowrap",
              color: on ? A.primary : A.ink2,
            }}
          >
            {t.label}
          </Link>
        );
      })}
      {/* 直角方框、撐滿頁首高度；滑過時整塊變暗（深色模式變亮），目前頁面用主色字＋底線 */}
      <style>{`
        .stu-tab { min-height: 56px; box-sizing: border-box; background-color: transparent; transition: background-color 0.15s; }
        .stu-tab:hover { background-color: ${A.hover}; }
        .stu-tab[aria-current="page"] { box-shadow: inset 0 -3px 0 ${A.primary}; }
        @media (max-width: 760px) { .stu-tab { min-height: 46px; } }
        @media (max-width: 400px) { .stu-tab { padding: 0 14px !important; font-size: 15px !important; } }
      `}</style>
    </nav>
  );
}
