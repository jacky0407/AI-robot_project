'use client'

// 機器人的參考檔（#113、#137）：只給這支機器人用的資料（評分參考、範例、講義）
// 這支機器人在聊天室回答前、當評分機器人評分時，會先找參考檔裡相關的段落放進 prompt，回覆標出引用
// 和課程「教材」分開：課程教材給學習助教查，參考檔只給這支機器人；學生看不到、也不能下載
// 後端：/api/teacher/tools/:tool_id/materials（貼文字）、/materials/upload（上傳，保存原始檔）、/:id/chunks、DELETE /:id
//   原始檔下載走 GET /api/files/:file_id/download（教師端才可以）
// 只有建立這支機器人的老師或教授可以新增、刪除（403 PERMISSION_DENIED）；放在建立機器人頁（ToolForm），建立後才有

import { useCallback, useEffect, useState } from 'react'
import { ApiError, apiFetch, apiUpload, formatBytes } from '@/utils/api'
import FileDownload from '@/components/FileDownload'
import { PrivacyHint, UploadPrivacyCheck } from '@/components/PrivacyNotice'
import { input, panel, smallBtn } from '../courses/shared'
import { A, TITLE_FONT } from '../../theme'

type StoredFile = { id: string; filename: string; size_bytes: number }
type Material = { id: string; title: string; source_type: string; char_count: number; chunk_count: number; created_at: string; file: StoredFile | null }
type Chunk = { chunk_index: number; content: string }

const SOURCE_LABEL: Record<string, string> = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', txt: '文字檔', md: 'Markdown', text: '貼上的文字' }
const MAX_CHARS = 200_000
const MAX_FILE_MB = 20
const ACCEPT = '.pdf,.docx,.pptx,.txt,.md'

const errText = (err: unknown, fallback: string) => {
  if (!(err instanceof ApiError)) return fallback
  if (err.status === 503) return '參考檔功能還沒啟用（資料庫需要執行 migration 031、034）。'
  const types = (err.detail as { detected_types?: string[] } | null)?.detected_types ?? []
  return `${err.message}${types.length ? `（偵測到：${types.join('、')}）` : ''}`
}

