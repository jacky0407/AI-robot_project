"use client";

// 研究資料使用同意（#120）：註冊頁與個人資料頁共用的說明與選項
// 可以不同意：不同意照常使用所有功能，只是資料不放進研究用匯出。
// ⚠️ 正式的同意書文字待老師提供；換文字時一起改 backend/core/research_consent.py 的 CONSENT_VERSION

import { A } from "@/app/theme";

export type ResearchConsentStatus = {
  consented: boolean;
  consent_version: string | null;
  consented_at: string | null;
  withdrawn_at: string | null;
  current_version: string;
};

export function ResearchConsentExplain() {
  return (
    <div style={{ fontSize: "13px", lineHeight: 1.7, color: A.ink2 }}>
      這個平台同時是一項教學研究。你可以選擇是否讓自己的學習資料用於研究：
      <ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
        <li>
          <b>同意</b>：作答、聊天紀錄、表單等資料會以<b>匿名編號</b>（不含姓名、Email）提供給研究團隊分析
        </li>
        <li>
          <b>不同意</b>：所有功能照常使用，老師照常看得到你的作答與成績；只是你的資料<b>不會</b>放進研究資料
        </li>
        <li>之後可以隨時在「個人資料」改變選擇</li>
      </ul>
    </div>
  );
}

export function ResearchConsentChoice({
  value,
  onChange,
  name = "research-consent",
}: {
  value: boolean | null;
  onChange: (consented: boolean) => void;
  name?: string;
}) {
  const option = (consented: boolean, label: string) => (
    <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "14px", color: A.ink2, cursor: "pointer" }}>
      <input
        type="radio"
        name={name}
        checked={value === consented}
        onChange={() => onChange(consented)}
        style={{ marginTop: "3px", accentColor: A.primary }}
      />
      {label}
    </label>
  );
  return (
    <div role="radiogroup" aria-label="研究資料使用同意" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      {option(true, "我同意以匿名方式將我的學習資料用於研究")}
      {option(false, "我不同意（照常使用，資料不用於研究）")}
    </div>
  );
}
