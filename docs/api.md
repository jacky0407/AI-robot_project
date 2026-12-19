# API 規格書 (API Specification)

> EduBloom_AI（早療特教專業發展實驗室）｜Backend API｜v1.0
> 
> Base URL（本地開發）：`http://localhost:8000`
> Base URL（正式環境）：`https://your-api.render.com`

所有需要登入的 API 均透過 **HttpOnly Cookie** 進行身份驗證，前端不需在 Header 手動帶 Token。前端呼叫時需加上 `credentials: 'include'`。

---

## 通用規範

### 回應格式

所有 API 均回傳 JSON，結構如下：

**成功：**
```json
{
  "data": { ... },
  "message": "success"
}
```

**失敗：**
```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "請先登入"
  }
}
```

### HTTP 狀態碼

| 狀態碼 | 說明 |
|--------|------|
| `200` | 成功 |
| `201` | 建立成功 |
| `400` | 請求格式錯誤 |
| `401` | 未登入或 Token 失效 |
| `403` | 權限不足 |
| `404` | 資源不存在 |
| `429` | 請求過於頻繁（觸發速率限制） |
| `500` | 伺服器錯誤 |

### 角色權限縮寫

| 縮寫 | 說明 |
|------|------|
| `HOST` | 平台主持人（教授） |
| `ASSISTANT` | 助理（由主持人授權） |
| `STUDENT` | 學習者 |
| `PUBLIC` | 未登入的訪客 |

---

## 一、身份驗證 (Auth)

### `POST /api/auth/register`
**權限**：PUBLIC

註冊新帳號。完成後系統寄送驗證信，未驗證前無法使用 AI 工具。

**Request Body：**
```json
{
  "display_name": "王小明",
  "email": "student@example.com",
  "password": "SecurePassword123!",
  "identity_type": "student",
  "agree_terms": true,
  "agree_ai_usage": true
}
```

**Response 201：**
```json
{
  "data": {
    "user_id": "uuid",
    "email": "student@example.com",
    "email_verified": false
  },
  "message": "驗證信已寄出，請至信箱確認"
}
```

**400 Bad Request（欄位遺漏或未勾選條款）：**
```json
{
  "error": {
    "code": "INVALID_INPUT",
    "message": "請確認必填欄位皆已填寫，並完整勾選服務條款與個資保護承諾"
  }
}
```

**400 Bad Request（密碼強度不足）：**
```json
{
  "error": {
    "code": "WEAK_PASSWORD",
    "message": "密碼強度不足，長度需至少 8 碼且包含英數混合"
  }
}
```

**409 Conflict（信箱已被註冊）：**
```json
{
  "error": {
    "code": "EMAIL_ALREADY_EXISTS",
    "message": "該電子信箱已被註冊，請直接登入或使用其他信箱"
  }
}
```
---

### `POST /api/auth/login`
**權限**：PUBLIC

登入並取得 HttpOnly Cookie。

**Request Body：**
```json
{
  "email": "student@example.com",
  "password": "SecurePassword123!"
}
```

**Response 200：**
```json
{
  "data": {
    "user_id": "uuid",
    "display_name": "王小明",
    "role": "student",
    "email_verified": true
  }
}
```
> Set-Cookie: `access_token=...; HttpOnly; Secure; SameSite=Lax`

**401 Unauthorized（帳號或密碼錯誤）[cite: 1, 2]：**
```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "電子信箱或密碼錯誤，請重新確認"
  }
}
```

**403 Forbidden（信箱未驗證）：**
```json
{
  "error": {
    "code": "EMAIL_NOT_VERIFIED",
    "message": "帳號尚未完成信箱驗證，請至註冊信箱收取驗證信"
  }
}
```

**403 Forbidden（帳號已停用）：**
```json
{
  "error": {
    "code": "ACCOUNT_SUSPENDED",
    "message": "此帳號因違反使用規範已暫時停用，請聯繫平台管理員"
  }
}
```
---

### `POST /api/auth/logout`
**權限**：任何已登入者

清除登入 Cookie。

**Response 200：**
```json
{ "message": "已登出" }
```

---

### `GET /api/auth/me`
**權限**：任何已登入者

取得當前登入者資訊。

**Response 200：**
```json
{
  "data": {
    "user_id": "uuid",
    "display_name": "王小明",
    "email": "student@example.com",
    "role": "student",
    "email_verified": true,
    "created_at": "2026-08-01T00:00:00Z"
  }
}
```

**401 Unauthorized（憑證過期）：**
```json
{
  "error": {
    "code": "TOKEN_EXPIRED",
    "message": "登入憑證已過期，請重新登入"
  }
}
```

**401 Unauthorized（無效或損毀的憑證）：**
```json
{
  "error": {
    "code": "INVALID_TOKEN",
    "message": "身分驗證失敗，請重新登入"
  }
}
```
---

### `POST /api/auth/forgot-password`
**權限**：PUBLIC

寄送密碼重設信。

**Request Body：**
```json
{ "email": "student@example.com" }
```

**429 Too Many Requests（重設信發送頻率過高）：**
```json
{
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "重設密碼信件發送過於頻繁，請於 60 秒後再試"
  }
}
```
---

## 二、帳號管理 (Users)

### 已實作：帳號停用、去識別化與永久刪除（`/api/admin/accounts`，#87，migration 027）

實作在 `backend/api/accounts.py`，規則在 `backend/core/accounts.py`。下方 `/api/users` 系列是早期規劃，以這一段為準。

**帳號狀態**（`profiles.account_status`，`is_active` 與它同步）：

| 狀態 | 能不能登入 | 資料 | 能不能復原 |
|------|-----------|------|-----------|
| `active` 使用中 | ✅ | — | — |
| `disabled` 已停用 | ❌ | 全部保留 | ✅ 隨時恢復 |
| `deidentified` 已去識別化 | ❌ | 姓名、Email 換成匿名研究編號；學習歷程保留給研究 | ❌ |
| `pending_deletion` 待刪除 | ❌ | 30 天回收期內全部保留 | ✅ 30 天內復原；之後清除就真的刪除 |

| 權限 | 方法與路徑 | Body | 說明 |
|------|-----------|------|------|
| HOST、ASSISTANT | `GET /api/admin/accounts?status=&role=&q=` | — | 帳號清單，每個附 `actions`（目前登入者可以做的操作）；教授另外看到 `due_for_purge`（可以清除的數量） |
| HOST、ASSISTANT | `POST /api/admin/accounts/:id/disable` | `{reason}` | 停用；助理只能對學生 |
| HOST、ASSISTANT | `POST /api/admin/accounts/:id/enable` | `{reason?}` | 恢復停用的帳號；助理只能對學生 |
| HOST | `POST /api/admin/accounts/:id/deidentify` | `{reason, confirm: "去識別化"}` | 去識別化，只對學生 |
| HOST | `POST /api/admin/accounts/:id/delete` | `{reason, confirm_email}` | 排定永久刪除（30 天回收期）；**要 5 分鐘內重新驗證** |
| HOST | `POST /api/admin/accounts/:id/restore` | — | 回收期內復原，回到申請刪除前的狀態 |
| HOST | `POST /api/admin/accounts/purge-due` | — | 清除回收期已過的帳號（真正刪除）；**要 5 分鐘內重新驗證** |

**規則：**
- 原因必填（恢復除外，2–500 字）；去識別化要輸入「去識別化」、永久刪除要輸入對方的 Email（不分大小寫）確認
- 不能停用：Supabase Auth 也封鎖登入（`ban_duration`）；封鎖失敗就回 502，帳號狀態不變
- 去識別化：`full_name` 換成匿名研究編號（`research_consents.anonymous_research_id`），`email` 換成 `<編號>@deidentified.invalid`，
  Supabase Auth 的 Email 一起換掉；刪掉自備的 Gemini 金鑰與聊天室附的檔（#112）；操作紀錄**不寫**原本的姓名與 Email
- 永久刪除 = 這個人的帳號與**他自己的**資料（作答、評分、選課、同意書、聊天…）全部刪除；要保留研究資料請改用去識別化。
  老師帳號被刪除時，他寫過的教師判定保留（`teacher_reviews.teacher_id` 改成 `ON DELETE SET NULL`）
- 不能對自己操作（`CANNOT_MANAGE_SELF`）；最後一位使用中的教授不能被停用或刪除（`LAST_OWNER`）
- 被停用的人：後端回 403 `ACCOUNT_DISABLED`；前端 middleware 立刻登出並回登入頁說明
- 每個操作寫進操作紀錄：`account.disable` / `enable` / `deidentify` / `delete_request` / `restore` / `purge`

**再次驗證**：`delete`、`purge-due` 要 token 裡最近一次輸入驗證碼（`amr` 的 totp 時間）在 5 分鐘內，否則 403 `REAUTH_REQUIRED`。
前端在送出前請老師再輸入一次 6 位數（`supabase.auth.mfa.challengeAndVerify`），拿到新的 token 再送。

| 情況 | 回應 |
|------|------|
| 權限不足（助理對教師、助理去識別化或刪除） | 403 `PERMISSION_DENIED` |
| 對自己操作 | 403 `CANNOT_MANAGE_SELF` |
| 沒有重新驗證 | 403 `REAUTH_REQUIRED` |
| 確認文字或 Email 不對 | 400 `CONFIRM_MISMATCH` |
| 教師帳號去識別化 | 400 `STAFF_CANNOT_BE_DEIDENTIFIED` |
| 狀態不對（例如停用已停用的帳號） | 409 `INVALID_STATUS_TRANSITION` |
| 最後一位教授 | 409 `LAST_OWNER` |
| 帳號不存在 | 404 `ACCOUNT_NOT_FOUND` |
| Supabase Auth 更新失敗 | 502 `AUTH_UPDATE_FAILED` |
| 還沒跑 migration 027 | 503 `MIGRATION_REQUIRED` |


### `GET /api/users`
**權限**：HOST, ASSISTANT

取得所有使用者列表（可依課程、角色篩選）。

**Query Parameters：**
- `course_id` (選填)：篩選特定課程的學生
- `role` (選填)：`student` | `assistant` | `host`
- `page`, `limit`：分頁

**403 Forbidden（非主持人或助理存取）：**
```json
{
  "error": {
    "code": "PERMISSION_DENIED",
    "message": "權限不足，僅有課程主持人與助理可查看使用者清單"
  }
}
```
---

### `PATCH /api/users/:user_id/status`
**權限**：HOST

更新帳號狀態。

**Request Body：**
```json
{
  "status": "suspended",
  "reason": "違反使用規範"
}
```
> `status` 可為：`active` | `suspended` | `archived`

**404 Not Found（找不到該使用者）：**
```json
{
  "error": {
    "code": "USER_NOT_FOUND",
    "message": "指定的使用者不存在"
  }
}
```

**400 Bad Request（無法停用自己（防呆：避免主持人不小心把自己的帳號停權））：**
```json
{
  "error": {
    "code": "CANNOT_SUSPEND_SELF",
    "message": "無法變更當前登入者自身的帳號狀態"
  }
}
```

**403 Forbidden（權限不足以修改該角色（例如助理不能去停用主持人的帳號））：**
```json
{
  "error": {
    "code": "INSUFFICIENT_PRIVILEGE",
    "message": "您的權限不足以修改此層級之使用者狀態"
  }
}
```
---

## 三、課程管理 (Courses)

### 已實作：一門課多組邀請碼（migration 013）

實作在 `backend/api/courses.py`。所有端點都要帶 `Authorization: Bearer <Supabase access token>`
（`frontend/src/utils/api.ts` 的 `apiFetch` 會自動帶），未登入回 `401`，學生呼叫教師端點回 `403`。
錯誤格式為 FastAPI 的 `{"detail": {"code": "...", "message": "..."}}`。網址裡的 id 都要是 UUID，否則 422。

成員狀態：`pending`（待審核）、`active`（已加入）、`rejected`（申請被拒）、`removed`（被移出）。

**邀請碼規則**（「邀請碼與自備金鑰設計提案」第一階段）：
- 建立課程**不會**產生邀請碼，老師另外產生；一門課可以有多組
- 每組設定 `access_until`（可用日期，台灣時間當天仍可用）與 `plan`：
  `free`（平台金鑰，每天 `daily_quota` 次，沒填預設 10）或 `self_key`（學生自備金鑰，不限次數）
- 邀請碼不會自動失效；老師可以停用（`is_active: false`）。方案不能改，要換請產生新的碼
- 老師改了碼的可用日期或次數，已用這組碼加入的學生跟著變
- `self_key`：學生要先在 `/api/me/api-key` 存好自己的 Gemini 金鑰；存好後作答用自己的金鑰、不限次數（額度 `mode: "self_key"`），
  沒存會得到 403 `API_KEY_REQUIRED`

#### ✅ 自備 Gemini 金鑰 `/api/me/api-key`（2026-11，migration 017）
| 方法 | Request | 回應 `data` | 錯誤 |
|------|---------|------------|------|
| `GET` | — | `{has_key, key_hint, verified_at}`（永不回傳金鑰） | — |
| `PUT` | `{api_key}` | 同上；先向 Google 驗證（列出模型，不花額度）再加密儲存，覆蓋舊的 | 400 `INVALID_API_KEY`、502 `KEY_VERIFY_FAILED`、503 `KEY_STORAGE_NOT_CONFIGURED`（後端沒設 `API_KEY_ENCRYPTION_KEY`） |
| `DELETE` | — | `{has_key: false, …}` | — |

邀請碼欄位：`{id, code, plan, daily_quota, access_until, is_active, expired, created_at, member_count}`
（`expired` = 可用日期已過；`member_count` = 用這組碼加入且 active 的人數）。

