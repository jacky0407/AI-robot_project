# 本地開發環境

> 從零把前端、後端、Supabase 跑起來。每一步做完都可以跑 `cd backend && py check_setup.py` 看進度。

---

## 0. 需要

| 項目 | 版本 |
|------|------|
| Node.js | 20 以上 |
| Python | 3.11 以上 |
| Supabase 專案 | 免費方案即可 |
| Gemini API Key | [Google AI Studio](https://aistudio.google.com) |

> 資料庫由成員二負責。**開新 Supabase 專案前先問他有沒有現成的**，兩個資料庫各存各的之後很難收。

---

## 1. Supabase

### 建專案

[supabase.com](https://supabase.com) 用 GitHub 登入 → **New project** → Region 選東京或新加坡 → 等 2～3 分鐘。

> 免費方案閒置 7 天會自動暫停，回來按 **Restore** 即可，資料還在。

### 拿金鑰

**Settings → API Keys**：

| 用途 | 金鑰 | 放哪 |
|------|------|------|
| 前端 | `sb_publishable_...` | `frontend/.env.local` |
| 後端 | `sb_secret_...` | `backend/.env`，**絕對不能外流、不能貼進聊天或 Git** |

舊版 `anon` / `service_role`（`eyJ...` 開頭）仍可用，但 Supabase 會在 2026 年底停用，直接用新版。

**Project URL** 長得像 `https://xxxxx.supabase.co`——**結尾到 `.co` 就停**，不要帶 `/rest/v1/`。

### 建表

SQL Editor → New query → 貼上 `supabase/schema.sql` 整份 → **Run** → 看到 `Success. No rows returned`。

> 全新資料庫**不用**跑 `001_llm_logic.sql`、`003_tutor_action.sql`，那是給已經建過舊版資料庫的人補欄位用的。
> 已經有資料庫的人：`001`、`003` 都要跑（可重複執行）；`py check_setup.py` 會列出還缺哪些欄位。

### 開放資料表權限（必跑）

接著跑 `supabase/migrations/002_api_grants.sql`。Supabase 自 2026-05-30 起新專案不再自動開放資料表給 API（舊專案 2026-10-30 起也一樣），沒跑會出現 `permission denied for table profiles (42501)`。重複跑沒關係；之後若重建資料表，要再跑一次。

### 指派制權限（必跑）

接著跑 `supabase/migrations/005_rls_policies.sql`（全新資料庫也要跑，要在 `seed.sql` 之前）。學生只看得到老師指派的模組與機器人，兩種指派方式擇一：

- **課程指派**：在 `course_modules` 加一筆（課程 ↔ 模組），該課程狀態為 active 的成員都看得到。
- **逐位核准**：`tool_permissions` 中該學生 `status = 'approved'`，且在 `start_date`～`expire_date` 期間內。`module_id` 有值 = 核准這個模組（migration 025）；`tool_id` 有值 = 以前核准的單支機器人；兩欄都留空 = 全部機器人。

教師（owner／assistant）看得到全部。目前還沒有指派介面，要在 SQL Editor 或 Table Editor 操作。

> 後端用 service_role 連線，不受這些規則限制；後端的指派檢查會另外補上。

### 示範資料（建議）

同樣方式跑 `supabase/seed.sql`。會建立兩個測試帳號（密碼皆為 `Test1234!`）、一門課、一個案例、兩支附完整分層提示與錯誤分類範例的機器人。

> ⚠️ 裡面有公開的測試密碼，**只在開發環境跑**。

若 **Authentication → Users** 看不到那兩個帳號，或登入失敗：手動 **Add user** 建一樣的 email，再到 **Table Editor → profiles** 把教授那筆 `role` 改成 `owner`。

---

## 2. 後端

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # macOS / Linux
pip install -r requirements.txt
```

`backend/.env`（複製 `.env.example` 修改）：

```env
SUPABASE_URL=https://xxxxx.supabase.co
SUPABASE_SERVICE_KEY=sb_secret_...
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-3.5-flash   # 可省略；換模型只改這一行
GEMINI_LIGHT_MODEL=              # 可省略；聊天室與不評分的回饋改用較便宜的模型，例如 gemini-3.5-flash-lite
ENVIRONMENT=development
FRONTEND_URL=http://localhost:3000
```

檢查、啟動：

```bash
py check_setup.py            # 依序檢查 env → 連線 → 15 張表 → 欄位 → 種子資料
uvicorn main:app --reload    # http://localhost:8000/docs
```

---

## 3. 前端

```bash
cd frontend
npm install
```

新建 `frontend/.env.local`：

```env
NEXT_PUBLIC_SUPABASE_URL=https://xxxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_...
```

> `NEXT_PUBLIC_` 開頭的變數會被打包進瀏覽器，**這裡只能放 publishable key**。

```bash
npm run dev    # http://localhost:3000
```

後端網址目前寫死 `http://127.0.0.1:8000`，後端換 port 要一起改 `student/practice/page.tsx` 與 `admin/tools/page.tsx`。

### 和 XR 系統聯調

本站用 `next.config.ts` 的轉址把 XR 系統掛在同一個網址底下：`/xr` → XR 前端、`/xr-api` → XR 後端。
不跑 XR 時兩個變數留空即可，不會加任何轉址。

1. 請 XR 那邊在他們的前端專案執行 `vite build && vite preview`，把網址給你（預設 `http://localhost:4173`），後端網址也一起要
2. 在 `frontend/.env.local` 填入：
   ```env
   XR_FRONTEND_URL=http://localhost:4173
   XR_BACKEND_URL=http://localhost:xxxx
   ```
3. 重啟 `npm run dev`（`next.config.ts` 只在啟動時讀環境變數），開 http://localhost:3000/xr

XR 系統從登入 token 的 `user_role` 判斷是學生（`student`）還是督導（`owner`／`assistant`），每個 Supabase 專案要做一次：

1. 在 SQL Editor 執行 `supabase/migrations/035_role_claim.sql`
2. Authentication → Hooks → **Customize Access Token (JWT) Claims hook** → 選 Postgres、函式 `public.custom_access_token_hook` → 啟用
3. 重新登入後確認 claims 有 `user_role`：在本站瀏覽器 console 取得 access token，把中間那段做 base64 解碼來看（不要把 token 貼到別人的網站）

還沒完成註冊、帳號不是 active 的人，`user_role` 是 `null`。改了角色要等 token 更新（最多 1 小時）或重新登入才會生效。

`/xr` 頁面有自己的 Content-Security-Policy（只能連回本站與 Supabase），其他頁面不受影響。
XR 若用 Unity WebGL 會被擋，需要在 `next.config.ts` 的 `script-src` 加 `'wasm-unsafe-eval'`。

---

## 4. 驗收

| 動作 | 預期 |
|------|------|
| 開 http://localhost:8000/api/health | `{"status":"ok",...}` |
| 開 http://localhost:3000/student/modules | 未登入被導到 `/login` |
| `student.test@platform.edu` 登入 | 看到兩個步驟 |
| `prof.wu@platform.edu` 登入 | 看到兩支機器人 |
| 作答裡寫一組手機號碼送出 | 400 `PII_DETECTED` |
| `cd backend && py -m pytest tests/ -v` | 224 passed |

---

## 5. 常見問題

| 症狀 | 原因 |
|------|------|
| `check_setup.py` 說連線失敗 | 後端填成 publishable key（要 secret）；或 URL 帶了 `/rest/v1/` |
| `relation "public.profiles" does not exist` | `schema.sql` 沒跑成功 |
| `permission denied for table ... (42501)` | 沒跑 `002_api_grants.sql` |
| 學生模組頁顯示「目前沒有已發布的培訓模組」 | 沒跑 `005_rls_policies.sql`，或該學生沒被指派（`course_modules` / `tool_permissions`） |
| `seed.sql` 報 `duplicate key` | 跑過了。先 `DELETE FROM module_steps / learning_modules / ai_tools / tool_cases` 再重跑 |
| 登入一直被踢回 `/login` | `.env.local` 沒建，或改完沒重啟 `npm run dev` |
| 進 `/admin` 被踢到學生頁 | `profiles.role` 不是 owner / assistant |
| CORS 錯誤 | `FRONTEND_URL` 與瀏覽器網址不一致（`localhost` 和 `127.0.0.1` 是不同來源）|
| `ModuleNotFoundError: No module named 'core'` | `uvicorn` 要在 `backend/` 目錄下執行 |
| 評分回 `event: error` | 看後端 traceback；多半是 `GEMINI_API_KEY` 無效或 Rubric 是空陣列 |
| 樣式或路由怪怪的 | `Remove-Item -Recurse -Force .next` 後重跑 `npm run dev` |

---

## 6. 部署

| 層 | 平台 | 環境變數 |
|----|------|---------|
| 前端 | Vercel | `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`NEXT_PUBLIC_API_URL`（= Render 網址，結尾不加 `/`） |
| 後端 | Render | `SUPABASE_URL`、`SUPABASE_SERVICE_KEY`、`GEMINI_API_KEY`、`GEMINI_MODEL`、`GEMINI_LIGHT_MODEL`（選填，對話功能用的便宜模型）、`ENVIRONMENT=production`、`FRONTEND_URL`、`LLM_TIMEOUT_SECONDS`、`API_KEY_ENCRYPTION_KEY`（學生自備金鑰的加密金鑰，產生方式見 `backend/.env.example`；換掉會讓已存的金鑰失效） |

### 順序

1. **Supabase**：照第 1 節跑 `schema.sql`，再依序跑 `supabase/migrations/` 裡的全部檔案（全新資料庫不用 001、003；全部可重複執行）。
   資料庫函式（註冊、扣／退額度、步驟排序）只在 migration 裡，漏跑會在使用時才出錯。
   Authentication → URL Configuration：Site URL 填 Vercel 網址，Redirect URLs 加 `https://<vercel 網址>/**`
   （不加的話驗證信、重設密碼信會導回 localhost）
2. **後端（Render）**：Dashboard → New → **Blueprint** → 選這個 repo，會讀根目錄的 `render.yaml`。
   建立時填 4 個秘密：`SUPABASE_URL`、`SUPABASE_SERVICE_KEY`、`GEMINI_API_KEY`、`FRONTEND_URL`
   （Vercel 網址還沒有時先填 `http://localhost:3000`，第 4 步再改）。
   完成後打開 `https://<render 網址>/api/health` 應回 `{"status":"ok","environment":"production"}`
3. **前端（Vercel）**：Import repo，Root Directory 選 `frontend`，填上表 3 個環境變數
4. 回 Render 把 `FRONTEND_URL` 改成 `https://<vercel 網址>,http://localhost:3000`，按 Manual Deploy
5. 照第 4 節驗收清單在雲端跑一輪

### 每次更新部署的順序（2026-11-04 部署測試的教訓）

1. **先跑新的 migration**：看這次合併有沒有新增 `supabase/migrations/0xx_*.sql`，有就先在 Supabase SQL Editor 執行
   （後端先上線、資料庫沒跟上時，例如沒跑 010，模組管理頁會回 503 `MIGRATION_REQUIRED`）
2. 再到 Render 按 Manual Deploy；Vercel 合併到 main 會自動部署
3. 開 `/api/health` 確認 `branch`、`commit` 是剛部署的版本

### Supabase Auth 網址（漏設會讓登入導到 localhost）

- **Site URL** 要是 Vercel 正式網址，不是 `http://localhost:3000`（忘記密碼、註冊驗證信沒帶 redirect 時會用它）
- **Redirect URLs** 要有 `https://<vercel 網址>/**`，結尾的 `/**` 不能省，否則配不到 `/auth/callback`、`/auth/confirm`。
  本機也要能收重設密碼信的話，再加一行 `http://localhost:3000/**`

### 忘記密碼信件範本（每個 Supabase 專案都要改一次）

Authentication → Emails → Templates → **Reset Password** → Body 切到 **Source**（要先設好下面的 SMTP 才能編輯），整段換成：

```html
<h2>重設密碼</h2>
<p>我們收到重設這個帳號密碼的申請，請點擊下面的連結設定新密碼：</p>
<p><a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery">設定新密碼</a></p>
<p>如果不是你本人申請，請忽略這封信，你的密碼不會被更改。</p>
```

- `{{ .RedirectTo }}` 是忘記密碼頁送出的 `<目前網站>/auth/confirm?next=/reset-password`：
  在本機申請就連回本機，在 Vercel 申請就連回 Vercel。兩個網站都要在 **Redirect URLs** 清單裡（見上一節），
  不在清單的話 Supabase 會改用 Site URL，連結就會壞掉
- 預設範本的 `{{ .ConfirmationURL }}` 走 PKCE：只有在**寄信的同一個瀏覽器**開信才有效，
  寄第二封後舊信也會失效。改成上面的 token_hash 後，在手機、別的瀏覽器開信都可以
- 範本還沒改時忘記密碼仍然能用，只是要在同一個瀏覽器開最新一封信

註冊驗證信（**Confirm signup** 範本）有一樣的問題，建議一起改成：
`{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`

### 寄信服務（SMTP，正式給學生用之前要設定）

Supabase 內建的寄信服務每小時只能寄很少封，而且只寄給專案成員的信箱，一般學生收不到重設密碼信。
Authentication → Emails → **SMTP Settings** 改用自己的寄信服務（免費方案即可設定），例如專案專用的 Gmail：

| 欄位 | 值 |
|------|----|
| Host / Port | `smtp.gmail.com` / `465` |
| Username | 專案 Gmail 信箱 |
| Password | Gmail「應用程式密碼」（帳號要先開兩步驟驗證；不是 Gmail 登入密碼） |
| Sender email / name | 同一個 Gmail / 平台名稱 |

設定好後到 Authentication → **Rate Limits** 調高寄信上限。應用程式密碼只填在 Supabase 後台，不要寫進程式碼、`.env` 或文件。

### 教師端兩步驟驗證（#90，每個 Supabase 專案確認一次）

教授與助理進後台一定要完成兩步驟驗證（登入後再輸入手機驗證器 App 的 6 位數）。用 Supabase 內建的 TOTP，密鑰存在 Supabase。

- **確認有開**：Authentication → **Multi-Factor**（多重要素驗證）→ TOTP 要是開啟（Supabase 預設開啟）
- **老師第一次進後台**：會被帶到 `/mfa`，照畫面掃 QR code 設定；之後每次登入輸入 6 位數。每個人的 QR code 都是自己的，新的助理只要自己設定，其他人不受影響
- **換手機（舊手機還在）**：老師自己用驗證器 App 搬過去，不用找管理者：
  Google Authenticator →「轉移帳戶」→「匯出帳戶」，用新手機掃；或開啟 App 的雲端同步／備份（Microsoft Authenticator 也有）
- **手機遺失、舊手機壞了、App 被刪掉**：照下方「重設兩步驟驗證 SOP」由管理者重設。
  不做成老師自己重設：那樣偷到密碼的人也能自己重設

#### 重設兩步驟驗證 SOP（平台管理者）

1. **確認是本人**：用電話、視訊或當面確認，不要只憑 Email 或訊息就重設（冒名的人可能已經拿到密碼）
2. 到 Supabase → **SQL Editor**，先查這位老師目前的驗證設定（把信箱換成老師的）：
   ```sql
   select f.id, f.factor_type, f.status, f.friendly_name, f.created_at
   from auth.mfa_factors f
   join auth.users u on u.id = f.user_id
   where u.email = 'teacher@example.com';
   ```
   確認查到的是這位老師（通常是一筆 `totp`、`verified`）
3. 刪掉他的驗證設定：
   ```sql
   delete from auth.mfa_factors
   where user_id = (select id from auth.users where email = 'teacher@example.com');
   ```
4. **手機是遺失的**：再讓他目前所有的登入失效，並請老師改密碼（撿到手機的人可能也登入過）：
   ```sql
   delete from auth.sessions
   where user_id = (select id from auth.users where email = 'teacher@example.com');
   ```
5. 通知老師：重新登入 → 進後台會看到新的 QR code → 用新手機掃描（App 裡舊的那一筆可以刪掉）。
   想要備用手機就在這時候用兩支手機一起掃
6. **留下紀錄**：這個操作在 Supabase 做，後台的「操作紀錄」不會有；請記在團隊的紀錄（例如在 issue 留言：日期、哪位老師、原因、誰處理）

> ⚠️ 信箱一定要確認正確再執行 delete；這兩段只影響該信箱的帳號，不會動到學生資料或作答紀錄。
- **緊急關閉**（例如 Supabase 的兩步驟驗證故障，老師都進不了後台）：Render 環境變數設 `STAFF_MFA_REQUIRED=false` 後重新部署，後端就不檢查；
  前端 `/admin` 仍會要求驗證，真的要全部關掉要另外改 `frontend/src/middleware.ts`。問題解決後記得改回來

### 操作紀錄（#90）

教授在後台「操作紀錄」頁查詢誰在什麼時間做了什麼（`audit_logs`，migration 026）。
這張表**只能新增、不能修改或刪除**（資料庫觸發器擋住，連 SQL Editor 也改不了）；真的要清理，要由資料庫管理者先拿掉觸發器，不要隨便做。

### 帳號停用與刪除（#87）

後台「帳號管理」頁：停用（可恢復）、去識別化（教授，不能復原）、永久刪除（教授，30 天回收期）。
- 回收期過了**不會自動刪除**：教授到「帳號管理」按「清除到期帳號」才會真正刪除（要再輸入一次驗證碼）
- 刪除用 Supabase Auth 的管理 API，會連帶刪掉 profiles 與這個人自己的資料；老師寫過的教師判定保留

### 注意

- `render.yaml` 設了 `autoDeploy: false`：main 合併後**不會**自動更新，要到 Render 按 Manual Deploy
- 免費方案閒置 15 分鐘會休眠，第一次請求要等 30–60 秒。Demo 前先開一次 `/api/health`
- `FRONTEND_URL` 的網址要和瀏覽器網址列**完全一致**（`https`、沒有結尾 `/`），否則前端會出現 CORS 錯誤
- 單元測試由 GitHub Actions（`.github/workflows/backend-tests.yml`）在 PR 自動執行
