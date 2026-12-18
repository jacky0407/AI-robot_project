"use client";

// 學生端：這個階段要填的表單（#111，後端 #80：backend/api/forms.py、core/tool_forms.py）
// - GET /api/practice/steps/:step_id/forms：進入階段、每次拿到回饋後各查一次（由 ModuleChatRoom 呼叫）
// - 在聊天室最後面以卡片出現，依題型畫出題目；不是必填的才有「略過」
// - POST /api/practice/forms/:form_id/responses：{step_id, attempt_id, responses: {answers, na}} 或 {skipped: true}
// 錯誤直接顯示：ANSWER_REQUIRED 標出那一題、PII_DETECTED 提醒拿掉個資、FORM_NOT_CURRENT／ALREADY_ANSWERED 重新讀取
// 樣式：方案 A；表單用主色淡底區隔（不是評分，不用注意色）

import { useState } from "react";
import { ApiError, apiFetch } from "@/utils/api";
import { A, TITLE_FONT } from "../../theme";
import { BotTurn } from "./RunResult";

export type FormQuestion = {
  id: string;
  type: "single" | "multi" | "scale" | "short" | "long";
  label: string;
  help?: string;
  required: boolean;
  allow_na: boolean;
  options?: string[];
  min?: number;
  max?: number;
  min_label?: string;
  max_label?: string;
};

export type PendingForm = {
  id: string;
  form_key: string;
  title: string;
  description: string;
  version: number;
  trigger_timing: string;
  timing_label: string;
  is_required: boolean;
  gate: "none" | "completion" | "full_feedback";
  questions: FormQuestion[];
  attempt_id: string | null;
};

export type StepForms = { pending: PendingForm[]; completion_pending: boolean; feedback_locked: boolean };

export const NO_FORMS: StepForms = { pending: [], completion_pending: false, feedback_locked: false };

export async function loadStepForms(stepId: string): Promise<StepForms> {
  const res = await apiFetch<{ data: StepForms }>(`/api/practice/steps/${encodeURIComponent(stepId)}/forms`);
  return res.data;
}

type Answer = string | string[] | number;
const TEXT_LIMIT = { short: 200, long: 5000 } as const;

const GATE_NOTE: Record<PendingForm["gate"], string> = {
  none: "",
  completion: "填完這份表單，這個階段才算完成",
  full_feedback: "填完這份表單，就會顯示完整的評分與回饋",
};

function isEmpty(v: Answer | undefined): boolean {
  return v === undefined || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
}