| 權限 | 方法與路徑 | Request | 成功回應 `data` |
|------|-----------|---------|----------------|
| 教師 | `POST /api/courses` | `{title, description?, require_approval?}` | 課程（**不含邀請碼**），201 |
| 教師 | `GET /api/courses?include_archived=false` | — | 課程陣列，每筆多 `active_count`、`pending_count`、`invite_codes`（新的在前） |
| 教師 | `PATCH /api/courses/:course_id` | `{title?, description?, require_approval?, is_archived?}` | 更新後的課程 |
| 教師 | `POST /api/courses/:course_id/invite-codes` | `{plan?, access_until, daily_quota?}` | 邀請碼，201 |
| 教師 | `GET /api/courses/:course_id/invite-codes` | — | 邀請碼陣列（新的在前） |
| 教師 | `PATCH /api/courses/:course_id/invite-codes/:code_id` | `{is_active?, access_until?, daily_quota?}` | 更新後的邀請碼 |
| 教師 | `DELETE /api/courses/:course_id/invite-codes/:code_id` | — | `{removed_members, message}`：刪除邀請碼，並把用它加入的學生（active／pending）移出課程（`removed`），作答紀錄保留 |

**停用 vs 刪除**（開會紀錄 #49 第 3 項）：停用只停止新的人用這組碼加入，已加入的學生照常使用到可用日期；
刪除會從介面移除並移出用它加入的學生。**過了可用日期的邀請碼視同刪除**：讀取邀請碼清單（教師）、讀取自己的課程（學生）時自動清除。
| 教師 | `GET /api/courses/:course_id/members?status=pending` | — | `[{user_id, full_name, email, status, joined_at, invite_code, plan, access_until}]` |
| 教師 | `PATCH /api/courses/:course_id/members/:user_id` | `{action: "approve" \| "reject" \| "remove"}` | 更新後的成員 |
| 登入者 | `POST /api/courses/join` | `{invite_code}` | `{course_id, course_name, status, joined_at, plan, daily_quota, access_until, needs_api_key}` |
| 登入者 | `GET /api/courses/mine` | — | `[{course_id, course_name, description, is_archived, status, joined_at, plan, daily_quota, access_until, access_expired, needs_api_key}]` |

`GET /api/courses/mine` 裡沒有掛邀請碼的成員（013 之前的舊資料已自動掛上；後台直接加入的才會沒有）
`plan`、`daily_quota`、`access_until` 都是 `null`，代表不限期、不限次數。

產生／修改邀請碼的錯誤代碼：`INVALID_ACCESS_UNTIL`（400，早於今天）、`QUOTA_NOT_APPLICABLE`（400，自備金鑰不能設次數）、
`COURSE_ARCHIVED`（403）、`COURSE_NOT_FOUND` / `INVITE_CODE_NOT_FOUND`（404）。

`POST /api/courses/join` 的錯誤代碼：`INVALID_FORMAT`（400）、`INVALID_INVITE_CODE`（404）、
`CODE_DISABLED`（403，已停用）、`CODE_EXPIRED`（403，可用日期已過）、`COURSE_ARCHIVED`（403）、
`ALREADY_JOINED` / `ALREADY_PENDING`（409）。
被拒絕或移出的人可以重新輸入邀請碼，一律回到 `pending`，並改掛在這次輸入的碼下。

審核動作只允許：`approve`（pending / rejected / removed → active）、`reject`（pending → rejected）、
`remove`（active / pending → removed），其他組合回 409 `INVALID_STATUS_TRANSITION`。

#### 指派模組給課程

實作在 `backend/api/course_modules.py`，資料存在 `course_modules`（migrations/005）。
指派後，課程內 `active` 的成員就看得到模組（由 005 的 RLS 判斷）。

| 權限 | 方法與路徑 | Request | 成功回應 |
|------|-----------|---------|---------|
| 教師 | `POST /api/courses/:course_id/modules` | `{module_id}` | 201，`data` 為指派的模組 |
| 教師 / 已加入的學生 | `GET /api/courses/:course_id/modules` | — | `data` 為模組陣列 |
| 教師 | `DELETE /api/courses/:course_id/modules/:module_id` | — | `{success: true}` |

模組欄位：`{module_id, title, description, domain, is_published, assigned_at}`。

- 未發布的模組也可以指派（老師先排課），回應的 `message` 會提醒學生暫時看不到
- `GET`：教師看全部；學生必須是 `active` 成員（否則 403 `NOT_COURSE_MEMBER`），且只看得到已發布的模組
- 錯誤代碼：`COURSE_NOT_FOUND` / `MODULE_NOT_FOUND` / `ASSIGNMENT_NOT_FOUND`（404）、`ALREADY_ASSIGNED`（409）
- 取消指派不會刪除學生的作答紀錄

以下為最早的做法 B 規劃（含名額、Token 額度），**已被上面的多組邀請碼取代**，只留作參考。

### `POST /api/courses`
**權限**：HOST

建立新課程並產生邀請碼。

**Request Body：**
```json
{
  "name": "學前特殊教育實習課程",
  "description": "IEP 撰寫能力培訓",
  "start_date": "2026-09-01",
  "end_date": "2027-01-31"
}
```

**Response 201：**
```json
{
  "data": {
    "course_id": "uuid",
    "name": "學前特殊教育實習課程"
  },
  "message": "課程建立成功"
}
```

---

### `POST /api/courses/:course_id/invite-codes`
**權限**：HOST

為課程發行不同方案的邀請碼（區分「教師補助免費 Token」與「自費使用」）。

**Request Body：**
```json
{
  "code": "IEP-2026-GRANT", // 代碼名稱（或由後端自動產生）
  "plan_type": "sponsored", // "sponsored"（公費補助/老師提供） | "self_paid"（自費）
  "token_quota": 50000, // 若為 sponsored，指定免費 Token 額度上限（self_paid 則為 0 或 null）
  "max_uses": 35,
  "valid_until": "2026-10-31T23:59:59Z"
}
```

**Response 201：**
```json
{
  "data": {
    "invite_code_id": "uuid",
    "course_id": "uuid",
    "code": "IEP-2026-GRANT",
    "plan_type": "sponsored",
    "token_quota": 50000,
    "max_uses": 35,
    "current_uses": 0,
    "is_active": true
  },
  "message": "成功建立邀請碼"
}
```
---

### `GET /api/courses/:course_id/invite-codes`
**權限**：HOST

取得該課程目前已發行的所有邀請碼清單與名額使用狀況。

**Response 200：**
```json
{
  "data": [
    {
      "invite_code_id": "uuid",
      "code": "IEP-2026-GRANT",
      "plan_type": "sponsored",
      "token_quota": 50000,
      "max_uses": 35,
      "current_uses": 28,
      "is_active": true,
      "valid_until": "2026-10-31T23:59:59Z"
    },
    {
      "invite_code_id": "uuid",
      "code": "IEP-2026-PAID",
      "plan_type": "self_paid",
      "token_quota": 0,
      "max_uses": 100,
      "current_uses": 12,
      "is_active": true,
      "valid_until": "2027-01-31T23:59:59Z"
    }
  ]
}
```
---

### `POST /api/courses/join`
**權限**：STUDENT

使用特定邀請碼加入課程。系統將依據邀請碼自動綁定學生的計費方案（公費補助或自費）。

**Request Body：**
```json
{ "invite_code": "IEP-2026-GRANT" }
```

**Response 200：**
```json
{
  "data": {
    "course_id": "uuid",
    "course_name": "學前特殊教育實習課程",
    "membership": {
      "plan_type": "sponsored", // "sponsored"（公費補助） | "self_paid"（自費）
      "token_quota": 50000, // 總配發額度
      "remaining_tokens": 50000, // 當前剩餘額度
      "is_quota_exhausted": false // 是否已耗盡
    },
    "joined_at": "2026-09-15T08:30:00Z"
  },
  "message": "成功以【公費補助方案】加入課程！"
}
```

**400 Bad Request（格式錯誤）：**
```json
{
  "error": {
    "code": "INVALID_FORMAT",
    "message": "課程邀請碼格式不正確，請確認後重新輸入"
  }
}
```

**403 Forbidden（公費名額已滿）：**
```json
{
  "error": {
    "code": "CODE_MAX_USES_REACHED",
    "message": "該公費補助名額已額滿，請聯繫指導教授或改用自費代碼加入"
  }
}
```

**403 Forbidden（代碼已過期）：**
```json
{
  "error": {
    "code": "CODE_EXPIRED",
    "message": "該課程邀請碼已超過有效使用期限"
  }
}
```

**404 Not Found（找不到代碼）：**
```json
{
  "error": {
    "code": "INVALID_INVITE_CODE",
    "message": "查無此課程代碼，請確認代碼是否輸入正確"
  }
}
```

**409 Conflict（重複加入）：**
```json
{
  "error": {
    "code": "ALREADY_JOINED",
    "message": "您已加入過此課程，系統將為您直接導向學習工作台"
  }
}
```
---

### `GET /api/courses/:course_id/my-quota`
**權限**：STUDENT

查詢學生在該課程內的 Token 配額與計費方案狀態。

**Response 200：**
```json
{
  "data": {
    "course_id": "uuid",
    "plan_type": "sponsored",
    "token_quota": 50000,
    "remaining_tokens": 34200,
    "can_practice": true
  }
}
```
---

### `GET /api/courses/:course_id/students`
**權限**：HOST, ASSISTANT

取得課程學生名單。

**Response 200：**
```json
{
  "data": [
    {
      "user_id": "uuid",
      "display_name": "王小明",
      "email": "student01@example.com",
      "plan_type": "sponsored", // "sponsored" | "self_paid"
      "token_quota": 50000,
      "used_tokens": 15800,
      "remaining_tokens": 34200,
      "joined_at": "2026-09-15T08:30:00Z"
    }
  ]
}
```

---

### `GET /api/courses/:course_id/modules`
**權限**：HOST, ASSISTANT, STUDENT

取得課程的學習模組（步驟）列表及每個學生的完成狀態。

**Response 200：**
```json
{
  "data": {
    "course_id": "uuid",
    "modules": [
      {
        "module_id": "uuid",
        "order": 1,
        "title": "步驟一：現況能力描述",
        "is_required": true,
        "unlock_condition": null,
        "pass_threshold": 75,
        "student_status": "completed"
      },
      {
        "module_id": "uuid",
        "order": 2,
        "title": "步驟二：年度目標設定",
        "is_required": true,
        "unlock_condition": { "module_id": "...", "min_score": 75 },
        "pass_threshold": 75,
        "student_status": "locked"
      }
    ]
  }
}
```

---

## 二之一、安全：兩步驟驗證與操作紀錄（#90，migration 026）

### 兩步驟驗證

- 所有用 `require_staff` 的教師端 API，除了角色是 owner / assistant，還要求這次登入完成兩步驟驗證：
  Supabase access token 的 `aal` 必須是 `aal2`，否則回 **403 `MFA_REQUIRED`**
- 前端：`middleware.ts` 在進 `/admin` 前檢查，沒完成就導到 `/mfa`（設定或輸入驗證碼）；`apiFetch` 收到 `MFA_REQUIRED` 也會導到 `/mfa`
- 學生端 API 不受影響
- 緊急關閉：後端環境變數 `STAFF_MFA_REQUIRED=false`（見 docs/SETUP.md）

### 操作紀錄 `GET /api/admin/audit-logs`

**權限**：只限 HOST（教授）；助理與學生回 403。

| Query | 說明 |
|-------|------|
| `action` | 某一種操作，例如 `tool.update`；結尾是 `.` 代表前綴，例如 `tool.` = 機器人的全部操作 |
| `actor_id` | 只看某位老師或助理 |
| `date_from`、`date_to` | 台灣時間的日期（`YYYY-MM-DD`，含當天）；開始晚於結束回 400 `INVALID_DATE_RANGE` |
| `limit`、`offset` | 分頁，`limit` 預設 50、最多 200 |

**回應：**
```json
{
  "data": [{
    "id": "…", "created_at": "…",
    "actor_id": "…", "actor_role": "assistant", "actor_name": "王助理", "actor_email": "…",
    "action": "tool.update", "action_label": "修改機器人",
    "target_type": "tool", "target_id": "…",
    "detail": { "from_version": 2, "version": 3, "fields": ["rubric_criteria"], "rubric_changed": true }
  }],
  "has_more": true,
  "actions": [{ "value": "tool.create", "label": "建立機器人" }]
}
```

**會記錄的操作**（`backend/core/audit.py` 的 `ACTIONS`）：

| action | 什麼時候 | detail |
|--------|---------|--------|
| `tool.create` / `tool.update` / `tool.copy` / `tool.delete` | 機器人 | 改了哪些欄位、版本從幾到幾、是否改了評分規準（內容本身在 `ai_tool_versions`） |
| `module.create` / `module.update` / `module.copy` / `module.delete` | 模組（含發布、取消發布） | 改了什麼 |
| `step.create` / `step.update` / `step.delete` | 關卡（含停用、換機器人） | 改了什麼 |
| `review.judge` | 教師判定 | 判定、分數、是否發布 |
| `export.research` / `export.teaching` | 匯出 | 筆數、是否含作答原文（`export_logs` 照舊保留） |
| `permission.approve` / `permission.reject` | 自主探索申請的核准、拒絕、撤銷 | 學生、模組或機器人、期限與次數 |
| `member.update` | 課程成員核准、拒絕、移出 | 學生、狀態從什麼到什麼 |
| `invite_code.delete` | 刪除邀請碼（含移出學生） | 移出幾位學生 |
| `course.delete_files` | 封存課程時刪除檔案 | 刪了幾個 |

