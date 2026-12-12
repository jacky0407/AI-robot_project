# LLM 邏輯系統

> 對應程式碼：`backend/core/ai/`
> 這份文件說明教授要填什麼、系統怎麼用它、以及失敗時會怎麼降級。

---

## 1. 全貌

```
提交作答
   │
   ├─ core/privacy.py ────────── 個資偵測（命中就中止，不燒 API）
   │
   ├─ rubric_formatter.py ────── normalize_rubric()
   │                              rubric_criteria → 標準結構（配分 vs 量表分離）
   │
   ├─ agents/tutor_agent.py ──── decide_action()：評分 / 提示 / 鼓勵 / 求助
   │     │
   │     ├─ agents/evaluator_agent.py ── 逐構面評分 → 加權總分 + 信心值
   │     └─ hint_engine.py ───────────── 分層提示（教授寫的優先）
   │
   ├─ error_detector.py ──────── 錯誤分類（教授沒定義就完全不呼叫）
   │
   └─ llm_utils.py ───────────── 所有 LLM 呼叫的逾時、重試、JSON 清理
```

---

## 2. 教授要填的三個欄位

全部在 `ai_tools` 表，由工具建構器維護。`supabase/seed.sql` 有完整範例可直接照抄。

### 2.1 `rubric_criteria` — 評分規準

```json
[
  {"dimension": "客觀事實辨識", "max_score": 40, "description": "能準確擷取具體行為與數據"},
  {"dimension": "推論與假設區分", "max_score": 30, "description": "能將推論與觀察分開標示"}
]
```

> ⚠️ `max_score` 是**配分（權重）**，不是量表上限。建議總和維持 100。
> 量表級距由 `ai_tools.scale_type` 決定，兩者是不同的概念。

搭配 `scale_type`：

| 值 | 行為 |
|----|------|
| `3_point` | 展開成 3 級（migration 032） |
| `4_point`（預設） | 展開成 4 級，描述互異 |
| `5_point` | 展開成 5 級 |
| `6_point`、`7_point` | 展開成 6、7 級（migration 032） |
| `pass_fail` | 達成 / 未達成 兩級 |
| `100_point` | 不展開等級，直接請 AI 給 0–100 分 |

教授若自己寫了 `levels`，就完全沿用他的，不套用上表。

### 2.2 `teaching_strategy` — 分層提示

```json
{
  "hints": [
    {"level": 1, "trigger": "score_below_threshold", "mode": "prompt",
     "content": "用一個問句請學生分辨哪些是看到的、哪些是推測的，不要直接給答案"},
    {"level": 2, "trigger": "score_below_threshold",
     "content": "客觀事實帶有可觀察的行為、次數或時間長度。"},
    {"level": 3, "trigger": "student_request",
     "content": "示範：事實—「在積木角專注20分鐘」；推論—「可能偏好結構性活動」。",
     "is_example": true, "warn_copy": true}
  ],
  "max_auto_hints": 2,
  "personalize": true
}
```

| 欄位 | 意義 |
|------|------|
| `trigger` | `score_below_threshold` = 分數未達門檻時系統自動給；`student_request` = 學生主動按才給 |
| `mode` | `prompt` = `content` 是給 AI 的指令，AI（`GEMINI_LIGHT_MODEL`）依指令＋學生作答＋最弱構面的評分規準即時產生提示（#119）；`fixed` = `content` 就是給學生的文字。**沒寫就是 `fixed`**，舊資料照樣能用 |
| `is_example` | 這是示範型提示。固定文字**不做個人化**，原樣呈現；prompt 型由 AI 依指令產生局部範例（情境要和學生的題目不同） |
| `warn_copy` | 附上「請用自己的話改寫，不要直接複製」的警語 |
| `max_auto_hints` | 自動提示最多給幾層，再往下要學生主動要求 |
| `personalize` | 是否讓 AI 依學生的實際作答改寫**固定文字**的提示（示範型永遠不改寫；prompt 型本來就由 AI 產生） |

