'use client'

// 建立／編輯機器人時，以「測試學生」身分即時預覽（#92，需求說明書 BLD-001、建構器第 8 項）
// 用的是表單上「還沒儲存」的設定：改完評分規準、提示或指令，馬上送一段作答試試看
//   作答評分：POST /api/teacher/tools/preview（SSE，事件和學生送出作答同一套，共用 RunResultCard 顯示）
//   聊天室對話：POST /api/teacher/tools/preview/chat（JSON，回這支機器人的一則回覆）
// 預覽不留下作答紀錄、不扣次數，不出現在學習監控、複核與匯出；AI 費用仍會記錄（access_mode = preview）
// 前幾次的結果（preview_done.record）留在這裡，下一次一起送回去，模擬「第幾次作答、已用幾則提示、上次分數」
// 版面：寬螢幕固定在表單右邊；窄螢幕收成右下角的按鈕，點開是從右邊滑出的面板

import { useEffect, useRef, useState } from 'react'
import { ApiError, apiFetch, streamSSE } from '@/utils/api'
import { BotTurn, EMPTY_RUN, RunResultCard, StudentTurn, applyRunEvent, type RunState } from '../../student/modules/RunResult'
import { A, TITLE_FONT } from '../../theme'

// 和 POST /api/teacher/tools/preview 的 tool 欄位一致（docs/api.md）
export interface PreviewToolBody {
  tool_id?: string
  title: string
  system_prompt: string
  role_instruction: string
  teaching_strategy: Record<string, unknown>
  rubric_criteria: Record<string, unknown>[]
  scale_type: string
  error_taxonomy: Record<string, unknown>[]
}

type PreviewRecord = { total_score: number | null; dimension_scores: unknown[]; hint_level: number | null }
type SubmitItem = { kind: 'answer'; text: string; hint: boolean } | { kind: 'result'; run: RunState; attempt: number }
type ChatItem = { role: 'student' | 'bot'; content: string }

const MAX_ANSWER_CHARS = 5000
const MAX_HISTORY = 20
const MAX_CHAT_TURNS = 40

const PASS_MODES = [
  { value: 'score', label: '分數達門檻才通過' },
  { value: 'complete', label: '送出即通過' },
  { value: 'teacher_review', label: '老師複核後通過' },
] as const

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'PII_DETECTED') {
      const types = (err.detail as { detected_types?: string[] })?.detected_types ?? []
      return `${err.message}${types.length ? `（偵測到：${types.join('、')}）` : ''}`
    }
    if (err.status === 401) return '登入已過期，請重新登入後再試。'
    if (err.status === 422) return `表單還有欄位沒填好：${err.message}`
    return err.message
  }
  return '連不到後端，請確認 FastAPI 已啟動後再試一次。'
}

const tabBtn = (active: boolean): React.CSSProperties => ({
  flex: 1,
  padding: '9px 0',
  border: 'none',
  borderBottom: `2px solid ${active ? A.primary : 'transparent'}`,
  background: 'none',
  color: active ? A.primary : A.ink2,
  fontSize: '14px',
  fontWeight: 700,
  cursor: 'pointer',
})

const small: React.CSSProperties = {
  minHeight: '32px',
  padding: '0 10px',
  borderRadius: '6px',
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: '13px',
}