規則：
- 紀錄**只能新增**：沒有修改或刪除的 API，資料庫觸發器也擋掉 UPDATE / DELETE / TRUNCATE
- `detail` 只放 id、欄位名稱、版本、數字；長字串截斷到 200 字，不放學生作答原文
- 寫入失敗只記 log，不擋住操作本身
- 被拒絕（403）或沒有實際改變的操作不記錄
- 帳號已刪除的操作者顯示「（已刪除的帳號）」，紀錄本身不會被改
- 還沒跑 migration 026 → 查詢回 503 `MIGRATION_REQUIRED`

---

## 三之一、自主探索申請（申請模組，Module Requests）

實作在 `backend/api/tool_requests.py`，資料存在 `tool_permissions`（一筆 = 一次申請），需要 migration 025。
路徑沿用 `/api/tool-requests`；**#86 起學生申請的是「模組」**，核准後可以做模組裡所有已發布、啟用中的關卡。
登入方式與錯誤格式同「課程管理」第一版。

申請的對象（`kind`）：

| `kind` | 資料 | 說明 |
|--------|------|------|
| `module` | `module_id` 有值 | 申請模組；新的申請一律是這種 |
| `tool` | `tool_id` 有值 | 以前的「申請機器人」，**照常有效到原本的到期日**，不轉換、不刪除；不能再新增這種申請 |
| `all` | 兩欄都是 `null` | 全部機器人（只能從後台設定） |

> ⚠️ 模組申請的 `tool_id` 也是 `null`，所以「全部機器人」的判斷是**兩欄都是 `null`**（`core/access.py`、migration 025 的 `has_tool_permission()`）。

狀態：`pending`（待審核）、`approved`（已核准）、`rejected`（已拒絕或被撤銷）、`expired`（已過期）。
`expired` 是算出來的：已核准但到期日（台灣時間）已過，API 一律回傳 `expired`，到期日當天仍可使用。

| 權限 | 方法與路徑 | Request | 成功回應 `data` |
|------|-----------|---------|----------------|
| 登入者 | `POST /api/tool-requests` | `{module_id}` | 申請（`status: "pending"`），201 |
| 登入者 | `GET /api/tool-requests/modules` | — | 可申請的模組：已發布、至少有一個可以練習的關卡：`[{id, title, description, domain, step_count}]`，不含機器人的教學內容。學生核准前讀不到模組（RLS），由此端點列出 |
| 登入者 | `GET /api/tool-requests/mine` | — | 我的申請陣列（新的在前，含以前的機器人申請） |
| 教師 | `GET /api/tool-requests?status=pending` | — | 申請陣列，每筆多 `user_id`、`full_name`、`email` |
| 教師 | `PATCH /api/tool-requests/:request_id` | `{action: "approve" \| "reject", expire_date?, daily_quota?}` | 更新後的申請 |

每筆申請的欄位：`{id, kind, module_id, tool_id, title, status, daily_quota, start_date, expire_date, created_at}`。
`title` 是模組名稱、以前申請的機器人名稱，或「全部機器人」；模組已被刪除時是「（已刪除的模組）」。

`POST` 的錯誤代碼：`MODULE_NOT_FOUND`（404，不存在或未發布）、`MODULE_EMPTY`（400，沒有可以練習的關卡）、
`ALREADY_PENDING` / `ALREADY_APPROVED`（409；「全部機器人」的有效核准也算）、`MIGRATION_REQUIRED`（503，還沒跑 025）。
送 `{tool_id}`（舊的申請機器人）回 422。被拒絕或過期後可以再申請，會新增一筆，舊紀錄保留。

`PATCH` 規則（模組申請與以前的機器人申請都一樣）：
- `approve`：任何狀態都可以（也用來延長期限、改次數）。沒傳的欄位都沿用原值：
  - `expire_date`：格式 `YYYY-MM-DD`，不可早於今天（400 `INVALID_EXPIRE_DATE`）。
    **沒傳 → 保留原本的到期日；傳 `null` → 改成不限期**。
    已過期的申請重新核准時一定要傳（新日期或 `null`），否則 400 `EXPIRE_DATE_REQUIRED`
  - `daily_quota`：1–1000，沒傳則沿用原值（預設 10）
  - 例：只改次數送 `{action: "approve", daily_quota: 20}`，到期日不變
- `reject`：只能用在 `pending`（拒絕）或 `approved`（撤銷），其他回 409 `INVALID_STATUS_TRANSITION`

扣次數與每日歸零由 practice / chat API 處理，這裡只設定 `daily_quota`；聊天室關卡每則訊息扣一次。
同一個關卡同時有多筆適用的核准時，優先順序：核准這個模組 > 以前核准這支機器人 > 全部機器人。

---

## 三之二、模組與步驟管理 (Modules)

教授在後台（`/admin/modules`）建立學習模組，把機器人排成步驟 1、2、3…。實作在 `backend/api/modules.py`，需要 migration 010。

**權限**：讀取限教師端（owner / assistant）；新增、修改、刪除、排序、發布**只限 owner**（助教回 403 `PERMISSION_DENIED`）。

| 方法與路徑 | 用途 |
| --- | --- |
| `GET /api/modules` | 所有模組（含未發布），附 `step_count`、`active_step_count` |
| `POST /api/modules` | 建立模組 `{title, description?, domain?}`；一律從未發布開始 |
| `GET /api/modules/:module_id` | 模組與全部步驟（含停用）；每步附 `tool_title`、`tool_status`、`attempt_count`、`can_delete` |
| `PATCH /api/modules/:module_id` | 修改 `title` / `description` / `domain` / `is_published` |
| `DELETE /api/modules/:module_id` | 刪除模組（會一併取消課程指派） |
| `POST /api/modules/:module_id/steps` | 在最後新增步驟 `{tool_id, step_title, is_required?, pass_score?, require_teacher_review?, pass_mode?}`；`pass_mode` = `score`（預設）／`complete`／`teacher_review`，非預設值需要 migration 019 |
| `PATCH /api/modules/:module_id/steps/:step_id` | 修改步驟；停用／啟用用 `{is_active: false/true}` |
| `DELETE /api/modules/:module_id/steps/:step_id` | 刪除步驟，其餘步驟重新編號 1、2、3… |
| `PUT /api/modules/:module_id/steps/order` | 重排 `{step_ids: [...]}`，必須剛好是模組的全部步驟 |

寫入成功時回傳更新後的模組詳情 `{"data": {..., "steps": [...]}}`（刪除模組回 `{success, message}`）。

**保護研究資料**（`step_attempts.step_id` 是 ON DELETE CASCADE，刪步驟會連作答一起刪掉）：

| 情況 | 結果 |
| --- | --- |
| 刪除已有作答的步驟 | 409 `STEP_HAS_ATTEMPTS`，請改用停用：學生看不到、不能作答，作答完整保留 |
| 已有作答的步驟換機器人 | 409 `STEP_HAS_ATTEMPTS`，請停用這一步再新增一個 |
| 刪除已有作答的模組 | 409 `MODULE_HAS_ATTEMPTS`，請改成取消發布 |

**其他檢查**：

| 情況 | 結果 |
| --- | --- |
| 發布時沒有啟用中的步驟 | 400 `MODULE_EMPTY` |
| 發布時有啟用中步驟的機器人未發布 | 400 `TOOL_NOT_PUBLISHED`（訊息列出是哪幾支） |
| 新增／更換的機器人不存在或已封存 | 400 `TOOL_NOT_FOUND` / `TOOL_NOT_AVAILABLE`（草稿機器人可以先排，發布模組時才檢查） |
| `pass_score` 不在 0–100、名稱空白或超過 100 字 | 422 |
| 重排清單和模組的步驟不一致 | 400 `INVALID_ORDER` |
| 還沒跑 migration 010 | 503 `MIGRATION_REQUIRED`（訊息寫出要跑哪一支） |

---

## 四、AI 工具管理 (Tools)

### 已實作：機器人建立、修改與版本（`/api/teacher/tools`，migration 022）

實作在 `backend/api/teacher.py`。下方 `/api/tools` 系列是早期規劃，以這一段為準。

| 權限 | 方法與路徑 | 說明 |
|------|-----------|------|
| HOST、ASSISTANT | `GET /api/teacher/tools` | 全部機器人，每支附 `can_edit`（目前登入者能不能改） |
| HOST、ASSISTANT | `GET /api/teacher/tools/:tool_id` | 單一機器人完整設定（編輯頁用），附 `can_edit`、`attempt_count`（已有幾筆作答用過它）、`used_by`（哪些模組在用，見下方「模組停在舊版」） |
| HOST、ASSISTANT | `POST /api/teacher/tools` | 建立（第 1 版），`created_by` 一律是登入者，回 201 |
| 建立者、HOST | `PATCH /api/teacher/tools/:tool_id` | 修改，只送要改的欄位 |
| HOST | `DELETE /api/teacher/tools/:tool_id` | 刪除；已排進關卡回 409 `TOOL_IN_USE` |

**可建立／修改的欄位**：`title`、`domain`、`target_competency`、`role_instruction`、`system_prompt`、`teaching_strategy`、`rubric_criteria`（可以是空陣列 = 不評分、只給文字回饋，見 #65；`dimension` 不可重複，可帶額外欄位如 `levels`）、`scale_type`（`3_point`～`7_point` 3～7 級量表、`100_point`、`pass_fail`；3、6、7 級需要 migration 032）、`error_taxonomy`。建立時另可帶 `status`（`draft` / `published`，預設 `published`）。

**版本規則：**
- 內容有改才升版：`version` + 1，`updated_by` / `updated_at` 記修改者；內容沒變回 `changed: false`，不升版
- 每一版的完整內容存在 `ai_tool_versions`（只給後端），舊版不會被覆蓋
- 每筆 `ai_evaluations.tool_version` 記評分當時的版本，研究時用 `(tool_id, version)` 查當時的規準
- PATCH 可帶 `expected_version`（打開編輯頁時看到的版本）；之後別人已存新版 → 409 `VERSION_CONFLICT`
- PATCH 可帶 `update_modules`（模組 id 陣列），見下方「模組停在舊版」

**PATCH 回應：**
```json
{
  "data": { "id": "…", "version": 3, "...": "…" },
  "changed": true,
  "rubric_changed": true,
  "attempt_count": 12,
  "used_by": [ "…（有送 update_modules 或內容有改時才有）" ]
}
```
> `rubric_changed`：這次改了 `rubric_criteria` 或 `scale_type`。舊的評分**不會重算**；`attempt_count > 0` 時前端要提醒老師（編輯頁儲存前已會確認）。

| 情況 | 回應 |
|------|------|
| 不是建立者也不是教授 | 403 `PERMISSION_DENIED` |
| 機器人不存在 | 404 `TOOL_NOT_FOUND` |
| 版本已被別人更新 | 409 `VERSION_CONFLICT` |
| 欄位空白、規準名稱空白或重複、級距不合法 | 422 |

> 誰可以修改目前是「建立者 + 教授」，待老師確認；要改只動 `can_edit_tool()`。

### 已實作：複製與範本（#89，migration 023）

實作在 `backend/core/templates.py`（規則）、`backend/api/templates.py`，複製端點在 `teacher.py`、`modules.py`。

| 權限 | 方法與路徑 | 說明 |
|------|-----------|------|
| HOST、ASSISTANT | `POST /api/teacher/tools/:tool_id/copy` | 複製機器人；body 可帶 `title`（不填 =「原本名稱（複本）」），回 201 |
| HOST | `POST /api/modules/:module_id/copy` | 複製模組；body 可帶 `title`，回 201 |
| HOST、ASSISTANT | `GET /api/templates?kind=tool\|module` | 範本清單（新的在前），含 `content`，每個附 `can_delete` |
| 見下 | `POST /api/templates` | 存成範本：`{ "kind": "tool" \| "module", "source_id": "…", "title"?, "description"? }`，回 201 |
| 見下 | `POST /api/templates/:id/use` | 從範本建立；body 可帶 `title`，回 201，附 `kind` |
| 建立者、HOST | `DELETE /api/templates/:id` | 刪除範本；用它建立過的機器人、模組不受影響 |

**權限**：機器人範本 HOST、ASSISTANT 都能存、能用；模組範本只限 HOST（和模組本身一樣）。

**規則：**
- 新的機器人：第 1 版、`draft`、`created_by` 是操作的人（所以一定能改），並存下第 1 版到 `ai_tool_versions`
- 新的模組：未發布；只複製**啟用中**的關卡，順序重編 1、2、3…；聊天室關卡連對話機器人（`chat_room_bots`）一起複製
- 模組的關卡指向**原本的機器人**，不會連機器人一起複製；機器人已封存或已刪除的關卡會略過，回應的 `skipped_steps` 列出名稱
- 學生作答、評分、教師判定、課程指派都**不會**被複製
- 範本存的是當時內容的副本：原本的機器人或模組之後被修改、刪除，範本都不變

**模組複製／從模組範本建立的回應：**
```json
{
  "data": { "id": "…", "title": "學前 IEP（複本）", "is_published": false, "steps": [ … ] },
  "skipped_steps": ["步驟4"],
  "message": "已建立「學前 IEP（複本）」（未發布）；這些關卡的機器人已封存或刪除，沒有複製：步驟4"
}
```

| 情況 | 回應 |
|------|------|
| 助教存或用模組範本、複製模組 | 403 `PERMISSION_DENIED` |
| 刪除別人的範本（非 HOST） | 403 `PERMISSION_DENIED` |
| 機器人／模組／範本不存在 | 404 |
| 範本內容缺少必填欄位 | 400 `TEMPLATE_INVALID` |
| 還沒跑 migration 023 | 503 `MIGRATION_REQUIRED` |

> 案例（`tool_cases`）目前沒有管理功能，等有了再加複製。

### 已實作：模組停在機器人的舊版（#89 後半，migration 024）

同一支機器人被多個模組使用時，老師修改機器人可以**逐個模組**選要不要更新成新版。實作在 `backend/core/tool_lock.py`。

