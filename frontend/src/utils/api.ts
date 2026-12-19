// 後端 FastAPI 的共用呼叫工具
// 後端網址由 NEXT_PUBLIC_API_URL 設定（見 frontend/.env.example），不要在頁面裡寫死
// 只給 client component 使用（會讀瀏覽器的登入 session）

import { createClient } from '@/utils/supabase/client'

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')

export class ApiError extends Error {
  status: number
  code?: string
  detail: unknown

  constructor(status: number, detail: unknown) {
    super(describeDetail(detail) || `HTTP ${status}`)
    this.status = status
    this.detail = detail
    if (detail && typeof detail === 'object' && 'code' in detail) {
      this.code = String((detail as { code: unknown }).code)
    }
  }
}

// FastAPI 的錯誤放在 { detail }，detail 可能是字串或 { code, message }
function describeDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (detail && typeof detail === 'object' && 'message' in detail) {
    return String((detail as { message: unknown }).message)
  }
  // 422 驗證錯誤：detail 是 [{ loc, msg }]，列出是哪個欄位有問題
  if (Array.isArray(detail)) {
    return detail
      .map((d) => {
        const loc = Array.isArray(d?.loc) ? d.loc.filter((x: unknown) => x !== 'body').join('.') : ''
        return `${loc ? `${loc}：` : ''}${d?.msg ?? ''}`
      })
      .join('；')
  }
  return ''
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // 非 JSON 錯誤（例如後端沒開）就只回狀態碼
  }
  const detail = body && typeof body === 'object' && 'detail' in body ? (body as { detail: unknown }).detail : body
  const error = new ApiError(res.status, detail)
  // 教師端還沒完成兩步驟驗證（#90，後端 core/auth.py）：帶到 /mfa，完成後回到目前這頁
  if (error.code === 'MFA_REQUIRED' && typeof window !== 'undefined' && !window.location.pathname.startsWith('/mfa')) {
    // 這裡不在 React 元件裡、拿不到 router；整頁重新載入也讓 middleware 重新檢查登入狀態
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = `/mfa?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
  }
  return error
}

// 後端用 Authorization: Bearer <token> 判斷是哪位使用者（backend/core/auth.py），
// 不再相信 body 裡的 user_id；沒登入時不帶，後端會回 401
async function authHeader(): Promise<Record<string, string>> {
  const { data } = await createClient().auth.getSession()
  const token = data.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(await authHeader()), ...(init?.headers ?? {}) },
  })
  if (!res.ok) throw await toApiError(res)
  return (await res.json()) as T
}

/**
 * 上傳檔案（multipart/form-data）：不能設 Content-Type，讓瀏覽器自己帶 boundary。
 */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', body: form, headers: await authHeader() })
  if (!res.ok) throw await toApiError(res)
  return (await res.json()) as T
}

/**
 * 下載檔案（例如 CSV 匯出）：帶 token 呼叫，回傳檔案內容與後端給的檔名。
 * 不能用 <a href> 直接下載，因為後端要 Authorization header。
 */
export async function apiDownload(path: string, init?: RequestInit): Promise<{ blob: Blob; filename: string | null; headers: Headers }> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(await authHeader()), ...(init?.headers ?? {}) },
  })
  if (!res.ok) throw await toApiError(res)
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const match = /filename="?([^";]+)"?/.exec(disposition)
  return { blob: await res.blob(), filename: match ? match[1] : null, headers: res.headers }
}

/**
 * 呼叫回傳 SSE 的 POST 端點，逐一把事件交給 onEvent。
 *
 * 不能用 EventSource（只支援 GET），改用 fetch + ReadableStream 邊收邊解析，
 * 才能做到 AI 逐構面即時顯示。
 */
export async function streamSSE(
  path: string,
  init: RequestInit,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  // 上傳檔案（FormData）時不設 Content-Type，讓瀏覽器自己帶 multipart 的 boundary
  const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(await authHeader()), ...(init.headers ?? {}) },
  })
  if (!res.ok) throw await toApiError(res)
  if (!res.body) throw new ApiError(res.status, '瀏覽器不支援串流回應')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const flush = (block: string) => {
    const event = block.match(/^event: (.+)$/m)?.[1]
    const data = block.match(/^data: (.+)$/m)?.[1]
    if (!event || !data) return
    try {
      onEvent(event, JSON.parse(data))
    } catch {
      // 單一事件解析失敗不影響後續事件
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() ?? ''
    blocks.forEach(flush)
  }
  if (buffer.trim()) flush(buffer)
}

/**
 * 下載保存的原始檔（#112、#137）：先問後端拿 5 分鐘有效的連結，再交給瀏覽器下載
 * 沒有權限或檔案不在時後端一律回 404 FILE_NOT_FOUND，呼叫端顯示 err.message 即可
 */
export async function downloadFile(fileId: string): Promise<void> {
  const res = await apiFetch<{ data: { url: string; filename: string; expires_in: number } }>(
    `/api/files/${encodeURIComponent(fileId)}/download`,
  )
  const a = document.createElement('a')
  a.href = res.data.url
  a.download = res.data.filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export function formatBytes(n: number | null | undefined): string {
  if (!n && n !== 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