export default function ToolPreview({ getTool, botName }: { getTool: () => PreviewToolBody; botName: string }) {
  const [open, setOpen] = useState(false) // 只有窄螢幕用得到（寬螢幕一直顯示）
  const [mode, setMode] = useState<'submit' | 'chat'>('submit')

  // 作答評分
  const [passScore, setPassScore] = useState(75)
  const [passMode, setPassMode] = useState<(typeof PASS_MODES)[number]['value']>('score')
  const [items, setItems] = useState<SubmitItem[]>([])
  const [history, setHistory] = useState<PreviewRecord[]>([])
  const [run, setRun] = useState<RunState | null>(null)

  // 聊天室對話
  const [chat, setChat] = useState<ChatItem[]>([])

  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  const name = botName.trim() || '測試機器人'
  const progress = items.length + (run ? run.dimensions.length + (run.score ? 1 : 0) + (run.feedback ? 1 : 0) + (run.hint ? 1 : 0) : 0) + chat.length
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [progress, busy])

  // 窄螢幕打開面板時按 Esc 關掉
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const reset = () => {
    setItems([])
    setHistory([])
    setRun(null)
    setChat([])
    setNotice('')
  }

  const sendAnswer = async (requestHint: boolean) => {
    const text = draft.trim()
    if (!text || busy) return
    setBusy(true)
    setNotice('')
    const attempt = history.length + 1
    const prevRun = run
    // 上一次的結果收進對話，這次的作答接在後面
    setItems((prev) => [...prev, ...(run ? [{ kind: 'result' as const, run, attempt: attempt - 1 }] : []), { kind: 'answer', text, hint: requestHint }])
    setRun({ ...EMPTY_RUN })
    setDraft('')
    let record: PreviewRecord | null = null
    try {
      await streamSSE(
        '/api/teacher/tools/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            tool: getTool(),
            content: text,
            pass_score: passScore,
            pass_mode: passMode,
            request_hint: requestHint,
            history: history.slice(-MAX_HISTORY),
          }),
        },
        (event, data) => {
          if (event === 'preview_done') record = (data.record as PreviewRecord) ?? null
          else setRun((prev) => applyRunEvent(prev ?? EMPTY_RUN, event, data))
        },
      )
      if (record) setHistory((prev) => [...prev, record as PreviewRecord])
    } catch (err) {
      // 沒送出去（個資、欄位沒填好…）：拿掉剛剛的作答、上一次的結果放回原位，內容放回輸入框
      setNotice(errorText(err))
      setItems((prev) => prev.slice(0, prevRun ? -2 : -1))
      setRun(prevRun)
      setDraft((cur) => cur || text)
    } finally {
      setBusy(false)
    }
  }

  const sendChat = async () => {
    const text = draft.trim()
    if (!text || busy) return
    setBusy(true)
    setNotice('')
    const before = chat.slice(-MAX_CHAT_TURNS)
    setChat((prev) => [...prev, { role: 'student', content: text }])
    setDraft('')
    try {
      const res = await apiFetch<{ data: { reply: string; bot_name: string } }>('/api/teacher/tools/preview/chat', {
        method: 'POST',
        body: JSON.stringify({ tool: getTool(), message: text, history: before }),
      })
      setChat((prev) => [...prev, { role: 'bot', content: res.data.reply }])
    } catch (err) {
      setNotice(errorText(err))
      setChat((prev) => prev.slice(0, -1))
      setDraft((cur) => cur || text)
    } finally {
      setBusy(false)
    }
  }

  const send = () => (mode === 'submit' ? sendAnswer(false) : sendChat())
  const empty = mode === 'submit' ? items.length === 0 && !run : chat.length === 0

  return (
    <>
      {/* 窄螢幕：右下角的按鈕 */}
      <button type="button" className="tp-fab" onClick={() => setOpen(true)} aria-expanded={open}>
        試用這個機器人
      </button>
      {open && <div className="tp-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />}

      <aside className={`tp-panel${open ? ' tp-open' : ''}`} aria-label="測試預覽">
        <div style={{ padding: '14px 16px 0', borderBottom: `1px solid ${A.line}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontFamily: TITLE_FONT, fontSize: '16px', fontWeight: 700, margin: 0 }}>測試預覽</h2>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button type="button" onClick={reset} disabled={busy || empty} style={{ ...small, cursor: busy || empty ? 'default' : 'pointer', opacity: busy || empty ? 0.5 : 1 }}>
                重新開始
              </button>
              <button type="button" className="tp-close" onClick={() => setOpen(false)} style={{ ...small, cursor: 'pointer' }}>
                關閉
              </button>
            </div>
          </div>
          <p style={{ margin: '4px 0 8px', fontSize: '12px', color: A.muted, lineHeight: 1.6 }}>
            用表單上目前的設定（還沒儲存也可以），以測試學生的身分試試看。不會留下作答紀錄、不扣次數，AI 費用仍會記錄。
          </p>
          <div role="tablist" style={{ display: 'flex' }}>
            <button type="button" role="tab" aria-selected={mode === 'submit'} onClick={() => setMode('submit')} style={tabBtn(mode === 'submit')}>
              作答評分
            </button>
            <button type="button" role="tab" aria-selected={mode === 'chat'} onClick={() => setMode('chat')} style={tabBtn(mode === 'chat')}>
              聊天室對話
            </button>
          </div>
        </div>

        {mode === 'submit' && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center', padding: '10px 16px', borderBottom: `1px solid ${A.line}`, fontSize: '13px', color: A.ink2 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              通過分數
              <input
                type="number"
                min={0}
                max={100}
                value={passScore}
                onChange={(e) => setPassScore(Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))))}
                style={{ ...small, width: '64px' }}
              />
            </label>
            <select value={passMode} onChange={(e) => setPassMode(e.target.value as typeof passMode)} aria-label="通過方式" style={small}>
              {PASS_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            {history.length > 0 && <span style={{ color: A.muted }}>已試 {history.length} 次</span>}
          </div>
        )}

        {/* 對話 */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {empty && (
            <p style={{ margin: 0, fontSize: '13px', color: A.muted, lineHeight: 1.7 }}>
              {mode === 'submit'
                ? '貼一段學生可能寫的作答，看看 AI 怎麼評分、回饋和給提示。連續送出會當成同一位學生的第 2、3 次作答，可以試分層提示；按「重新開始」換一位新學生。'
                : '用學生的口吻傳一則訊息，看看這支機器人在聊天室裡怎麼回。這裡只試這一支機器人，不會查課程教材；整間聊天室要放進模組後再試。'}
            </p>
          )}

          {mode === 'submit' &&
            items.map((it, i) =>
              it.kind === 'answer' ? (
                <StudentTurn key={i} label={it.hint ? '測試學生（要提示）' : '測試學生'}>
                  {it.text}
                </StudentTurn>
              ) : (
                <BotTurn key={i} name={name} note={`第 ${it.attempt} 次`} tone="warning">
                  <RunResultCard run={it.run} />
                </BotTurn>
              ),
            )}
          {mode === 'submit' && run && (
            <BotTurn name={name} note={`第 ${history.length + (busy ? 1 : 0)} 次`} tone="warning">
              <RunResultCard run={run} streaming={busy} />
              {busy && !run.score && !run.feedback && !run.hint && !run.escalation && !run.failure && (
                <p style={{ margin: '6px 0 0', fontSize: '13px', color: A.muted }}>AI 評分中…</p>
              )}
            </BotTurn>
          )}

          {mode === 'chat' &&
            chat.map((c, i) =>
              c.role === 'student' ? (
                <StudentTurn key={i} label="測試學生">
                  {c.content}
                </StudentTurn>
              ) : (
                <BotTurn key={i} name={name}>
                  <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.7, whiteSpace: 'pre-wrap', color: A.ink }}>{c.content}</p>
                </BotTurn>
              ),
            )}
          {mode === 'chat' && busy && (
            <BotTurn name={name}>
              <p style={{ margin: 0, fontSize: '13px', color: A.muted }}>回覆中…</p>
            </BotTurn>
          )}
          <div ref={endRef} />
        </div>

        {/* 輸入框 */}
        <div style={{ padding: '12px 16px 14px', borderTop: `1px solid ${A.line}` }}>
          {notice && (
            <p role="alert" style={{ margin: '0 0 8px', padding: '8px 12px', borderRadius: '6px', fontSize: '13px', lineHeight: 1.6, color: A.ink, backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>
              {notice}
            </p>
          )}
          <textarea
            rows={mode === 'submit' ? 4 : 2}
            maxLength={MAX_ANSWER_CHARS}
            value={draft}
            placeholder={mode === 'submit' ? '測試學生的作答…（Ctrl／⌘ + Enter 送出）' : '傳一則訊息…（Enter 送出、Shift + Enter 換行）'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (mode === 'chat' ? e.key === 'Enter' && !e.shiftKey : e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                send()
              }
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '10px 12px',
              borderRadius: '8px',
              border: `1px solid ${A.line}`,
              backgroundColor: A.input,
              color: A.ink,
              fontSize: '14px',
              lineHeight: 1.6,
              resize: 'vertical',
              fontFamily: 'inherit',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
            {mode === 'submit' && (
              <button
                type="button"
                onClick={() => sendAnswer(true)}
                disabled={busy || !draft.trim()}
                title="模擬學生按「我需要提示」：有設定「學生按了才給」的提示時，會給下一層"
                style={{ ...small, minHeight: '36px', cursor: busy || !draft.trim() ? 'default' : 'pointer', opacity: busy || !draft.trim() ? 0.5 : 1 }}
              >
                送出並要提示
              </button>
            )}
            <button
              type="button"
              onClick={send}
              disabled={busy || !draft.trim()}
              style={{
                minHeight: '36px',
                padding: '0 16px',
                borderRadius: '6px',
                border: 'none',
                backgroundColor: A.primary,
                color: A.onPrimary,
                fontSize: '13px',
                fontWeight: 700,
                cursor: busy || !draft.trim() ? 'default' : 'pointer',
                opacity: busy || !draft.trim() ? 0.5 : 1,
              }}
            >
              {busy ? '處理中…' : mode === 'submit' ? '送出作答' : '傳送'}
            </button>
          </div>
        </div>
      </aside>

      <style>{`
        .tp-panel {
          display: flex; flex-direction: column; min-width: 0;
          position: sticky; top: 16px; height: calc(100vh - 100px); min-height: 520px;
          background-color: ${A.card}; border: 1px solid ${A.line}; border-radius: 8px; overflow: hidden;
        }
        .tp-fab, .tp-close, .tp-backdrop { display: none; }
        @media (max-width: 1179px) {
          .tp-panel {
            position: fixed; top: 0; right: 0; bottom: 0; height: auto; width: min(480px, 100vw); z-index: 60;
            border-radius: 0; border-width: 0 0 0 1px; transform: translateX(100%); transition: transform 0.2s; visibility: hidden;
          }
          .tp-panel.tp-open { transform: none; visibility: visible; }
          .tp-close { display: inline-block; }
          .tp-backdrop { display: block; position: fixed; inset: 0; z-index: 59; background-color: ${A.overlay}; }
          .tp-fab {
            display: block; position: fixed; right: 20px; bottom: 20px; z-index: 50;
            padding: 12px 18px; border-radius: 9999px; border: none; cursor: pointer;
            background-color: ${A.primary}; color: ${A.onPrimary}; font-size: 14px; font-weight: 700;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
          }
        }
      `}</style>
    </>
  )
}
