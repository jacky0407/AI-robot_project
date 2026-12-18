'use client'

// 機器人的表單與質性反思（#111，後端 #80：backend/api/forms.py、core/tool_forms.py、docs/api.md 五之五）
// 每支機器人有自己的表單（前後測、反思、研究問卷）；表單另外存，不跟著「儲存為新版本」
//   GET    /api/teacher/tools/:tool_id/forms      清單（每份附 response_count；can_edit = false 時只能看）
//   POST   /api/teacher/tools/:tool_id/forms      新增
//   PUT    /api/teacher/forms/:form_id            修改 → 產生新版本（舊填答保留原題目）
//   DELETE /api/teacher/forms/:form_id            停用（不刪資料）
//   POST   /api/teacher/forms/:form_id/release    教師發布／收回（{released: false}）
//   GET    /api/teacher/forms/:form_id/responses  看填答（依版本分開）
// 樣式：方案 A；放在建立機器人頁（ToolForm）最下面，只有已建立的機器人才有

import { useCallback, useEffect, useState } from 'react'
import { ApiError, apiFetch } from '@/utils/api'
import { input, panel, smallBtn } from '../courses/shared'
import { A, TITLE_FONT } from '../../theme'

type QType = 'single' | 'multi' | 'scale' | 'short' | 'long'
type Timing = 'pre_practice' | 'post_practice' | 'after_feedback' | 'post_revision' | 'every_n_attempts' | 'teacher_release'
type Gate = 'none' | 'completion' | 'full_feedback'

interface Question {
  id?: string
  type: QType
  label: string
  help?: string
  required: boolean
  allow_na: boolean
  options?: string[]
  min?: number
  max?: number
  min_label?: string
  max_label?: string
}

interface ToolFormRow {
  id: string
  form_key: string
  title: string
  description: string
  trigger_timing: Timing
  trigger_every_n: number | null
  released_at: string | null
  is_required: boolean
  gate: Gate
  schema_json: { questions: Question[] }
  version: number
  is_active: boolean
  response_count: number
  updated_at?: string
}

interface ResponseRow {
  id: string
  form_id: string
  form_version: number
  student_name: string
  submitted_at: string
  skipped: boolean
  timing: string
  ai_total_score: number | null
  responses: { answers?: Record<string, unknown>; na?: string[] }
}

const TYPE_LABEL: Record<QType, string> = { single: '單選', multi: '複選', scale: '量尺', short: '簡答', long: '長文字' }
const TIMING_LABEL: Record<Timing, string> = {
  pre_practice: '練習前',
  post_practice: '結束後（這一關通過後）',
  after_feedback: '看完回饋後（每次作答）',
  post_revision: '修正後（第 2 次以後的作答）',
  every_n_attempts: '每 N 次作答',
  teacher_release: '教師發布後',
}
const GATE_LABEL: Record<Gate, string> = {
  none: '不影響進度',
  completion: '填了這一關才算完成',
  full_feedback: '填了才顯示完整回饋',
}
const MAX_QUESTIONS = 30

const hint: React.CSSProperties = { margin: 0, fontSize: '12px', color: A.muted, lineHeight: 1.6 }
const label: React.CSSProperties = { display: 'block', fontSize: '13px', fontWeight: 700, color: A.ink2, marginBottom: '4px' }
const check: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: A.ink2, cursor: 'pointer' }
const item: React.CSSProperties = { padding: '14px', borderRadius: '6px', border: `1px solid ${A.line}`, backgroundColor: A.page }
const primary: React.CSSProperties = { padding: '8px 18px', borderRadius: '8px', border: 'none', backgroundColor: A.primary, color: A.onPrimary, fontSize: '13px', fontWeight: 700, cursor: 'pointer' }
const tag = (color: string, bg: string): React.CSSProperties => ({ fontSize: '12px', padding: '1px 9px', borderRadius: '9999px', color, backgroundColor: bg, whiteSpace: 'nowrap' })

