"use client";

// 學生端與教師端共用的頁首（方案 A；#64）
//   左：系統名稱　中：頁籤（置中）　右：深淺色、選擇系統、登出（登出在最右）
// 頁籤是直角方框、撐滿頁首高度；滑過時整塊變暗（深色模式變亮），目前頁面用主色字＋底線
// 畫面變窄時頁籤排到第二列置中；還是放不下就讓頁籤那一列左右滑動，不會撐出整頁的橫向捲軸

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import ThemeToggle from "./ThemeToggle";
import { APP_NAME } from "./brand";
import { A, BODY_FONT, TITLE_FONT } from "./theme";

export type TopTab = { key: string; href: string; label: string; hint?: string; also?: string[] };

const sideBtn: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  height: "34px",
  boxSizing: "border-box",
  padding: "0 12px",
  fontSize: "13px",
  borderRadius: "8px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.card,
  color: A.ink,
  cursor: "pointer",
  textDecoration: "none",
  whiteSpace: "nowrap",
  fontFamily: BODY_FONT,
};

export function TopTabs({ tabs, active, label }: { tabs: TopTab[]; active?: string; label: string }) {
  const pathname = usePathname();
  const current = active ?? tabs.find((t) => [t.href, ...(t.also ?? [])].some((p) => pathname.startsWith(p)))?.key;
  return (
    <nav aria-label={label} style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
      {tabs.map((t) => {
        const on = current === t.key;
        return (
          <Link
            key={t.key}
            href={t.href}
            title={t.hint}
            aria-current={on ? "page" : undefined}
            className="top-tab"
            style={{
              display: "flex",
              alignItems: "center",
              padding: "0 20px",
              fontSize: "16px",
              fontWeight: 700,
              textDecoration: "none",
              whiteSpace: "nowrap",
              color: on ? A.primary : A.ink2,
            }}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export default function TopHeader({
  tabs,
  active,
  label,
  homeHref,
  badge,
  narrowAt = 760,
  onSignOut,
  extraLinks = [],
}: {
  tabs: TopTab[];
  active?: string;
  label: string;
  homeHref: string;
  badge?: string; // 系統名稱旁的小字，例如「教師後台」
  narrowAt?: number; // 畫面比這個窄時，頁籤排到第二列
  onSignOut?: () => void; // 登出時要清掉的暫存（例如教師端記住的身分）
  extraLinks?: { href: string; label: string; title?: string }[]; // 右側額外的按鈕（例如教師切換學生端／教師後台）
}) {
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    onSignOut?.();
    router.push("/");
    router.refresh();
  };

  return (
    <header className="top-header" style={{ borderBottom: `1px solid ${A.line}`, backgroundColor: A.page, fontFamily: BODY_FONT }}>
      <Link href={homeHref} className="top-brand" style={{ display: "flex", alignItems: "center", gap: "8px", textDecoration: "none", whiteSpace: "nowrap" }}>
        <span style={{ fontFamily: TITLE_FONT, fontWeight: 700, fontSize: "16px", color: A.ink }}>{APP_NAME}</span>
        {badge && (
          <span className="top-badge" style={{ fontSize: "12px", padding: "2px 8px", borderRadius: "9999px", color: A.primary, backgroundColor: A.primarySoft }}>
            {badge}
          </span>
        )}
      </Link>
      <div className="top-tabs">
        <TopTabs tabs={tabs} active={active} label={label} />
      </div>
      <div className="top-actions" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <ThemeToggle />
        {extraLinks.map((l) => (
          <Link key={l.href} href={l.href} title={l.title} className="top-extra" style={sideBtn}>
            {l.label}
          </Link>
        ))}
        {/* 回到 /portal 選擇其他系統（例如 XR 訪談訓練） */}
        <Link href="/portal" title="回到系統選擇頁" style={sideBtn}>
          選擇系統
        </Link>
        <button onClick={handleSignOut} style={sideBtn}>
          登出
        </button>
      </div>
      <style>{`
        .top-header {
          display: grid;
          grid-template-columns: 1fr auto 1fr;
          grid-template-areas: "brand tabs actions";
          align-items: center;
          column-gap: 12px;
          padding: 0 20px;
        }
        .top-brand { grid-area: brand; justify-self: start; }
        .top-tabs { grid-area: tabs; justify-self: center; align-self: stretch; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
        .top-tabs::-webkit-scrollbar { display: none; }
        .top-actions { grid-area: actions; justify-self: end; }
        .top-tab { min-height: 56px; box-sizing: border-box; background-color: transparent; transition: background-color 0.15s; }
        .top-tab:hover { background-color: ${A.hover}; }
        .top-tab[aria-current="page"] { box-shadow: inset 0 -3px 0 ${A.primary}; }
        @media (max-width: ${narrowAt}px) {
          .top-header {
            grid-template-columns: auto 1fr;
            grid-template-areas: "brand actions" "tabs tabs";
            padding: 8px 12px 0;
            row-gap: 6px;
          }
          .top-tabs { justify-self: stretch; display: flex; justify-content: safe center; }
          .top-tab { min-height: 46px; }
        }
        @media (max-width: 480px) {
          .top-badge { display: none; }
          .top-actions { gap: 6px !important; }
          .top-actions > a, .top-actions > button { padding: 0 9px !important; }
          .top-tab { padding: 0 12px !important; font-size: 15px !important; }
        }
        @media (max-width: 400px) {
          .top-brand span { font-size: 14px !important; }
        }
      `}</style>
    </header>
  );
}
