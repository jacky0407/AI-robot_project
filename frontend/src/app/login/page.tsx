'use client'

// 舊的單獨登入頁（主要登入在 /）；樣式改用方案 A 的 CSS 變數（#64）

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/utils/supabase/client'
import { APP_ICON, APP_NAME, APP_NAME_ZH } from '../brand'

export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [loading, setLoading] = useState(false)
  const router = useRouter()
  const supabase = createClient()

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setErrorMsg('')

    // 1. 呼叫 Supabase Auth 登入
    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
    })

    if (authError) {
      setErrorMsg('登入失敗：' + authError.message)
      setLoading(false)
      return
    }

    // 2. 登入成功後，去 profiles 表查詢此使用者的角色 (role)
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', authData.user.id)
      .single()

    if (profileError || !profile) {
      setErrorMsg('無法讀取使用者角色權限')
      setLoading(false)
      return
    }

    // 3. 根據身分進行模式切換與跳轉
    if (profile.role === 'owner' || profile.role === 'assistant') {
      router.push('/admin/tools') // 教授導向後台管理
    } else {
      router.push('/student/modules') // 學生導向學習模組
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--a-page)] p-4">
      <div className="w-full max-w-md rounded-md border border-[var(--a-line)] bg-[var(--a-card)] p-8">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={APP_ICON} alt="" width={56} height={56} className="mx-auto mb-3" />
        <h1 className="mb-1 text-center text-2xl font-bold text-[var(--a-ink)] font-[family-name:var(--font-serif-tc)]">{APP_NAME_ZH}</h1>
        <p className="mb-2 text-center text-xs font-semibold tracking-wide text-[var(--a-primary)]">{APP_NAME}</p>
        <p className="mb-6 text-center text-sm text-[var(--a-muted)]">請登入您的帳號</p>

        {errorMsg && (
          <div className="mb-4 rounded bg-[var(--a-bad-soft)] border-l-[3px] border-[var(--a-bad)] p-3 text-sm text-[var(--a-ink)]">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[var(--a-ink2)]">電子郵件</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-[var(--a-line)] bg-[var(--a-input)] text-[var(--a-ink)] p-2 text-sm focus:border-[var(--a-primary)] focus:outline-none"
              placeholder="prof.wu@platform.edu 或 student.test@platform.edu"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--a-ink2)]">密碼</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-[var(--a-line)] bg-[var(--a-input)] text-[var(--a-ink)] p-2 text-sm focus:border-[var(--a-primary)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-md bg-[var(--a-primary)] py-2 font-medium text-[var(--a-on-primary)] hover:bg-[var(--a-primary-hover)] disabled:opacity-50"
          >
            {loading ? '登入中...' : '登入'}
          </button>
        </form>
      </div>
    </div>
  )
}