**設計原則：提示內容是教學設計，不是工程師的事。**
教授沒設定時，系統依 Rubric 最弱構面即時生成，並標記 `source: "generated"`，
讓教授在後台分得出哪些提示不是他寫的。**不會回傳寫死的假提示假裝是教學設計。**

prompt 型提示產生失敗時，**絕不把老師的指令原文給學生看**（那是寫給 AI 的話）：
改依 Rubric 生成（`source: "generated"`，層級沿用老師那一層），連評分結果都沒有就這次不給。
依指令產生的提示仍標 `source: "teacher"`（是老師設計的那一層；`prompt_logs.hint_source` 只收 `teacher`／`generated`），
實際產生的文字存在 `prompt_logs.hint_content`，研究匯出勾「含作答內容」時在 `hint_texts` 欄。

### 2.3 `error_taxonomy` — 錯誤分類

```json
[
  {"code": "diagnosis_only", "label": "僅列診斷名稱",
   "description": "只寫出障礙類別，沒有描述具體可觀察的行為",
   "severity": "high", "related_dimension": "客觀事實辨識"}
]
```

> ⚠️ 這個結構是本專案自訂的——`error_taxonomy` 在 schema 一直存在，
> 但 `docs/api.md` 從未定義過它的格式。若教授有不同想法，
> 改 `error_detector.parse_error_taxonomy()` 即可，不影響評分流程。
>
> 也接受 `error_code` / `name` 這組欄位名（資料庫既有機器人用的是這組）。
> 格式無法辨識的項目會被略過，`py check_setup.py` 會列出「填了但沒生效」的項目數。

> ⚠️ `teaching_strategy` 只寫 `{"hint_levels": ["重新思考", "提供方向"]}`（只有層級名稱、沒有內容）
> **不算**教授撰寫的提示——系統不會把名稱當成提示內容，仍走 AI 依 Rubric 生成的路線。
> 要讓學生看到教授寫的提示，請用上面 `hints[].content` 的格式。

分數告訴教授「這個學生做得好不好」，錯誤分類才告訴教授「全班最常卡在哪一關」。

---

## 3. 計分方式

各構面先算得分率，再依配分加權：

```
構面          配分   得分    得分率
客觀事實辨識   40    2/4     0.50
推論與假設     30    4/4     1.00
缺漏資訊提問   30    3/4     0.75

加權總分 = (0.50×40 + 1.00×30 + 0.75×30) / 100 × 100 = 72.5
```

- `score_complete.total_score` 是 **0–100 的百分制得分**
- `max_total_score` 固定 `100`
- 直接與 `module_steps.pass_score`（預設 70）比較

權重一律由 Rubric 帶入，**不採信 AI 自己回傳的 weight**；分數超出量表範圍會被夾回。

---

## 4. 失敗時怎麼降級

這套系統的原則是：**寧可少給，不要給假的。**

| 情境 | 行為 |
|------|------|
| Gemini 回傳包了 markdown 圍籬 | `llm_utils` 自動剝掉，不算失敗 |
| 回應夾雜說明文字 | 括號配對擷取第一個完整 JSON |
| 單次呼叫逾時（預設 30 秒） | 指數退避重試，最多 3 次 |
| 某構面重試後仍失敗 | 該構面給最低分 + 標記 `failed`，**整體信心值壓到 0.5 以下強制教師複核** |
| 整體回饋生成失敗 | 用預設文字，信心值 0.6 |
| 提示個人化失敗 | **退回教授原始模板**，學生不會看到空白 |
| 提示生成失敗（教授未設定） | 回 `None`，不給提示 |
| 提示已給完 / 下一層要學生主動要 | 改為直接評分，不硬擠提示 |
| 錯誤分類失敗 | 回空陣列，不影響評分寫入 |
| AI 自創清單外的錯誤 code | 丟掉 |
| AI 標記了錯誤但引不出原文 | 丟掉——教授看到的每一項都要能回溯原文 |

---

## 5. SSE 事件（提交流程）