- `module_steps.tool_version`、`chat_room_bots.tool_version`：`NULL` = 跟著最新版（原本的行為）；有值 = 停在這一版
- 停在舊版的關卡：學生作答、提示、記憶設定、聊天室（評分機器人與對話機器人）、教師複核都用 `ai_tool_versions` 裡那一版的**教學內容**，`ai_evaluations.tool_version` 記那一版；機器人的**名稱與狀態**（發布、封存）仍以最新的為準
- 找不到那一版的內容時退回最新版並留 log（不擋住學生）

**`GET /api/teacher/tools/:id` 的 `used_by`：**
```json
[
  {
    "module_id": "…",
    "title": "B 模組",
    "is_published": true,
    "steps": [{ "step_title": "B 的關卡", "kind": "step", "tool_version": 2 }],
    "follows_latest": false,
    "locked_versions": [2]
  }
]
```
> `kind`：`step` = 關卡本身的機器人（作答關卡、聊天室的評分機器人）；`chat_bot` = 聊天室裡的對話機器人。

**`PATCH /api/teacher/tools/:id` 的 `update_modules`：**
- 列在裡面的模組：改用新版（停在舊版的改回跟著最新版）
- 沒列到的模組：跟著最新版的改成**停在修改前那一版**；已經停在更舊版本的不動
- 不送 = 原本的行為（跟著最新版的都用新版，停在舊版的不動）
- 內容沒改也會套用（可以只把某個模組改回跟著最新版），這時不升版、回 `changed: false`
- 還沒跑 migration 024 時要讓模組停在舊版 → 503 `MIGRATION_REQUIRED`，機器人不會被修改

**其他：**
- 模組管理的關卡回傳 `tool_version`（前端顯示「停在機器人第 N 版」）
- 關卡換機器人時清掉 `tool_version`；整份換掉聊天室機器人時，同一支機器人的 `tool_version` 會保留
- 複製模組、存成模組範本時保留 `tool_version`（內容才會一樣）

---

### `GET /api/tools`
**權限**：HOST, ASSISTANT, STUDENT

取得可用 AI 工具列表。學生只能看到有權限使用的工具。

---

### `POST /api/tools`
**權限**：HOST

建立新 AI 工具。

**Request Body：**
```json
{
  "name": "IEP 現況描述練習機器人",
  "description": "協助學生練習撰寫學前 IEP 的現況能力描述",
  "target_audience": "師培生、實習教師",
  "teaching_mode": "complete_then_feedback",
  "system_prompt": "你是一位學前特殊教育的教學助理...",
  "opening_message": "歡迎！今天我們來練習撰寫現況描述...",
  "daily_usage_limit": 5,
  "estimated_minutes": 30
}
```
> `teaching_mode`：`guided`（過程引導）| `complete_then_feedback`（作答後回饋）| `scenario`（情境互動）| `mixed`

---

### `PUT /api/tools/:tool_id`
**權限**：HOST

更新 AI 工具設定。若該工具已有學生作答，系統自動建立新版本，舊版本資料保留。

---

### `POST /api/tools/:tool_id/rubric`
**權限**：HOST

建立或更新工具的評分規準（Rubric）。

**Request Body：**
```json
{
  "scale_type": "4_point",
  "pass_threshold_percent": 75,
  "dimensions": [
    {
      "name": "功能性描述",
      "weight": 30,
      "levels": [
        { "score": 4, "description": "完整描述學生的優勢與需求，有具體行為觀察" },
        { "score": 3, "description": "描述大致完整，但缺乏部分細節" },
        { "score": 2, "description": "描述籠統，缺乏行為觀察" },
        { "score": 1, "description": "未描述或僅列障礙類別" }
      ]
    },
    {
      "name": "去標籤化用語",
      "weight": 20,
      "levels": [...]
    }
  ]
}
```
> `scale_type`：`4_point` | `5_point` | `100_point` | `pass_fail`

---

### `POST /api/tools/:tool_id/cases`
**權限**：HOST

新增練習案例（虛構個案情境）。

**Request Body：**
```json
{
  "title": "個案：小明",
  "content": "小明，5歲2個月，診斷為自閉症類群障礙...",
  "task_description": "根據上方個案資料，請撰寫小明的現況能力描述。",
  "order": 1
}
```

---

### `POST /api/tools/:tool_id/hints`
**權限**：HOST

設定分層提示內容。`mode = "prompt"` 時 `content` 是給 AI 的指令，AI 依學生作答產生提示；`mode = "fixed"`（或不寫）時 `content` 就是給學生看的文字。

**Request Body：**
```json
{
  "hints": [
    {
      "level": 1,
      "trigger": "score_below_threshold",
      "mode": "prompt",
      "content": "用一個問句引導學生注意情境，不要直接給答案"
    },
    {
      "level": 2,
      "trigger": "student_request",
      "mode": "fixed",
      "content": "功能性描述通常包含：情境（在哪裡）、行為（做什麼）、頻率（多常）"
    },
    {
      "level": 3,
      "trigger": "student_request",
      "content": "例如：在自由遊戲時間，小明能夠獨立完成拼圖（10片）...",
      "is_example": true,
      "warn_copy": true
    }
  ]
}
```

---

### `POST /api/teacher/tools/preview`（#92）
**權限**：教師端（owner / assistant）

以「測試學生」身分用**還沒儲存**的機器人設定試作答。回 SSE，事件和學生送出作答（`POST /api/practice/sessions/:session_id/submit`）同一套，前端可以共用解析。
**不寫任何作答紀錄**（`step_attempts`、`ai_evaluations`、`prompt_logs`）、不扣次數、不建立 Session，所以不會出現在學習監控、複核與匯出。AI 用量照樣記在 `ai_usage_logs`（`access_mode = "preview"`，不算進課程月預算）。

**Request Body：**
```json
{
  "tool": {
    "tool_id": "編輯既有機器人時帶上（選填）",
    "title": "觀察紀錄教練",
    "system_prompt": "…",
    "role_instruction": "…",
    "rubric_criteria": [{"dimension": "客觀描述", "max_score": 50, "description": "…"}],
    "scale_type": "4_point",
    "teaching_strategy": {"hints": [ … ]},
    "error_taxonomy": [ … ]
  },
  "content": "測試學生的作答",
  "pass_score": 75,
  "pass_mode": "score",
  "request_hint": false,
  "history": [
    {"total_score": 40, "dimension_scores": [ … ]},
    {"hint_level": 1}
  ]
}
```
- `tool` 的欄位和建立機器人相同，但都可以先空著；`system_prompt` 空白時用預設的評分助理指令
- `history`：前幾次預覽的結果（舊到新，最多 20 筆），把每次 `preview_done.record` 原樣放進來，用來模擬第幾次作答、已用幾則提示、上次分數（決定要評分、給提示還是建議找老師）
- 沒有評分規準 → 只給 `feedback_complete` 文字回饋
- `score_start` 多 `preview: true`、`attempt_number`；最後一定有 `preview_done: {record: {total_score, dimension_scores, hint_level}}`
- 個資 → `400 PII_DETECTED`；評分規準名稱重複 → `422`；AI 失敗 → `error` 事件（仍有 `preview_done`）

### `POST /api/teacher/tools/preview/chat`（#92）
**權限**：教師端（owner / assistant）

用還沒儲存的系統指令預覽對話機器人回一則訊息。Body：`{tool, message, history: [{role: "student" | "bot", content}]}`（最多 40 則）。
回 `{"data": {"reply", "bot_name"}}`。不寫 `chat_messages`、不扣次數；只預覽這一支機器人（不經調度員、不查課程教材）。
個資 → `400 PII_DETECTED`；AI 失敗 → `502 PREVIEW_FAILED`。

---

## 五、練習與 AI 評分 (Practice)

### `POST /api/practice/sessions`
**權限**：STUDENT

建立新的練習 Session（開始一次練習）。

**Request Body：**
```json
{
  "tool_id": "uuid",
  "case_id": "uuid",
  "course_id": "uuid"
}
```

**Response 201：**
```json
{
  "data": {
    "session_id": "uuid",
    "tool": { "name": "...", "opening_message": "..." },
    "case": { "title": "個案：小明", "content": "..." },
    "task_description": "根據上方個案資料...",
    "started_at": "2026-08-30T13:00:00Z"
  }
}
```

---

### `POST /api/practice/sessions/:session_id/submit`
**權限**：STUDENT

提交作答，觸發 AI 評分。回傳使用 **SSE（Server-Sent Events）** 串流。

**Request Body：**
```json
{
  "content": "小明目前在語言方面...",
  "version_note": "第一次作答"
}
```

**送出前的檢查**（依序；任一不過就不寫入作答、不呼叫 AI）：

| 檢查 | 不通過時 |
| --- | --- |
| 個資偵測 | 400 `PII_DETECTED` |
| 指派：課程指派（active 成員、課程未封存、邀請碼可用日期未過）或逐位核准（期限內），且模組已發布、機器人 published | 403 `NOT_ASSIGNED`；課程可用日期已過為 403 `ACCESS_EXPIRED`；自備金鑰方案為 403 `API_KEY_REQUIRED`；核准已過期為 403 `PERMISSION_EXPIRED` |
| 解鎖：步驟啟用中，且前面的必修步驟都已通過（教師已發布的判定分數優先於 AI 結果；規則見 `core/step_unlock.py`） | 403 `STEP_DISABLED`；前面還有必修步驟沒通過為 403 `STEP_LOCKED`（訊息會寫出是哪一步） |
| 練習 Session：`session_id` 必須是 UUID；第一次出現就建立並屬於登入者，之後只有本人能用（migration 009；還沒跑時不檢查、作答照常） | 400 `INVALID_SESSION_ID`；別人的 Session 為 403 `SESSION_FORBIDDEN` |
| 每日額度（逐位核准的自主模式，以及課程的免費邀請碼；送出就扣 1，只拿到提示也算，AI 評分因系統錯誤失敗會退回；台灣時間 0 點歸零） | 429 `QUOTA_EXCEEDED` |

教師端（owner / assistant）不做指派與額度檢查；關卡解鎖和學生相同（#118）。

**Response**：`Content-Type: text/event-stream`

```
event: score_start
data: {"session_id": "uuid", "attempt_id": "uuid", "attempt_number": 1, "quota": {"used": 3, "quota": 10}}
  → quota 只有自主模式才有（今天已用次數 / 每日上限，已含這次）；課程模式為 null

event: tutor_decision
data: {"action": "evaluate", "attempt_number": 1, "last_score_percent": null}
  → action 可為："evaluate" | "give_hint" | "encourage" | "escalate"

（若 action="evaluate" 或 "encourage"，繼續以下事件）
event: analysis_start
data: {"total_dimensions": 2}

event: dimension_score
data: {"dimension": "功能性描述", "score": 3, "max_score": 4, "reason": "...", "evidence": "...", "progress": "1/2"}

event: score_complete
data: {"total_score": 6, "max_total_score": 8, "percentage": 75.0, "passed": true, "needs_teacher_review": false, "overall_feedback": "...", "confidence": 0.9, "dimension_scores": [...]}

（若 action="give_hint"）
event: hint
data: {"level": 1, "content": "...", "message": "先依照提示修改後，再重新提交作答。"}

（若 action="encourage"）
event: encouragement
data: {"message": "你已經非常接近通過標準了！..."}
接著繼續 analysis_start → dimension_score × N → score_complete

（若 action="escalate"）
event: escalation
data: {"message": "你已嘗試 4 次，建議與老師討論後再繼續練習。", "suggest_teacher_review": true}
```

> **注意**：AI 評分結果（`ai_evaluations` 表）與教師最終判定（`teacher_evaluations` 表）**分開儲存，互不覆蓋**。

---

### `GET /api/practice/sessions/:session_id/hints`
**權限**：STUDENT

取得分層提示（依當前分數與已使用層級決定回傳內容）。

**Response 200：**
```json
{
  "data": {
    "available_level": 2,
    "hint": {
      "level": 2,
      "content": "功能性描述通常包含：情境、行為、頻率..."
    },
    "next_level_available": true,
    "next_level_requires": "student_request"
  }
}
```

---

### `GET /api/practice/steps/:step_id/quota`
**權限**：登入者（身分取自 token）

送出作答前查詢今天還能作答幾次，**只查不扣**。跨日（台灣時間 0 點）時 `used` 視為 0，規則與送出時扣次數相同。

**Response 200（自主模式）：**
```json
{
  "data": {
    "mode": "permission",
    "used": 3,
    "quota": 10,
    "remaining": 7,
    "expire_date": "2026-10-31"
  }
}
```

**Response 200（教師端，或沒有掛邀請碼的課程成員，不限次數）：**
```json
{
  "data": { "mode": "course", "used": null, "quota": null, "remaining": null, "expire_date": null }
}
```
`mode` 為 `course`（課程指派）、`permission`（逐位核准）或 `staff`（教師端）。
課程的免費邀請碼和逐位核准一樣有 `used` / `quota` / `remaining`，`expire_date` 是邀請碼的可用日期。
判斷「不限次數」請看 `quota` 是否為 `null`，不要只看 `mode`。`expire_date` 為 `null` 代表不限期。

**錯誤**：與送出作答相同 — 401 `UNAUTHORIZED`、403 `NOT_ASSIGNED`、403 `ACCESS_EXPIRED`、403 `API_KEY_REQUIRED`、
403 `PERMISSION_EXPIRED`；步驟不存在 404。
`remaining` 為 0 時送出會得到 429 `QUOTA_EXCEEDED`，前端可先停用送出按鈕。

---

### `GET /api/practice/modules/:module_id/progress`
**權限**：登入者（身分取自 token）

目前登入者在模組裡每個**啟用中**步驟的進度與解鎖狀態，前端用來顯示 🔒 與停用送出按鈕。停用的步驟不會出現在清單裡。

