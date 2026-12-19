'use client'

// 機器人表單：建立（/admin/tools/new）與編輯（/admin/tools/[id]/edit）共用
// 後端：POST /api/teacher/tools、PATCH /api/teacher/tools/{id}（backend/api/teacher.py）
// 每次修改後端會把版本 + 1，舊版內容保留；已有作答時改評分規準，舊的評分不會重算
// 被多個模組使用時，儲存前逐個模組選「更新成新版」或「停在目前這一版」（#89，PATCH 的 update_modules）
// 評分規準可以從其他機器人或機器人範本匯入（#89）：GET /api/teacher/tools、GET /api/templates?kind=tool
// 最下面是這支機器人的參考檔（#137，ToolMaterials）與表單與反思（#111，ToolForms）
// 右邊是測試預覽（#92，ToolPreview）：用表單上還沒儲存的設定，以測試學生身分試作答、試聊天

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { apiFetch } from '@/utils/api'
import AdminHeader from '../courses/AdminHeader'
import { input, panel, smallBtn } from '../courses/shared'
import ToolForms from './ToolForms'
import ToolMaterials from './ToolMaterials'
import ToolPreview from './ToolPreview'
import { A, BODY_FONT, TITLE_FONT } from "../../theme";

// 允許額外欄位（例如教授自訂的 levels），編輯時原樣保留
interface RubricItem {
  dimension: string
  max_score: number
  description: string
  [key: string]: unknown
}

interface HintItem {
  content: string
  trigger: 'score_below_threshold' | 'student_request'
  is_example: boolean
  // prompt：老師寫給 AI 的指令，AI 依學生作答產生提示（#119）；fixed：照老師寫的文字給
  mode: 'prompt' | 'fixed'
}

// 「給 AI 的指令」每層的範例（新增一層時當 placeholder）
const PROMPT_EXAMPLES = [
  '例：用一個問句引導學生注意情境，不要直接給答案',
  '例：指出學生作答缺少哪個要素（情境、行為、頻率），但不要幫他寫出來',
  '例：給一個和學生題目不同的局部範例，只示範一個句子',
]

interface ErrorItem {
  code: string
  label: string
  description: string
  severity: 'low' | 'medium' | 'high'
  related_dimension: string
  [key: string]: unknown
}

// GET /api/teacher/tools/{id} 回傳的機器人（編輯時帶入表單）
export interface ToolData {
  id: string
  title: string
  domain: string
  target_competency: string
  role_instruction: string
  system_prompt: string
  teaching_strategy: Record<string, unknown> | null
  rubric_criteria: Record<string, unknown>[] | null
  scale_type: string | null
  error_taxonomy: Record<string, unknown>[] | null
  version: number
  can_edit?: boolean
  attempt_count?: number
  used_by?: ToolUsage[]
}

// 哪個模組在用這支機器人、目前跟著最新版還是停在哪一版（GET /api/teacher/tools/{id} 的 used_by）
export interface ToolUsage {
  module_id: string
  title: string
  is_published: boolean
  steps: { step_title: string; kind: 'step' | 'chat_bot'; tool_version: number | null }[]
  follows_latest: boolean
  locked_versions: number[]
}

// 3～7 級量表（老師 2026-11-30 要求，migration 032）
const SCALE_OPTIONS = [
  { value: '3_point', label: '3 級量表' },
  { value: '4_point', label: '4 級量表（預設）' },
  { value: '5_point', label: '5 級量表' },
  { value: '6_point', label: '6 級量表' },
  { value: '7_point', label: '7 級量表' },
  { value: 'pass_fail', label: '達成 / 未達成' },
  { value: '100_point', label: '直接給 0–100 分' },
]

const DEFAULT_RUBRICS: RubricItem[] = [
  { dimension: '客觀事實辨識', max_score: 40, description: '能準確擷取案例中的具體行為與數據，不加入主觀猜測' },
  { dimension: '情境脈絡完整性', max_score: 30, description: '清楚描述日常活動或作息中的具體表現' },
  { dimension: '支持需求具體性', max_score: 30, description: '能說明需要何種視覺支持或口語提示' },
]

// teaching_strategy 裡由表單管理的欄位；其他欄位編輯時原樣保留
const FORM_STRATEGY_KEYS = ['hints', 'max_auto_hints', 'personalize', 'memory']

