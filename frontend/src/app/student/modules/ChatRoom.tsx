"use client";

// 多機器人聊天室（#68）：取代原本「寫完一整份作答再送出」的關卡
// - 每則訊息只由一個機器人回答：打 @名稱 指定，沒指定時系統依內容挑一個
// - @ 評分機器人或按「送出評分」：評分機器人評整段對話，評分結果直接長在對話裡（評分卡），也轉給頁面
//   （頁面要知道有沒有通過，決定「下一題」按鈕）
// - 每日次數按每一則訊息計算
// - 一個模組一個聊天室（#108）：傳入 stages 時，對話依階段畫出分隔線；訊息送到目前階段（room.step_id）
// - GPT 式排版：訊息直接排在頁面上（不是框在固定高度的盒子裡），輸入框固定在視窗底部中間；
//   按下送出就清空輸入框，送不出去（個資、次數、連線）時把內容放回來
// - 樣式：方案 A「溫暖專業」（docs/UI_STYLE.md）：學生訊息主色底、機器人訊息直接排文字、評分用注意色；標題用明體
// - 分層提示（方案 C）：沒過時後端自動附上「自動給」的那層；學生按「我需要提示」拿下一層（不扣次數）
// 後端：GET /api/chat/steps/{step_id}、POST /api/chat/sessions/{session_id}/steps/{step_id}/messages（SSE）、
//       POST /api/chat/sessions/{session_id}/steps/{step_id}/hint

import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, streamSSE } from "@/utils/api";
import { A, TITLE_FONT } from "../../theme";
import Composer, { ToolChip } from "./Composer";
import { PrivacyHint } from "@/components/PrivacyNotice";
import FileDownload from "@/components/FileDownload";
import { formatBytes } from "@/utils/api";
import { openReport } from "../../ReportProblem";
import { BotTurn, EMPTY_RUN, ReportLink, RunResultCard, StudentTurn, applyRunEvent, type RunState } from "./RunResult";

export type ChatRoomInfo = {
  chat: true;
  step_id: string;
  bots: { tool_id: string; name: string; when_to_use: string }[];
  evaluator: { tool_id: string; name: string } | null;
  pass_mode: string;
  scoring: boolean;
  messages?: ChatMessage[];
  // 這個階段沒有對話機器人：評分機器人陪學生對話（#108）
  evaluator_chats?: boolean;
  // 「我需要提示」：available = 現在可以要；total = 老師寫了幾層（null = 由 AI 產生）
  hints?: HintStatus;
};

export type HintStatus = { available: boolean; used: number; total: number | null; needs_attempt?: boolean };

// 模組聊天室的階段（GET /api/chat/modules/{module_id} 的 stages）
export type ChatStage = {
  step_id: string;
  step_order: number;
  step_title: string;
  intro?: string;
};

export type ChatMessage = {
  id?: string;
  role: "student" | "bot";
  bot_name?: string | null;
  content: string;
  routed_by?: string | null;
  attempt_id?: string | null;
  // 學習助教引用的教材段落（#67）
  sources?: string[];
  // 屬於哪個階段（#108）
  step_id?: string | null;
  // 學生附檔（#112）：只有檔名、格式、字數；原始檔不保存
  attachment?: { name: string; type?: string; chars?: number; file_id?: string } | null;
  // 分層提示（routed_by = hint）
  hint?: { level: number | null; trigger: string | null; source: string | null } | null;
};

const MAX_CHARS = 2000;
// 學生附檔（#112、#137）：後端只收這些格式，20 MB、300 頁內，不收圖片
const ATTACH_EXT = /\.(pdf|docx|pptx|txt|md)$/i;
const ATTACH_MAX_MB = 20;
const ATTACH_ACCEPT =
  ".pdf,.docx,.pptx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/markdown";

