"use client";

// 教師後台首頁：儀表板（#93，需求說明書 10.1）
// 一次看一門課：待複核、AI 沒把握、尚未完成、待審申請、本月 AI 費用、全班常見錯誤、最近完成、問題回報
// 後端：GET /api/review/dashboard?course_id=（backend/api/dashboard.py，只讀、不呼叫 AI）
// 選的課程記在網址 ?course= 與瀏覽器（下次進來直接打開同一門課）；每一塊都可以點進課程的對應分頁處理
// 版面：方案 A（docs/UI_STYLE.md）。數字用統計卡（KPI 列），比例用量條（同色系底軌），不畫圓餅圖

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/utils/api";
import AdminHeader from "../courses/AdminHeader";
import { type Course } from "../courses/shared";
import { A, BODY_FONT, CARD, TITLE_FONT } from "../../theme";

// ─── API 型別（docs/api.md「GET /api/review/dashboard」） ───
type ReviewItem = {
  submission_id: string;
  student_name: string;
  step_title: string;
  tool_name: string;
  submitted_at: string | null;
  ai_total_score: number | null;
  ai_confidence: number | null;
  review_reasons: string[];
};
type Dashboard = {
  course: { id: string; title: string } | null;
  student_count: number;
  pending_reviews: { count: number; escalated: number; low_confidence: number; awaiting_teacher: number; items: ReviewItem[] };
  low_confidence: { count: number; items: ReviewItem[] };
  incomplete_tasks: { count: number; students: number; by_module: { module_id: string; title: string; incomplete: number; student_total: number }[] };
  recent_completions: { submission_id: string; student_name: string; step_title: string; attempt_number: number | null; passed_at: string }[];
  common_errors: { code: string; label: string; count: number; students: number; rate: number }[];
  pending_requests: { course_joins: number; module_requests: number | null };
  ai_usage: { month_cost_usd: number; budget: { used_usd: number; budget_usd: number; ratio: number; level: "ok" | "warn" | "exceeded" } | null } | null;
  problem_reports:
    | { available: false }
    | { available: true; count: number; by_category: Record<string, number>; items: { id: string; category: string; description: string; status: string; created_at: string }[] };
  suspected_pii: { available: boolean };
};

const COURSE_KEY = "edubloom:dashboard-course";

const REASON_LABEL: Record<string, string> = {
  escalated: "AI 建議找老師",
  low_confidence: "AI 沒把握",
  step_requires_review: "必須老師審核",
  awaiting_teacher_pass: "等老師判定通過",
};
const REPORT_CATEGORY: Record<string, string> = { technical: "技術問題", content: "內容問題", privacy: "個資", ai_response: "AI 不當回覆" };
const REPORT_STATUS: Record<string, string> = { open: "待處理", in_progress: "處理中" };