export function FormCard({
  form,
  stepId,
  stageLabel,
  onDone,
}: {
  form: PendingForm;
  stepId: string;
  // 模組聊天室裡是哪個階段的表單（不是目前階段時才顯示）
  stageLabel?: string;
  // 送出或略過成功、或表單已經改版／填過：重新讀取
  onDone: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [na, setNa] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [badQuestion, setBadQuestion] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  const setAnswer = (qid: string, v: Answer) => {
    setAnswers((prev) => ({ ...prev, [qid]: v }));
    if (badQuestion === qid) {
      setBadQuestion(null);
      setError("");
    }
  };
  const toggleNa = (qid: string) => {
    setNa((prev) => (prev.includes(qid) ? prev.filter((x) => x !== qid) : [...prev, qid]));
    if (badQuestion === qid) {
      setBadQuestion(null);
      setError("");
    }
  };

  const submit = async (skipped: boolean) => {
    // 先在前端擋必答題，免得來回
    if (!skipped) {
      const missing = form.questions.find((q) => q.required && !na.includes(q.id) && isEmpty(answers[q.id]));
      if (missing) {
        setBadQuestion(missing.id);
        setError(`「${missing.label}」是必答題`);
        document.getElementById(`fq-${form.id}-${missing.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    setBusy(true);
    setError("");
    setBadQuestion(null);
    // 選了不適用的題目不送答案；沒填的選填題不送
    const sent: Record<string, Answer> = {};
    for (const q of form.questions) {
      const v = answers[q.id];
      if (na.includes(q.id) || isEmpty(v)) continue;
      sent[q.id] = typeof v === "string" ? v.trim() : v;
    }
    try {
      await apiFetch(`/api/practice/forms/${encodeURIComponent(form.id)}/responses`, {
        method: "POST",
        body: JSON.stringify(
          skipped
            ? { step_id: stepId, attempt_id: form.attempt_id, skipped: true }
            : { step_id: stepId, attempt_id: form.attempt_id, responses: { answers: sent, na } }
        ),
      });
      onDone();
    } catch (err) {
      if (err instanceof ApiError) {
        const qid = (err.detail as { question_id?: string } | null)?.question_id ?? null;
        if (err.code === "PII_DETECTED") {
          const types = (err.detail as { detected_types?: string[] })?.detected_types ?? [];
          setError(`${err.message}${types.length ? `（偵測到：${types.join("、")}）` : ""}。請把姓名、電話等可以認出人的資料拿掉再送出。`);
        } else if (err.code === "FORM_NOT_CURRENT" || err.code === "ALREADY_ANSWERED") {
          setError(err.code === "FORM_NOT_CURRENT" ? "老師剛更新了這份表單，請重新整理後再填。" : "這份表單這次已經填過了。");
          setStale(true);
        } else {
          setError(err.status === 401 ? "登入已過期，請重新登入後再送出。" : err.message);
        }
        if (qid) {
          setBadQuestion(qid);
          document.getElementById(`fq-${form.id}-${qid}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } else {
        setError("連不到後端，請稍後再試。");
      }
    } finally {
      setBusy(false);
    }
  };

  const note = [form.timing_label, stageLabel].filter(Boolean).join("・");

  return (
    <BotTurn name="表單" note={note || undefined}>
      <div
        id={`form-${form.id}`}
        style={{ padding: "16px 18px", borderRadius: "6px", backgroundColor: A.card, border: `1px solid ${A.line}`, borderLeft: `3px solid ${A.primary}`, scrollMarginTop: "80px" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px", flexWrap: "wrap" }}>
          <h3 style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: 0 }}>{form.title}</h3>
          <span style={{ fontSize: "12px", color: form.is_required ? A.primary : A.muted }}>{form.is_required ? "必填" : "可略過"}</span>
        </div>
        {form.description && <p style={{ margin: "6px 0 0", fontSize: "14px", lineHeight: 1.7, color: A.ink2, whiteSpace: "pre-wrap" }}>{form.description}</p>}
        {GATE_NOTE[form.gate] && <p style={{ margin: "6px 0 0", fontSize: "12px", color: A.primary }}>{GATE_NOTE[form.gate]}</p>}

        <ol style={{ listStyle: "none", margin: "14px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: "16px" }}>
          {form.questions.map((q, i) => (
            <QuestionField
              key={q.id}
              id={`fq-${form.id}-${q.id}`}
              index={i + 1}
              q={q}
              value={answers[q.id]}
              na={na.includes(q.id)}
              bad={badQuestion === q.id}
              disabled={busy || stale}
              onChange={(v) => setAnswer(q.id, v)}
              onToggleNa={() => toggleNa(q.id)}
            />
          ))}
        </ol>

        {error && (
          <p role="alert" style={{ margin: "14px 0 0", padding: "8px 12px", borderRadius: "6px", fontSize: "13px", lineHeight: 1.6, color: A.ink, backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>
            {error}
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "14px", flexWrap: "wrap" }}>
          {stale ? (
            <button type="button" onClick={onDone} style={primaryBtn(false)}>
              重新整理
            </button>
          ) : (
            <>
              {!form.is_required && (
                <button type="button" onClick={() => submit(true)} disabled={busy} style={secondaryBtn(busy)}>
                  略過
                </button>
              )}
              <button type="button" onClick={() => submit(false)} disabled={busy} style={primaryBtn(busy)}>
                {busy ? "送出中…" : "送出表單"}
              </button>
            </>
          )}
        </div>
      </div>
    </BotTurn>
  );
}

function QuestionField({
  id,
  index,
  q,
  value,
  na,
  bad,
  disabled,
  onChange,
  onToggleNa,
}: {
  id: string;
  index: number;
  q: FormQuestion;
  value: Answer | undefined;
  na: boolean;
  bad: boolean;
  disabled: boolean;
  onChange: (v: Answer) => void;
  onToggleNa: () => void;
}) {
  const off = disabled || na;
  const name = id;
  return (
    <li id={id} style={{ scrollMarginTop: "120px", ...(bad ? { padding: "10px 12px", margin: "-10px -12px", borderRadius: "6px", backgroundColor: A.warnSoft } : {}) }}>
      <fieldset style={{ border: "none", margin: 0, padding: 0, minWidth: 0 }}>
        <legend style={{ padding: 0, fontSize: "14px", fontWeight: 700, lineHeight: 1.6, color: A.ink }}>
          {index}. {q.label}
          {q.required && <span style={{ color: A.warn, fontWeight: 400 }}>（必答）</span>}
        </legend>
        {q.help && <p style={{ margin: "2px 0 0", fontSize: "12px", color: A.muted, lineHeight: 1.6 }}>{q.help}</p>}

        <div style={{ marginTop: "8px", opacity: na ? 0.45 : 1 }}>
          {(q.type === "single" || q.type === "multi") && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {(q.options ?? []).map((opt) => {
                const checked = q.type === "single" ? value === opt : Array.isArray(value) && value.includes(opt);
                return (
                  <label key={opt} style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "14px", lineHeight: 1.6, cursor: off ? "default" : "pointer" }}>
                    <input
                      type={q.type === "single" ? "radio" : "checkbox"}
                      name={name}
                      checked={checked}
                      disabled={off}
                      onChange={() => {
                        if (q.type === "single") onChange(opt);
                        else {
                          const cur = Array.isArray(value) ? value : [];
                          onChange(cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]);
                        }
                      }}
                      style={{ marginTop: "5px", accentColor: A.primary }}
                    />
                    <span>{opt}</span>
                  </label>
                );
              })}
            </div>
          )}

          {q.type === "scale" && (
            <div>
              <div role="radiogroup" aria-label={q.label} style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {Array.from({ length: (q.max ?? 5) - (q.min ?? 1) + 1 }, (_, k) => (q.min ?? 1) + k).map((n) => {
                  const on = value === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={off}
                      onClick={() => onChange(n)}
                      style={{
                        minWidth: "40px",
                        height: "40px",
                        borderRadius: "6px",
                        border: `1px solid ${on ? A.primary : A.line}`,
                        backgroundColor: on ? A.primary : A.input,
                        color: on ? A.onPrimary : A.ink,
                        fontSize: "14px",
                        fontWeight: on ? 700 : 400,
                        fontVariantNumeric: "tabular-nums",
                        cursor: off ? "default" : "pointer",
                      }}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
              {(q.min_label || q.max_label) && (
                <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", marginTop: "4px", fontSize: "12px", color: A.muted }}>
                  <span>
                    {q.min}＝{q.min_label || "—"}
                  </span>
                  <span style={{ textAlign: "right" }}>
                    {q.max}＝{q.max_label || "—"}
                  </span>
                </div>
              )}
            </div>
          )}

          {(q.type === "short" || q.type === "long") && (
            <div>
              {q.type === "short" ? (
                <input
                  type="text"
                  value={typeof value === "string" ? value : ""}
                  maxLength={TEXT_LIMIT.short}
                  disabled={off}
                  onChange={(e) => onChange(e.target.value)}
                  style={textStyle}
                />
              ) : (
                <textarea
                  rows={4}
                  value={typeof value === "string" ? value : ""}
                  maxLength={TEXT_LIMIT.long}
                  disabled={off}
                  onChange={(e) => onChange(e.target.value)}
                  style={{ ...textStyle, resize: "vertical", lineHeight: 1.7 }}
                />
              )}
              <div style={{ marginTop: "2px", fontSize: "11px", color: A.faint, textAlign: "right" }}>
                {(typeof value === "string" ? value.length : 0).toLocaleString()} / {TEXT_LIMIT[q.type].toLocaleString()} 字
              </div>
            </div>
          )}
        </div>

        {q.allow_na && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", marginTop: "10px", fontSize: "12px", color: A.muted, cursor: disabled ? "default" : "pointer" }}>
            <input type="checkbox" checked={na} disabled={disabled} onChange={onToggleNa} style={{ accentColor: A.primary }} />
            這題不適用
          </label>
        )}
      </fieldset>
    </li>
  );
}

const textStyle: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 12px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: "14px",
  fontFamily: "inherit",
};

const primaryBtn = (busy: boolean): React.CSSProperties => ({
  minHeight: "38px",
  padding: "0 18px",
  borderRadius: "6px",
  border: "none",
  backgroundColor: A.primary,
  color: A.onPrimary,
  fontSize: "14px",
  fontWeight: 700,
  cursor: busy ? "default" : "pointer",
  opacity: busy ? 0.6 : 1,
});

const secondaryBtn = (busy: boolean): React.CSSProperties => ({
  minHeight: "38px",
  padding: "0 16px",
  borderRadius: "6px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.card,
  color: A.ink,
  fontSize: "14px",
  cursor: busy ? "default" : "pointer",
  opacity: busy ? 0.6 : 1,
});
