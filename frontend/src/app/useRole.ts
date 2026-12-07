"use client";

// 目前登入者的角色（student／assistant／owner），給頁首決定要顯示哪些按鈕用
// 記在模組層級：換頁時新的頁首直接沿用，不會每次都先當成學生再補上按鈕（閃一下）；每次進頁面背景再確認一次
// 只影響畫面上要不要顯示按鈕；真正的權限由 middleware 與後端檢查

import { useEffect, useSyncExternalStore } from "react";
import { createClient } from "@/utils/supabase/client";

export type Role = "student" | "assistant" | "owner";

let cache: { userId: string; role: Role | null } | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getSnapshot = () => cache?.role ?? null;
const getServerSnapshot = () => null;
const notify = () => listeners.forEach((l) => l());

function refresh() {
  const supabase = createClient();
  // profiles 的 RLS 只讓本人讀自己那一列
  supabase.auth.getUser().then(async ({ data }) => {
    if (!data.user) {
      cache = null;
    } else {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", data.user.id).single();
      const role = profile?.role === "owner" || profile?.role === "assistant" || profile?.role === "student" ? profile.role : null;
      cache = { userId: data.user.id, role };
    }
    notify();
  });
}

// 登出時清掉，換帳號不會沿用上一個人的角色
export function clearRole() {
  cache = null;
  notify();
}

export function useRole(): Role | null {
  const role = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    refresh();
  }, []);
  return role;
}

export const isStaffRole = (role: Role | null) => role === "owner" || role === "assistant";
