"use client";

// 學生端共用頁首（方案 A）：中間「我的課程／自主探索／個人資料」，右邊深淺色、選擇系統、登出
// 作答區（/student/modules）同時服務兩種模式，由頁面用 active 指定要亮哪一個

import TopHeader, { type TopTab } from "../TopNav";

export type StudentTab = "courses" | "explore" | "profile";

const TABS: TopTab[] = [
  { key: "courses", href: "/student/courses", label: "我的課程", hint: "正式課程：加入老師的課程" },
  { key: "explore", href: "/student/explore", label: "自主探索", hint: "自己申請模組練習" },
  { key: "profile", href: "/student/profile", label: "個人資料", hint: "姓名、密碼、API 金鑰" },
];

export default function StudentHeader({ active }: { active?: StudentTab }) {
  return <TopHeader tabs={TABS} active={active} label="學生功能" homeHref="/student/courses" />;
}