**Response 200：**
```json
{
  "data": [
    { "step_id": "…", "step_order": 1, "step_title": "步驟1 案例資料整理", "is_required": true, "passed": true,  "locked": false, "locked_by": null },
    { "step_id": "…", "step_order": 2, "step_title": "步驟2 功能性現況",   "is_required": true, "passed": false, "locked": false, "locked_by": null },
    { "step_id": "…", "step_order": 3, "step_title": "步驟3 優勢與需求",   "is_required": true, "passed": false, "locked": true,  "locked_by": "步驟2 功能性現況" }
  ]
}
```
- 前面的**必修**步驟沒通過，後面的步驟 `locked = true`；選修步驟沒通過不擋。
- 「通過」：該步驟任一次作答通過即可；有已發布且有給分的教師複核時以教師分數對照 `pass_score`，否則看 AI 評分結果。
- 教師端的解鎖規則和學生相同（#118），依自己的作答計算；另外可以看未發布的模組。

**錯誤**：401 `UNAUTHORIZED`；學生查詢未發布的模組 404 `MODULE_NOT_FOUND`。

---

### `GET /api/practice/steps/:step_id/memory`
**權限**：登入者（身分取自 token），需已被指派此步驟

查看這支機器人對目前登入者記得什麼。只讀，不呼叫 LLM、不扣額度。規則見 `docs/LLM_SYSTEM.md` 6.3。

**Response 200：**
```json
{
  "data": {
    "enabled": true,
    "attempts": [
      {
        "attempt_number": 1,
        "score": 45.0,
        "weakest_dimension": "功能性描述",
        "errors": ["僅列診斷名稱"],
        "hints_given": 1,
        "teacher_score": null
      }
    ],
    "recurring_errors": [],
    "prior_steps": [
      { "step_order": 1, "step_title": "步驟1 案例資料整理", "passed": true }
    ]
  }
}
```
- `attempts` 由舊到新；`score` 為 `null` 表示那次只拿到提示、沒有評分。
- `teacher_score` 只會出現**已發布**的教師複核分數。
- `prior_steps` 只列步驟，不回傳前面步驟的作答全文。
- 教授在 `teaching_strategy.memory.enabled` 關掉時，回 `enabled: false` 與空清單。

**錯誤**：401 `UNAUTHORIZED`、403 `NOT_ASSIGNED`、403 `PERMISSION_EXPIRED`；步驟不存在 404。

---

### `GET /api/practice/sessions/:session_id/history`
**權限**：STUDENT, HOST, ASSISTANT

取得本次練習的所有提交歷程（包含每次提交內容與對應評分）。

---

### `POST /api/practice/modules/:module_id/coherence-check`
**權限**：STUDENT

當學生完成模組所有步驟後呼叫，跨步驟檢查 IEP 前後一致性。回傳 SSE 串流。

**Query Parameters：**
- `user_id`（必填）

**Response**：`Content-Type: text/event-stream`

```
event: coherence_start
data: {"total_checks": 3, "total_steps": 7}

event: coherence_check
data: {"check_name": "優勢與目標對應", "is_ok": false, "problem": "步驟1描述的口語優勢未在步驟3目標中呈現", "suggestion": "修改步驟3，將優勢納入目標設計", "go_to_step_order": 3, "progress": "1/3"}

event: coherence_complete
data: {"overall_coherent": false, "passed_checks": 2, "failed_checks": 1, "strengths": ["需求與策略對應"], "issues": [{"check_name": "...", "problem": "...", "suggestion": "...", "go_to_step_order": 3}], "summary": "發現 1 處跨步驟不一致，建議修改步驟 3。"}
```

---

## 五之一、多機器人聊天室 (Chat Room) ✅（#68，migration 020）

聊天室關卡（`module_steps.step_type = 'chat'`）取代「寫完一份作答再送出」：學生一則一則對話，**每則只由一個機器人回答**。
參考 ChatGPT 網頁版用 @ 叫出不同 GPTs：所有機器人共用同一段對話。

- **評分機器人** = 關卡本身的 `module_steps.tool_id`；學生 `@評分機器人名稱` 或按「送出評分」時評整段對話，
  結果照舊寫 `step_attempts`（`user_input_content` = 對話紀錄、`structured_data.source = "chat"`）與 `ai_evaluations`，
  通過方式看 `pass_mode`；教師判定寫 `teacher_reviews`，兩者分開
- **對話機器人** = `chat_room_bots`（名稱、出場時機）；學生 `@名稱` 指定，沒指定時調度員依內容選一個（只有一個時直接由它回答）
- **每日次數按每一則學生訊息扣一次**；個資命中 400，不存、不扣
- 對話存在 `chat_messages`（`routing.by` = `mention` / `router` / `only_bot` / `evaluate`），只給後端讀寫

### 一個模組一個聊天室（#108，migration 030）

老師 2026-11-26 決定：**模組全部改成聊天，一個模組一個聊天室**。資料結構保留關卡：學生畫面把整個模組合成一間連續的聊天室，關卡是裡面的「階段」。

- 訊息、評分、教師複核、解鎖、表單（#80）、匯出都照舊記在各階段的 `step_id` 底下
- 機器人回覆時看得到**整個模組最近 40 則**對話（跨階段接續）；學習助教「同一個問題問了幾次」看整個模組
- **送出評分只評目前階段的對話**；通過後前端重新讀取，後端給下一個階段，前一階段的成果照 #84 傳下去
- 對話機器人可以只在某個階段（`chat_room_bots.step_id`），也可以整個模組共用（`module_id`，`step_id` 為 NULL）；同一支或同名時以階段的為準
- 階段沒有任何對話機器人時（例如原本的作答關卡轉過來的），**評分機器人陪學生對話**；這時 @ 評分機器人仍是送出評分
- migration 030 把既有的 `answer` 關卡全部改成 `chat`，`step_type` 預設改成 `chat`；送出訊息不再擋作答關卡（拿掉 `NOT_CHAT_STEP`）

#### `GET /api/chat/modules/:module_id?step_id=`
```json
{ "data": {
    "module_id": "…", "module_title": "IEP 模組",
    "stages": [{ "step_id": "…", "step_order": 1, "step_title": "家長晤談", "is_required": true, "passed": true,
                 "locked": false, "locked_by": null, "form_pending": false,
                 "evaluator_name": "晤談評分", "intro": "評分機器人的開場白（role_instruction）", "target_competency": "" }],
    "current_step_id": "…",
    "completed": false,
    "messages": [{ "id": "…", "step_id": "…", "role": "student", "content": "…", "bot_name": null, "routed_by": null, "sources": [], "attempt_id": null, "created_at": "…" }],
    "room": { "chat": true, "step_id": "…", "step_title": "…", "bots": [ … ], "evaluator": { "tool_id": "…", "name": "…" },
              "evaluator_chats": false, "pass_mode": "score", "scoring": true, "quota": { … } } } }
```
- `current_step_id`：`?step_id=` 指定且沒鎖住就用它（回去看已通過的階段）；否則第一個還沒通過、沒鎖住的；都通過就停在最後一個
- `completed`：必修階段都通過（模組正式的完成條件見 #85）
- 學生：模組要已發布（否則 `404 MODULE_NOT_FOUND`）；權限同 `check_step_access`
- 傳訊息照舊用 `POST /api/chat/sessions/:session_id/steps/:step_id/messages`，`step_id` 帶 `room.step_id`

#### 分層提示（方案 C，2026-12-01 決定）
老師在機器人的 `teaching_strategy.hints` 寫第 1、2、3… 層，每層 `trigger` = `score_below_threshold`（沒過時自動給）或 `student_request`（學生要了才給），依序給。

每層的 `mode`（#119）：`prompt` = 老師寫的是給 AI 的指令，AI（`GEMINI_LIGHT_MODEL`）依指令＋學生這次的作答＋最弱構面的評分規準即時產生提示，指令原文不會給學生看；產生失敗時改依評分規準產生（`source = generated`），再不行就這次不給。`fixed`（或沒寫 `mode` 的舊資料）= 照老師寫的文字給，`personalize` 開著時稍微依作答改寫。`is_example` 的層不論哪種 mode 都附上「不要照抄」提醒。

- **送出評分沒過**（分數模式、`revision_required`）：下一層是「自動給」就附在評分結果後面（SSE `hint`、`bot_reply`，訊息 `routed_by = "hint"`），作答的 `tutor_action = give_hint`；下一層要學生自己按時只送 `hint_status`。分數低於 60% 且這個階段已經沒過 3 次以上 → 改成建議找老師（SSE `escalate`，`tutor_action = escalate`），不給提示。送出即通過、老師複核的階段不自動給
- **`POST /api/chat/sessions/:session_id/steps/:step_id/hint`**（學生按「我需要提示」，JSON）：給下一層（不論哪種觸發），**不扣每日次數**；回 `{hint, message, status}`。還沒送出過評分 → `400 NO_ATTEMPT_YET`；提示用完 → `hint = null`、`message` 是說明文字。AI 預算用完 → `429`
- 老師沒寫提示時由 AI 依評分最弱的構面產生，最多 3 層
- 每則提示寫進 `prompt_logs`（掛在這個階段最新一次作答），也存成一則聊天訊息；訊息多 `hint: {level, trigger, source}`
- `room.hints = {available, used, total, needs_attempt}`：`total = null` 代表由 AI 產生

#### 教師端：`GET /api/chat/modules/:module_id/users/:user_id`
某位學生在整個模組的對話，每則多 `stage`（「階段 2：現況描述」）；另有 `stages[]`（`passed`、`form_pending`）。只限教師端，不扣次數、不呼叫 AI。前端在學習監控的「學生概述」裡。

#### 教師端：`GET` / `PUT /api/modules/:module_id/chat-bots`
整個模組共用的對話機器人，body 同下面的階段設定。不能放任何階段的評分機器人（`EVALUATOR_IN_LIST`），名稱不能和任何階段的評分機器人一樣（`DUPLICATE_NAME`）；還沒跑 030 時 `PUT` 回 `503 MIGRATION_REQUIRED`。

### 學生附檔、機器人的參考檔（#112，migration 031）

檔案取出文字（`core/file_text.py`：pdf、docx、pptx、txt、md，20 MB、300 頁內），原始檔存進 Storage（migration 034，見下面「原始檔的保存與下載」），回應與清單裡的 `file_id`／`file` 用來下載。

#### 學生附檔：`POST /api/chat/sessions/:session_id/steps/:step_id/attachments`（SSE）
multipart：`file`（必填）、`content`（選填，同一則的文字，最多 2000 字）。回應的事件與 `.../messages` 相同。

- 取出文字 → 個資檢查 → 存成一則學生訊息，`attachment = {name, type, chars, text}`；沒打字時 `content` 是「（上傳檔案：檔名）」
- 回答的機器人讀得到檔案內容（最多約 6,000 字）；送出評分時算進這個階段的對話（每份最多 8,000 字，整段對話上限 20,000 字）
- 照樣扣一次每日次數；以下錯誤都**不存、不扣**：`400 UNSUPPORTED_FILE`／`FILE_TOO_LARGE`／`EMPTY_FILE`／`BROKEN_FILE`（取文字錯誤）、`400 EMPTY_TEXT`（讀不到文字，例如掃描檔）、`400 ATTACHMENT_TOO_LONG`（文字超過 30,000 字）、`400 PII_DETECTED`（檔名或檔案內容有個資）
- 原始檔存進 Storage，`attachment.file_id` 記檔案 id（本人與教師端可以下載）；存不成功回 `502 STORAGE_FAILED`／`403 COURSE_ARCHIVED`／`503 MIGRATION_REQUIRED`，這則**不存、退回次數**
- 還沒跑 031：`503 MIGRATION_REQUIRED`（已扣的次數會退回）
- 訊息回給前端時 `attachment` 只有 `name`、`type`、`chars`，有原始檔的多 `file_id`（不含檔案內容）；下載用 `GET /api/files/:file_id/download`。匯出多 `attachment_name`、`attachment_chars`

#### 機器人的參考檔：`/api/teacher/tools/:tool_id/materials`
| 方法 | 路徑 | 說明 |
|---|---|---|
| `GET` | `/api/teacher/tools/:tool_id/materials` | 清單（教師端）；每份多 `file`（上傳的原始檔，貼上文字的是 `null`） |
| `POST` | `/api/teacher/tools/:tool_id/materials` | 貼上文字 `{title, content}` |
| `POST` | `/api/teacher/tools/:tool_id/materials/upload` | 上傳檔案（multipart：`file`、`title`）；保存原始檔，回應多 `file` |
| `GET` | `/api/teacher/tools/:tool_id/materials/:material_id/chunks` | 看切段結果 |
| `DELETE` | `/api/teacher/tools/:tool_id/materials/:material_id` | 刪除 |

- 新增、刪除限機器人建立者或教授（`403 PERMISSION_DENIED`）；個資（檔名或內容）`400 PII_DETECTED`；還沒跑 031／034 `503 MIGRATION_REQUIRED`；原始檔存不成功 `502 STORAGE_FAILED`，剛新增的參考檔也會刪掉
- 用法：這支機器人在聊天室**回答**前用學生的訊息（或附檔開頭）搜尋自己的參考檔，相關的段落放進 prompt、`routing.sources` 標出引用；當**評分機器人**時用這個階段最近的對話搜尋，段落放進評分的 system prompt。沒有參考檔的機器人不會多花向量費用
- 和課程教材（五之二）分開：課程教材給學習助教查；參考檔只給這支機器人

### 原始檔的保存與下載（#112，migration 034）

原始檔放在 Supabase Storage 的私有 bucket `uploads`，前端拿不到路徑；下載一律先問後端，後端檢查權限後給 5 分鐘有效的連結。

