"use client";

// 學生：我的課程 + 輸入邀請碼加入課程
// 教師使用學生端時：列出所有課程（staffCourses.ts），不顯示「加入課程」
// 後端：GET /api/courses/mine、POST /api/courses/join（backend/api/courses.py）

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiFetch } from "@/utils/api";
import StudentHeader from "../StudentHeader";
import { isStaffRole, useRole } from "../../useRole";
import { fetchCoursesForStaff } from "../staffCourses";
import { A, BODY_FONT, BTN_PRIMARY, BTN_SECONDARY, CARD, TITLE_FONT } from "../../theme";

type MemberStatus = "pending" | "active" | "rejected" | "removed";

type MyCourse = {
  course_id: string;
  course_name: string | null;
  description: string | null;
  is_archived: boolean;
  status: MemberStatus;
  joined_at: string | null;
  // 加入時用的邀請碼（backend/api/courses.py）；沒有邀請碼的舊資料這幾個是 null，不限期、不限次數
  plan: "free" | "self_key" | null;
  daily_quota: number | null;
  access_until: string | null;
  access_expired: boolean;
};

// 狀態徽章：語義色只有三組（好／注意／警告），其餘用暖灰（UI_STYLE §3）
const STATUS_LABEL: Record<MemberStatus, { text: string; color: string; bg: string }> = {
  active: { text: "已加入", color: A.primary, bg: A.primarySoft },
  pending: { text: "等待老師核准", color: A.warn, bg: A.warnSoft },
  rejected: { text: "申請未通過", color: A.bad, bg: A.badSoft },
  removed: { text: "已被移出", color: A.muted, bg: A.page },
};

const badge = (color: string, bg: string): React.CSSProperties => ({
  fontSize: "12px",
  padding: "2px 9px",
  borderRadius: "9999px",
  color,
  backgroundColor: bg,
  border: bg === A.page ? `1px solid ${A.line}` : "none",
  whiteSpace: "nowrap",
});

// 課程卡片（長方形），與「加入課程」共用尺寸
const tile: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  minHeight: "150px",
  padding: "18px",
  borderRadius: "6px",
  font: "inherit",
  color: "inherit",
};

// 說明文字最多兩行，超過以「…」截斷，卡片高度才會一致
const clamp2: React.CSSProperties = {
  margin: "6px 0 0",
  fontSize: "14px",
  color: A.muted,
  lineHeight: 1.6,
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
};

