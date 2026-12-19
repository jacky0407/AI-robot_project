"use client";

// 學生：課程教材（老師上傳時選了「學生可以看」的教材；migration 033）
// 從課程頁左欄的「教材」進來。左欄是教材清單（固定），右欄是選到的教材全文（可以捲動）；手機改成上下排。
// 全文是取出的文字（backend/api/materials.py 的 /student-materials）；老師開放下載的原始檔（#137）用 GET /api/courses/:id/files
// 列出（學生只拿得到可以下載的），教材旁有「下載原始檔」；只給下載、沒有全文的檔案列在清單下面的「可以下載的檔案」。

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ApiError, apiFetch, formatBytes } from "@/utils/api";
import FileDownload from "@/components/FileDownload";
import StudentHeader from "../../../StudentHeader";
import { A, BODY_FONT, CARD, TITLE_FONT } from "../../../../theme";

type MaterialItem = { id: string; title: string; source_type: string; char_count: number; created_at: string };
type MaterialDetail = MaterialItem & { content: string };
type StoredFile = { id: string; material_id: string | null; filename: string; size_bytes: number; created_at: string };

const SOURCE_LABEL: Record<string, string> = { pdf: "PDF", docx: "Word", pptx: "PowerPoint", text: "文字" };

const panel: React.CSSProperties = { ...CARD, padding: "20px" };

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("zh-TW", { year: "numeric", month: "numeric", day: "numeric" });