| 權限 | 方法與路徑 | 說明 |
|---|---|---|
| 登入者 | `GET /api/files/:file_id/download` | `{url, filename, expires_in}`；前端直接打開 `url` 就會下載（檔名是原本的檔名） |
| 課程成員、教師端 | `GET /api/courses/:course_id/files` | 這門課的教材檔（新的在前）；學生只看得到可以下載的。不是成員 `403 NOT_COURSE_MEMBER` |
| 教師端 | `PATCH /api/files/:file_id` | `{downloadable}`：開放或收回學生下載；只限課程教材（`400 NOT_COURSE_MATERIAL`） |
| 教師端 | `DELETE /api/files/:file_id` | 只刪原始檔，取出的文字保留。參考檔限機器人建立者或教授（`403`）；學生附的檔不能單獨刪（`400 STUDENT_FILE`） |

檔案欄位：`{id, purpose, material_id, filename, file_type, size_bytes, char_count, for_bot, downloadable, created_at}`。

**誰可以下載**（不行的一律 `404 FILE_NOT_FOUND`，不透露檔案存不存在）：

| `purpose` | 學生 | 教師端 |
|---|---|---|
| `course_material` 課程教材 | 這門課的 active 成員，而且 `downloadable = true`；有對應教材（`material_id`）時，教材的 `visible_to_students` 也要是 `true` | 可以 |
| `tool_reference` 機器人的參考檔 | 不行 | 可以 |
| `chat_attachment` 學生附檔 | 只有本人 | 可以 |

**什麼時候會刪**：刪教材、參考檔、機器人、模組、關卡、帳號時一起刪。**課程封存時，這門課的教材原始檔與學生附的檔都會刪除，取消封存也無法復原**（取出的文字與聊天紀錄保留）；自主探索附的檔不屬於任何課程，不受影響。帳號去識別化時刪掉學生附的檔，聊天紀錄裡的附檔名稱換成「學生附檔」（失敗回 `502 FILE_CLEANUP_FAILED`，去識別化不執行）。

**上傳 API 都已經接上**（課程教材、參考檔、聊天室附檔）。以後新的上傳 API 照這樣接（取出文字之後）：

```python
from core.files import StoredFileError, check_upload, store_upload

check_upload(filename, data, text)          # 選用：先檢查、不寫入；聊天室放在扣次數之前
file = await store_upload(                  # 檢查 → Storage → stored_files；失敗拋 StoredFileError（status_code, code, message, detail）
    purpose="chat_attachment", filename=filename, data=data, text=text, uploaded_by=user.id,
    user_id=user.id, module_id=module_id, step_id=step_id,
    course_id=course_id,                    # 課程模式一定要給，封存時才刪得到；自主探索給 None
)
# 把 file["id"] 記進 chat_messages.attachment 的 file_id，前端用它呼叫下載
```
課程教材：`purpose="course_material"`、`course_id`、`material_id`（`add_material()` 的結果；只給下載的檔不用）、`for_bot`、`downloadable`。
參考檔：`purpose="tool_reference"`、`tool_id`、`material_id`、`for_bot=True`。

存檔的錯誤：`400 PII_DETECTED`（檔名或內容）／`EMPTY_TEXT`／`EMPTY_FILE`／`FILE_TOO_LARGE`／`UNSUPPORTED_FILE`、`403 COURSE_ARCHIVED`、`502 STORAGE_FAILED`、`503 MIGRATION_REQUIRED`。

### `GET /api/chat/steps/:step_id`
（單一關卡的舊畫面用）不是聊天室的關卡回 `{"data": {"chat": false}}`。聊天室回 `chat`、`bots[]`（`tool_id`, `name`, `when_to_use`；只列已發布的）、
`evaluator`（`tool_id`, `name`）、`pass_mode`、`scoring`、`messages[]`（只有自己的）、`quota`。

### `POST /api/chat/sessions/:session_id/steps/:step_id/messages`（SSE）
Body：`{"content": "…（最多 2000 字）", "evaluate": false}`；`evaluate: true` 可不帶 content（「送出評分」按鈕）。

| 事件 | 內容 |
|------|------|
| `message_saved` | `message`（學生這則；只按送出評分時為 null）、`quota` |
| `bot_selected` | `tool_id`, `bot_name`, `by`, `reason` |
| `bot_reply` | `message`（機器人回覆；評分時是評分摘要，帶 `attempt_id`） |
| 評分時另有 | `score_start`、`analysis_start`、`dimension_score`、`score_complete` 或 `feedback_complete`、`pass_status`（同作答關卡） |
| `error` / `quota_refunded` | 回覆失敗時退回這次次數 |

錯誤：`400 PII_DETECTED`、`400 EMPTY_MESSAGE`、`400 NO_CHAT_BOTS`（沒有對話機器人、也沒有評分機器人）、
`403`（沒被指派、沒解鎖、Session 不是自己的）、`429 QUOTA_EXCEEDED`、`503 MIGRATION_REQUIRED`。

### 教師端：`GET` / `PUT /api/modules/:module_id/steps/:step_id/chat-bots`
`PUT` 整份換掉：`{"bots": [{"tool_id", "display_name"（1–30 字）, "when_to_use"（≤300 字）}]}`，最多 8 個，只限教授。
評分機器人不能再加進清單（`EVALUATOR_IN_LIST`）、名稱不能重複也不能和評分機器人同名（`DUPLICATE_NAME`）、同一支機器人只能加一次（`DUPLICATE_TOOL`）。
新增步驟時帶 `step_type: "chat"` 就是聊天室關卡（需要 migration 020）。

---

## 五之二、學習助教的教材 (Course Materials) ✅（#67，migration 021）

老師確認：學習助教接「老師的教材講義」＋「學生自己的作答紀錄」。
- 聊天室設定裡勾 `use_materials` 的機器人就是學習助教：回答前用學生的問題搜尋**這門課**的教材（pgvector，不跨課程，相似度太低的段落不用），
  加上學生**自己**最近的作答與回饋（教師已發布的判定優先），回答時標出引用段落；找不到就說「教材裡沒有找到」
- SSE 多一個 `materials_used`（`sources`：引用的段落），`bot_reply.message.sources` 同一份
- 助教的回答不算評分，不寫 `ai_evaluations`
- **不直接給答案**（老師 11/24 確認）：先用反問、提示、指出教材段落引導；同一個問題（和之前問助教的提問向量相似度 ≥ 0.85）問到第 `TUTOR_ANSWER_AFTER` 次（預設 3）才直接給答案並說明理由。`routing.answer_mode` = `guide` / `answer`、`routing.times_asked` 記在 `chat_messages`；相似度算不出來時一律繼續引導
- 教材新增時先過個資檢查（命中 400 `PII_DETECTED`，整份不存）；向量用 `GEMINI_EMBEDDING_MODEL`（預設 `gemini-embedding-001`，768 維），一律用平台金鑰

| 端點（限教師端） | 說明 |
|---|---|
| `GET /api/courses/:course_id/materials` | 教材清單（`title`、`char_count`、`chunk_count`、`visible_to_students`…） |
| `POST /api/courses/:course_id/materials` | `{title, content, visible_to_students}`（`visible_to_students` 必填；最多 200,000 字）→ 切段、算向量、存入；`400 EMPTY_MATERIAL / MATERIAL_TOO_LONG / PII_DETECTED`、`502 EMBEDDING_FAILED` |
| `POST /api/courses/:course_id/materials/upload` | multipart：`file`（pdf、docx、pptx、txt、md，≤ 20 MB；PDF ≤ 300 頁）、`title`（選填，預設檔名）、`visible_to_students`（給機器人參考時必填，`true`／`false`）、`for_bot`、`downloadable`（見下方）→ 取文字後同上；`400 UNSUPPORTED_FILE / FILE_TOO_LARGE / BROKEN_FILE / EMPTY_FILE`，掃描的 PDF 沒有文字層回 `EMPTY_MATERIAL` |
| `GET /api/courses/:course_id/materials/:id/chunks` | 看切段結果 |
| `PATCH /api/courses/:course_id/materials/:id` | `{visible_to_students}` 改學生可不可以看；舊教材（沒有全文）打開給學生時把切段拼回存成全文 |
| `DELETE /api/courses/:course_id/materials/:id` | 刪除（切段一起刪） |

上傳的檔案只依內容判斷格式（不只看副檔名），取出文字（`core/file_text.py`）後走同一個 `core/materials.add_material()`；原始檔存進 Storage（#112，034）。

上傳另外可以帶（multipart，都選填）：
- `for_bot`（預設 `true`）：給機器人參考，也就是上面的切段、向量、學習助教會查；這時 `visible_to_students` 必填（沒帶回 `422 VISIBILITY_REQUIRED`）
- `downloadable`（預設 `false`）：這門課的學生可以下載原始檔。給機器人的教材還要 `visible_to_students = true` 學生才下載得到（回應的 `message` 會提醒）
- 兩個都 `false`：`400 NO_USE_SELECTED`。只有 `downloadable`、沒有 `for_bot`：不切段、不算向量，不出現在教材清單，在 `GET /api/courses/:course_id/files` 看得到；回應是 `{data: {file}}`
- 回應多 `file`（`{id, filename, …}`，見「原始檔的保存與下載」）；檔名有個資 `400 PII_DETECTED`、課程已封存 `403 COURSE_ARCHIVED`、原始檔存不成功 `502 STORAGE_FAILED`（剛新增的教材也會刪掉）

#### 學生看老師核准的教材（migration 033）

老師新增／上傳教材時一定要選學生可不可以看（`visible_to_students`，沒帶回 422）；選可以的，連全文（取出的文字）一起存進 `course_materials.content`。
學生在課程頁左欄的「教材」打開 `/student/courses/:course_id/materials` 看。

| 端點（課程 active 成員或教師） | 說明 |
|---|---|
| `GET /api/courses/:course_id/student-materials` | 開放給學生的教材清單（`id`、`title`、`source_type`、`char_count`、`created_at`，新的在前），不含全文 |
| `GET /api/courses/:course_id/student-materials/:id` | 一份教材的全文（`content`）；沒開放的回 `404 MATERIAL_NOT_FOUND` |

不是課程成員（或還在等核准）回 `403 NOT_COURSE_MEMBER`；還沒跑 033 回 `503 MIGRATION_REQUIRED`。

---

## 五之三、AI 用量與每月預算 ✅（#81，migration 028）

- 每一次 AI 呼叫寫一列 `ai_usage_logs`：功能（逐項評分、整體回饋、提示、錯誤偵測、跨步驟檢核、聊天調度、聊天回覆、向量）、模型、輸入／輸出 token、估計費用、延遲、成功與否、平台或學生自備金鑰
- 費用依 `MODEL_PRICES` 價目表估算（預設值在 `core/config.py`），實際以 Google Cloud 帳單為準
- **每月預算**：`courses.monthly_ai_budget_usd`（`PATCH /api/courses/:id`，`null` = 不限）；自主探索用環境變數 `AUTONOMOUS_MONTHLY_BUDGET_USD`。只算平台金鑰，月份以台灣時間計
  - 用到 `BUDGET_WARN_RATIO`（預設 0.8）：`score_start.budget` / `message_saved.budget` 的 `level = "warn"`
  - 用完：送出作答、聊天訊息回 `429 BUDGET_EXCEEDED`，不建立作答、不扣次數；**聊天室「送出評分」不擋**，讓已經聊完的學生能完成
  - 查不到預算（例如還沒跑 023）時不擋學生

### `GET /api/courses/:course_id/ai-usage?month=YYYY-MM`（限教師端）
預設本月。回傳 `total`、`by_feature`、`by_tool`、`by_model`、`by_day`（每項含 `calls`、`failed`、`input_tokens`、`output_tokens`、`platform_cost_usd`、`student_key_cost_usd`），本月另有 `budget`（`used_usd`、`budget_usd`、`ratio`、`level`）。`400 INVALID_MONTH`、`503 MIGRATION_REQUIRED`。

## 五之四、跨步驟結構化資料傳遞 ✅（#84，需求說明書 BLD-006）

- **設定**：關卡的 `pass_forward_keys`（`POST`／`PATCH /api/modules/:module_id/steps…`）：`[{label（≤30 字）, description（≤200 字）}]`，最多 10 個
- **抽出**：作答「通過」時（分數達標、送出即通過、老師複核後通過；聊天室是送出評分通過時），AI 依欄位從作答／整段對話抽出，存 `step_attempts.structured_data.forward.ai_fields`；SSE 多一個 `forward_extracted`（`fields`）。抽出失敗不影響通過
- **教師修正**：`PUT /api/review/submissions/:id/forward` `{fields: {欄位: 內容 | null}}`（限教師端）→ `teacher_fields`，**教師版本優先**，AI 原始值保留、之後也不會覆蓋；`GET /api/review/submissions/:id` 多 `forward`（每個欄位的 `ai_value`、`teacher_value`）
- **後面的關卡使用**：`GET /api/practice/steps/:step_id/forwarded` → 前面每一關通過（或最新）那次作答的欄位，附 `step_order`、`attempt_number`、`source`（ai／teacher／mixed）；機器人記憶裡前面步驟改用這些欄位，沒設定欄位的關卡才退回作答全文

---

## 五之五、工具專屬表單與質性反思 ✅（#80，migration 029）

規則在 `backend/core/tool_forms.py`，API 在 `backend/api/forms.py`。每支機器人有自己的表單（前後測、反思、研究問卷），不和別的機器人共用。

**題型**（`questions[].type`）：`single` 單選（`options`）、`multi` 複選（`options`）、`scale` 量尺（`min`～`max`，0～10，可加 `min_label`、`max_label`）、`short` 簡答（200 字）、`long` 長文字（5000 字）。每題可設 `required`（必答）、`allow_na`（可選「不適用」）、`help`（說明）；`id` 可不給，會自動編成 `q1`、`q2`…。一份最多 30 題。