// 深色主題的表單元件樣式（與課程管理共用 input / panel / smallBtn）
const select: React.CSSProperties = { ...input, backgroundColor: A.page }
const label: React.CSSProperties = { display: 'block', fontSize: '13px', color: A.ink2, marginBottom: '6px' }
const hint: React.CSSProperties = { margin: 0, fontSize: '12px', color: A.muted, lineHeight: 1.6 }
const item: React.CSSProperties = { padding: '12px', borderRadius: '8px', border: `1px solid ${A.page}`, backgroundColor: A.page }
const addBtn: React.CSSProperties = { ...smallBtn, flexShrink: 0, color: A.primary, borderColor: A.goodLine }
const removeBtn: React.CSSProperties = { ...smallBtn, flexShrink: 0, padding: '3px 9px', fontSize: '11px', color: A.bad }
const check: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: A.ink2, cursor: 'pointer' }
const warnBox: React.CSSProperties = { padding: '10px 14px', borderRadius: '8px', fontSize: '13px', lineHeight: 1.6, color: A.warn, backgroundColor: A.warnSoft, border: `1px solid ${A.warnLine}` }

// 每一區的標題列：標題、說明、右側按鈕
function SectionHead({ title, desc, action }: { title: string; desc?: string; action?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '14px' }}>
      <div>
        <h2 style={{ fontFamily: TITLE_FONT, fontSize: '15px', fontWeight: 700, margin: '0 0 4px' }}>{title}</h2>
        {desc && <p style={hint}>{desc}</p>}
      </div>
      {action}
    </div>
  )
}

// 與 backend/core/ai/memory.py 的 DEFAULT_MAX_ATTEMPTS、MAX_ATTEMPTS_LIMIT 一致
const MEMORY_DEFAULT_ATTEMPTS = 3
const MEMORY_MAX_ATTEMPTS = 10

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

// ── 把資料庫的內容轉成表單狀態 ──────────────────────────────────────────────

// 建立時給預設規準；編輯不評分的機器人（規準為空，#65）時保持空的，不要偷偷變成要評分
function toRubrics(raw: ToolData['rubric_criteria'], editing: boolean): RubricItem[] {
  if (!editing && !raw?.length) return DEFAULT_RUBRICS
  return (raw ?? []).map((r) => ({
    ...r,
    dimension: String(r.dimension ?? r.name ?? ''),
    max_score: Number(r.max_score ?? r.weight ?? 0),
    description: String(r.description ?? ''),
  }))
}

function toHints(strategy: Record<string, unknown>): HintItem[] {
  const hints = Array.isArray(strategy.hints) ? (strategy.hints as Record<string, unknown>[]) : []
  return [...hints]
    .sort((a, b) => Number(a.level ?? 0) - Number(b.level ?? 0))
    .map((h) => ({
      content: String(h.content ?? ''),
      trigger: h.trigger === 'student_request' ? 'student_request' : 'score_below_threshold',
      is_example: Boolean(h.is_example),
      // 沒有 mode 的舊資料都是固定文字
      mode: h.mode === 'prompt' ? 'prompt' : 'fixed',
    }))
}