export default function CourseMaterialsPage() {
  const params = useParams<{ courseId: string }>();
  const courseId = params.courseId;
  const base = `/api/courses/${encodeURIComponent(courseId)}/student-materials`;

  const [courseName, setCourseName] = useState("");
  const [items, setItems] = useState<MaterialItem[] | null>(null);
  const [listError, setListError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MaterialDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [files, setFiles] = useState<StoredFile[]>([]);

  // 課程名稱與教材清單；預設打開第一份
  useEffect(() => {
    let active = true;
    apiFetch<{ data: { course_id: string; course_name: string | null }[] }>("/api/courses/mine").then(
      (res) => active && setCourseName(res.data.find((c) => c.course_id === courseId)?.course_name ?? ""),
      () => {}
    );
    apiFetch<{ data: MaterialItem[] }>(base).then(
      (res) => {
        if (!active) return;
        setItems(res.data);
        setSelectedId((cur) => cur ?? res.data[0]?.id ?? null);
      },
      (err) => {
        if (!active) return;
        setItems([]);
        setListError(
          err instanceof ApiError
            ? err.code === "NOT_COURSE_MEMBER"
              ? "你還不是這門課程的成員，加入並經老師核准後才能看教材。"
              : err.message
            : "讀不到教材，請確認後端已啟動後重新整理。"
        );
      }
    );
    // 可以下載的原始檔（讀不到就當作沒有）
    apiFetch<{ data: StoredFile[] }>(`/api/courses/${encodeURIComponent(courseId)}/files`).then(
      (res) => active && setFiles(res.data),
      () => active && setFiles([])
    );
    return () => {
      active = false;
    };
  }, [base, courseId]);

  const fileOf = new Map(files.filter((f) => f.material_id).map((f) => [f.material_id as string, f]));
  const looseFiles = items ? files.filter((f) => !f.material_id || !items.some((m) => m.id === f.material_id)) : [];

  // 讀選到的教材全文
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    apiFetch<{ data: MaterialDetail }>(`${base}/${encodeURIComponent(selectedId)}`).then(
      (res) => {
        if (!active) return;
        setDetail(res.data);
        setDetailError("");
      },
      (err) => {
        if (!active) return;
        setDetail(null);
        setDetailError(err instanceof ApiError ? err.message : "讀不到這份教材，請稍後再試。");
      }
    );
    return () => {
      active = false;
    };
  }, [base, selectedId]);

  const showing = detail && detail.id === selectedId ? detail : null;

  const choose = (id: string) => {
    setSelectedId(id);
    // 手機（上下排）：選了之後捲到內容
    if (window.matchMedia("(max-width: 900px)").matches) {
      requestAnimationFrame(() => document.getElementById("material-reader")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  };

  return (
    <div className="mt-page" style={{ backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <StudentHeader active="courses" />

      <main className="mt-main">
        {/* 左欄：教材清單 */}
        <div className="mt-left">
          <Link href={`/student/courses/${encodeURIComponent(courseId)}`} style={{ fontSize: "14px", color: A.primary, textDecoration: "none" }}>
            ← {courseName || "課程簡介與關卡"}
          </Link>
          <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "10px 0 6px" }}>教材</h1>
          <p style={{ margin: "0 0 16px", fontSize: "14px", color: A.muted, lineHeight: 1.7 }}>老師提供給這門課的教材。練習時卡住，可以回來翻一翻。</p>

          {items === null && <p style={{ fontSize: "14px", color: A.muted }}>載入中…</p>}
          {listError && (
            <p role="alert" style={{ margin: 0, padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>
              {listError}
            </p>
          )}
          {items?.length === 0 && !listError && looseFiles.length === 0 && <p style={{ fontSize: "14px", color: A.muted }}>老師還沒有提供教材。</p>}

          {items && items.length > 0 && (
            <ul style={{ ...panel, listStyle: "none", margin: 0, padding: "6px" }}>
              {items.map((m) => {
                const on = m.id === selectedId;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => choose(m.id)}
                      aria-current={on ? "true" : undefined}
                      className="mt-item"
                      style={{
                        width: "100%",
                        textAlign: "left",
                        padding: "12px 14px",
                        border: "none",
                        borderRadius: "6px",
                        font: "inherit",
                        cursor: "pointer",
                        color: A.ink,
                        boxShadow: on ? `inset 3px 0 0 ${A.primary}` : "none",
                      }}
                    >
                      <span style={{ display: "block", fontSize: "15px", fontWeight: 700, color: on ? A.primary : A.ink }}>{m.title}</span>
                      <span style={{ display: "block", fontSize: "12px", color: A.muted, marginTop: "2px" }}>
                        {SOURCE_LABEL[m.source_type] ?? m.source_type}・{m.char_count.toLocaleString()} 字・{fmtDate(m.created_at)}
                        {fileOf.has(m.id) && "・可以下載原始檔"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {looseFiles.length > 0 && (
            <div style={{ marginTop: "20px" }}>
              <h2 style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: "0 0 8px" }}>可以下載的檔案</h2>
              <ul style={{ ...panel, listStyle: "none", margin: 0, padding: "6px 14px" }}>
                {looseFiles.map((f, i) => (
                  <li key={f.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "10px 0", borderTop: i === 0 ? "none" : `1px solid ${A.line}` }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: "14px", fontWeight: 700, overflowWrap: "anywhere" }}>{f.filename}</span>
                      <span style={{ display: "block", fontSize: "12px", color: A.muted, marginTop: "2px" }}>
                        {formatBytes(f.size_bytes)}・{fmtDate(f.created_at)}
                      </span>
                    </span>
                    <FileDownload fileId={f.id} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* 右欄：教材全文（閱讀區：明體 15px、行高 1.9，UI_STYLE §2） */}
        <div className="mt-right" id="material-reader">
          {selectedId && !showing && !detailError && <p style={{ fontSize: "14px", color: A.muted }}>載入教材中…</p>}
          {detailError && (
            <p role="alert" style={{ margin: 0, padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}` }}>
              {detailError}
            </p>
          )}
          {showing && (
            <article style={{ ...panel, padding: "28px 32px" }} className="mt-article">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}>
                <h2 style={{ fontFamily: TITLE_FONT, fontSize: "22px", fontWeight: 700, margin: 0, lineHeight: 1.4 }}>{showing.title}</h2>
                {fileOf.get(showing.id) && <FileDownload fileId={fileOf.get(showing.id)!.id} label={`下載原始檔（${formatBytes(fileOf.get(showing.id)!.size_bytes)}）`} />}
              </div>
              <p style={{ margin: "6px 0 0", fontSize: "12px", color: A.muted }}>
                {SOURCE_LABEL[showing.source_type] ?? showing.source_type}・{showing.char_count.toLocaleString()} 字・{fmtDate(showing.created_at)}
                {showing.source_type !== "text" && (fileOf.has(showing.id) ? "・下面是取出的文字，表格與圖片請看原始檔" : "・從原始檔取出的文字，表格與圖片不會顯示")}
              </p>
              <div
                style={{
                  marginTop: "20px",
                  paddingTop: "20px",
                  borderTop: `1px solid ${A.line}`,
                  fontFamily: TITLE_FONT,
                  fontSize: "15px",
                  lineHeight: 1.9,
                  color: A.ink,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                {showing.content}
              </div>
            </article>
          )}
        </div>
      </main>

      <style>{`
        /* 和課程頁一樣：整頁一個畫面高，左欄清單不動、右欄內容自己捲動；窄畫面上下排、整頁捲動 */
        .mt-page { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
        .mt-main { flex: 1; min-height: 0; width: 100%; max-width: 1180px; margin: 0 auto; box-sizing: border-box; padding: 0 40px; display: grid; grid-template-columns: minmax(260px, 1fr) 2fr; column-gap: 40px; }
        .mt-left { overflow-y: auto; padding: 32px 0; }
        .mt-right { overflow-y: auto; padding: 32px 4px; }
        .mt-item { background-color: transparent; transition: background-color 0.15s; }
        .mt-item:hover { background-color: ${A.hover}; }
        @media (max-width: 900px) {
          .mt-page { height: auto; min-height: 100dvh; overflow: visible; }
          .mt-main { display: block; padding: 0 16px; }
          .mt-left { overflow: visible; padding: 20px 0 0; }
          .mt-right { overflow: visible; padding: 20px 0 28px; scroll-margin-top: 12px; }
          .mt-article { padding: 20px !important; }
        }
      `}</style>
    </div>
  );
}