const errText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

function newQuestion(type: QType = 'long'): Question {
  return {
    type,
    label: '',
    help: '',
    required: false,
    allow_na: false,
    ...(type === 'single' || type === 'multi' ? { options: ['', ''] } : {}),
    ...(type === 'scale' ? { min: 1, max: 5, min_label: '', max_label: '' } : {}),
  }
}

type Draft = {
  title: string
  description: string
  trigger_timing: Timing
  trigger_every_n: number
  is_required: boolean
  gate: Gate
  questions: Question[]
}

const emptyDraft = (): Draft => ({
  title: '',
  description: '',
  trigger_timing: 'after_feedback',
  trigger_every_n: 2,
  is_required: false,
  gate: 'none',
  questions: [{ ...newQuestion('long'), label: '' }],
})

const toDraft = (f: ToolFormRow): Draft => ({
  title: f.title,
  description: f.description ?? '',
  trigger_timing: f.trigger_timing,
  trigger_every_n: f.trigger_every_n ?? 2,
  is_required: f.is_required,
  gate: f.gate,
  questions: (f.schema_json?.questions ?? []).map((q) => ({ ...q, options: q.options ? [...q.options] : undefined })),
})

function summary(f: ToolFormRow): string {
  const timing = f.trigger_timing === 'every_n_attempts' ? `每 ${f.trigger_every_n} 次作答` : TIMING_LABEL[f.trigger_timing].replace(/（.*）/, '')
  return `${timing}・${f.schema_json?.questions?.length ?? 0} 題・${f.is_required ? '必填' : '可略過'}・${GATE_LABEL[f.gate]}`
}

