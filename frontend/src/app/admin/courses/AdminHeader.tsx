"use client";

// 教師後台共用頁首（方案 A；與學生端同一個 TopHeader）
//   中間頁籤：首頁（儀表板）、課程管理、建立機器人、自主探索申請、帳號管理、問題回報與操作紀錄（只有教授看得到）
//   右邊：深淺色、選擇系統、登出
// 學習監控、待複核、成員、邀請碼、模組管理、資料匯出都在課程裡；複核詳情頁（/admin/review/[id]）也算在課程管理

import { useEffect, useSyncExternalStore } from "react";
import { createClient } from "@/utils/supabase/client";
import TopHeader, { type TopTab } from "../../TopNav";
import { FirstUsePrivacyDialog } from "@/components/PrivacyNotice";

const PAGES: TopTab[] = [
  { key: "home", href: "/admin/home", label: "首頁" },
  { key: "courses", href: "/admin/courses", label: "課程管理", also: ["/admin/review"] },
  { key: "tools", href: "/admin/tools", label: "建立機器人" },
  { key: "requests", href: "/admin/tool-requests", label: "自主探索申請" },
  { key: "accounts", href: "/admin/accounts", label: "帳號管理" },
];

// 只有教授看得到（#91 問題回報、#90 操作紀錄；後端也只給 owner）
const OWNER_PAGES: TopTab[] = [
  { key: "reports", href: "/admin/reports", label: "問題回報" },
  { key: "audit", href: "/admin/audit", label: "操作紀錄" },
];

// 是否為教授：記在模組層級，換頁時新的頁首直接沿用，不會每次都先當成「不是教授」再補上「操作紀錄」（閃一下）
// 只影響要不要顯示頁籤；真正的權限由後端檢查（/api/admin/audit 只給 owner）
let ownerCache: { userId: string; isOwner: boolean } | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getSnapshot = () => ownerCache?.isOwner ?? false;
const getServerSnapshot = () => false;

function clearOwner() {
  ownerCache = null;
  listeners.forEach((l) => l());
}

function refreshOwner() {
  const supabase = createClient();
  // profiles 的 RLS 只讓本人讀自己那一列
  supabase.auth.getUser().then(async ({ data }) => {
    if (!data.user) {
      ownerCache = null;
    } else {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", data.user.id).single();
      ownerCache = { userId: data.user.id, isOwner: profile?.role === "owner" };
    }
    listeners.forEach((l) => l());
  });
}

export default function AdminHeader() {
  const isOwner = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // 每次進頁面背景再確認一次（例如換了帳號），結果一樣就不會有任何變化
  useEffect(() => {
    refreshOwner();
  }, []);

  return (
    <>
      {/* 個資提醒（PRI-001）：第一次進後台時說明一次 */}
      <FirstUsePrivacyDialog scope="staff" />
      <TopHeader
      tabs={[...PAGES, ...(isOwner ? OWNER_PAGES : [])]}
      label="教師後台"
      homeHref="/admin/courses"
      badge="教師後台"
      narrowAt={1260}
      onSignOut={clearOwner}
      />
    </>
  );
}