export default function ToolMaterials({ toolId, canEdit }: { toolId: string; canEdit: boolean }) {
  const base = `/api/teacher/tools/${encodeURIComponent(toolId)}/materials`
  const [items, setItems] = useState<Material[] | null>(null)
  const [mode, setMode] = useState<'upload' | 'text'>('upload')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [preview, setPreview] = useState<{ id: string; chunks: Chunk[] } | null>(null)

  const load = useCallback(
    () =>
      apiFetch<{ data: Material[] }>(base).then(
        (res) => setItems(res.data),
        (err) => {
          setItems([])
          setNotice({ ok: false, text: errText(err, '讀不到參考檔') })
        },
      ),
    [base],
  )

  useEffect(() => {
    load()
  }, [load])

  const upload = async (el: HTMLInputElement) => {
    const file = el.files?.[0]
    el.value = ''
    if (!file) return
    if (!/\.(pdf|docx|pptx|txt|md)$/i.test(file.name)) return setNotice({ ok: false, text: '只支援 pdf、docx、pptx、txt、md；舊版 .doc／.ppt 請另存成新格式' })
    if (file.size > MAX_FILE_MB * 1024 * 1024) return setNotice({ ok: false, text: `檔案太大（上限 ${MAX_FILE_MB} MB）` })
    setBusy(true)
    setNotice({ ok: true, text: `正在讀取「${file.name}」並建立索引，頁數多的檔案要等一下…` })
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('title', title.trim())
      const res = await apiUpload<{ data: Material }>(`${base}/upload`, form)
      setTitle('')
      setNotice({ ok: true, text: `已加入「${res.data.title}」（${res.data.chunk_count} 段）。這支機器人之後回答與評分會參考它。` })
      load()
    } catch (err) {
      setNotice({ ok: false, text: errText(err, '上傳失敗，請稍後再試') })
    } finally {
      setBusy(false)
    }
  }

  const addText = async () => {
    if (!title.trim() || !content.trim()) return setNotice({ ok: false, text: '請填名稱與內容' })
    setBusy(true)
    setNotice(null)
    try {
      await apiFetch(base, { method: 'POST', body: JSON.stringify({ title: title.trim(), content }) })
      setTitle('')
      setContent('')
      setNotice({ ok: true, text: '已加入。這支機器人之後回答與評分會參考它。' })
      load()
    } catch (err) {
      setNotice({ ok: false, text: errText(err, '加入失敗，請稍後再試') })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (m: Material) => {
    if (!window.confirm(`刪除參考檔「${m.title}」？${m.file ? '原始檔會一起刪除。' : ''}這支機器人之後不會再引用它。`)) return
    try {
      await apiFetch(`${base}/${m.id}`, { method: 'DELETE' })
      if (preview?.id === m.id) setPreview(null)
      setNotice({ ok: true, text: `已刪除「${m.title}」` })
      load()
    } catch (err) {
      setNotice({ ok: false, text: errText(err, '刪除失敗') })
    }
  }

  const togglePreview = async (m: Material) => {
    if (preview?.id === m.id) return setPreview(null)
    try {
      const res = await apiFetch<{ data: Chunk[] }>(`${base}/${m.id}/chunks`)
      setPreview({ id: m.id, chunks: res.data })
    } catch (err) {
      setNotice({ ok: false, text: errText(err, '讀不到切段結果') })
    }
  }

  const tab = (active: boolean): React.CSSProperties => ({
    padding: '6px 12px',
    border: 'none',
    borderBottom: `2px solid ${active ? A.primary : 'transparent'}`,
    background: 'none',
    color: active ? A.primary : A.ink2,
    fontSize: '13px',
    fontWeight: 700,
    cursor: 'pointer',
  })

  return (
    <section style={panel} id="tool-materials">
      <h2 style={{ fontFamily: TITLE_FONT, fontSize: '15px', fontWeight: 700, margin: '0 0 4px' }}>參考檔</h2>
      <p style={{ margin: '0 0 14px', fontSize: '12px', color: A.muted, lineHeight: 1.6 }}>
        只給這支機器人的資料，例如評分參考、好與不好的範例、講義。它在聊天室回答或評分前，會先找參考檔裡相關的段落，回覆會標出引用。學生看不到、也不能下載。
        和課程的「教材」分開：課程教材給學習助教查。參考檔另外存，不用按上面的「儲存」。
      </p>

      {canEdit && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 14px', borderRadius: '6px', border: `1px dashed ${A.line}`, marginBottom: '14px' }}>
          <div role="tablist" style={{ display: 'flex', borderBottom: `1px solid ${A.line}` }}>
            <button type="button" role="tab" aria-selected={mode === 'upload'} onClick={() => setMode('upload')} style={tab(mode === 'upload')}>
              上傳檔案
            </button>
            <button type="button" role="tab" aria-selected={mode === 'text'} onClick={() => setMode('text')} style={tab(mode === 'text')}>
              貼上文字
            </button>
          </div>
          <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder={mode === 'upload' ? '名稱（選填，預設用檔名）' : '名稱，例如：好的行為描述範例'} style={input} />
          {mode === 'text' && (
            <>
              <textarea rows={6} maxLength={MAX_CHARS} value={content} onChange={(e) => setContent(e.target.value)} placeholder="貼上參考內容" style={{ ...input, resize: 'vertical', lineHeight: 1.6, fontFamily: 'inherit' }} />
              <PrivacyHint />
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '11px', color: A.muted }}>
                  {content.length.toLocaleString()} / {MAX_CHARS.toLocaleString()} 字
                </span>
                <button
                  type="button"
                  onClick={addText}
                  disabled={busy}
                  style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: '6px', border: 'none', backgroundColor: A.primary, color: A.onPrimary, fontSize: '13px', fontWeight: 700, cursor: 'pointer', opacity: busy ? 0.5 : 1 }}
                >
                  {busy ? '處理中…' : '加入參考檔'}
                </button>
              </div>
            </>
          )}
          {mode === 'upload' && (
            <>
              <UploadPrivacyCheck checked={checked} onChange={setChecked} />
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <input
                  type="file"
                  accept={ACCEPT}
                  disabled={busy || !checked}
                  title={!checked ? '請先勾選上方的個資確認' : undefined}
                  onChange={(e) => upload(e.currentTarget)}
                  style={{ fontSize: '12px', color: A.ink2 }}
                />
                <span style={{ fontSize: '11px', color: A.muted }}>pdf、docx、pptx、txt、md，{MAX_FILE_MB} MB 內；會保存原始檔，老師可以下載</span>
              </div>
            </>
          )}
          {notice && <p style={{ margin: 0, fontSize: '12px', color: notice.ok ? A.primary : A.bad }}>{notice.text}</p>}
        </div>
      )}
      {!canEdit && notice && <p style={{ margin: '0 0 10px', fontSize: '12px', color: notice.ok ? A.primary : A.bad }}>{notice.text}</p>}

      {items === null && <p style={{ margin: 0, fontSize: '13px', color: A.muted }}>載入中…</p>}
      {items?.length === 0 && <p style={{ margin: 0, fontSize: '13px', color: A.muted }}>還沒有參考檔。</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {items?.map((m) => (
          <div key={m.id} style={{ padding: '10px 12px', borderRadius: '6px', border: `1px solid ${A.line}`, backgroundColor: A.page }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>{m.title}</strong>
              <span style={{ fontSize: '11px', color: A.muted }}>
                {SOURCE_LABEL[m.source_type] ?? m.source_type}・{m.char_count.toLocaleString()} 字・{m.chunk_count} 段・{new Date(m.created_at).toLocaleDateString('zh-TW')}
                {m.file && `・${formatBytes(m.file.size_bytes)}`}
              </span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {m.file && <FileDownload fileId={m.file.id} label="下載原始檔" />}
                <button type="button" onClick={() => togglePreview(m)} style={smallBtn}>
                  {preview?.id === m.id ? '收起' : '看切段'}
                </button>
                {canEdit && (
                  <button type="button" onClick={() => remove(m)} style={{ ...smallBtn, color: A.bad }}>
                    刪除
                  </button>
                )}
              </span>
            </div>
            {preview?.id === m.id && (
              <ol style={{ margin: '8px 0 0', paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {preview.chunks.map((c) => (
                  <li key={c.chunk_index} style={{ fontSize: '12px', color: A.ink2, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                    {c.content}
                  </li>
                ))}
              </ol>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