export default function StudentCoursesPage() {
  const router = useRouter();

  const [courses, setCourses] = useState<MyCourse[] | null>(null);
  const [loadError, setLoadError] = useState("");

  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState("");
  const [joinInfo, setJoinInfo] = useState("");
  const [showJoin, setShowJoin] = useState(false);

  const openJoin = () => {
    setInviteCode("");
    setJoinError("");
    setJoinInfo("");
    setShowJoin(true);
  };
  const closeJoin = () => {
    if (!joining) setShowJoin(false);
  };

  // 對話框開著時按 Esc 關閉
  useEffect(() => {
    if (!showJoin) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setShowJoin(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showJoin]);

  // 用 .then 寫：setState 都在非同步回呼裡，避免在 effect 裡同步 setState
  // 教師使用學生端：列出所有課程（教師不是成員，/mine 是空的）
  const role = useRole();
  const staff = isStaffRole(role);
  const loadCourses = useCallback(
    () =>
      (role === null
        ? Promise.resolve(null)
        : staff
          ? fetchCoursesForStaff().then((data) => ({ data: data as MyCourse[] }))
          : apiFetch<{ data: MyCourse[] }>("/api/courses/mine")
      ).then(
        (res) => {
          if (!res) return; // 還不知道角色，等一下再讀
          setCourses(res.data);
          setLoadError("");
        },
        (err) => {
          setCourses([]);
          setLoadError(
            err instanceof ApiError
              ? `無法讀取課程：${err.message}`
              : "無法連線到後端（請確認 FastAPI 已啟動，且 NEXT_PUBLIC_API_URL 設定正確）"
          );
        }
      ),
    [role, staff]
  );

  useEffect(() => {
    loadCourses();
  }, [loadCourses]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = inviteCode.trim().toUpperCase();
    if (!code) return;

    setJoining(true);
    setJoinError("");
    setJoinInfo("");
    try {
      const res = await apiFetch<{ data: { course_name: string; status: MemberStatus }; message: string }>(
        "/api/courses/join",
        { method: "POST", body: JSON.stringify({ invite_code: code }) }
      );
      setJoinInfo(`${res.data.course_name}：${res.message}`);
      setInviteCode("");
      setShowJoin(false);
      await loadCourses();
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : "加入失敗，請確認網路連線後再試一次");
    } finally {
      setJoining(false);
    }
  };

  const visible = (courses ?? []).filter((c) => c.status !== "removed");

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <StudentHeader />

      <main style={{ maxWidth: "1100px", margin: "28px auto", padding: "0 20px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: "12px", marginBottom: "20px" }}>
          <div>
            <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 6px 0" }}>我的課程</h1>
            <p style={{ fontSize: "14px", color: A.muted, margin: 0, lineHeight: 1.7 }}>{staff
                ? "以教師身分使用學生端：列出所有課程，可以直接進去練習作答、看學生看到的畫面（不受關卡解鎖與次數限制）。"
                : "點選課程查看簡介與關卡。正式課程不限練習次數，成績由老師最終判定。"}</p>
          </div>
          <button onClick={loadCourses} style={{ ...BTN_SECONDARY, padding: "7px 14px", fontSize: "13px", fontWeight: 500 }}>
            重新整理
          </button>
        </div>

        {joinInfo && (
          <p role="status" style={{ margin: "0 0 16px", padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}` }}>
            {joinInfo}
          </p>
        )}
        {loadError && (
          <p role="alert" style={{ margin: "0 0 16px", padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}` }}>
            {loadError}
          </p>
        )}
        {courses === null && <p style={{ fontSize: "14px", color: A.muted }}>載入中…</p>}

        {/* 課程卡片：由左上往右排列，排滿換行；最後一張是「加入課程」 */}
        {courses !== null && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", gap: "16px" }}>
            {visible.map((c) => {
              const label = STATUS_LABEL[c.status];
              const canEnter = c.status === "active" && !c.is_archived && !c.access_expired;
              const hint =
                c.is_archived ? "課程已封存"
                : c.status === "pending" ? "等老師核准後就能進入"
                : c.status === "rejected" ? "可按「加入課程」重新輸入邀請碼"
                : c.access_expired ? "可用日期已過，請向老師索取新的邀請碼"
                : "";
              return (
                <button
                  key={c.course_id}
                  type="button"
                  disabled={!canEnter}
                  onClick={() => router.push(`/student/courses/${encodeURIComponent(c.course_id)}`)}
                  title={canEnter ? "查看課程與關卡" : hint}
                  className="course-card"
                  style={{
                    ...tile,
                    ...CARD,
                    textAlign: "left",
                    alignItems: "stretch",
                    justifyContent: "space-between",
                    gap: "12px",
                    // 能進入的課程左邊一條主色，一眼分得出來
                    borderLeft: `3px solid ${canEnter ? A.primary : A.faint}`,
                    cursor: canEnter ? "pointer" : "default",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
                      {!staff && <span style={badge(label.color, label.bg)}>{label.text}</span>}
                      {c.is_archived && <span style={badge(A.muted, A.page)}>已封存</span>}
                      {c.access_until && (
                        <span style={c.access_expired ? badge(A.bad, A.badSoft) : badge(A.muted, A.page)}>
                          {c.access_expired ? "已過可用日期" : `可用到 ${c.access_until}`}
                        </span>
                      )}
                      {c.plan && <span style={badge(A.muted, A.page)}>{c.plan === "free" ? `每天 ${c.daily_quota} 次` : "需自備金鑰"}</span>}
                    </div>
                    <div style={{ fontFamily: TITLE_FONT, fontWeight: 700, fontSize: "17px", color: canEnter ? A.ink : A.muted, lineHeight: 1.45 }}>
                      {c.course_name || "（未命名課程）"}
                    </div>
                    {c.description && <p style={clamp2}>{c.description}</p>}
                  </div>
                  <span style={{ fontSize: "13px", fontWeight: 700, color: canEnter ? A.primary : A.muted }}>{canEnter ? "進入課程 →" : hint}</span>
                </button>
              );
            })}

            {/* 教師不用邀請碼加入，看得到所有課程 */}
            {!staff && (
            <button
              type="button"
              onClick={openJoin}
              className="course-card"
              style={{ ...tile, alignItems: "center", justifyContent: "center", gap: "6px", backgroundColor: "transparent", border: `2px dashed ${A.faint}`, color: A.ink2, cursor: "pointer" }}
            >
              <span aria-hidden style={{ fontSize: "36px", lineHeight: 1, fontWeight: 300, color: A.primary }}>＋</span>
              <span style={{ fontSize: "15px", fontWeight: 700 }}>加入課程</span>
              <span style={{ fontSize: "13px", color: A.muted }}>輸入老師提供的邀請碼</span>
            </button>
            )}
          </div>
        )}
      </main>

      {/* 加入課程對話框 */}
      {showJoin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="join-title"
          onClick={closeJoin}
          style={{ position: "fixed", inset: 0, zIndex: 50, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px", backgroundColor: A.overlay }}
        >
          <form
            onSubmit={handleJoin}
            onClick={(e) => e.stopPropagation()}
            style={{ ...CARD, width: "100%", maxWidth: "400px", padding: "24px", backgroundColor: A.card }}
          >
            <h2 id="join-title" style={{ fontFamily: TITLE_FONT, fontSize: "20px", fontWeight: 700, margin: "0 0 6px 0" }}>加入課程</h2>
            <p style={{ fontSize: "14px", color: A.muted, margin: "0 0 16px 0", lineHeight: 1.7 }}>輸入老師提供的邀請碼。有些課程需要老師核准後才能進入。</p>
            <input
              autoFocus
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              placeholder="例如 AB3K9XQZ"
              aria-label="邀請碼"
              maxLength={32}
              autoComplete="off"
              style={{ width: "100%", boxSizing: "border-box", padding: "12px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontSize: "17px", letterSpacing: "3px", textAlign: "center" }}
            />
            {joinError && <p role="alert" style={{ margin: "10px 0 0", fontSize: "14px", color: A.bad }}>{joinError}</p>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "18px" }}>
              <button type="button" onClick={closeJoin} style={{ ...BTN_SECONDARY, fontWeight: 500 }}>
                取消
              </button>
              <button
                type="submit"
                disabled={joining || !inviteCode.trim()}
                style={{ ...BTN_PRIMARY, cursor: joining ? "not-allowed" : "pointer", opacity: joining || !inviteCode.trim() ? 0.5 : 1 }}
              >
                {joining ? "送出中…" : "加入"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 卡片滑過的效果（inline style 做不到 :hover） */}
      <style>{`
        .course-card { transition: transform 0.15s, border-color 0.15s; }
        .course-card:not(:disabled):hover { transform: translateY(-2px); border-color: ${A.primary} !important; }
      `}</style>
    </div>
  );
}
