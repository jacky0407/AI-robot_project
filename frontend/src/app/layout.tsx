import type { Metadata } from "next";
import { Noto_Sans_TC, Noto_Serif_TC } from "next/font/google";
import "./globals.css";
import { APP_NAME, APP_NAME_ZH, APP_TITLE } from "./brand";
import { THEME_INIT_SCRIPT } from "./themeMode";

// 中文字型檔很大，不預先載入；載入前先用系統的黑體／明體（theme.ts 的退路）
const sansTC = Noto_Sans_TC({
  variable: "--font-sans-tc",
  weight: ["400", "500", "700"],
  display: "swap",
  preload: false,
});

const serifTC = Noto_Serif_TC({
  variable: "--font-serif-tc",
  weight: ["600", "700"],
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  title: APP_TITLE,
  description: `${APP_NAME_ZH}：學前特殊教育與早期療育的 AI 專業能力培訓`,
  applicationName: APP_NAME,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-theme 由下面的小程式在畫面出來前設定，伺服器端不知道，所以關掉這一層的 hydration 警告
    <html
      lang="zh-Hant"
      className={`${sansTC.variable} ${serifTC.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
