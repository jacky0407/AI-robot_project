"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { apiFetch } from "@/utils/api";
import FileDownload from "@/components/FileDownload";
import ForwardReview, { type ForwardDetail } from "./ForwardReview";
import AdminHeader from "../../courses/AdminHeader";
import { A, BODY_FONT, TITLE_FONT } from "../../../theme";
import { PrivacyHint } from "@/components/PrivacyNotice";

type DimensionScore = { dimension: string; score: number; max_score: number; reason?: string; evidence?: string };
type DetectedError = { code: string; label?: string; explanation?: string; evidence?: string };
type TeacherReview = { id: string; decision: string; final_score: number | null; final_feedback: string | null; reviewed_at: string };
type PromptLog = { id: string; hint_level: number; hint_content: string; hint_trigger?: string | null; hint_source?: string | null };

type Submission = {
  submission_id: string;
  student: { full_name?: string; email?: string };
  step: {
    step_title: string;
    pass_score: number | null;
    require_teacher_review?: boolean;
    tool: { title?: string };
    // #65：怎麼算通過、這個機器人會不會評分
    pass_mode?: "score" | "complete" | "teacher_review";
    scoring?: boolean;
  };
  // 沒有評分規準的機器人只給回饋、不評分（存在 step_attempts.structured_data）
  ai_feedback?: string | null;
  // 要傳給後面關卡的欄位（#84）
  forward?: ForwardDetail;
  attempt_number: number;
  status: string;
  tutor_action?: string | null;
  content: string;
  // 聊天室關卡：這次送出評分前學生附的檔（#137）
  attachments?: { message_id: string; name: string; chars: number | null; file_id: string | null; created_at: string | null }[];
  ai_evaluation: {
    total_score: number | null;
    dimension_scores: DimensionScore[];
    feedback_text: string;
    evidence_text: string;
    confidence?: number | null;
    needs_teacher_review?: boolean;
    detected_errors?: DetectedError[];
    // 回饋當時 AI 參考的記憶（backend/api/practice.py 的 _memory_snapshot；migration 015 之前為 null）
    memory_snapshot?: { text: string } | null;
  };
  teacher_reviews: TeacherReview[];
  prompt_logs: PromptLog[];
};

// 對應 teacher_reviews.decision 的 CHECK 條件
const DECISIONS = [
  { value: "accept_ai", label: "採用 AI 評分" },
  { value: "modify", label: "調整分數" },
  { value: "override", label: "推翻 AI 判定" },
  { value: "request_retry", label: "要求學生重做" },
];

