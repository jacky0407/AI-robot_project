"use client";

// 一個模組一個聊天室（#108，老師 2026-11-26 決定）
// - 整個模組是一間連續的聊天室；原本的關卡是聊天室裡的「階段」，上方顯示每個階段的進度
// - 訊息送到目前階段；@ 評分機器人或按「送出評分」只評這個階段的對話
// - 階段通過後自動進到下一個階段（onStageChange 通知頁面切換，評分與回饋、前面傳來的資料跟著切換）
// 後端：GET /api/chat/modules/{module_id}?step_id=（backend/api/chat.py）
// 表單（#111）：進入階段、每次評分完各查一次 GET /api/practice/steps/{step_id}/forms，要填的表單接在對話最後面；
//   剛評分的階段如果已經自動進到下一階段，那個階段的表單也照樣顯示（例如「結束後」的反思）

import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/utils/api";
import { A, TITLE_FONT } from "../../theme";
import ChatRoom, { type ChatMessage, type ChatRoomInfo, type ChatStage } from "./ChatRoom";
import { FormCard, loadStepForms, type StepForms } from "./StepForms";

type Stage = ChatStage & {
  is_required: boolean;
  passed: boolean;
  locked: boolean;
  locked_by: string | null;
  form_pending?: boolean;
};

type ModuleRoom = {
  module_id: string;
  module_title: string;
  stages: Stage[];
  current_step_id: string | null;
  completed: boolean;
  messages: ChatMessage[];
  room: ChatRoomInfo | null;
};