| 事件 | data |
|------|------|
| `score_start` | `session_id`, `attempt_id`, `attempt_number` |
| `tutor_decision` | `action`, `attempt_number`, `last_score_percent` |
| `analysis_start` | `total_dimensions` |
| `dimension_score` | `dimension`, `score`, `max_score`, `weight`, `reason`, `evidence`, `progress` |
| `score_complete` | `total_score`(0–100), `max_total_score`(100), `percentage`, `passed`, `overall_feedback`, `confidence`, `needs_teacher_review`, `dimension_scores` |
| `feedback_complete` | `feedback`：機器人沒有評分規準時只給這段文字回饋，不會有 `score_complete`（#65） |
| `pass_status` | `pass_mode`, `status`, `passed`, `awaiting_teacher`：依關卡通過方式算出的最終結果，評分或回饋後一定會送；`score_complete.passed` 只代表 AI 分數有沒有過門檻 |
| `hint` | `level`, `content`, `trigger`, `source`, `is_example`, `warning?`, `dimension?` |
| `encouragement` | `message` |
| `escalation` | `message`, `suggest_teacher_review` |
| `errors_detected` | `errors[]`（`code`, `label`, `severity`, `evidence`, `explanation`）|
| `error` | `message`, `detail` |
| `quota_refunded` | `reason`（`evaluation_error` / `dimension_failed`）, `quota`（`used`, `quota`）— 自主模式評分因系統錯誤失敗時退回 1 次，見 KNOWN_GAPS #18 |

---

## 6. `/hints` 端點

```
GET /api/practice/sessions/{session_id}/hints?user_id=&step_id=&reveal=false
```

`reveal` 分開兩件事：

- `reveal=false`（預設）：只回報「還有沒有下一層」，**不消耗提示額度、不呼叫 LLM**
- `reveal=true`：真的取出提示內容，並寫入 `prompt_logs`

前端因此可以顯示「還有 2 層提示可用」而不自動扣掉，學生按下去才算數。

**已用提示數是「整個步驟」累計的**（同一學生、同一步驟的所有作答加總），
不是只算上一次作答。給提示的那次作答不評分，若只算上一次，下一輪會從 0 重算，
第 2 層以後永遠出不來。提示內容依最近一次**有評分**的作答找最弱構面。

---

## 6.1 TutorAgent 決策規則

| 情況 | 行動 |
|------|------|
| 第一次作答，或上一次只拿到提示沒評分 | 評分 |
| 上次分數 ≥ 門檻 | 評分 |
| 差門檻不到 10 分，且嘗試 ≤ 3 次 | 鼓勵 + 評分 |
| 分數 60～門檻 | 給下一層提示 |
| 分數 < 60，先前**有評分且未通過** ≤ 2 次 | 給下一層提示 |
| 分數 < 60，先前**有評分且未通過** ≥ 3 次 | 建議找老師（escalate） |

- 「給提示」只是決策；給不給、給第幾層由 `HintEngine` 依 `teaching_strategy` 決定
  （`max_auto_hints`、`trigger`）。沒有可給的提示時**改為直接評分**，不會無限給提示。
- 只拿到提示、沒評分的作答，以及**已經通過**的作答，都**不算**進轉介老師的次數。
- 每次決策寫入 `step_attempts.tutor_action`（migration 003）。`escalate` 的作答沒有 AI 初評，
  但會出現在 `/api/review/pending`，`review_reasons` 含 `escalated`。
- 只給提示或轉介、沒有評分的作答，狀態改為 `revision_required`（不會停在 `submitted`）。

## 6.2 跨步驟一致性檢核

預設規則依九步驟編號（3 優勢與需求 → 5 年度目標、3 → 7 支持策略、5 → 8 評量監測），
**仍待教授確認**。學生的作答湊不出任何一條規則時，`coherence_complete.overall_coherent`
回 `null`，摘要說明還缺哪些步驟——不會在沒檢查的情況下回「一致」。

## 6.3 機器人記憶（`core/ai/memory.py`）

每支機器人（模組裡的一個步驟）對同一位學生記得兩件事，全部從既有資料表組出來，**不新增資料表**：