function toErrors(raw: ToolData['error_taxonomy']): ErrorItem[] {
  return (raw ?? []).map((e) => ({
    ...e,
    code: String(e.code ?? e.error_code ?? ''),
    label: String(e.label ?? e.name ?? ''),
    description: String(e.description ?? ''),
    severity: e.severity === 'low' || e.severity === 'high' ? e.severity : 'medium',
    related_dimension: String(e.related_dimension ?? ''),
  }))
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// 可以匯入評分規準的來源：其他機器人或機器人範本（只列有規準的）
interface RubricSource {
  key: string
  label: string
  rubric_criteria: Record<string, unknown>[]
  scale_type: string | null
}

type ToolLike = { id: string; title: string; rubric_criteria?: Record<string, unknown>[] | null; scale_type?: string | null }
type TemplateLike = { id: string; title: string; content?: { rubric_criteria?: Record<string, unknown>[] | null; scale_type?: string | null } | null }

function useRubricSources(selfId?: string): RubricSource[] {
  const [sources, setSources] = useState<RubricSource[]>([])
  useEffect(() => {
    let active = true
    // 讀不到（例如還沒跑 migration 023）就只是少了選項，不影響表單
    const tools = apiFetch<{ data: ToolLike[] }>('/api/teacher/tools').then((r) => r.data, () => [] as ToolLike[])
    const templates = apiFetch<{ data: TemplateLike[] }>('/api/templates?kind=tool').then((r) => r.data, () => [] as TemplateLike[])
    Promise.all([templates, tools]).then(([tpls, tls]) => {
      if (!active) return
      setSources([
        ...tpls
          .filter((t) => t.content?.rubric_criteria?.length)
          .map((t) => ({ key: `tpl:${t.id}`, label: `範本：${t.title}`, rubric_criteria: t.content!.rubric_criteria!, scale_type: t.content?.scale_type ?? null })),
        ...tls
          .filter((t) => t.id !== selfId && t.rubric_criteria?.length)
          .map((t) => ({ key: `tool:${t.id}`, label: `機器人：${t.title}`, rubric_criteria: t.rubric_criteria!, scale_type: t.scale_type ?? null })),
      ])
    })
    return () => {
      active = false
    }
  }, [selfId])
  return sources
}

export default function ToolForm({ initial, courseId }: { initial?: ToolData; courseId?: string | null }) {
  const router = useRouter()
  const editing = Boolean(initial)
  const attemptCount = initial?.attempt_count ?? 0

  const backUrl = courseId ? '/admin/courses' : '/admin/tools'

  const initialStrategy = asRecord(initial?.teaching_strategy)
  const initialMemory = asRecord(initialStrategy.memory)
  // 表單一開始的規準與級距（只算一次），用來判斷老師有沒有改
  const [initialRubrics] = useState<RubricItem[]>(() => toRubrics(initial?.rubric_criteria ?? null, Boolean(initial)))
  const initialScale = initial?.scale_type || '4_point'

  const [submitting, setSubmitting] = useState(false)
  const usedBy = initial?.used_by ?? []
  // 預設維持現狀：跟著最新版的模組勾起來（會用新版）、停在舊版的不勾
  const [updateModules, setUpdateModules] = useState<Set<string>>(
    () => new Set(usedBy.filter((m) => m.follows_latest).map((m) => m.module_id)),
  )
  const toggleModule = (id: string, on: boolean) =>
    setUpdateModules((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const [errorMsg, setErrorMsg] = useState('')

  const [title, setTitle] = useState(initial?.title ?? '')
  const [domain, setDomain] = useState(initial?.domain ?? '學前IEP')
  const [targetCompetency, setTargetCompetency] = useState(initial?.target_competency ?? '')
  const [roleInstruction, setRoleInstruction] = useState(initial?.role_instruction ?? '')
  const [systemPrompt, setSystemPrompt] = useState(initial?.system_prompt ?? '')

  const [rubrics, setRubrics] = useState<RubricItem[]>(initialRubrics)
  // 評分規準可以不填（#65）：關掉時這個機器人只給文字回饋、不打分數；編輯原本就不評分的機器人時預設關閉
  const [scoringEnabled, setScoringEnabled] = useState(!(Boolean(initial) && initialRubrics.length === 0))
  const toggleScoring = (on: boolean) => {
    setScoringEnabled(on)
    if (on && rubrics.length === 0) setRubrics(DEFAULT_RUBRICS)
  }

  const [scaleType, setScaleType] = useState(initialScale)

  const [hints, setHints] = useState<HintItem[]>(() => toHints(initialStrategy))
  const [maxAutoHints, setMaxAutoHints] = useState(
    typeof initialStrategy.max_auto_hints === 'number' ? initialStrategy.max_auto_hints : 2,
  )
  const [personalize, setPersonalize] = useState(initialStrategy.personalize !== false)

  const [errors, setErrors] = useState<ErrorItem[]>(() => toErrors(initial?.error_taxonomy ?? null))

  // 機器人記憶（backend/core/ai/memory.py 的 MemoryConfig，存在 teaching_strategy.memory）
  // 預設值與後端一致：開啟、記最近 3 次、讀前面步驟的成果
  const [memoryEnabled, setMemoryEnabled] = useState(initialMemory.enabled !== false)
  const [memoryMaxAttempts, setMemoryMaxAttempts] = useState(
    typeof initialMemory.max_attempts === 'number' ? initialMemory.max_attempts : MEMORY_DEFAULT_ATTEMPTS,
  )
  const [memoryIncludePrior, setMemoryIncludePrior] = useState(initialMemory.include_prior_steps !== false)

  // 已有作答的機器人改了評分規準或級距 → 舊的評分不會重算，要提醒老師
  const rubricChanged = editing && (!sameJson(scoringEnabled ? rubrics : [], initialRubrics) || scaleType !== initialScale)
  const showRegradeWarning = rubricChanged && attemptCount > 0

  const updateHint = (index: number, patch: Partial<HintItem>) =>
    setHints(hints.map((h, i) => (i === index ? { ...h, ...patch } : h)))

  const updateError = (index: number, patch: Partial<ErrorItem>) =>
    setErrors(errors.map((er, i) => (i === index ? { ...er, ...patch } : er)))

  const handleAddRubric = () => {
    setRubrics([...rubrics, { dimension: '', max_score: 10, description: '' }])
  }

  const handleRemoveRubric = (index: number) => {
    setRubrics(rubrics.filter((_, i) => i !== index))
  }

  const handleRubricChange = (index: number, field: keyof RubricItem, value: string | number) => {
    const updated = [...rubrics]
    updated[index] = { ...updated[index], [field]: value }
    setRubrics(updated)
  }

  const rubricSources = useRubricSources(initial?.id)
  const importRubric = (key: string) => {
    const source = rubricSources.find((s) => s.key === key)
    if (!source) return
    if (!confirm(`用「${source.label}」的評分規準取代目前的 ${rubrics.length} 個評分項目嗎？\n匯入後還可以再修改。`)) return
    setRubrics(toRubrics(source.rubric_criteria, true))
    if (source.scale_type) setScaleType(source.scale_type)
  }

  const totalRubricScore = rubrics.reduce((sum, r) => sum + (Number(r.max_score) || 0), 0)

  const buildBody = () => {
    // 表單以外的 teaching_strategy 欄位原樣保留
    const otherStrategy = Object.fromEntries(Object.entries(initialStrategy).filter(([k]) => !FORM_STRATEGY_KEYS.includes(k)))
    return {
      title,
      domain,
      target_competency: targetCompetency,
      role_instruction: roleInstruction,
      system_prompt: systemPrompt,
      rubric_criteria: scoringEnabled ? rubrics : [],
      scale_type: scaleType,
      teaching_strategy: {
        ...otherStrategy,
        ...(hints.length
          ? {
              hints: hints.map((h, i) => ({
                level: i + 1,
                trigger: h.trigger,
                mode: h.mode,
                content: h.content,
                ...(h.is_example ? { is_example: true, warn_copy: true } : {}),
              })),
              max_auto_hints: maxAutoHints,
              personalize,
            }
          : {}),
        memory: {
          enabled: memoryEnabled,
          // 後端也會夾在 0～10，這裡先夾，避免存進看不懂的值
          max_attempts: Math.max(0, Math.min(MEMORY_MAX_ATTEMPTS, Math.round(memoryMaxAttempts) || 0)),
          include_prior_steps: memoryIncludePrior,
        },
      },
      error_taxonomy: errors,
    }
  }

  const handleSaveTool = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMsg('')

    if (
      showRegradeWarning &&
      !confirm(
        `已有 ${attemptCount} 筆學生作答用過這支機器人。\n修改評分規準後，舊的評分不會重新計算，只有之後的作答會用新規準。\n\n確定要儲存嗎？`,
      )
    ) {
      return
    }

    setSubmitting(true)
    try {
      if (initial) {
        // expected_version：打開編輯頁後別人先存了新版本，後端回 409，不會蓋掉別人的修改
        await apiFetch(`/api/teacher/tools/${initial.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ...buildBody(),
            expected_version: initial.version,
            // 沒有模組在用就不送，維持原本的行為
            ...(usedBy.length ? { update_modules: [...updateModules] } : {}),
          }),
        })
      } else {
        await apiFetch('/api/teacher/tools', { method: 'POST', body: JSON.stringify({ ...buildBody(), status: 'published' }) })
      }
    } catch (err) {
      setErrorMsg(`儲存失敗：${err instanceof Error ? err.message : ''}`)
      setSubmitting(false)
      return
    }

    // 儲存完成後，返回對應的頁面
    router.push(backUrl)
  }

  return (
    <div style={{ minHeight: '100vh', backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <AdminHeader />

      <div className="tf-layout">
      <main style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <Link href={backUrl} style={{ alignSelf: 'flex-start', fontSize: '13px', color: A.primary, textDecoration: 'none' }}>
          {courseId ? '← 返回課程管理' : '← 返回機器人列表'}
        </Link>

        <div>
          <h1 style={{ fontFamily: TITLE_FONT, fontSize: '20px', fontWeight: 700, margin: '0 0 4px' }}>
            {editing ? `編輯機器人（目前第 ${initial?.version} 版）` : '建立機器人'}
          </h1>
          <p style={hint}>
            {editing
              ? '儲存後會成為新的一版，舊版內容會保留；之後的作答與評分都用新版。'
              : '設定 AI 助教的角色與語氣、評分規準、提示與記憶。建立後到課程的「模組管理」把它排進關卡。'}
          </p>
        </div>

        {editing && attemptCount > 0 && (
          <div style={warnBox}>
            已有 {attemptCount} 筆學生作答用過這支機器人。修改評分規準或評分級距後，<b>舊的評分不會重新計算</b>，只有之後的作答會用新規準。
          </div>
        )}

        {errorMsg && (
          <div style={{ padding: '10px 14px', borderRadius: '8px', fontSize: '13px', color: A.bad, backgroundColor: A.badSoft, border: `1px solid ${A.badLine}` }}>
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSaveTool} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* 基本設定 */}
          <section style={panel}>
            <SectionHead title="基本設定" />
            <div className="tf-two" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '14px' }}>
              <label>
                <span style={label}>機器人名稱</span>
                <input type="text" required placeholder="例如：優勢與需求分析教練" value={title} onChange={(e) => setTitle(e.target.value)} style={input} />
              </label>
              <label>
                <span style={label}>所屬領域</span>
                <select value={domain} onChange={(e) => setDomain(e.target.value)} style={select}>
                  <option value="學前IEP">學前IEP</option>
                  <option value="家庭IFSP">家庭IFSP</option>
                  <option value="正向行為支持">正向行為支持</option>
                </select>
              </label>
            </div>
            <label>
              <span style={label}>練習能力</span>
              <input
                type="text"
                required
                placeholder="例如：從客觀證據提煉幼兒的優勢與特殊教育需求"
                value={targetCompetency}
                onChange={(e) => setTargetCompetency(e.target.value)}
                style={input}
              />
              <span style={{ ...hint, display: 'block', marginTop: '6px' }}>學生在課程簡介與作答區會看到這一行。</span>
            </label>
          </section>

          {/* 角色與指令 */}
          <section style={panel}>
            <SectionHead title="角色與指令" desc="AI 助教扮演的角色，以及引導、回饋學生的方式。" />
            <label style={{ display: 'block', marginBottom: '14px' }}>
              <span style={label}>角色</span>
              <input
                type="text"
                required
                placeholder="例如：你是一位嚴謹但有同理心的資深特教督導"
                value={roleInstruction}
                onChange={(e) => setRoleInstruction(e.target.value)}
                style={input}
              />
            </label>
            <label style={{ display: 'block' }}>
              <span style={label}>引導與回饋方式</span>
              <textarea
                rows={6}
                required
                placeholder="說明 AI 如何引導學生、回饋的語氣（正向、具體、不浮誇），以及不直接給出標準答案等規範…"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                style={{ ...input, resize: 'vertical', lineHeight: 1.6 }}
              />
            </label>
          </section>

          {/* 評分規準 */}
          <section style={panel}>
            <SectionHead
              title={scoringEnabled ? `評分規準（總配分 ${totalRubricScore} 分）` : '評分規準（不評分）'}
              desc={
                scoringEnabled
                  ? '每個評分項目的配分是它的權重；AI 依說明逐項評分，總分一律換算成 0–100。'
                  : '這個機器人只給文字回饋、不打分數。關卡要怎麼算通過，在模組管理的關卡設定裡選。'
              }
              action={
                scoringEnabled ? (
                  <button type="button" onClick={handleAddRubric} style={addBtn}>
                    ＋ 新增評分項目
                  </button>
                ) : undefined
              }
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', fontSize: '13px', color: A.ink2 }}>
              <input type="checkbox" checked={scoringEnabled} onChange={(e) => toggleScoring(e.target.checked)} />
              這個機器人要評分
            </label>
            {scoringEnabled && (
            <>
            {rubricSources.length > 0 && (
              <select
                value=""
                onChange={(e) => importRubric(e.target.value)}
                aria-label="匯入評分規準"
                style={{ ...select, marginBottom: '10px' }}
              >
                <option value="">從其他機器人或範本匯入評分規準…</option>
                {rubricSources.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}（{s.rubric_criteria.length} 項）
                  </option>
                ))}
              </select>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {rubrics.map((r, idx) => (
                <div key={idx} className="tf-rubric" style={{ ...item, display: 'grid', gridTemplateColumns: '1fr 80px 2fr auto', gap: '8px', alignItems: 'center' }}>
                  <input type="text" placeholder="評分項目" required value={r.dimension} onChange={(e) => handleRubricChange(idx, 'dimension', e.target.value)} style={input} />
                  <input
                    type="number"
                    placeholder="配分"
                    title="配分"
                    required
                    value={r.max_score}
                    onChange={(e) => handleRubricChange(idx, 'max_score', Number(e.target.value))}
                    style={input}
                  />
                  <input type="text" placeholder="評分說明：怎樣算做得好" required value={r.description} onChange={(e) => handleRubricChange(idx, 'description', e.target.value)} style={input} />
                  {rubrics.length > 1 ? (
                    <button type="button" onClick={() => handleRemoveRubric(idx)} style={removeBtn}>
                      刪除
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              ))}
            </div>

            </>
            )}

            {showRegradeWarning && (
              <div style={{ ...warnBox, marginTop: '12px' }}>你改了評分規準：已經評過的 {attemptCount} 筆作答不會重算。</div>
            )}

            {scoringEnabled && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '14px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '13px', color: A.ink2 }}>評分級距</span>
              <select value={scaleType} onChange={(e) => setScaleType(e.target.value)} style={{ ...select, width: 'auto', minWidth: '220px' }}>
                {SCALE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            )}
          </section>

          {/* 分層提示 */}
          <section style={panel}>
            <SectionHead
              title="分層提示（選填）"
              desc="由淺到深排列。每一層可以寫「給 AI 的指令」，AI 會依指令和學生這次的作答產生提示；也可以寫固定文字照原樣給。沒有設定時，系統會依學生最弱的評分項目即時產生提示，並在後台標示為「AI 產生」。"
              action={
                <button type="button" onClick={() => setHints([...hints, { content: '', trigger: 'score_below_threshold', is_example: false, mode: 'prompt' }])} style={addBtn}>
                  ＋ 新增一層
                </button>
              }
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {hints.map((h, idx) => (
                <div key={idx} style={{ ...item, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <b style={{ fontSize: '13px' }}>第 {idx + 1} 層</b>
                    <button type="button" onClick={() => setHints(hints.filter((_, i) => i !== idx))} style={removeBtn}>
                      刪除
                    </button>
                  </div>
                  <select value={h.mode} onChange={(e) => updateHint(idx, { mode: e.target.value as HintItem['mode'] })} style={{ ...select, width: 'auto' }}>
                    <option value="prompt">給 AI 的指令（AI 依學生作答產生這一層的提示）</option>
                    <option value="fixed">固定文字（照我寫的給學生）</option>
                  </select>
                  <textarea
                    rows={2}
                    required
                    placeholder={h.mode === 'prompt' ? PROMPT_EXAMPLES[Math.min(idx, PROMPT_EXAMPLES.length - 1)] : '提示內容（學生會看到這段文字）'}
                    value={h.content}
                    onChange={(e) => updateHint(idx, { content: e.target.value })}
                    style={{ ...input, resize: 'vertical' }}
                  />
                  {h.mode === 'prompt' && (
                    <p style={hint}>學生看不到這段指令，只會看到 AI 依指令產生的提示；AI 不會直接給出本題答案。</p>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center' }}>
                    <select value={h.trigger} onChange={(e) => updateHint(idx, { trigger: e.target.value as HintItem['trigger'] })} style={{ ...select, width: 'auto' }}>
                      <option value="score_below_threshold">分數未達門檻時自動給</option>
                      <option value="student_request">學生按「我需要提示」才給</option>
                    </select>
                    <label style={check}>
                      <input type="checkbox" checked={h.is_example} onChange={(e) => updateHint(idx, { is_example: e.target.checked })} />
                      {h.mode === 'prompt' ? '範例型提示（提醒學生不要照抄）' : '示範型提示（原樣呈現，並提醒學生不要照抄）'}
                    </label>
                  </div>
                </div>
              ))}
            </div>
            {hints.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'center', marginTop: '12px' }}>
                <label style={check}>
                  自動提示最多給
                  <input type="number" min={0} value={maxAutoHints} onChange={(e) => setMaxAutoHints(Number(e.target.value))} style={{ ...input, width: '64px' }} />
                  層
                </label>
                <label style={check}>
                  <input type="checkbox" checked={personalize} onChange={(e) => setPersonalize(e.target.checked)} />
                  讓 AI 依學生作答改寫固定文字的用語
                </label>
              </div>
            )}
          </section>

          {/* 常見錯誤 */}
          <section style={panel}>
            <SectionHead
              title="常見錯誤（選填）"
              desc="AI 會對照這份清單標出學生犯的錯誤，並附上原文；沒有設定時不做錯誤偵測。"
              action={
                <button
                  type="button"
                  onClick={() => setErrors([...errors, { code: '', label: '', description: '', severity: 'medium', related_dimension: '' }])}
                  style={addBtn}
                >
                  ＋ 新增錯誤類型
                </button>
              }
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {errors.map((er, idx) => (
                <div key={idx} className="tf-error" style={{ ...item, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '8px', alignItems: 'center' }}>
                  <input required placeholder="代碼（英文，如 diagnosis_only）" value={er.code} onChange={(e) => updateError(idx, { code: e.target.value })} style={input} />
                  <input required placeholder="名稱（如 僅列診斷名稱）" value={er.label} onChange={(e) => updateError(idx, { label: e.target.value })} style={input} />
                  <select value={er.severity} onChange={(e) => updateError(idx, { severity: e.target.value as ErrorItem['severity'] })} style={select}>
                    <option value="low">輕微</option>
                    <option value="medium">中等</option>
                    <option value="high">嚴重</option>
                  </select>
                  <select value={er.related_dimension} onChange={(e) => updateError(idx, { related_dimension: e.target.value })} style={select}>
                    <option value="">（不指定評分項目）</option>
                    {(scoringEnabled ? rubrics : []).map((r) => (
                      <option key={r.dimension} value={r.dimension}>
                        {r.dimension}
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    placeholder="判斷說明：什麼情況算這個錯誤"
                    value={er.description}
                    onChange={(e) => updateError(idx, { description: e.target.value })}
                    className="tf-span3"
                    style={{ ...input, gridColumn: 'span 3' }}
                  />
                  <button type="button" onClick={() => setErrors(errors.filter((_, i) => i !== idx))} style={{ ...removeBtn, justifySelf: 'end' }}>
                    刪除
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* 機器人記憶 */}
          <section style={panel}>
            <SectionHead title="機器人記憶" desc="讓機器人記得這位學生之前的作答與前面關卡的成果，用在整體回饋與提示。記憶不影響評分，也不會多用 AI 次數。" />
            <label style={{ ...check, fontWeight: 700, color: A.ink }}>
              <input type="checkbox" checked={memoryEnabled} onChange={(e) => setMemoryEnabled(e.target.checked)} />
              開啟記憶
            </label>
            <div style={{ ...item, marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px', opacity: memoryEnabled ? 1 : 0.5 }}>
              <label style={{ ...check, flexWrap: 'wrap' }}>
                記住這位學生在這一關最近
                <input
                  type="number"
                  min={0}
                  max={MEMORY_MAX_ATTEMPTS}
                  disabled={!memoryEnabled}
                  value={memoryMaxAttempts}
                  onChange={(e) => setMemoryMaxAttempts(Number(e.target.value))}
                  style={{ ...input, width: '64px' }}
                />
                次作答（0～{MEMORY_MAX_ATTEMPTS}，0 表示不記這一關的歷程）
              </label>
              <label style={check}>
                <input type="checkbox" disabled={!memoryEnabled} checked={memoryIncludePrior} onChange={(e) => setMemoryIncludePrior(e.target.checked)} />
                參考學生在同一模組前面關卡的作答（通過的版本優先）
              </label>
              <p style={hint}>次數越多，AI 看到的歷程越完整，但每次送出的內容也越長。建議 3 次。</p>
            </div>
          </section>

          {editing && usedBy.length > 0 && (
            <section style={panel}>
              <SectionHead
                title={`使用這支機器人的模組（${usedBy.length} 個）`}
                desc="儲存後，勾選的模組改用新版；沒勾的模組停在目前這一版，學生作答、提示與評分都照舊。之後想改用新版，回來勾選再儲存就好。"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {usedBy.map((m) => {
                  const checked = updateModules.has(m.module_id)
                  const where = m.steps.map((st) => (st.kind === 'chat_bot' ? `${st.step_title}（聊天室機器人）` : st.step_title)).join('、')
                  return (
                    <label key={m.module_id} style={{ ...item, ...check, alignItems: 'flex-start' }}>
                      <input type="checkbox" checked={checked} onChange={(e) => toggleModule(m.module_id, e.target.checked)} style={{ marginTop: '3px' }} />
                      <span style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span>
                          <b>{m.title}</b>
                          {!m.is_published && <span style={{ color: A.muted }}>（未發布）</span>}
                          <span style={{ marginLeft: '8px', fontSize: '12px', color: checked ? A.primary : A.primary }}>
                            {checked ? '→ 改用新版' : `→ 停在第 ${m.locked_versions.length && !m.follows_latest ? m.locked_versions.join('、') : initial?.version} 版`}
                          </span>
                        </span>
                        <span style={{ fontSize: '12px', color: A.muted }}>
                          {where}
                          {!m.follows_latest && m.locked_versions.length > 0 && `・目前停在第 ${m.locked_versions.join('、')} 版`}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            </section>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', paddingBottom: '24px' }}>
            <Link href={backUrl} style={{ padding: '10px 18px', borderRadius: '8px', border: `1px solid ${A.line}`, color: A.ink2, fontSize: '13px', textDecoration: 'none' }}>
              取消
            </Link>
            <button
              type="submit"
              disabled={submitting}
              style={{ padding: '10px 24px', borderRadius: '8px', border: 'none', backgroundColor: A.primary, color: A.onPrimary, fontSize: '13px', fontWeight: 700, cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.6 : 1 }}
            >
              {submitting ? '儲存中…' : editing ? '儲存為新版本' : '建立並發布機器人'}
            </button>
          </div>
        </form>

        {/* 參考檔（#137）與表單與反思（#111）：都屬於某一支機器人，建立後才能加 */}
        {initial ? (
          <>
            <ToolMaterials toolId={initial.id} canEdit={initial.can_edit !== false} />
            <ToolForms toolId={initial.id} />
          </>
        ) : (
          <section style={panel}>
            <SectionHead title="參考檔、表單與反思" desc="參考檔（只給這支機器人的評分參考、範例）與前後測、反思表單，要先建立機器人，回到這一頁的「編輯」再新增。" />
          </section>
        )}
      </main>

      <ToolPreview
        botName={title}
        getTool={() => {
          const body = buildBody()
          return {
            ...(initial ? { tool_id: initial.id } : {}),
            title: body.title,
            system_prompt: body.system_prompt,
            role_instruction: body.role_instruction,
            teaching_strategy: body.teaching_strategy,
            rubric_criteria: body.rubric_criteria,
            scale_type: body.scale_type,
            error_taxonomy: body.error_taxonomy,
          }
        }}
      />
      </div>

      <style>{`
        .tf-layout { max-width: 880px; margin: 24px auto; padding: 0 20px; }
        @media (min-width: 1180px) {
          .tf-layout { max-width: 1360px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(380px, 460px); gap: 20px; align-items: start; }
        }
        @media (max-width: 1179px) { .tf-layout { padding-bottom: 64px; } }
        @media (max-width: 760px) {
          .tf-two, .tf-rubric, .tf-error { grid-template-columns: minmax(0, 1fr) !important; }
          .tf-span3 { grid-column: auto !important; }
        }
      `}</style>
    </div>
  )
}