export default function ModuleChatRoom({
  moduleId,
  stepId,
  sessionId,
  disabledReason,
  footnote,
  refreshKey,
  onEvaluationStart,
  onEvaluationEvent,
  onFinished,
  onStageChange,
  onUnavailable,
}: {
  moduleId: string;
  stepId: string;
  sessionId: string;
  disabledReason?: string;
  footnote?: React.ReactNode;
  refreshKey: number;
  onEvaluationStart: () => void;
  onEvaluationEvent: (event: string, data: Record<string, unknown>) => void;
  onFinished: () => void;
  // 換階段：manual = 學生點上方的階段；否則是後端判定的目前階段和頁面選的不一樣（例如剛通過、自動進到下一階段）
  onStageChange: (stepId: string, manual: boolean) => void;
  // 讀不到模組聊天室（例如還沒更新資料庫）：頁面改用原本的畫面
  onUnavailable: () => void;
}) {
  const [data, setData] = useState<ModuleRoom | null>(null);
  const [error, setError] = useState("");
  // 剛在這個階段送出評分：重新讀取時不指定階段，讓後端決定是不是進到下一階段
  const [advanceFrom, setAdvanceFrom] = useState<{ stepId: string; n: number } | null>(null);
  // 表單：目前階段與剛評分的階段各自要填的
  const [forms, setForms] = useState<{ stepId: string; data: StepForms }[]>([]);
  const [formsKey, setFormsKey] = useState(0);
  const [lastEvaluated, setLastEvaluated] = useState<string | null>(null);
  const seenForms = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    const query = advanceFrom?.stepId === stepId ? "" : `?step_id=${encodeURIComponent(stepId)}`;
    apiFetch<{ data: ModuleRoom }>(`/api/chat/modules/${encodeURIComponent(moduleId)}${query}`).then(
      (res) => {
        if (!active) return;
        setData(res.data);
        setError("");
        setAdvanceFrom(null);
        if (res.data.current_step_id && res.data.current_step_id !== stepId) onStageChange(res.data.current_step_id, false);
      },
      (err) => {
        if (!active) return;
        if (err instanceof ApiError && (err.status === 503 || err.status === 404)) onUnavailable();
        else setError(err instanceof ApiError ? err.message : "讀不到聊天室，請稍後再試");
      }
    );
    return () => {
      active = false;
    };
    // onStageChange / onUnavailable 每次 render 都是新的函式，不放進相依（只在模組、階段、重新整理時讀）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleId, stepId, refreshKey, advanceFrom]);

  const roomStep = data?.room?.step_id ?? null;
  useEffect(() => {
    if (!roomStep) return;
    let active = true;
    const ids = [...new Set([roomStep, ...(lastEvaluated ? [lastEvaluated] : [])])];
    // 讀不到（例如還沒跑 migration 029）就當作沒有表單，不影響聊天
    Promise.all(ids.map((id) => loadStepForms(id).then((d) => ({ stepId: id, data: d }), () => null))).then((list) => {
      if (active) setForms(list.filter((x): x is { stepId: string; data: StepForms } => x !== null));
    });
    return () => {
      active = false;
    };
  }, [roomStep, lastEvaluated, refreshKey, formsKey]);

  // 新出現的表單：捲到那張卡片（第一次進聊天室就有的不捲，讓學生先看關卡說明）
  useEffect(() => {
    const ids = forms.flatMap((f) => f.data.pending.map((p) => `${p.id}:${p.attempt_id ?? ""}`));
    const fresh = ids.filter((id) => !seenForms.current.has(id));
    const firstLoad = seenForms.current.size === 0 && !lastEvaluated;
    ids.forEach((id) => seenForms.current.add(id));
    if (fresh.length && !firstLoad) {
      const el = document.getElementById(`form-${fresh[0].split(":")[0]}`);
      setTimeout(() => el?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    }
  }, [forms, lastEvaluated]);

  if (error) return <div style={box}><p style={{ margin: 0, fontSize: "13px", color: A.bad }}>{error}</p></div>;
  if (!data) return <div style={box}><p style={{ margin: 0, fontSize: "13px", color: A.muted }}>聊天室載入中…</p></div>;
  if (!data.room) return <div style={box}><p style={{ margin: 0, fontSize: "13px", color: A.muted }}>這個模組還沒有任何階段。</p></div>;

  const stageTitle = new Map(data.stages.map((s) => [s.step_id, `${s.step_order}. ${s.step_title}`]));
  const firstForm = forms.find((f) => f.stepId === data.room!.step_id)?.data.pending[0];
  const formCards = forms.flatMap((f) =>
    f.data.pending.map((form) => (
      <FormCard
        key={`${form.id}:${form.attempt_id ?? ""}`}
        form={form}
        stepId={f.stepId}
        stageLabel={f.stepId !== data.room!.step_id ? stageTitle.get(f.stepId) : undefined}
        onDone={() => {
          setFormsKey((k) => k + 1);
          onFinished();
          // 填了才算完成的表單：填完讓後端決定是不是進到下一階段
          if (form.gate === "completion" && f.stepId === data.room!.step_id) setAdvanceFrom((prev) => ({ stepId: f.stepId, n: (prev?.n ?? 0) + 1 }));
        }}
      />
    ))
  );

  const passedRequired = data.stages.filter((s) => s.is_required && s.passed).length;
  const required = data.stages.filter((s) => s.is_required).length;

  const header = (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "14px 16px", borderRadius: "6px", backgroundColor: A.card, border: `1px solid ${A.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px", flexWrap: "wrap" }}>
        <span style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700 }}>模組聊天室・{data.module_title}</span>
        <span style={{ fontSize: "12px", color: A.muted }}>每則訊息由一個機器人回答，打 @名稱 可以指定</span>
      </div>
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
        {data.stages.map((s) => {
          const current = s.step_id === data.room!.step_id;
          return (
            <button
              key={s.step_id}
              type="button"
              disabled={s.locked || current}
              onClick={() => onStageChange(s.step_id, true)}
              title={s.locked ? `請先通過「${s.locked_by}」` : s.passed ? "已通過，可以回去看或再練習" : undefined}
              style={stageChip(current, s.passed, s.locked)}
            >
              {s.passed ? "✓ " : s.locked ? "未解鎖・" : ""}
              {s.step_order}. {s.step_title}
              {!s.is_required && <span style={{ opacity: 0.7 }}>（選修）</span>}
            </button>
          );
        })}
      </div>
      {required > 0 && (
        <div style={{ height: "8px", borderRadius: "9999px", backgroundColor: A.line, overflow: "hidden" }}>
          <div style={{ width: `${(passedRequired / required) * 100}%`, height: "100%", borderRadius: "9999px", backgroundColor: A.brand }} />
        </div>
      )}
      <div style={{ fontSize: "12px", color: data.completed ? A.primary : A.muted }}>
        {data.completed
          ? "✓ 這個模組的必修階段都通過了"
          : `必修階段 ${passedRequired} / ${required} 通過`}
        {data.stages.find((s) => s.step_id === data.room!.step_id)?.form_pending && (
          <>
            ・這個階段還有表單要填，填完才算通過
            {firstForm && (
              <button
                type="button"
                onClick={() => document.getElementById(`form-${firstForm.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                style={{ marginLeft: "8px", padding: 0, border: "none", background: "none", color: A.primary, fontSize: "12px", fontWeight: 700, textDecoration: "underline", cursor: "pointer" }}
              >
                去填寫
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <ChatRoom
      key={data.room.step_id}
      room={data.room}
      messages={data.messages}
      stages={data.stages}
      header={header}
      afterItems={formCards.length ? formCards : undefined}
      lockedSteps={forms.filter((f) => f.data.feedback_locked).map((f) => f.stepId)}
      sessionId={sessionId}
      disabledReason={disabledReason}
      footnote={footnote}
      onEvaluationStart={onEvaluationStart}
      onEvaluationEvent={onEvaluationEvent}
      onFinished={(evaluated) => {
        onFinished();
        if (evaluated) {
          setLastEvaluated(data.room!.step_id);
          setFormsKey((k) => k + 1);
        }
        if (evaluated) setAdvanceFrom((prev) => ({ stepId: data.room!.step_id, n: (prev?.n ?? 0) + 1 }));
      }}
    />
  );
}

const box: React.CSSProperties = {
  backgroundColor: A.card,
  borderRadius: "6px",
  padding: "16px",
  border: `1px solid ${A.line}`,
};

function stageChip(current: boolean, passed: boolean, locked: boolean): React.CSSProperties {
  // 方案 A 的階段條：目前＝主色淡底＋主色字；已通過＝主色字；鎖住＝停用色
  return {
    padding: "4px 12px",
    fontSize: "12px",
    borderRadius: "6px",
    border: `1px solid ${current ? A.primary : A.line}`,
    backgroundColor: current ? A.primarySoft : A.page,
    color: locked ? A.faint : passed || current ? A.primary : A.muted,
    fontWeight: current ? 700 : 400,
    cursor: locked || current ? "default" : "pointer",
  };
}