| 記憶 | 來源 | 內容 |
|------|------|------|
| 本步驟歷程 | `step_attempts` + `ai_evaluations` + `prompt_logs` + `teacher_reviews` | 最近幾次的總分、最弱構面、錯誤分類、AI 回饋、已給過的提示、**已發布**的教師複核 |
| 前面步驟成果 | 同模組 `step_order` 較小的步驟 | 每一步取一筆作答（**通過的版本優先**，否則最新一次），每步最多 400 字 |

記憶用在哪裡：

- **整體回饋**（`_synthesize`）：指出比上次進步的地方、提醒重複的錯誤、留意與前面步驟是否一致
- **提示**（個人化與生成）：不重複已給過的提示，點出重複出現的錯誤

刻意**不**用在：

- **逐構面評分**：分數只看這次作答對照 Rubric，避免「上次低分、這次也偏低」的錨定效應
- **TutorAgent 決策**：仍照 6.1 的規則

其他原則：

- 不增加 LLM 呼叫次數，只是加進原本就會送出的 prompt（`personalize: false` 時仍然不呼叫 LLM）
- 教師複核未發布（`is_published = false`）的意見不放進記憶，AI 不能比老師先說出判定
- 記憶查詢失敗只記 log，評分照常進行（當作沒有記憶）

**學習者側寫（2026-11，migration 015）**：每位學生 × 模組一份，由 `core/learner_profile.py` 在每次評分寫入、教師判定後從作答紀錄重算並新增一個版本（不呼叫 LLM、不存學生原文）。
內容：各構面熟練度（得分率指數加權，α = 0.5）與趨勢、常犯錯誤（在會檢查它的步驟連續 3 次沒出現 → 已改善）、各步驟通過狀態、最近 3 則已發布教師意見。
記憶段落多一節「這位學生在本模組的整體狀況」：仍常犯的錯誤（出現 2 次以上或出現在其他步驟——跨步驟帶入）、熟練度低於 60% 的兩個構面、已改善的錯誤。
每次評分把當時的記憶存進 `ai_evaluations.memory_snapshot`（`text` + `summary`），複核頁可展開查看。
教師端概述：`GET /api/admin/students/{user_id}/profile?module_id=…`（即時重算，只給教師）。

教授可以在 `teaching_strategy.memory` 逐支機器人調整（建立機器人頁面 `/admin/tools/new` 第 7 區「機器人記憶」），沒填就用預設值：

```json
{
  "memory": {
    "enabled": true,
    "max_attempts": 3,
    "include_prior_steps": true
  }
}
```

| 欄位 | 預設 | 意義 |
|------|------|------|
| `enabled` | `true` | `false` 就完全不讀記憶 |
| `max_attempts` | `3` | 記住本步驟最近幾次作答（0–10） |
| `include_prior_steps` | `true` | 是否讀前面步驟的成果（第 1 步本來就沒有） |

查看某支機器人對目前登入者記得什麼：`GET /api/practice/steps/{step_id}/memory`（見 api.md）。

---

## 7. 學習歷程記錄

`prompt_logs` 每則提示都記下：

| 欄位 | 用途 |
|------|------|
| `hint_level` | 第幾層 |
| `hint_trigger` | 自動給的 vs 學生主動要的 |
| `hint_source` | 教授撰寫 vs AI 生成 |
| `hint_content` | 實際給學生看的提示文字（prompt 型每次由 AI 產生；匯出欄位 `hint_texts`） |

「系統自動給的提示」和「學生自己判斷需要而要求的提示」在學習歷程分析上意義完全不同，
所以分開記錄。

`ai_evaluations` 記下 `confidence` 與 `needs_teacher_review`；`/api/review/pending` 依此排序，
`review_reasons` 會標出要優先處理的原因：

| 值 | 來源 |
|----|------|
| `escalated` | `step_attempts.tutor_action = 'escalate'`（TutorAgent 建議找老師） |
| `low_confidence` | `ai_evaluations.needs_teacher_review`（信心值 < 0.7） |
| `step_requires_review` | `module_steps.require_teacher_review`（教授設定的強制審核點） |
| `awaiting_teacher_pass` | 關卡設成「老師複核後才通過」（`module_steps.pass_mode = 'teacher_review'`），作答還在 submitted |