export default function ToolForms({ toolId }: { toolId: string }) {
  const [forms, setForms] = useState<ToolFormRow[] | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  // 編輯中：'new' 或表單 id
  const [editing, setEditing] = useState<string | null>(null)
  const [viewing, setViewing] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(
    () =>
      apiFetch<{ data: ToolFormRow[]; can_edit: boolean }>(`/api/teacher/tools/${encodeURIComponent(toolId)}/forms`).then(
        (res) => {
          setForms(res.data)
          setCanEdit(res.can_edit)
          setError('')
        },
        (err) => {
          setForms([])
          setError(err instanceof ApiError && err.status === 503 ? '表單功能還沒啟用（資料庫需要執行 migration 029）。' : errText(err, '讀不到表單，請確認後端已啟動'))
        },
      ),
    [toolId],
  )

  useEffect(() => {
    load()
  }, [load])

  const release = async (f: ToolFormRow, released: boolean) => {
    setBusy(f.id)
    setMessage('')
    try {
      await apiFetch(`/api/teacher/forms/${f.id}/release`, { method: 'POST', body: JSON.stringify({ released }) })
      setMessage(released ? `已發布「${f.title}」，學生下次進到這一關就會看到。` : `已收回「${f.title}」。`)
      await load()
    } catch (err) {
      setError(errText(err, '發布失敗'))
    } finally {
      setBusy(null)
    }
  }

  const disable = async (f: ToolFormRow) => {
    if (!window.confirm(`停用「${f.title}」？\n學生之後不會再看到這份表單；已經收到的 ${f.response_count} 筆填答會保留，也還能匯出。`)) return
    setBusy(f.id)
    setMessage('')
    try {
      await apiFetch(`/api/teacher/forms/${f.id}`, { method: 'DELETE' })
      setMessage(`已停用「${f.title}」。`)
      if (viewing === f.id) setViewing(null)
      await load()
    } catch (err) {
      setError(errText(err, '停用失敗'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section style={panel} id="tool-forms">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '14px', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: '220px' }}>
          <h2 style={{ fontFamily: TITLE_FONT, fontSize: '15px', fontWeight: 700, margin: '0 0 4px' }}>表單與反思</h2>
          <p style={hint}>這支機器人自己的前後測、反思或研究問卷，在聊天室裡跳出來給學生填。表單另外存，不用按上面的「儲存」。</p>
        </div>
        {canEdit && editing === null && (forms?.length ?? 0) < 20 && (
          <button type="button" onClick={() => { setEditing('new'); setMessage('') }} style={smallBtn}>
            ＋ 新增表單
          </button>
        )}
      </div>

      {error && <p role="alert" style={{ margin: '0 0 10px', fontSize: '13px', color: A.bad }}>{error}</p>}
      {message && <p role="status" style={{ margin: '0 0 10px', fontSize: '13px', color: A.primary }}>{message}</p>}
      {forms === null && <p style={hint}>載入中…</p>}
      {forms && !canEdit && forms.length > 0 && <p style={{ ...hint, marginBottom: '10px' }}>只有建立這支機器人的老師或教授可以修改表單，你可以看題目與填答。</p>}

      {editing === 'new' && (
        <FormEditor
          toolId={toolId}
          onCancel={() => setEditing(null)}
          onSaved={(title) => {
            setEditing(null)
            setMessage(`已新增「${title}」。`)
            load()
          }}
        />
      )}

      {forms && forms.length === 0 && editing !== 'new' && !error && (
        <p style={hint}>還沒有表單。{canEdit ? '按「新增表單」建立第一份，例如「看完回饋後」的反思。' : ''}</p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {forms?.map((f) =>
          editing === f.id ? (
            <FormEditor
              key={f.id}
              toolId={toolId}
              form={f}
              onCancel={() => setEditing(null)}
              onSaved={(title) => {
                setEditing(null)
                setMessage(`已儲存「${title}」為第 ${f.version + 1} 版。`)
                load()
              }}
            />
          ) : (
            <div key={f.id} style={item}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: '200px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <b style={{ fontSize: '14px' }}>{f.title}</b>
                    <span style={{ fontSize: '12px', color: A.muted }}>第 {f.version} 版</span>
                    {f.trigger_timing === 'teacher_release' &&
                      (f.released_at ? <span style={tag(A.primary, A.primarySoft)}>已發布</span> : <span style={tag(A.muted, A.card)}>還沒發布</span>)}
                  </div>
                  <div style={{ fontSize: '12px', color: A.ink2, marginTop: '4px' }}>{summary(f)}</div>
                  <div style={{ fontSize: '12px', color: A.muted, marginTop: '2px' }}>學生填答 {f.response_count} 筆</div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setViewing(viewing === f.id ? null : f.id)} style={smallBtn} aria-expanded={viewing === f.id}>
                    {viewing === f.id ? '收起填答' : '看填答'}
                  </button>
                  {canEdit && f.trigger_timing === 'teacher_release' && (
                    <button type="button" disabled={busy === f.id} onClick={() => release(f, !f.released_at)} style={f.released_at ? smallBtn : { ...smallBtn, borderColor: A.primary, color: A.primary, fontWeight: 700 }}>
                      {f.released_at ? '收回' : '發布'}
                    </button>
                  )}
                  {canEdit && (
                    <>
                      <button type="button" disabled={editing !== null} onClick={() => { setEditing(f.id); setMessage('') }} style={smallBtn}>
                        修改
                      </button>
                      <button type="button" disabled={busy === f.id} onClick={() => disable(f)} style={{ ...smallBtn, color: A.bad }}>
                        停用
                      </button>
                    </>
                  )}
                </div>
              </div>
              {viewing === f.id && <Responses formId={f.id} />}
            </div>
          ),
        )}
      </div>
    </section>
  )
}

// ─── 新增／修改 ───

function FormEditor({ toolId, form, onCancel, onSaved }: { toolId: string; form?: ToolFormRow; onCancel: () => void; onSaved: (title: string) => void }) {
  const [draft, setDraft] = useState<Draft>(() => (form ? toDraft(form) : emptyDraft()))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const setQ = (i: number, patch: Partial<Question>) => setDraft((d) => ({ ...d, questions: d.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) }))
  const moveQ = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      const qs = [...d.questions]
      const j = i + dir
      if (j < 0 || j >= qs.length) return d
      ;[qs[i], qs[j]] = [qs[j], qs[i]]
      return { ...d, questions: qs }
    })

  const changeType = (i: number, type: QType) =>
    setDraft((d) => ({
      ...d,
      questions: d.questions.map((q, j) => {
        if (j !== i) return q
        const base = newQuestion(type)
        // 保留題目文字、說明、必答、不適用；選項與量尺依新題型重設（選項題之間互換保留選項）
        return {
          ...base,
          id: q.id,
          label: q.label,
          help: q.help,
          required: q.required,
          allow_na: q.allow_na,
          ...((type === 'single' || type === 'multi') && q.options ? { options: q.options } : {}),
        }
      }),
    }))

  const save = async () => {
    setError('')
    if (!draft.title.trim()) return setError('請填表單名稱')
    const bad = draft.questions.findIndex((q) => !q.label.trim())
    if (bad >= 0) return setError(`第 ${bad + 1} 題沒有題目文字`)
    const questions = draft.questions.map((q) => {
      const out: Question = { ...q, label: q.label.trim(), help: (q.help ?? '').trim() }
      if (q.type === 'single' || q.type === 'multi') out.options = (q.options ?? []).map((o) => o.trim()).filter(Boolean)
      else delete out.options
      if (q.type !== 'scale') {
        delete out.min
        delete out.max
        delete out.min_label
        delete out.max_label
      }
      return out
    })
    const fewOptions = questions.findIndex((q) => (q.type === 'single' || q.type === 'multi') && (q.options?.length ?? 0) < 2)
    if (fewOptions >= 0) return setError(`第 ${fewOptions + 1} 題至少要有兩個選項`)

    setSaving(true)
    try {
      const body = JSON.stringify({
        title: draft.title.trim(),
        description: draft.description.trim(),
        trigger_timing: draft.trigger_timing,
        trigger_every_n: draft.trigger_timing === 'every_n_attempts' ? draft.trigger_every_n : null,
        is_required: draft.is_required,
        gate: draft.gate,
        questions,
      })
      if (form) await apiFetch(`/api/teacher/forms/${form.id}`, { method: 'PUT', body })
      else await apiFetch(`/api/teacher/tools/${encodeURIComponent(toolId)}/forms`, { method: 'POST', body })
      onSaved(draft.title.trim())
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'FORM_NOT_CURRENT' ? '這份表單剛被改過，請按「取消」重新整理後再改。' : errText(err, '儲存失敗'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ ...item, borderColor: A.primary, display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '10px' }}>
      <div style={{ fontFamily: TITLE_FONT, fontSize: '15px', fontWeight: 700 }}>{form ? `修改「${form.title}」` : '新增表單'}</div>
      {form && form.response_count > 0 && (
        <p style={{ margin: 0, padding: '8px 12px', borderRadius: '6px', fontSize: '13px', lineHeight: 1.6, color: A.ink, backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>
          已有 {form.response_count} 筆填答。存檔會變成第 {form.version + 1} 版，舊的填答保留原本的題目與選項；已經填過的學生不會再填一次。
        </p>
      )}

      <div className="tfm-grid">
        <div>
          <label style={label}>表單名稱</label>
          <input value={draft.title} maxLength={100} onChange={(e) => set('title', e.target.value)} placeholder="例如：練習後反思" style={input} />
        </div>
        <div>
          <label style={label}>出現時點</label>
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <select value={draft.trigger_timing} onChange={(e) => set('trigger_timing', e.target.value as Timing)} style={input}>
              {(Object.keys(TIMING_LABEL) as Timing[]).map((t) => (
                <option key={t} value={t}>
                  {TIMING_LABEL[t]}
                </option>
              ))}
            </select>
            {draft.trigger_timing === 'every_n_attempts' && (
              <label style={{ ...check, whiteSpace: 'nowrap' }}>
                N＝
                <input type="number" min={1} max={100} value={draft.trigger_every_n} onChange={(e) => set('trigger_every_n', Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))))} style={{ ...input, width: '64px' }} />
              </label>
            )}
          </div>
        </div>
      </div>

      <div>
        <label style={label}>說明（選填）</label>
        <textarea rows={2} maxLength={1000} value={draft.description} onChange={(e) => set('description', e.target.value)} placeholder="學生在表單最上面會看到這段話" style={{ ...input, resize: 'vertical', fontFamily: 'inherit' }} />
      </div>

      <div className="tfm-grid">
        <div>
          <label style={label}>填答規則</label>
          <select value={draft.gate} onChange={(e) => set('gate', e.target.value as Gate)} style={input}>
            {(Object.keys(GATE_LABEL) as Gate[]).map((g) => (
              <option key={g} value={g}>
                {GATE_LABEL[g]}
              </option>
            ))}
          </select>
          <p style={{ ...hint, marginTop: '4px' }}>
            {draft.gate === 'completion'
              ? '學生要填答（略過不算）這一關才算通過。'
              : draft.gate === 'full_feedback'
                ? '填答前，評分只顯示總分，填完才顯示逐項評分與回饋。'
                : '填不填都不影響進度。'}
          </p>
        </div>
        <div>
          <label style={label}>必填</label>
          <label style={check}>
            <input type="checkbox" checked={draft.is_required} onChange={(e) => set('is_required', e.target.checked)} />
            學生不能略過
          </label>
          <p style={{ ...hint, marginTop: '4px' }}>沒勾的話學生可以按「略過」，也會留下一筆紀錄。</p>
        </div>
      </div>

      <div>
        <div style={{ ...label, marginBottom: '8px' }}>題目（{draft.questions.length} / {MAX_QUESTIONS}）</div>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {draft.questions.map((q, i) => (
            <li key={i} style={{ padding: '12px', borderRadius: '6px', border: `1px solid ${A.line}`, backgroundColor: A.card, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                <b style={{ fontSize: '13px', minWidth: '28px' }}>{i + 1}.</b>
                <select value={q.type} onChange={(e) => changeType(i, e.target.value as QType)} aria-label={`第 ${i + 1} 題題型`} style={{ ...input, width: 'auto' }}>
                  {(Object.keys(TYPE_LABEL) as QType[]).map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABEL[t]}
                    </option>
                  ))}
                </select>
                <label style={check}>
                  <input type="checkbox" checked={q.required} onChange={(e) => setQ(i, { required: e.target.checked })} />
                  必答
                </label>
                <label style={check}>
                  <input type="checkbox" checked={q.allow_na} onChange={(e) => setQ(i, { allow_na: e.target.checked })} />
                  可選不適用
                </label>
                <span style={{ flex: 1 }} />
                <button type="button" onClick={() => moveQ(i, -1)} disabled={i === 0} aria-label="上移" style={{ ...smallBtn, padding: '3px 9px' }}>↑</button>
                <button type="button" onClick={() => moveQ(i, 1)} disabled={i === draft.questions.length - 1} aria-label="下移" style={{ ...smallBtn, padding: '3px 9px' }}>↓</button>
                <button
                  type="button"
                  onClick={() => set('questions', draft.questions.filter((_, j) => j !== i))}
                  disabled={draft.questions.length === 1}
                  style={{ ...smallBtn, padding: '3px 9px', fontSize: '12px', color: A.bad }}
                >
                  刪除
                </button>
              </div>
              <input value={q.label} maxLength={300} onChange={(e) => setQ(i, { label: e.target.value })} placeholder="題目，例如：這次的回饋中，你最想修改的是哪個部分？" aria-label={`第 ${i + 1} 題題目`} style={input} />
              <input value={q.help ?? ''} maxLength={300} onChange={(e) => setQ(i, { help: e.target.value })} placeholder="說明（選填，顯示在題目下方）" aria-label={`第 ${i + 1} 題說明`} style={{ ...input, fontSize: '13px' }} />

              {(q.type === 'single' || q.type === 'multi') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {(q.options ?? []).map((o, k) => (
                    <div key={k} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                      <span aria-hidden="true" style={{ color: A.muted, fontSize: '13px', width: '16px' }}>{q.type === 'single' ? '○' : '□'}</span>
                      <input
                        value={o}
                        maxLength={100}
                        onChange={(e) => setQ(i, { options: (q.options ?? []).map((x, m) => (m === k ? e.target.value : x)) })}
                        placeholder={`選項 ${k + 1}`}
                        aria-label={`第 ${i + 1} 題選項 ${k + 1}`}
                        style={{ ...input, fontSize: '13px' }}
                      />
                      <button
                        type="button"
                        onClick={() => setQ(i, { options: (q.options ?? []).filter((_, m) => m !== k) })}
                        disabled={(q.options ?? []).length <= 2}
                        aria-label={`刪除選項 ${k + 1}`}
                        style={{ ...smallBtn, padding: '3px 9px', fontSize: '12px' }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  {(q.options ?? []).length < 20 && (
                    <button type="button" onClick={() => setQ(i, { options: [...(q.options ?? []), ''] })} style={{ ...smallBtn, alignSelf: 'flex-start', fontSize: '12px' }}>
                      ＋ 選項
                    </button>
                  )}
                </div>
              )}

              {q.type === 'scale' && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', fontSize: '13px', color: A.ink2 }}>
                  <label style={check}>
                    從
                    <input type="number" min={0} max={9} value={q.min ?? 1} onChange={(e) => setQ(i, { min: Math.max(0, Math.min(9, Math.round(Number(e.target.value) || 0))) })} style={{ ...input, width: '56px' }} />
                  </label>
                  <input value={q.min_label ?? ''} maxLength={100} onChange={(e) => setQ(i, { min_label: e.target.value })} placeholder="例如：完全不同意" aria-label="最小值說明" style={{ ...input, width: '160px', fontSize: '13px' }} />
                  <label style={check}>
                    到
                    <input type="number" min={1} max={10} value={q.max ?? 5} onChange={(e) => setQ(i, { max: Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 1))) })} style={{ ...input, width: '56px' }} />
                  </label>
                  <input value={q.max_label ?? ''} maxLength={100} onChange={(e) => setQ(i, { max_label: e.target.value })} placeholder="例如：非常同意" aria-label="最大值說明" style={{ ...input, width: '160px', fontSize: '13px' }} />
                  {(q.min ?? 1) >= (q.max ?? 5) && <span style={{ color: A.warn }}>最小值要小於最大值</span>}
                </div>
              )}
              {(q.type === 'short' || q.type === 'long') && <p style={hint}>{q.type === 'short' ? '一行文字，200 字內' : '多行文字，5000 字內'}。學生填的內容會先檢查個資。</p>}
            </li>
          ))}
        </ol>
        {draft.questions.length < MAX_QUESTIONS && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}>
            {(Object.keys(TYPE_LABEL) as QType[]).map((t) => (
              <button key={t} type="button" onClick={() => set('questions', [...draft.questions, newQuestion(t)])} style={{ ...smallBtn, fontSize: '12px' }}>
                ＋ {TYPE_LABEL[t]}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p role="alert" style={{ margin: 0, fontSize: '13px', color: A.bad }}>{error}</p>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <button type="button" onClick={onCancel} disabled={saving} style={smallBtn}>
          取消
        </button>
        <button type="button" onClick={save} disabled={saving} style={{ ...primary, opacity: saving ? 0.6 : 1 }}>
          {saving ? '儲存中…' : form ? `儲存為第 ${form.version + 1} 版` : '新增表單'}
        </button>
      </div>
      <style>{`
        .tfm-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; }
        @media (max-width: 640px) { .tfm-grid { grid-template-columns: minmax(0, 1fr); } }
      `}</style>
    </div>
  )
}

// ─── 看填答（依版本分開） ───

function formatAnswer(q: Question, r: ResponseRow): string {
  if (r.responses?.na?.includes(q.id ?? '')) return '不適用'
  const v = r.responses?.answers?.[q.id ?? '']
  if (v === undefined || v === null || v === '') return '—'
  if (Array.isArray(v)) return v.join('、')
  return String(v)
}

function Responses({ formId }: { formId: string }) {
  const [data, setData] = useState<{ versions: ToolFormRow[]; responses: ResponseRow[] } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    apiFetch<{ data: { versions: ToolFormRow[]; responses: ResponseRow[] } }>(`/api/teacher/forms/${formId}/responses`).then(
      (res) => setData(res.data),
      (err) => setError(errText(err, '讀不到填答')),
    )
  }, [formId])

  if (error) return <p style={{ margin: '10px 0 0', fontSize: '13px', color: A.bad }}>{error}</p>
  if (!data) return <p style={{ ...hint, marginTop: '10px' }}>讀取填答中…</p>
  if (data.responses.length === 0) return <p style={{ ...hint, marginTop: '10px' }}>還沒有學生填答。老師自己在學生端試填的不會列在這裡。</p>

  // 新版本在上面
  const versions = [...data.versions].sort((a, b) => b.version - a.version).filter((v) => data.responses.some((r) => r.form_id === v.id))
  return (
    <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {versions.map((v) => {
        const rows = data.responses.filter((r) => r.form_id === v.id)
        const qs = v.schema_json?.questions ?? []
        const skipped = rows.filter((r) => r.skipped).length
        return (
          <div key={v.id}>
            <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
              第 {v.version} 版・{rows.length} 筆{skipped ? `（其中 ${skipped} 筆略過）` : ''}
            </div>
            <div style={{ overflowX: 'auto', border: `1px solid ${A.line}`, borderRadius: '6px', backgroundColor: A.card }}>
              <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: `${240 + qs.length * 180}px`, fontSize: '13px' }}>
                <thead>
                  <tr>
                    <th style={th}>學生</th>
                    <th style={th}>時間</th>
                    {qs.map((q, i) => (
                      <th key={q.id ?? i} style={th} title={q.label}>
                        {i + 1}. {q.label.length > 24 ? `${q.label.slice(0, 24)}…` : q.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td style={td}>
                        {r.student_name || '（未填姓名）'}
                        {r.ai_total_score != null && <div style={{ fontSize: '11px', color: A.muted }}>當時 AI {Math.round(r.ai_total_score)} 分</div>}
                      </td>
                      <td style={{ ...td, whiteSpace: 'nowrap', color: A.muted }}>{new Date(r.submitted_at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                      {r.skipped ? (
                        <td style={{ ...td, color: A.muted }} colSpan={qs.length || 1}>
                          略過
                        </td>
                      ) : (
                        qs.map((q, i) => (
                          <td key={q.id ?? i} style={{ ...td, whiteSpace: 'pre-wrap', color: formatAnswer(q, r) === '不適用' || formatAnswer(q, r) === '—' ? A.muted : A.ink }}>
                            {formatAnswer(q, r)}
                          </td>
                        ))
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      })}
      <p style={hint}>研究分析請用「資料匯出」的表單填答（會去識別化）。</p>
    </div>
  )
}

const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', borderBottom: `1px solid ${A.line}`, fontWeight: 700, color: A.ink2, backgroundColor: A.page, verticalAlign: 'bottom' }
const td: React.CSSProperties = { padding: '8px 10px', borderBottom: `1px solid ${A.line}`, verticalAlign: 'top', lineHeight: 1.6 }