**出現時點**（`trigger_timing`）：`pre_practice` 練習前、`post_practice` 這一關通過後、`after_feedback` 每次拿到回饋後（預設）、`post_revision` 第 2 次以後的作答拿到回饋後、`every_n_attempts` 每 N 次（`trigger_every_n`）、`teacher_release` 老師發布後。前三種與「教師發布」一關填一次；其他跟著作答，每次作答填一次。

**必填與擋關**：`is_required = false` 學生可略過（記一筆 `skipped = true`）；`gate`：`none` 不影響、`completion` 填答了（略過不算）這一關才算通過（`/progress` 的 `passed` 會是 false、`form_pending` 是 true）、`full_feedback` 填答前前端只顯示簡短回饋。

**版本**：修改 = 新增一列（同 `form_key`、`version + 1`），舊版 `is_active = false`；舊的填答指向舊版那一列，題目與選項不會變。

### 教師端（owner / assistant；新增、修改、停用、發布限機器人建立者或教授）

| 方法 | 路徑 | 說明 |
|---|---|---|
| `GET` | `/api/teacher/tools/:tool_id/forms?include_old=` | 表單清單（預設只列最新版本），每份附 `response_count`（只算學生，不含教師試填）；回應另有 `can_edit` |
| `POST` | `/api/teacher/tools/:tool_id/forms` | 新增。body：`{title, description?, trigger_timing?, trigger_every_n?, is_required?, gate?, questions: [...]}` |
| `PUT` | `/api/teacher/forms/:form_id` | 修改（同上 body）→ 產生新版本；改舊版本回 `409 FORM_NOT_CURRENT` |
| `DELETE` | `/api/teacher/forms/:form_id` | 停用（所有版本），不刪資料 |
| `POST` | `/api/teacher/forms/:form_id/release` | 教師發布；body `{"released": false}` 收回。不是 `teacher_release` 的表單回 `400 NOT_RELEASE_FORM` |
| `GET` | `/api/teacher/forms/:form_id/responses` | 所有版本的學生填答（附 `student_name`，不含教師試填）與每一版的題目 |

題目不合規則回 `400 FORM_INVALID`。

### 學生端（要有這一關的作答權限；不扣次數、不呼叫 AI）

**`GET /api/practice/steps/:step_id/forms`**：進入關卡時、每次拿到回饋後查一次。

```json
{ "data": {
    "pending": [{ "id": "…", "form_key": "…", "title": "練習後反思", "version": 2, "trigger_timing": "after_feedback",
                  "timing_label": "看完回饋後", "is_required": false, "gate": "none", "questions": [ … ],
                  "attempt_id": "這份要跟著哪次作答填；一關一次的是 null" }],
    "completion_pending": false,
    "feedback_locked": false } }
```

**`POST /api/practice/forms/:form_id/responses`**：body `{step_id, attempt_id?, skipped?, responses: {"answers": {"q1": 4, "q2": ["觀察", "記錄"], "q3": "文字"}, "na": ["q4"]}}`

存下時連到表單版本、使用者、機器人、關卡、模組、課程（自主探索為空）、作答、當時的 AI 評分（`ai_evaluation_id`、`ai_total_score`）、時點與時間。錯誤：`400 ANSWER_REQUIRED`（必答題沒答，附 `question_id`）、`400 RESPONSE_INVALID`、`400 PII_DETECTED`（簡答與長文字過個資偵測）、`400 FORM_REQUIRED`（必填表單不能略過）、`400 ATTEMPT_REQUIRED`、`400 FORM_NOT_FOR_STEP`、`404 ATTEMPT_NOT_FOUND`、`409 ALREADY_ANSWERED`、`409 FORM_NOT_CURRENT`（表單已改版，請重新整理）。

匯出：`POST /api/export/*` 的 `dataset = "form_responses"`，一題一列（見 DATA_DICTIONARY 2.7）。

---

## 六、教師複核 (Review)

### `GET /api/review/pending`
**權限**：HOST, ASSISTANT

取得待複核清單（AI 已評分、尚未教師判定的作答）。教師或助教在學生端試做的作答（#118）只列「老師複核後才通過」的關卡，並標 `student.is_staff = true`；其他不列入。

**Query Parameters：**
- `course_id`（選填）：只看這門課，模組要指派給這門課（`course_modules`）、作答者要是這門課 active 的成員
- `tool_id`（選填）
- `needs_attention`（選填）：`true` 只顯示 AI 判定未通過（`revision_required`）的作答

**Response 200：**
```json
{
  "data": [
    {
      "submission_id": "uuid",
      "student": { "display_name": "王小明" },
      "tool_name": "IEP 現況描述練習機器人",
      "submitted_at": "2026-08-30T13:00:00Z",
      "ai_total_percentage": 25.0,
      "ai_confidence": 0.62,
      "flags": ["low_confidence", "possible_pii"]
    }
  ]
}
```

---

### `GET /api/review/submissions/:submission_id`
**權限**：HOST, ASSISTANT

取得單筆作答的詳細資訊（含學生原文、AI 評分各構面、分層提示使用紀錄）。

- `attachments`（#137）：聊天室關卡裡，這次送出評分**之前**學生在這個關卡附的檔，`[{message_id, name, chars, file_id, created_at}]`（不含取出的文字）；
  有 `file_id` 的用 `GET /api/files/:file_id/download` 下載。作答型關卡、還沒跑 020／031 時是空陣列

---

### `POST /api/review/submissions/:submission_id/judge`
**權限**：HOST, ASSISTANT

教師最終判定（接受、修改或否決 AI 評分）。

**Request Body：**
```json
{
  "action": "modify",
  "dimension_overrides": [
    {
      "dimension": "功能性描述",
      "teacher_score": 3,
      "override_reason": "學生在第2行有提到具體情境，AI 誤判"
    }
  ],
  "teacher_comment": "整體方向正確，建議加強去標籤化用語的意識。",
  "require_redo": false
}
```
> `action`：`accept`（接受 AI 評分）| `modify`（修改部分構面）| `reject`（否決，重新評分）

---

### `GET /api/review/dashboard?course_id=`
**權限**：HOST, ASSISTANT

> ✅ 2026-12 已實作（#93，`backend/api/dashboard.py`）。和原始規格的差異：要帶 `course_id`（一次看一門課）；
> 每一塊都是物件（數字＋前幾筆），前端可以直接列出；`ai_service_status` 改由 `/api/usage` 提供；
> 常見錯誤用 `ai_evaluations.detected_errors` 的錯誤代碼統計，沒有 AI 產生的「建議」。

老師首頁儀表板摘要（只讀，不呼叫 AI）。只算這門課 active 的學生，老師或助教自己試做的作答不列入。

| 欄位 | 說明 |
|------|------|
| `pending_reviews` | 待複核：和 `GET /api/review/pending` 同一套規則。`count`、`escalated`、`low_confidence`、`awaiting_teacher`、`items`（前 5 筆，需要優先處理的在前） |
| `low_confidence` | 其中 AI 自評信心不足的：`count`、`items`（前 5 筆） |
| `incomplete_tasks` | 已發布模組裡必修關卡還沒全部通過：`count`（學生×模組）、`students`（幾位）、`by_module[{module_id,title,incomplete,student_total}]` |
| `recent_completions` | 最近通過的 5 次作答：`submission_id, student_name, step_title, attempt_number, passed_at` |
| `common_errors` | 前 5 個錯誤代碼：`code, label, count, students, rate`（rate = 有這個錯誤的作答 ÷ 有 AI 評分的作答；同一次作答重複標記只算一次） |
| `pending_requests` | 待審核：`course_joins`（這門課的加入申請）、`module_requests`（自主探索的模組申請，不分課程；還沒跑 migration 025 時為 null） |
| `ai_usage` | 本月（台灣時間）這門課的 AI 費用：`month_cost_usd`、`budget`（同 `budget_status`，沒設預算為 null）；還沒跑 migration 028 時整個為 null |
| `problem_reports` | 這門課還沒處理完（open、in_progress）的問題回報（#91）：`available`、`count`、`by_category`、`items`（前 5 筆，說明取前 80 字）；還沒跑 migration 037 時 `{"available": false}` |
| `suspected_pii` | 沒有資料來源，固定回 `{"available": false}`：個資在送出前就擋下，不會存進資料庫 |

**Response 200（節錄）：**
```json
{
  "data": {
    "course": { "id": "…", "title": "學前 IEP 課程" },
    "student_count": 24,
    "pending_reviews": { "count": 12, "escalated": 1, "low_confidence": 3, "awaiting_teacher": 2, "items": [] },
    "low_confidence": { "count": 3, "items": [] },
    "incomplete_tasks": { "count": 8, "students": 6, "by_module": [] },
    "recent_completions": [],
    "common_errors": [
      { "code": "goal_vague", "label": "目標不具體", "count": 9, "students": 7, "rate": 0.31 }
    ],
    "pending_requests": { "course_joins": 2, "module_requests": 1 },
    "ai_usage": { "month_cost_usd": 2.34, "budget": null },
    "problem_reports": { "available": false },
    "suspected_pii": { "available": false }
  }
}
```

**錯誤**：403（學生）、404 `COURSE_NOT_FOUND`、422（沒帶 `course_id`）

---

## 七、資料匯出 (Export)

> 每個匯出欄位的意義、格式、缺失值與計算方式見 [DATA_DICTIONARY.md](./DATA_DICTIONARY.md)（DAT-003）。
>
> ✅ 2026-11 已實作（`backend/api/export.py`、migration 018）。與下方原始規格的差異：
> - 權限：只限教授（owner），助教 403
> - Request：`{course_id, module_id?, date_from?, date_to?, include_content?, dataset?: "attempts" | "chat_messages" | "form_responses", format?: "csv" | "xlsx"}`（#83：`chat_messages` 一列一則聊天訊息；#80：`form_responses` 一列一份表單填答的一題；`xlsx` 一個檔三個工作表）；研究用只匯出 `research_consents.is_consented` 且未撤回的學生（沒有 `consent_status` 參數）
> - 一列 = 一次作答：步驟、AI 總分與逐構面（`名稱:分/滿分;…`）、錯誤代碼、提示層級、教師判定；作答原文預設不匯出，研究用勾選時會遮罩個資
> - CSV 為 UTF-8 含 BOM；回應標頭 `X-Export-Row-Count`；每次匯出寫入 `export_logs`
> - 前端：`/admin/tools` 的「資料匯出」

### `POST /api/export/teaching`
**權限**：HOST

匯出可識別教學資料（含學生姓名，供教學管理使用）。

**Request Body：**
```json
{
  "course_id": "uuid",
  "tool_id": "uuid",
  "date_from": "2026-09-01",
  "date_to": "2026-12-31",
  "format": "csv"
}
```

**Response**：直接回傳 CSV 檔案下載。

---

### `POST /api/export/research`
**權限**：HOST

匯出去識別化研究資料（自動將姓名、Email 替換為匿名研究編號）。

**Request Body：**
```json
{
  "course_id": "uuid",
  "consent_status": "agreed",
  "include_ai_scores": true,
  "include_teacher_scores": true,
  "include_hint_usage": true,
  "format": "csv"
}
```

> 此操作會記錄匯出紀錄（誰、何時、匯出哪些資料）於稽核日誌中。

---

## 八、個資與隱私 (Privacy)

### `POST /api/privacy/detect`
**權限**：STUDENT（在提交前呼叫）

偵測文字中是否含有疑似個人識別資訊。

**Request Body：**
```json
{ "content": "我實習的學校有個學生叫王小明，電話 0912..." }
```

**Response 200：**
```json
{
  "data": {
    "has_pii_risk": true,
    "detected_types": ["phone_number", "real_name_pattern"],
    "warning": "您的作答可能包含個人識別資訊，請確認是否為虛構內容再提交。"
  }
}
```

---

### ✅ 問題回報：`/api/problem-reports`（#91，migration 037，取代原本規劃的 `POST /api/privacy/report`）

規則在 `backend/core/problem_reports.py`。

**回報（任何登入者）**

| 方法 | 路徑 | 說明 |
|---|---|---|
| `POST` | `/api/problem-reports` | `{category, description, target_type?, target_id?, course_id?, page?}` → 201 `{id, status}` |
| `GET` | `/api/problem-reports/mine` | 我回報過的（最近 100 筆），含 `status`、`resolution_note`（處理結果） |

- `category`：`technical` 技術問題｜`content` 內容問題｜`privacy` 個資｜`ai_response` AI 不當回覆
- `target_type` + `target_id`（要一起給）：`chat_message`｜`attempt`｜`form_response`。學生只能指自己的內容（聊天室裡機器人的回覆也算），
  別人的或不存在都回 404 `TARGET_NOT_FOUND`；教師端可以指任何一則
- `description`：1–2000 字，**有個資就擋下**（400 `PII_DETECTED`），請改用「指出是哪一則」，管理者就看得到內容
- `course_id`：學生必須是這門課的成員（404 `COURSE_NOT_FOUND`）；指表單填答時自動帶入那份填答的課程
- `page`：回報時的頁面，只存路徑（`?` 與 `#` 之後的都去掉）
- 每人 24 小時最多 20 次（429 `TOO_MANY_REPORTS`）

**管理者處理（只限教授；其他人 403）**

| 方法 | 路徑 | 說明 |
|---|---|---|
| `GET` | `/api/admin/problem-reports?status=&category=&course_id=` | 最近 200 筆。每筆附 `target{type, id, exists, owner_id, role, preview, masked, research_excluded}` 與 `actions`（現在可以做的處理） |
| `GET` | `/api/admin/problem-reports/{id}` | 一筆，格式同上 |
| `PATCH` | `/api/admin/problem-reports/{id}` | `{status?, resolution_note?}`；`resolved`／`dismissed` 記處理時間。處理結果回報者看得到 |
| `POST` | `/api/admin/problem-reports/{id}/actions` | `{action}`，見下表；回應同 GET |