// 對話裡的一項：一則訊息，或這次送出評分時即時長出來的評分卡
type Item = { kind: "msg"; message: ChatMessage } | { kind: "eval"; run: RunState; streaming: boolean; botName: string; stepId: string };
// 評分相關的事件：在對話裡長成評分卡，也轉給頁面
const EVALUATION_EVENTS = new Set(["score_start", "analysis_start", "dimension_score", "score_complete", "feedback_complete", "pass_status", "errors_detected"]);

const ROUTED_LABEL: Record<string, string> = {
  mention: "你指定的",
  router: "系統依內容挑選",
  only_bot: "",
  evaluate: "評分",
  hint: "提示",
  escalate: "建議",
};

export async function loadChatRoom(stepId: string): Promise<ChatRoomInfo | null> {
  const res = await apiFetch<{ data: ChatRoomInfo | { chat: false } }>(`/api/chat/steps/${encodeURIComponent(stepId)}`);
  return res.data.chat ? (res.data as ChatRoomInfo) : null;
}

export default function ChatRoom({
  room,
  sessionId,
  disabledReason,
  footnote,
  onEvaluationStart,
  onEvaluationEvent,
  onFinished,
  messages: initialMessages,
  stages,
  header,
  afterItems,
  lockedSteps,
}: {
  room: ChatRoomInfo;
  sessionId: string;
  disabledReason?: string;
  // 輸入框下方的小字（剩餘次數等）；不傳就顯示字數
  footnote?: React.ReactNode;
  onEvaluationStart: () => void;
  onEvaluationEvent: (event: string, data: Record<string, unknown>) => void;
  onFinished: (evaluated: boolean) => void;
  // 模組聊天室：整個模組的對話與階段（#108）；不傳就是單一關卡的聊天室
  messages?: ChatMessage[];
  stages?: ChatStage[];
  header?: React.ReactNode;
  // 接在對話最後面的內容（這個階段要填的表單，#111）
  afterItems?: React.ReactNode;
  // 有「填了才顯示完整回饋」的表單還沒填的階段：評分卡與評分摘要先只顯示總分（#111）
  lockedSteps?: string[];
}) {
  const [items, setItems] = useState<Item[]>(() => (initialMessages ?? room.messages ?? []).map((m) => ({ kind: "msg", message: m })));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [warning, setWarning] = useState("");
  // 附檔（#137）：選好後和這則訊息一起送；送出前只在前端檢查格式與大小，內容與個資由後端檢查
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [hints, setHints] = useState<HintStatus | undefined>(room.hints);
  const endRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);

  // 有新訊息就捲到最下面（第一次載入不捲，讓學生先看到關卡說明）
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, busy]);

  const messages = items.flatMap((it) => (it.kind === "msg" ? [it.message] : []));
  const hasMessages = messages.length > 0;
  // 送出評分只評「這個階段」的對話：目前階段還沒有訊息就不能評
  const hasStageMessages = stages ? messages.some((m) => (m.step_id ?? room.step_id) === room.step_id) : hasMessages;

  // 更新最後一張評分卡
  const updateEval = (fn: (it: Extract<Item, { kind: "eval" }>) => Extract<Item, { kind: "eval" }>) =>
    setItems((prev) => {
      const idx = prev.map((it) => it.kind).lastIndexOf("eval");
      if (idx < 0) return prev;
      const next = [...prev];
      next[idx] = fn(prev[idx] as Extract<Item, { kind: "eval" }>);
      return next;
    });

  const pickFile = (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = ""; // 同一個檔案再選一次也會觸發
    if (!f) return;
    if (!ATTACH_EXT.test(f.name)) {
      setWarning("只能附 pdf、docx、pptx、txt、md（不收圖片）；舊版 .doc／.ppt 請另存成新格式");
      return;
    }
    if (f.size > ATTACH_MAX_MB * 1024 * 1024) {
      setWarning(`檔案太大了（上限 ${ATTACH_MAX_MB} MB）`);
      return;
    }
    setWarning("");
    setFile(f);
  };

  const send = async (evaluate: boolean) => {
    const content = text.trim();
    if (!content && !evaluate && !file) return;
    const mentionsEvaluator = !!room.evaluator && new RegExp(`[@＠]\\s*${room.evaluator.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(content);
    const evaluating = evaluate || mentionsEvaluator;
    // 附檔和送出評分分開：先把檔送出、讓機器人看過，再送出評分
    if (file && evaluating) {
      setWarning("附檔要先單獨送出；送出後再按「送出評分」，評分會把附檔算進去。");
      return;
    }
    const sending = file;
    setBusy(evaluating ? `${room.evaluator?.name ?? "評分機器人"} 正在看這個階段的對話…` : sending ? `正在讀取「${sending.name}」…` : "思考中…");
    setWarning("");
    // 按下送出就清空輸入框；送不出去時再把內容放回來
    setText("");
    if (evaluating) onEvaluationStart();
    let evalAdded = false;
    let saved = false;
    try {
      let body: BodyInit = JSON.stringify({ content, evaluate });
      if (sending) {
        const form = new FormData();
        form.append("file", sending);
        if (content) form.append("content", content);
        body = form;
      }
      await streamSSE(
        `/api/chat/sessions/${sessionId}/steps/${room.step_id}/${sending ? "attachments" : "messages"}`,
        { method: "POST", body },
        (event, data) => {
          if (event === "message_saved" && data.message) {
            setItems((prev) => [...prev, { kind: "msg", message: data.message as ChatMessage }]);
            saved = true;
            if (sending) setFile(null);
          } else if (event === "bot_selected") {
            setBusy(`${String(data.bot_name ?? "機器人")} 思考中…`);
          } else if (event === "materials_used") {
            setBusy((b) => `${b.replace("思考中…", "")}查過教材，正在回覆…`);
          } else if (event === "bot_reply") {
            const message = data.message as ChatMessage;
            // 評分完後端會再存一則摘要；這次已經有完整的評分卡，摘要只在重新整理後的紀錄裡顯示
            if (message.routed_by === "evaluate" && evalAdded) updateEval((it) => ({ ...it, streaming: false }));
            else setItems((prev) => [...prev, { kind: "msg", message }]);
          } else if (event === "error") {
            setWarning(String(data.message ?? "回覆失敗，請稍後再試"));
          } else if (event === "hint_status") {
            setHints(data as unknown as HintStatus);
          }
          if (EVALUATION_EVENTS.has(event) || (evaluating && event === "error")) {
            if (!evalAdded) {
              evalAdded = true;
              setBusy("");
              setItems((prev) => [...prev, { kind: "eval", run: { ...EMPTY_RUN }, streaming: true, botName: room.evaluator?.name ?? "評分機器人", stepId: room.step_id }]);
            }
            updateEval((it) => ({ ...it, run: applyRunEvent(it.run, event, data) }));
            onEvaluationEvent(event, data);
          }
        }
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === "PII_DETECTED") {
        const types = (err.detail as { detected_types?: string[] })?.detected_types ?? [];
        setWarning(
          `${sending ? `「${sending.name}」的檔名或內容疑似有個資，這次沒有送出、也沒有扣次數。請在原檔裡改成化名或刪掉後再附一次` : err.message}${types.length ? `（偵測到：${types.join("、")}）` : ""}`
        );
      } else if (sending && err instanceof ApiError && err.code === "EMPTY_TEXT") {
        setWarning(`「${sending.name}」讀不到文字（可能是掃描檔或圖片），請改附有文字的檔案。這次沒有扣次數。`);
      } else {
        setWarning(err instanceof ApiError ? (err.status === 401 ? "登入已過期，請重新登入。" : err.message) : "連不到後端，請稍後再試。");
      }
    } finally {
      // 訊息沒存進去（個資偵測、次數用完、連線失敗）：內容放回輸入框
      if (content && !saved) setText((cur) => cur || content);
      if (evalAdded) updateEval((it) => ({ ...it, streaming: false }));
      setBusy("");
      onFinished(evaluating);
    }
  };

  // 學生按「我需要提示」：給下一層（不扣每日次數）
  const requestHint = async () => {
    setBusy("找提示中…");
    setWarning("");
    try {
      const res = await apiFetch<{ data: { hint: unknown; message: ChatMessage | string; status: HintStatus } }>(
        `/api/chat/sessions/${sessionId}/steps/${room.step_id}/hint`,
        { method: "POST" }
      );
      setHints(res.data.status);
      if (typeof res.data.message === "string") setWarning(res.data.message);
      else setItems((prev) => [...prev, { kind: "msg", message: res.data.message as ChatMessage }]);
    } catch (err) {
      setWarning(err instanceof ApiError ? (err.status === 401 ? "登入已過期，請重新登入。" : err.message) : "連不到後端，請稍後再試。");
    } finally {
      setBusy("");
    }
  };

  const stageById = new Map((stages ?? []).map((st) => [st.step_id, st]));
  const currentStage = stageById.get(room.step_id);
  // 每一項屬於哪個階段（評分卡記在送出時的階段）
  const stepOf = (it: Item) => (it.kind === "msg" ? it.message.step_id ?? room.step_id : it.stepId);
  // 目前階段還沒有任何訊息：在最後面畫出這個階段的開場
  const showCurrentIntro = Boolean(stages && currentStage && !items.some((it) => stepOf(it) === room.step_id));

  // 鎖住的階段：最後一則評分摘要也先收起來
  const lockedSummaryIds = new Set(
    (lockedSteps ?? []).flatMap((sid) => {
      const last = [...messages].reverse().find((m) => m.routed_by === "evaluate" && (m.step_id ?? room.step_id) === sid);
      return last?.id ? [last.id] : [];
    })
  );

  const insertMention = (name: string) => setText((t) => `@${name} ${t.replace(/^[@＠]\S*\s*/, "")}`);
  const blocked = Boolean(disabledReason) || Boolean(busy);
  const everyone = [...room.bots.map((b) => b.name), ...(room.evaluator ? [room.evaluator.name] : [])];

  return (
    <>
      {header}

      {!hasMessages && !showCurrentIntro && (
        <p style={{ margin: "4px 0 0 40px", fontSize: "14px", color: A.muted, lineHeight: 1.7 }}>
          一起討論的有：{everyone.join("、") || "（老師還沒設定機器人）"}。直接打字開始，或在下方點 @ 指定要問誰。
        </p>
      )}

      {items.map((it, i) => {
        const stepId = stepOf(it);
        const prevStep = i > 0 ? stepOf(items[i - 1]) : null;
        const divider = stages && stepId && stepId !== prevStep ? <StageDivider stage={stageById.get(stepId)} showIntro={stepId === room.step_id} /> : null;
        if (it.kind === "eval") {
          return (
            <div key={`eval-${i}`} style={{ display: "contents" }}>
              {divider}
              <BotTurn name={it.botName} note="評分" tone="warning">
                <RunResultCard run={it.run} streaming={it.streaming} brief={lockedSteps?.includes(it.stepId)} />
              </BotTurn>
            </div>
          );
        }
        const m = it.message;
        const isEval = m.routed_by === "evaluate";
        const isHint = m.routed_by === "hint";
        // 回報這則（#91）：存進資料庫的訊息才有 id；評分摘要被鎖住時不帶原文
        const report = m.id
          ? () =>
              openReport({
                target_type: "chat_message",
                target_id: m.id!,
                preview: lockedSummaryIds.has(m.id!) ? undefined : m.content,
                category: m.role === "student" ? "privacy" : "ai_response",
              })
          : undefined;
        return (
          <div key={m.id ?? `m-${i}`} style={{ display: "contents" }}>
            {divider}
            {m.role === "student" ? (
              <StudentTurn action={report && <ReportLink onClick={report} />}>
                {m.attachment && (
                  <span style={{ display: "block", fontSize: "12px", marginBottom: "4px", opacity: 0.95 }}>
                    附檔：
                    {m.attachment.file_id ? <FileDownload fileId={m.attachment.file_id} label={m.attachment.name} variant="link" color={A.onPrimary} /> : m.attachment.name}
                    {typeof m.attachment.chars === "number" ? `（${m.attachment.chars.toLocaleString()} 字）` : ""}
                  </span>
                )}
                {/* 只附檔、沒打字時後端存的是「（上傳檔案：檔名）」，上面已經有檔名就不再顯示 */}
                {m.attachment && m.content === `（上傳檔案：${m.attachment.name}）` ? null : m.content}
              </StudentTurn>
            ) : (
              <BotTurn
                name={m.bot_name ?? "機器人"}
                note={isHint && m.hint?.level ? `提示・第 ${m.hint.level} 層` : m.routed_by ? ROUTED_LABEL[m.routed_by] || undefined : undefined}
                tone={isEval ? "warning" : "primary"}
                action={report && <ReportLink onClick={report} />}
              >
                <div
                  style={{
                    fontSize: "15px",
                    lineHeight: 1.85,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    color: A.ink,
                    ...(isEval ? { padding: "10px 14px", borderRadius: "6px", backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` } : {}),
                    ...(isHint ? { padding: "10px 14px", borderRadius: "6px", backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}` } : {}),
                  }}
                >
                  {m.id && lockedSummaryIds.has(m.id) ? "完整的評分與回饋要填完下面的表單後才會顯示。" : m.content}
                </div>
                {m.sources && m.sources.length > 0 && <div style={{ fontSize: "12px", color: A.muted, marginTop: "6px" }}>參考教材：{m.sources.join("、")}</div>}
              </BotTurn>
            )}
          </div>
        );
      })}
      {showCurrentIntro && <StageDivider stage={currentStage} showIntro />}
      {afterItems}

      {busy && (
        <div role="status" style={{ display: "flex", gap: "10px", alignItems: "center", marginLeft: "40px", fontSize: "13px", color: A.muted }}>
          <span className="chat-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {busy}
        </div>
      )}
      <div ref={endRef} style={{ scrollMarginBottom: "var(--composer-h, 200px)" }} />

      <Composer
        value={text}
        onChange={setText}
        onSend={() => send(false)}
        sendLabel="送出"
        sendDisabled={blocked || (!text.trim() && !file)}
        enterToSend
        maxLength={MAX_CHARS}
        placeholder={disabledReason ?? "輸入訊息，Enter 送出、Shift+Enter 換行"}
        warning={warning}
        attachment={
          file && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", margin: "0 0 6px", padding: "6px 10px", borderRadius: "6px", backgroundColor: A.primarySoft, fontSize: "13px" }}>
              <span style={{ fontWeight: 700, color: A.ink, minWidth: 0, overflowWrap: "anywhere" }}>附檔：{file.name}</span>
              <span style={{ color: A.muted }}>{formatBytes(file.size)}</span>
              <span style={{ color: A.ink2, fontSize: "12px" }}>送出前請確認檔案裡沒有真實姓名、證號、電話等個資</span>
              <button type="button" onClick={() => setFile(null)} disabled={Boolean(busy)} aria-label="移除附檔" style={{ marginLeft: "auto", padding: "0 4px", border: "none", background: "none", color: A.muted, fontSize: "13px", cursor: "pointer" }}>
                移除
              </button>
            </div>
          )
        }
        tools={
          <>
            <input ref={fileInput} type="file" hidden accept={ATTACH_ACCEPT} onChange={(e) => pickFile(e.currentTarget)} />
            <ToolChip onClick={() => fileInput.current?.click()} disabled={blocked} title={`附上 pdf、docx、pptx、txt、md（${ATTACH_MAX_MB} MB 內，不收圖片）；機器人會讀檔案內容，評分時也會算進去`}>
              ＋ 附檔
            </ToolChip>
            {room.bots.map((b) => (
              <ToolChip key={b.tool_id} onClick={() => insertMention(b.name)} title={b.when_to_use || undefined}>
                @{b.name}
              </ToolChip>
            ))}
            {room.evaluator && (
              <ToolChip tone="warning" onClick={() => insertMention(room.evaluator!.name)} title="評分機器人：@ 它會評這個階段的對話">
                @{room.evaluator.name}（評分）
              </ToolChip>
            )}
            {room.evaluator_chats && (
              <span style={{ fontSize: "12px", color: A.muted, alignSelf: "center" }}>這個階段直接打字由 {room.evaluator?.name} 回覆；@ 它代表送出評分</span>
            )}
          </>
        }
        extraActions={
          room.evaluator ? (
            <>
            {hints && (
              <button
                type="button"
                disabled={blocked || !hints.available}
                onClick={requestHint}
                title={
                  hints.needs_attempt
                    ? "先送出評分一次，才能拿提示"
                    : hints.available
                      ? hints.total
                        ? `老師準備了 ${hints.total} 層提示，已用 ${hints.used} 層`
                        : `已用 ${hints.used} 則提示`
                      : "這個階段的提示都給完了"
                }
                style={secondaryBtn(blocked || !hints.available)}
              >
                我需要提示
              </button>
            )}
            {/* 方案 A：一個畫面只有一個主要按鈕（送出）；送出評分是次要按鈕 */}
            <button
              type="button"
              disabled={blocked || !hasStageMessages}
              onClick={() => send(true)}
              title="請評分機器人評這個階段的對話"
              style={{
                minHeight: "40px",
                padding: "0 16px",
                borderRadius: "8px",
                border: `1px solid ${A.line}`,
                backgroundColor: A.card,
                color: blocked || !hasStageMessages ? A.faint : A.ink,
                fontSize: "13px",
                fontWeight: 500,
                cursor: blocked || !hasStageMessages ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              送出評分
            </button>
            </>
          ) : undefined
        }
        footnote={
          <>
            {footnote ?? `${text.length} / ${MAX_CHARS}・每則訊息扣一次今日次數`}
            <PrivacyHint style={{ marginTop: "2px" }} />
          </>
        }
      />
    </>
  );
}

function secondaryBtn(disabled: boolean): React.CSSProperties {
  return {
    minHeight: "40px",
    padding: "0 14px",
    borderRadius: "8px",
    border: `1px solid ${A.line}`,
    backgroundColor: A.card,
    color: disabled ? A.faint : A.primary,
    fontSize: "13px",
    fontWeight: 500,
    cursor: disabled ? "not-allowed" : "pointer",
    whiteSpace: "nowrap",
  };
}

// 階段分隔線：「階段 2：現況描述」＋（新階段剛開始時）評分機器人的開場說明
function StageDivider({ stage, showIntro = false }: { stage?: ChatStage; showIntro?: boolean }) {
  if (!stage) return null;
  return (
    <div style={{ alignSelf: "stretch", margin: "6px 0", textAlign: "center" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "12px", color: A.muted }}>
        <span style={{ flex: 1, height: "1px", backgroundColor: A.line }} />
        <span style={{ fontFamily: TITLE_FONT, fontWeight: 700, color: A.ink }}>階段 {stage.step_order}・{stage.step_title}</span>
        <span style={{ flex: 1, height: "1px", backgroundColor: A.line }} />
      </div>
      {showIntro && stage.intro && (
        <p style={{ margin: "8px auto 0", maxWidth: "85%", fontFamily: TITLE_FONT, fontSize: "14px", lineHeight: 1.9, color: A.ink, whiteSpace: "pre-wrap" }}>{stage.intro}</p>
      )}
    </div>
  );
}