`/api/review/submissions/{id}` 也會回傳 `confidence`、`needs_teacher_review`、`detected_errors` 與 `tutor_action`。

---

### 評分規準可選與關卡通過方式（#65，migration 019）

- 機器人可以不填評分規準：送出作答時只呼叫一次 LLM（`core/ai/agents/feedback_agent.py`）給文字回饋，
  不寫 `ai_evaluations`（不產生分數），回饋存在 `step_attempts.structured_data.ai_feedback`，記憶與複核頁都讀得到
- `module_steps.pass_mode`（規則在 `core/pass_mode.py`）：
  `score` 分數達門檻（預設）、`complete` 送出即通過、`teacher_review` 老師複核後才通過
- 機器人沒有評分規準卻設成 `score` → 當作 `complete`（沒有分數可以比門檻）
- 結果一律寫進 `step_attempts.status`，解鎖、記憶、側寫、監控照舊只讀 status 與已發布的教師分數

---

## 8. 成本控制

目前已做到的：

- 個資命中 → 在呼叫任何 LLM 之前中止
- `error_taxonomy` 未定義 → 完全不呼叫錯誤偵測
- `teaching_strategy` 有設定且 `personalize: false` → 不呼叫 LLM
- 示範型提示 → 不呼叫 LLM
- `reveal=false` 的提示查詢 → 不呼叫 LLM

**尚未做**（屬於後續批次）：token 用量記錄到 `ai_evaluations.ai_cost`、
`ai_tools.max_cost_limit` 的實際檢查。目前 `ai_cost` 恆為 0。

一次完整評分的 LLM 呼叫次數：**構面數 + 1**（整體回饋），
有定義 `error_taxonomy` 再 +1，需要個人化提示再 +1。

---

## 9. 測試

| 檔案 | 測試數 |
|------|-------|
| `test_llm_utils.py` | 26 |
| `test_hint_engine.py` | 31 |
| `test_error_detector.py` | 16 |
| `test_rubric_formatter.py` | 22 |
| `test_evaluator_agent.py` | 16 |
| `test_tutor_agent.py` | 16 |
| `test_coherence_agent.py` | 12 |
| `test_practice_api.py` | 36 |
| `test_review_api.py` | 11 |

全部 mock LLM，不消耗 Gemini 額度、不碰資料庫。詳見 [CONTRIBUTING.md](./CONTRIBUTING.md) 的測試章節。

---

## 10. 與舊版的差異（有舊資料時要注意）

2026-09 做過兩輪修正，以下行為與早期版本不同。**資料庫裡如果有修正前寫入的紀錄，語意會對不上**，測試期資料建議直接清掉。

| 項目 | 舊版 | 現在 |
|------|------|------|
| `rubric_criteria[].max_score` | 被當量表上限，40 分展開成 40 個相同描述的等級 | 視為配分（權重），量表由 `scale_type` 決定 |
| `ai_evaluations.total_score` | 各構面分數總和（截斷取整） | 加權百分制 0–100（四捨五入） |
| `score_complete.max_total_score` | 各構面滿分總和 | 固定 100 |
| `ai_evaluations.evidence_text` | 學生作答前 200 字 | AI 各構面實際引用的原文，`[構面] 原文` 每行一筆 |
| 通過門檻來源 | `ai_tools.pass_score`（不存在，恆為 75） | `module_steps.pass_score` |
| 提示內容 | `_default_hint()` 四句寫死的文字 | 教授的 `teaching_strategy`，未設定才依 Rubric 生成 |
| 決策是 GIVE_HINT 但沒提示可給 | 仍吐寫死提示 | 改為直接評分 |

> 舊的 `total_score` 是總和、偏低，`_extract_last_score_percent()` 會把它當百分比用，
> 可能讓 TutorAgent 多給一次提示。
