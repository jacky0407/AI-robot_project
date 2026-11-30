"use client";

// 教師後台共用頁首（方案 A；與學生端同一個 TopHeader）
//   中間頁籤：課程管理、建立機器人、自主探索申請、帳號管理、操作紀錄（只有教授看得到）
//   右邊：深淺色、選擇系統、登出
// 學習監控、待複核、成員、邀請碼、模組管理、資料匯出都在課程裡；複核詳情頁（/admin/review/[id]）也算在課程管理

import { useEffect, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import TopHeader, { type TopTab } from "../../TopNav";

const PAGES: TopTab[] = [
  { key: "courses", href: "/admin/courses", label: "課程管理", also: ["/admin/review"] },
  { key: "tools", href: "/admin/tools", label: "建立機器人" },
  { key: "requests", href: "/admin/tool-requests", label: "自主探索申請" },
  { key: "accounts", href: "/admin/accounts", label: "帳號管理" },
];

// 只有教授看得到（#90 操作紀錄；後端也只給 owner）
const OWNER_PAGES: TopTab[] = [{ key: "audit", href: "/admin/audit", label: "操作紀錄" }];

export default function AdminHeader() {
  const [isOwner, setIsOwner] = useState(false);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    // profiles 的 RLS 只讓本人讀自己那一列
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return;
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", data.user.id).single();
      if (active) setIsOwner(profile?.role === "owner");
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <TopHeader
      tabs={[...PAGES, ...(isOwner ? OWNER_PAGES : [])]}
      label="教師後台"
      homeHref="/admin/courses"
      badge="教師後台"
      narrowAt={1040}
    />
  );
}
