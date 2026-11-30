// 嫩芽成長（UI_STYLE §5）：依「已通過關卡 ÷ 全部關卡」換圖
//   0% 種子、1–49% 發芽、50–99% 兩片葉、100% 開花
// 純 SVG、顏色走 theme.ts，深淺色都看得清楚；圖只是裝飾，意思由旁邊的文字表達

import { A } from "../theme";

export type SproutStage = "seed" | "sprout" | "leaves" | "bloom";

export function sproutStage(passed: number, total: number): SproutStage {
  if (total <= 0 || passed <= 0) return "seed";
  if (passed >= total) return "bloom";
  return passed / total < 0.5 ? "sprout" : "leaves";
}

export function sproutCaption(passed: number, total: number): string {
  const left = total - passed;
  if (total <= 0) return "";
  if (left <= 0) return "所有關卡都通過了，開花了";
  if (passed === 0) return "通過第一關，種子就會發芽";
  const stage = sproutStage(passed, total);
  if (stage === "sprout") {
    const toHalf = Math.ceil(total / 2) - passed;
    return `再通過 ${toHalf} 關就會長出兩片葉子`;
  }
  return `再通過 ${left} 關就會開花`;
}

export default function Sprout({ stage, size = 72 }: { stage: SproutStage; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 72 72" aria-hidden style={{ flexShrink: 0, display: "block" }}>
      {/* 土 */}
      <path d="M10 60 Q36 52 62 60 L62 64 Q36 68 10 64 Z" fill={A.faint} />
      {stage === "seed" && <ellipse cx="36" cy="56" rx="6" ry="4.5" fill={A.muted} />}
      {stage !== "seed" && (
        <path d={stage === "sprout" ? "M36 58 C36 50 36 42 36 36" : "M36 58 C36 46 36 36 36 26"} stroke={A.brand} strokeWidth="3" strokeLinecap="round" fill="none" />
      )}
      {stage === "sprout" && <path d="M36 42 C29 32 21 34 18 37 C23 45 31 46 36 42 Z" fill={A.brand} />}
      {(stage === "leaves" || stage === "bloom") && (
        <>
          <path d="M36 40 C28 30 18 32 15 35 C20 44 30 45 36 40 Z" fill={A.brand} />
          <path d="M36 34 C44 24 54 26 57 29 C52 38 42 39 36 34 Z" fill={A.brand} />
        </>
      )}
      {stage === "bloom" && (
        <g>
          {[0, 72, 144, 216, 288].map((r) => (
            <ellipse key={r} cx="36" cy="16" rx="4.5" ry="7" fill={A.highlight} transform={`rotate(${r} 36 22)`} />
          ))}
          <circle cx="36" cy="22" r="4" fill={A.warn} />
        </g>
      )}
    </svg>
  );
}