const card: React.CSSProperties = { backgroundColor: A.card, borderRadius: "12px", padding: "20px", border: `1px solid ${A.line}` };
const field: React.CSSProperties = { padding: "8px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontSize: "13px", outline: "none" };
const inset = A.page;

// useSearchParams() 必須包在 <Suspense> 裡，否則 next build 預先產生頁面時會失敗
export default function ReviewDetailPage() {
  return (
    <Suspense fallback={null}>
      <ReviewDetail />
    </Suspense>
  );
}

function ReviewDetail() {
  const { id } = useParams<{ id: string }>();
  // 從課程的「待複核」或「學習監控」點進來時帶 ?course=，判定完回到那門課的待複核分頁
  const courseParam = useSearchParams().get("course");
  const backHref = courseParam ? `/admin/courses/${encodeURIComponent(courseParam)}?tab=review` : "/admin/courses";
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const [data, setData] = useState<Submission | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const [decision, setDecision] = useState("accept_ai");
  const [finalScore, setFinalScore] = useState("");
  const [finalFeedback, setFinalFeedback] = useState("");
  const [isPublished, setIsPublished] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiFetch<{ data: Submission }>(`/api/review/submissions/${id}`)
      .then((res) => {
        if (!active) return;
        setData(res.data);
        // 預設帶入 AI 分數，老師可再調整
        if (res.data.ai_evaluation.total_score != null) setFinalScore(String(res.data.ai_evaluation.total_score));
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : "讀取失敗");
      });
    return () => {
      active = false;
    };
  }, [id]);

  const handleJudge = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    // 後端也會擋（422），這裡先給看得懂的訊息
    if (finalScore !== "") {
      const score = Number(finalScore);
      if (!Number.isInteger(score) || score < 0 || score > 100) {
        setErrorMsg("最終分數要是 0–100 的整數");
        return;
      }
    }
    setSaving(true);

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      setErrorMsg("請先登入");
      setSaving(false);
      return;
    }

    try {
      // 教師判定另存 teacher_reviews，後端不會改動 AI 初評
      await apiFetch(`/api/review/submissions/${id}/judge`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          final_score: finalScore === "" ? null : Number(finalScore),
          final_feedback: finalFeedback,
          is_published: isPublished,
        }),
      });
      router.push(backHref);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "儲存失敗");
      setSaving(false);
    }
  };

  const ev = data?.ai_evaluation;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <AdminHeader />
      <div style={{ maxWidth: "960px", margin: "0 auto", padding: "24px 16px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <Link href={backHref} style={{ fontSize: "13px", color: A.primary, textDecoration: "none" }}>
          {courseParam ? "← 返回這門課的待複核" : "← 返回課程管理"}
        </Link>

        {errorMsg && (
          <div style={{ padding: "10px 14px", borderRadius: "8px", backgroundColor: A.badSoft, border: `1px solid ${A.badLine}`, color: A.bad, fontSize: "13px" }}>{errorMsg}</div>
        )}

        {!data && !errorMsg && <p style={{ fontSize: "13px", color: A.muted }}>載入中…</p>}

        {data && ev && (
          <>
            <div style={card}>
              <h1 style={{ fontFamily: TITLE_FONT, fontSize: "18px", fontWeight: 700, margin: "0 0 6px 0" }}>
                {data.student.full_name || data.student.email}・{data.step.step_title}
              </h1>
              <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>
                {data.step.tool?.title}・第 {data.attempt_number} 次作答・門檻 {data.step.pass_score ?? "—"} 分
                {data.step.require_teacher_review && "・教授設定的強制審核點"}
                {data.step.pass_mode === "teacher_review" && "・這一關要老師複核後才通過"}
                {data.step.pass_mode === "complete" && "・這一關送出作答即通過"}
              </p>
              {data.tutor_action === "escalate" && (
                <p style={{ marginTop: "10px", fontSize: "13px", color: A.warn, backgroundColor: A.warnSoft, padding: "8px 10px", borderRadius: "6px" }}>
                  這位學生多次未達標，AI 沒有評分，而是建議學生找老師討論。
                </p>
              )}
              <h3 style={{ fontFamily: TITLE_FONT, fontSize: "13px", fontWeight: 700, margin: "16px 0 6px 0" }}>學生作答</h3>
              <p style={{ whiteSpace: "pre-wrap", fontSize: "14px", lineHeight: 1.7, backgroundColor: inset, padding: "12px", borderRadius: "8px", margin: 0 }}>{data.content}</p>
              {data.attachments && data.attachments.length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: A.ink2, marginBottom: "6px" }}>學生附的檔（{data.attachments.length}）</div>
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "6px" }}>
                    {data.attachments.map((f) => (
                      <li key={f.message_id} style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "13px" }}>
                        <span style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{f.name}</span>
                        <span style={{ color: A.muted }}>
                          {typeof f.chars === "number" ? `${f.chars.toLocaleString()} 字` : ""}
                          {f.created_at ? `・${new Date(f.created_at).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}
                        </span>
                        {f.file_id ? <FileDownload fileId={f.file_id} /> : <span style={{ fontSize: "12px", color: A.muted }}>沒有保存原始檔</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div style={card}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ fontFamily: TITLE_FONT, fontSize: "15px", fontWeight: 700, margin: 0 }}>AI 初評（原始紀錄，不會被修改）</h3>
                <span style={{ fontSize: "13px" }}>
                  {ev.total_score == null ? "未評分" : `${ev.total_score} 分`}
                  {ev.confidence != null && (
                    <span style={{ marginLeft: "8px", fontSize: "12px", color: ev.needs_teacher_review ? A.warn : A.muted }}>
                      信心值 {ev.confidence.toFixed(2)}
                      {ev.needs_teacher_review && "（偏低）"}
                    </span>
                  )}
                </span>
              </div>
              {ev.dimension_scores.map((d) => (
                <div key={d.dimension} style={{ marginTop: "10px", fontSize: "13px", padding: "10px", backgroundColor: inset, borderRadius: "6px" }}>
                  <strong>{d.dimension}</strong>：{d.score} / {d.max_score}
                  {d.reason && <div style={{ color: A.ink2 }}>{d.reason}</div>}
                  {d.evidence && <div style={{ fontSize: "12px", color: A.muted, fontStyle: "italic" }}>引用：{d.evidence}</div>}
                </div>
              ))}
              {ev.feedback_text && <p style={{ fontSize: "13px", marginTop: "12px", whiteSpace: "pre-wrap" }}>{ev.feedback_text}</p>}
              {data.step.scoring === false && (
                <p style={{ fontSize: "13px", marginTop: "12px", color: A.muted }}>這個機器人沒有評分規準，只給文字回饋、不評分。</p>
              )}
              {data.ai_feedback && <p style={{ fontSize: "13px", marginTop: "8px", whiteSpace: "pre-wrap" }}>{data.ai_feedback}</p>}
              {(ev.detected_errors ?? []).length > 0 && (
                <div style={{ marginTop: "12px", fontSize: "13px" }}>
                  <strong>偵測到的常見錯誤</strong>
                  {(ev.detected_errors ?? []).map((err) => (
                    <div key={err.code} style={{ marginTop: "4px" }}>
                      {err.label ?? err.code}
                      {err.evidence && <span style={{ color: A.muted }}>（{err.evidence}）</span>}
                    </div>
                  ))}
                </div>
              )}
              {data.prompt_logs.length > 0 && (
                <div style={{ marginTop: "12px", fontSize: "12px", color: A.ink2 }}>
                  <strong>此次作答使用的提示</strong>
                  {data.prompt_logs.map((log) => (
                    <div key={log.id}>
                      第 {log.hint_level} 層（{log.hint_trigger === "student_request" ? "學生主動要求" : "系統自動"}
                      {log.hint_source === "generated" ? "・AI 生成" : ""}）：{log.hint_content}
                    </div>
                  ))}
                </div>
              )}
              <details style={{ marginTop: "12px", fontSize: "12px", color: A.ink2 }}>
                <summary style={{ cursor: "pointer", fontWeight: 700 }}>AI 當時參考的記憶</summary>
                <p style={{ margin: "6px 0 0", color: A.muted }}>
                  記憶只用在整體回饋與提示，不影響上面的構面分數。
                </p>
                {ev.memory_snapshot?.text ? (
                  <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: "6px 0 0", padding: "8px", borderRadius: "6px", backgroundColor: A.page, lineHeight: 1.6 }}>
                    {ev.memory_snapshot.text}
                  </pre>
                ) : (
                  <p style={{ margin: "6px 0 0", color: A.muted }}>
                    {ev.memory_snapshot ? "這次沒有可用的記憶（第一次作答，或老師關閉了這支機器人的記憶）。" : "這筆評分沒有保存記憶快照（功能上線前的評分）。"}
                  </p>
                )}
              </details>
            </div>

            {data.teacher_reviews.length > 0 && (
              <div style={card}>
                <h3 style={{ fontFamily: TITLE_FONT, fontSize: "14px", fontWeight: 700, margin: "0 0 8px 0" }}>先前的教師判定</h3>
                {data.teacher_reviews.map((r) => (
                  <div key={r.id} style={{ fontSize: "13px", marginTop: "4px" }}>
                    {DECISIONS.find((d) => d.value === r.decision)?.label ?? r.decision}・{r.final_score ?? "—"} 分・{r.final_feedback}
                  </div>
                ))}
              </div>
            )}

            {data.forward && <ForwardReview submissionId={data.submission_id} initial={data.forward} />}

            <form onSubmit={handleJudge} style={{ ...card, display: "flex", flexDirection: "column", gap: "12px" }}>
              <h3 style={{ fontFamily: TITLE_FONT, fontSize: "15px", fontWeight: 700, margin: 0 }}>教師最終判定</h3>
              <label style={{ fontSize: "13px", display: "flex", flexDirection: "column", gap: "4px" }}>
                判定
                <select value={decision} onChange={(e) => setDecision(e.target.value)} style={field}>
                  {DECISIONS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {/* 沒有評分的作答沒有「AI 評分」可採用：採用 = 老師看過、讓這一關通過（#65） */}
                      {data.step.scoring === false && d.value === "accept_ai" ? "通過（不評分）" : d.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: "13px", display: "flex", flexDirection: "column", gap: "4px" }}>
                最終分數（0–100，可留空）
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={finalScore}
                  onChange={(e) => setFinalScore(e.target.value)}
                  // 預填 AI 分數：點進來就全選，直接打字會取代而不是接在後面（50 → 5040）
                  onFocus={(e) => e.target.select()}
                  style={field}
                />
              </label>
              <label style={{ fontSize: "13px", display: "flex", flexDirection: "column", gap: "4px" }}>
                給學生的回饋
                <textarea
                  rows={4}
                  value={finalFeedback}
                  onChange={(e) => setFinalFeedback(e.target.value)}
                  style={field}
                />
                <PrivacyHint />
              </label>
              <label style={{ fontSize: "13px", display: "flex", alignItems: "center", gap: "6px" }}>
                <input type="checkbox" checked={isPublished} onChange={(e) => setIsPublished(e.target.checked)} />
                立即發布給學生
              </label>
              <button
                type="submit"
                disabled={saving}
                style={{ padding: "10px", borderRadius: "8px", border: "none", backgroundColor: A.primary, color: A.onPrimary, fontWeight: 700, cursor: "pointer", opacity: saving ? 0.6 : 1 }}
              >
                {saving ? "儲存中…" : "送出判定"}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
