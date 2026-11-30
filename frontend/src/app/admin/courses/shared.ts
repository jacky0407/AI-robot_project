// 教師端課程管理共用的型別、樣式與小工具（課程列表頁與課程詳細頁共用）
// 後端：backend/api/courses.py

import { ApiError } from "@/utils/api";
import { A } from "../../theme";

export type InvitePlan = "free" | "self_key";
export type InviteCode = {
  id: string;
  code: string;
  plan: InvitePlan;
  daily_quota: number | null;
  access_until: string;
  is_active: boolean;
  expired: boolean;
  member_count: number;
};

export type Course = {
  id: string;
  title: string;
  description: string | null;
  require_approval: boolean;
  is_archived: boolean;
  created_at: string;
  active_count: number;
  pending_count: number;
  invite_codes: InviteCode[];
};

export type MemberStatus = "pending" | "active" | "rejected" | "removed";
export type Member = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  status: MemberStatus;
  joined_at: string | null;
  invite_code: string | null;
};

export type AssignedModule = { module_id: string; title: string | null; is_published: boolean };
export type ModuleOption = { id: string; title: string; is_published: boolean };

export const planLabel = (c: Pick<InviteCode, "plan" | "daily_quota">) =>
  c.plan === "free" ? `免費・每天 ${c.daily_quota} 次` : "自備金鑰・不限次數";

// 本機（台灣）的今天，YYYY-MM-DD；可用日期不能早於今天
export const todayLocal = () => new Date().toLocaleDateString("sv-SE");

export const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

// 方案 A（#64）：顏色一律從 theme.ts 取，深淺色自動切換
export const panel: React.CSSProperties = {
  backgroundColor: A.card,
  borderRadius: "6px",
  padding: "20px",
  border: `1px solid ${A.line}`,
};
export const input: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 10px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: "14px",
};
export const smallBtn: React.CSSProperties = {
  padding: "5px 12px",
  fontSize: "13px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.card,
  color: A.ink,
  cursor: "pointer",
};
export const pill = (color: string, bg: string): React.CSSProperties => ({
  fontSize: "12px",
  padding: "2px 9px",
  borderRadius: "9999px",
  color,
  backgroundColor: bg,
  border: bg === A.page ? `1px solid ${A.line}` : "none",
  whiteSpace: "nowrap",
});