function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "剛剛";
  if (minutes < 60) return `${minutes} 分鐘前`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} 小時前`;
  if (minutes < 60 * 24 * 7) return `${Math.round(minutes / 60 / 24)} 天前`;
  return new Date(iso).toLocaleDateString("zh-TW");
}

const usd = (n: number) => `US$ ${n < 10 ? n.toFixed(2) : n.toFixed(1)}`;
const pct = (r: number) => `${Math.round(r * 100)}%`;

// ─── 共用小元件 ───

const panel: React.CSSProperties = { ...CARD, padding: "18px 20px", minWidth: 0 };

function PanelHead({ title, note, href, linkText }: { title: string; note?: string; href?: string; linkText?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "10px", marginBottom: "10px" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: 0 }}>{title}</h2>
        {note && <p style={{ margin: "2px 0 0", fontSize: "12px", color: A.muted }}>{note}</p>}
      </div>
      {href && (
        <Link href={href} style={{ fontSize: "13px", fontWeight: 700, color: A.primary, textDecoration: "none", whiteSpace: "nowrap" }}>
          {linkText ?? "查看全部"} →
        </Link>
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p style={{ margin: "6px 0 2px", fontSize: "14px", color: A.muted }}>{children}</p>;
}

// 統計卡：名稱、數字、一行補充；有要處理的事情時左邊一條注意色
function StatTile({ label, value, sub, href, attention }: { label: string; value: string; sub?: React.ReactNode; href: string; attention?: boolean }) {
  return (
    <Link
      href={href}
      className="db-tile"
      style={{ ...CARD, display: "block", padding: "16px 18px", textDecoration: "none", color: A.ink, borderLeft: `3px solid ${attention ? A.warn : A.line}` }}
    >
      <div style={{ fontSize: "13px", color: A.muted }}>{label}</div>
      <div style={{ fontFamily: BODY_FONT, fontSize: "30px", fontWeight: 700, lineHeight: 1.25, marginTop: "4px", fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: "12px", color: A.ink2, marginTop: "4px", lineHeight: 1.6 }}>{sub}</div>}
    </Link>
  );
}

// 量條：8px、兩端圓角；底軌是同色系的淺色（UI_STYLE §4、dataviz 的 meter 規則）
function Meter({ ratio, tone = "primary", label }: { ratio: number; tone?: "primary" | "warn" | "bad"; label: string }) {
  const fill = tone === "bad" ? A.bad : tone === "warn" ? A.warn : A.brand;
  const track = tone === "bad" ? A.badSoft : tone === "warn" ? A.warnSoft : A.primarySoft;
  const r = Math.max(0, Math.min(1, ratio));
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(r * 100)} title={label} style={{ height: "8px", borderRadius: "9999px", backgroundColor: track, overflow: "hidden" }}>
      <div style={{ width: `${r * 100}%`, minWidth: r > 0 ? "8px" : 0, height: "100%", borderRadius: "9999px", backgroundColor: fill }} />
    </div>
  );
}

function ReviewList({ items, courseId }: { items: ReviewItem[]; courseId: string }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {items.map((it, i) => (
        <li key={it.submission_id} style={{ borderTop: i === 0 ? "none" : `1px solid ${A.line}` }}>
          <Link href={`/admin/review/${it.submission_id}?course=${encodeURIComponent(courseId)}`} className="db-row">
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: "14px", fontWeight: 700, color: A.ink }}>
                {it.student_name || "（未填姓名）"}・{it.step_title}
              </span>
              <span style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "4px", fontSize: "12px", color: A.muted }}>
                {it.review_reasons.map((r) => (
                  <span key={r} style={{ padding: "0 8px", borderRadius: "9999px", color: A.warn, backgroundColor: A.warnSoft }}>
                    {REASON_LABEL[r] ?? r}
                  </span>
                ))}
                <span>{timeAgo(it.submitted_at)}</span>
              </span>
            </span>
            <span style={{ flexShrink: 0, textAlign: "right", fontSize: "12px", color: A.muted }}>
              {it.ai_total_score != null && <span style={{ display: "block", fontSize: "15px", fontWeight: 700, color: A.ink, fontVariantNumeric: "tabular-nums" }}>{it.ai_total_score} 分</span>}
              {it.ai_confidence != null && <span>AI 信心 {pct(it.ai_confidence)}</span>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ─── 頁面 ───

export default function AdminHomePage() {
  // useSearchParams() 必須包在 <Suspense> 裡，否則 next build 預先產生頁面時會失敗
  return (
    <Suspense fallback={null}>
      <AdminHome />
    </Suspense>
  );
}

function AdminHome() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const courseParam = searchParams.get("course");

  const [courses, setCourses] = useState<Course[] | null>(null);
  const [coursesError, setCoursesError] = useState("");
  const [data, setData] = useState<Dashboard | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  // 課程清單（只列沒封存的）
  useEffect(() => {
    apiFetch<{ data: Course[] }>("/api/courses").then(
      (res) => setCourses(res.data.filter((c) => !c.is_archived)),
      (err) => {
        setCourses([]);
        setCoursesError(err instanceof ApiError ? err.message : "讀不到課程，請確認後端已啟動");
      }
    );
  }, []);

  // 要看哪一門課：網址 ?course= → 上次看的 → 第一門
  let remembered: string | null = null;
  if (typeof window !== "undefined") {
    try {
      remembered = localStorage.getItem(COURSE_KEY);
    } catch {}
  }
  const courseId =
    courses === null
      ? null
      : (courses.find((c) => c.id === courseParam) ?? courses.find((c) => c.id === remembered) ?? courses[0])?.id ?? null;

  const load = useCallback(
    (id: string) =>
      apiFetch<{ data: Dashboard }>(`/api/review/dashboard?course_id=${encodeURIComponent(id)}`).then(
        (res) => {
          setData(res.data);
          setLoadedFor(id);
          setError("");
          setRefreshing(false);
        },
        (err) => {
          setData(null);
          setLoadedFor(id);
          setError(err instanceof ApiError ? err.message : "讀不到儀表板，請確認後端已啟動");
          setRefreshing(false);
        }
      ),
    []
  );

  useEffect(() => {
    if (!courseId) return;
    try {
      localStorage.setItem(COURSE_KEY, courseId);
    } catch {}
    load(courseId);
  }, [courseId, load]);

  const chooseCourse = (id: string) => router.replace(`?course=${encodeURIComponent(id)}`, { scroll: false });
  const tab = (t: string) => (courseId ? `/admin/courses/${encodeURIComponent(courseId)}?tab=${t}` : "/admin/courses");

  const loading = courseId !== null && loadedFor !== courseId;
  const d = loadedFor === courseId ? data : null;
  const budget = d?.ai_usage?.budget ?? null;
  const budgetTone = budget?.level === "exceeded" ? "bad" : budget?.level === "warn" ? "warn" : "primary";
  const reports = d && d.problem_reports.available ? d.problem_reports : null;
  const requests = d ? d.pending_requests.course_joins + (d.pending_requests.module_requests ?? 0) : 0;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <AdminHeader />

      <main style={{ maxWidth: "1180px", margin: "0 auto", padding: "28px 24px 48px", boxSizing: "border-box" }}>
        {/* 標題列：課程選單、重新整理 */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "12px 20px", flexWrap: "wrap", marginBottom: "20px" }}>
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 4px" }}>首頁</h1>
            <p style={{ margin: 0, fontSize: "14px", color: A.muted }}>
              {d ? `${d.course?.title ?? ""}・${d.student_count} 位學生・今天要處理的事` : "選一門課，看今天要處理的事"}
            </p>
          </div>
          {courses && courses.length > 0 && (
            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: A.ink2 }}>
                課程
                <select
                  value={courseId ?? ""}
                  onChange={(e) => chooseCourse(e.target.value)}
                  style={{ minHeight: "38px", maxWidth: "min(320px, 70vw)", padding: "0 10px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontSize: "14px" }}
                >
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!courseId || refreshing}
                onClick={() => {
                  if (!courseId) return;
                  setRefreshing(true);
                  load(courseId);
                }}
                style={{ minHeight: "38px", padding: "0 14px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.card, color: A.ink, fontSize: "13px", cursor: "pointer" }}
              >
                {refreshing ? "更新中…" : "重新整理"}
              </button>
            </div>
          )}
        </div>

        {courses === null && <p style={{ fontSize: "14px", color: A.muted }}>載入中…</p>}
        {coursesError && <Notice tone="bad">{coursesError}</Notice>}
        {courses?.length === 0 && !coursesError && (
          <section style={panel}>
            <PanelHead title="還沒有課程" />
            <Empty>先建立一門課程、邀請學生加入，這裡就會出現待辦與全班的練習狀況。</Empty>
            <Link href="/admin/courses" style={{ display: "inline-block", marginTop: "10px", fontSize: "14px", fontWeight: 700, color: A.primary, textDecoration: "none" }}>
              到課程管理建立課程 →
            </Link>
          </section>
        )}
        {loading && <p style={{ fontSize: "14px", color: A.muted }}>讀取儀表板中…</p>}
        {error && !loading && <Notice tone="bad">{error}</Notice>}

        {d && courseId && (
          <>
            {/* 第一列：統計卡（有要處理的事情時左邊一條注意色） */}
            <div className="db-kpis">
              <StatTile
                label="待複核"
                value={`${d.pending_reviews.count}`}
                href={tab("review")}
                attention={d.pending_reviews.count > 0}
                sub={
                  d.pending_reviews.count > 0
                    ? [
                        d.pending_reviews.escalated > 0 && `AI 建議找老師 ${d.pending_reviews.escalated}`,
                        d.pending_reviews.low_confidence > 0 && `AI 沒把握 ${d.pending_reviews.low_confidence}`,
                        d.pending_reviews.awaiting_teacher > 0 && `等老師判定 ${d.pending_reviews.awaiting_teacher}`,
                      ]
                        .filter(Boolean)
                        .join("・") || "依送出時間排序"
                    : "沒有等待複核的作答"
                }
              />
              <StatTile
                label="尚未完成的模組"
                value={`${d.incomplete_tasks.students} 位`}
                href={tab("monitor")}
                sub={d.incomplete_tasks.count > 0 ? `共 ${d.incomplete_tasks.count} 個學生×模組還沒通過必修關卡` : "已發布的模組都完成了"}
              />
              <StatTile
                label="待審核的申請"
                value={`${requests}`}
                href={d.pending_requests.course_joins > 0 ? tab("members") : "/admin/tool-requests"}
                attention={requests > 0}
                sub={
                  <>
                    加入課程 {d.pending_requests.course_joins}
                    {d.pending_requests.module_requests !== null && `・自主探索 ${d.pending_requests.module_requests}`}
                  </>
                }
              />
              <StatTile
                label="本月 AI 費用"
                value={d.ai_usage ? usd(d.ai_usage.month_cost_usd) : "—"}
                href={tab("usage")}
                attention={budget?.level === "warn" || budget?.level === "exceeded"}
                sub={
                  !d.ai_usage ? (
                    "資料庫還沒有 AI 用量紀錄（migration 028）"
                  ) : budget ? (
                    <>
                      <span style={{ display: "block", marginBottom: "6px" }}>
                        預算 {usd(budget.budget_usd)}・已用 {pct(budget.ratio)}
                        {budget.level === "exceeded" ? "・已用完" : budget.level === "warn" ? "・快用完" : ""}
                      </span>
                      <Meter ratio={budget.ratio} tone={budgetTone} label={`本月預算已用 ${pct(budget.ratio)}`} />
                    </>
                  ) : (
                    "沒有設定每月預算"
                  )
                }
              />
            </div>

            {/* 下面兩欄：左邊是要處理的事，右邊是全班狀況 */}
            <div className="db-grid">
              <div className="db-col">
                <section style={panel}>
                  <PanelHead title="待複核" note="需要優先處理的排在前面（最多 5 筆）" href={tab("review")} />
                  {d.pending_reviews.items.length === 0 ? <Empty>目前沒有等待複核的作答。</Empty> : <ReviewList items={d.pending_reviews.items} courseId={courseId} />}
                </section>

                <section style={panel}>
                  <PanelHead title="AI 沒把握的評分" note="AI 自評信心不足，建議老師看一下" href={tab("review")} />
                  {d.low_confidence.items.length === 0 ? <Empty>沒有 AI 信心不足的評分。</Empty> : <ReviewList items={d.low_confidence.items} courseId={courseId} />}
                </section>

                <section style={panel}>
                  <PanelHead title="問題回報" note="學生回報、還沒處理完的（教授處理）" href={`/admin/reports?course=${encodeURIComponent(courseId)}`} linkText="處理" />
                  {!reports ? (
                    <Empty>問題回報功能還沒啟用（資料庫需要執行 migration 037）。</Empty>
                  ) : reports.count === 0 ? (
                    <Empty>沒有待處理的回報。</Empty>
                  ) : (
                    <>
                      <p style={{ margin: "0 0 8px", fontSize: "13px", color: A.ink2 }}>
                        {Object.entries(reports.by_category)
                          .filter(([, n]) => n > 0)
                          .map(([c, n]) => `${REPORT_CATEGORY[c] ?? c} ${n}`)
                          .join("・")}
                      </p>
                      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                        {reports.items.map((r, i) => (
                          <li key={r.id} style={{ padding: "10px 0", borderTop: i === 0 ? "none" : `1px solid ${A.line}` }}>
                            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", fontSize: "12px", color: A.muted }}>
                              <span style={{ padding: "0 8px", borderRadius: "9999px", color: r.category === "privacy" ? A.bad : A.warn, backgroundColor: r.category === "privacy" ? A.badSoft : A.warnSoft }}>
                                {REPORT_CATEGORY[r.category] ?? r.category}
                              </span>
                              <span>{REPORT_STATUS[r.status] ?? r.status}</span>
                              <span>{timeAgo(r.created_at)}</span>
                            </div>
                            <p style={{ margin: "4px 0 0", fontSize: "14px", color: A.ink, lineHeight: 1.6 }}>{r.description || "（沒有說明）"}</p>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </section>
              </div>

              <div className="db-col">
                <section style={panel}>
                  <PanelHead title="全班常見錯誤" note="比例＝有這個錯誤的作答 ÷ 有 AI 評分的作答" href={tab("monitor")} linkText="學習監控" />
                  {d.common_errors.length === 0 ? (
                    <Empty>還沒有 AI 標出的常見錯誤。</Empty>
                  ) : (
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
                      {d.common_errors.map((e) => (
                        <li key={e.code}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: "10px", fontSize: "14px", marginBottom: "6px" }}>
                            <span style={{ fontWeight: 700, minWidth: 0 }}>{e.label}</span>
                            <span style={{ flexShrink: 0, color: A.ink2, fontVariantNumeric: "tabular-nums" }}>
                              {pct(e.rate)}・{e.students} 位學生
                            </span>
                          </div>
                          <Meter ratio={e.rate} label={`${e.label}：${pct(e.rate)}，${e.count} 次作答、${e.students} 位學生`} />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section style={panel}>
                  <PanelHead title="各模組完成狀況" note="已發布模組裡，必修關卡還沒全部通過的學生" href={tab("monitor")} linkText="學習監控" />
                  {d.incomplete_tasks.by_module.length === 0 ? (
                    <Empty>這門課還沒有已發布的模組。</Empty>
                  ) : (
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
                      {d.incomplete_tasks.by_module.map((m) => {
                        const done = m.student_total - m.incomplete;
                        const ratio = m.student_total ? done / m.student_total : 0;
                        return (
                          <li key={m.module_id}>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: "10px", fontSize: "14px", marginBottom: "6px" }}>
                              <span style={{ fontWeight: 700, minWidth: 0 }}>{m.title}</span>
                              <span style={{ flexShrink: 0, color: A.ink2, fontVariantNumeric: "tabular-nums" }}>
                                完成 {done} / {m.student_total}
                              </span>
                            </div>
                            <Meter ratio={ratio} label={`${m.title}：${done} / ${m.student_total} 位學生完成，${m.incomplete} 位還沒完成`} />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section style={panel}>
                  <PanelHead title="最近完成的練習" href={tab("monitor")} linkText="學習監控" />
                  {d.recent_completions.length === 0 ? (
                    <Empty>還沒有學生通過關卡。</Empty>
                  ) : (
                    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                      {d.recent_completions.map((r, i) => (
                        <li key={r.submission_id} style={{ display: "flex", justifyContent: "space-between", gap: "10px", padding: "9px 0", borderTop: i === 0 ? "none" : `1px solid ${A.line}`, fontSize: "14px" }}>
                          <span style={{ minWidth: 0 }}>
                            <span style={{ fontWeight: 700 }}>{r.student_name || "（未填姓名）"}</span>
                            <span style={{ color: A.ink2 }}>・{r.step_title}</span>
                            {r.attempt_number != null && r.attempt_number > 1 && <span style={{ color: A.muted }}>（第 {r.attempt_number} 次）</span>}
                          </span>
                          <span style={{ flexShrink: 0, fontSize: "12px", color: A.muted }}>{timeAgo(r.passed_at)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* 疑似個資：個資在送出前就擋下、不存進資料庫，所以沒有清單可以列 */}
                {!d.suspected_pii.available && (
                  <p style={{ margin: 0, fontSize: "12px", color: A.muted, lineHeight: 1.7 }}>
                    疑似個資不會出現在這裡：學生送出前就會被擋下，不會存進資料庫。學生自己回報的個資問題列在「問題回報」。
                  </p>
                )}
              </div>
            </div>
          </>
        )}
      </main>

      <style>{`
        .db-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; margin-bottom: 20px; }
        .db-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; align-items: start; }
        .db-col { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
        .db-tile { transition: transform 0.15s, border-color 0.15s; }
        .db-tile:hover { transform: translateY(-2px); }
        .db-row { display: flex; align-items: center; gap: 12px; padding: 10px 8px; margin: 0 -8px; border-radius: 6px; text-decoration: none; transition: background-color 0.15s; }
        .db-row:hover { background-color: ${A.hover}; }
        @media (max-width: 1000px) { .db-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 820px) { .db-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 420px) { .db-kpis { gap: 10px; } }
      `}</style>
    </div>
  );
}

function Notice({ tone, children }: { tone: "bad" | "warn"; children: React.ReactNode }) {
  return (
    <p role="alert" style={{ margin: "0 0 16px", padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: tone === "bad" ? A.badSoft : A.warnSoft, borderLeft: `3px solid ${tone === "bad" ? A.bad : A.warn}` }}>
      {children}
    </p>
  );
}