| `action` | 效果 |
|---|---|
| `mask` 遮蔽 | 原文換成「（此內容已由管理者遮蔽）」，**不能復原**；聊天附檔的原始檔、取出的文字、檔名一起刪；表單只換文字題；自動排除研究匯出 |
| `exclude_research` | 研究用匯出不含這筆（內容不變）；排除作答時，它的評分訊息與表單填答也不匯出 |
| `include_research` | 取消排除；已遮蔽的不能取消（409 `CONTENT_MASKED`） |
| `delete` | 刪除，只限聊天訊息；作答與表單填答關係到進度與評分（400 `DELETE_NOT_ALLOWED`，請改用遮蔽） |

- 第一次處理時狀態自動從 `open` 變 `in_progress`；每個操作寫進操作紀錄（`problem_report.mask` 等）
- 回報沒有指出內容時不能做這些處理（400 `NO_TARGET`），只能更新狀態與處理結果
- AI 評分（`ai_evaluations`）與教師判定不會被修改
- 限制帳號（停用）用 `/api/admin/accounts/{id}/disable`
- 還沒跑 migration 037：503 `MIGRATION_REQUIRED`

---

## 九、同意紀錄 (Consent)

### ✅ 研究資料使用同意：`/api/me/research-consent`（#120，已實作，取代原本規劃的 `/api/consent`）
**權限**：登入者（只能看、改自己的；還沒完成註冊也可以呼叫，註冊頁先存這個再完成註冊）

| 方法 | Request | 回應 `data` |
|---|---|---|
| `GET` | — | `{consented, consent_version, consented_at, withdrawn_at, current_version}` |
| `PUT` | `{consented: true \| false}` | 同上，另有 `message` |

- **可以不同意**：不同意的人照常使用所有功能（作答、聊天、老師看得到成績、教學用匯出），只是不在研究用匯出（`POST /api/export/research`）裡
- 同意：`is_consented = true`、記 `consented_at`、清掉 `withdrawn_at`
- 不同意：`is_consented = false`；之前同意過的記 `withdrawn_at`（撤回）。撤回後研究匯出**連之前的作答也不含**；已經匯出的檔案收不回來
- 每次都記下當時的同意書版本 `consent_version`（`backend/core/research_consent.py` 的 `CONSENT_VERSION`）；老師給新版文字時改版本
- 匿名研究編號不回給本人；舊帳號沒有 `research_consents` 這一列時自動補建
- 上線前已註冊的帳號（都是內部工作人員）由 migration 036 統一設為同意，`consent_version = 'v1.0-internal'`
- 服務條款仍然必須同意（註冊頁的勾選）；平台使用 AI 的告知見個資提醒（#107）

---

## 十、教授後台監控：學生對答狀況 (Admin Monitoring)

> 📌 **開會新增**：教授後台需能完整查看所有學生與各支機器人的對話紀錄、AI 評分結果與學習歷程，以支持教學決策。

### ✅ `GET /api/admin/overview`（已實作，2026-11）
**權限**：HOST, ASSISTANT（學生 403 `PERMISSION_DENIED`）

一門課「所有學生 × 所有步驟」的作答狀況總表。**取代下方 `/conversations` 的列表**：前端每次開練習頁都會產生新的
`session_id`，同一位學生在同一步的作答會散在好幾個 Session，依 Session 列出看不出進度，所以改以「學生 × 步驟」為單位。

**Query**：`course_id`（必填，UUID）、`module_id`（選填，必須已指派給該課程，否則 404 `MODULE_NOT_IN_COURSE`）

- 只列課程中 `active` 的學生，不含 owner／assistant；只列啟用中的步驟
- 學生排序：有作答等老師看的在前，其次依最後作答時間新到舊

**Response 200：**
```json
{
  "data": {
    "course": { "id": "uuid", "title": "學前 IEP 培訓", "is_archived": false },
    "student_count": 2,
    "modules": [
      {
        "module_id": "uuid", "title": "學前 IEP 逐步撰寫", "is_published": true,
        "steps": [
          {
            "step_id": "uuid", "step_order": 1, "step_title": "步驟1 案例整理", "tool_title": "案例整理教練",
            "is_required": true, "pass_score": 70, "require_teacher_review": false,
            "summary": { "started": 2, "passed": 1, "needs_review": 0, "avg_latest_ai_score": 75.0 }
          }
        ],
        "students": [
          {
            "user_id": "uuid", "full_name": "王小美", "email": "amy@example.com", "joined_at": "…",
            "required_passed": 1, "required_total": 2, "needs_review_count": 1, "last_activity_at": "…",
            "cells": {
              "<step_id>": {
                "status": "needs_review",
                "attempt_count": 2, "evaluated_count": 2,
                "latest_ai_score": 82, "best_ai_score": 82, "teacher_score": null,
                "passed": true, "hints_used": 1,
                "needs_review_count": 1, "review_reasons": ["low_confidence"],
                "last_activity_at": "…"
              }
            }
          }
        ]
      }
    ]
  }
}
```

格子的兩件事分開看（2026-11-12 起，畫面用這組）：`progress` = `not_started`／`not_passed`／`passed`（已發布教師判定優先）；
`needs_review_count` = 幾筆作答待複核；`score`／`score_source` = 有已發布的教師分數用老師的（`teacher`），否則 AI 最新分數（`ai`）。
步驟摘要多了 `avg_score`（老師分數優先的平均）。以下 `status` 是舊欄位，保留給舊前端：

格子 `status`：`not_started`（沒作答）、`needs_review`（有作答等老師：`escalated`／`low_confidence`／`step_requires_review`，且尚無教師判定）、
`passed`（已發布的教師判定優先於 AI，規則同步驟解鎖）、`in_progress`（有作答、未通過）。

錯誤：課程不存在 404 `COURSE_NOT_FOUND`；`course_id` 不是 UUID 422。

### ✅ `GET /api/admin/students/:user_id/steps/:step_id`（已實作，2026-11）
**權限**：HOST, ASSISTANT

點進總覽的一格：這位學生在這一步的每一次作答，新到舊。每筆含 `submission_id`、`attempt_number`、`submitted_at`、`status`、
`tutor_action`、`content`、`ai_evaluation`（`total_score`、`confidence`、`needs_teacher_review`、`feedback_text`、`dimension_scores`、`detected_errors`）、
`teacher_review`、`hints`（`hint_level`、`hint_trigger`、`hint_source`、`created_at`）、`review_reasons`；另有 `summary`（同總覽的格子）。
要送出教師判定，用 `submission_id` 走 `/api/review/submissions/:id`。

錯誤：404 `STEP_NOT_FOUND`、404 `STUDENT_NOT_FOUND`。

### ✅ `GET /api/admin/students/:user_id/profile?module_id=…`（已實作，2026-11）
**權限**：HOST, ASSISTANT

學生狀態概述（數字版，不呼叫 AI，只給教師）。每次從作答紀錄即時重算（`core/learner_profile.py` 的 `build_profile`），
所以功能上線前的歷史作答也看得到。回傳 `student`、`module`、`profile`（`dimensions`、`errors`、`steps`、`teacher_notes`、
`attempt_count`、`evaluated_count`）、`saved_version`（資料庫裡 AI 助教目前參考的側寫版本；沒有為 `null`）。

錯誤：404 `STUDENT_NOT_FOUND`、404 `MODULE_NOT_FOUND`；非 UUID 422。

另外 `GET /api/review/submissions/:id` 的 `ai_evaluation` 多了 `memory_snapshot`（`{text, summary}`，migration 015 之前的評分為 `null`）；
`GET /api/practice/steps/:id/memory` 多了 `profile_highlights`、`profile_version`。

### ⏳ `GET /api/admin/conversations`（未實作，已由 `/api/admin/overview` 取代）
**權限**：HOST, ASSISTANT

取得課程內所有學生與機器人的對答紀錄列表（支援多維度篩選）。

**Query Parameters：**
- `course_id`（必填）：課程 ID
- `tool_id`（選填）：篩選特定機器人
- `student_id`（選填）：篩選特定學生
- `date_from`, `date_to`（選填）：日期範圍
- `status`（選填）：`completed` | `in_progress` | `pending_review`
- `page`, `limit`：分頁（預設 limit=20）

**Response 200：**
```json
{
  "data": {
    "total": 142,
    "items": [
      {
        "session_id": "uuid",
        "student": {
          "user_id": "uuid",
          "display_name": "王小明"
        },
        "tool": {
          "tool_id": "uuid",
          "name": "現況描述練習家教"
        },
        "started_at": "2026-09-01T09:00:00Z",
        "last_activity_at": "2026-09-01T09:42:00Z",
        "submission_count": 3,
        "latest_ai_score_percent": 81.2,
        "hints_used": 2,
        "status": "pending_review",
        "has_pii_flag": false
      }
    ]
  }
}
```

---

### `GET /api/admin/conversations/:session_id`
**權限**：HOST, ASSISTANT

查看單一學生與機器人的完整對答詳情，包含所有提交版本、AI 評分逐構面結果、分層提示使用紀錄與時間戳。

**Response 200：**
```json
{
  "data": {
    "session_id": "uuid",
    "student": { "display_name": "王小明" },
    "tool": { "name": "現況描述練習家教" },
    "case_title": "個案：小明",
    "started_at": "2026-09-01T09:00:00Z",
    "submissions": [
      {
        "submission_id": "uuid",
        "version": 1,
        "content": "小明，5歲，診斷為自閉症...",
        "submitted_at": "2026-09-01T09:15:00Z",
        "time_spent_seconds": 842,
        "ai_evaluation": {
          "total_percent": 25.0,
          "confidence": 0.62,
          "dimensions": [
            {
              "name": "功能性描述",
              "score": 1,
              "max_score": 4,
              "reason": "僅列診斷名稱，無功能性描述",
              "evidence": "「診斷為自閉症」"
            },
            {
              "name": "去標籤化用語",
              "score": 1,
              "max_score": 4,
              "reason": "使用否定句描述缺陷",
              "evidence": "「無法與同伴互動」"
            }
          ]
        },
        "hints_requested": [
          { "level": 1, "requested_at": "2026-09-01T09:20:00Z" }
        ]
      },
      {
        "submission_id": "uuid",
        "version": 2,
        "content": "小明在自由遊戲時能夠...",
        "submitted_at": "2026-09-01T09:38:00Z",
        "time_spent_seconds": 1380,
        "ai_evaluation": {
          "total_percent": 81.2,
          "confidence": 0.89,
          "dimensions": [...]
        },
        "hints_requested": []
      }
    ],
    "teacher_evaluation": null,
    "overall_status": "pending_review"
  }
}
```

---

### `GET /api/admin/tools/:tool_id/analytics`
**權限**：HOST, ASSISTANT

查看特定機器人的整體學習分析（班級層級統計）。

**Response 200：**
```json
{
  "data": {
    "tool_id": "uuid",
    "tool_name": "現況描述練習家教",
    "total_students": 28,
    "completed_students": 19,
    "avg_submissions_to_pass": 2.4,
    "avg_score_first_attempt": 38.5,
    "avg_score_final_attempt": 79.2,
    "avg_time_minutes": 42.1,
    "hint_usage_rate": 0.67,
    "dimension_breakdown": [
      {
        "dimension": "功能性描述",
        "avg_score": 2.8,
        "max_score": 4,
        "low_score_count": 8,
        "common_error": "停留在診斷標籤層面，缺乏行為觀察"
      },
      {
        "dimension": "去標籤化用語",
        "avg_score": 1.9,
        "max_score": 4,
        "low_score_count": 15,
        "common_error": "使用否定句描述缺陷行為"
      }
    ],
    "students_needing_attention": [
      {
        "user_id": "uuid",
        "display_name": "林小華",
        "attempts": 6,
        "latest_score_percent": 42.0,
        "suggestion": "建議教師個別輔導"
      }
    ]
  }
}
```

---

### `GET /api/admin/students/:student_id/profile`
**權限**：HOST, ASSISTANT

查看特定學生的跨機器人整體學習畫像（在當前課程中使用所有機器人的情況）。

**Response 200：**
```json
{
  "data": {
    "student": { "display_name": "王小明", "joined_at": "2026-09-01T00:00:00Z" },
    "course_progress": {
      "completed_tools": 3,
      "total_tools": 10,
      "overall_completion_percent": 30.0
    },
    "tools_summary": [
      {
        "tool_name": "現況描述練習家教",
        "status": "passed",
        "final_score_percent": 81.2,
        "attempts": 2,
        "passed_at": "2026-09-01T09:42:00Z"
      },
      {
        "tool_name": "年度目標撰寫家教",
        "status": "in_progress",
        "latest_score_percent": 55.0,
        "attempts": 3,
        "passed_at": null
      },
      {
        "tool_name": "短期目標設計家教",
        "status": "locked",
        "latest_score_percent": null,
        "attempts": 0,
        "passed_at": null
      }
    ],
    "recurring_weaknesses": [
      "去標籤化用語",
      "與教育目標連結"
    ]
  }
}
```

---

## 附錄：欄位命名慣例

| 慣例 | 說明 |
|------|------|
| `*_id` | UUID 格式 |
| `*_at` | ISO 8601 UTC 時間 |
| `percentage` | 0～100 的浮點數 |
| `confidence` | 0～1 的浮點數（AI 信心值） |
| `version` | 字串，例如 `"v1.0"` |
| `status` | 固定英文小寫，例如 `"active"` |

---

> **此文件為前後端介接的唯一契約。** 任何 API 的新增、修改或廢棄，必須先更新此文件，由前後端確認後才能實作。如有異動請在 PR 中同步更新本文件。

