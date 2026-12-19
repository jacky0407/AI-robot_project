"use client";

// 課程詳細頁：教材（學習助教 RAG，#67）
// 老師放進來的教材會切段、建索引；聊天室裡勾了「學習助教」的機器人回答前會先查這門課的教材，並標出引用段落。
// 可以貼上文字、選 .txt / .md（先放進文字框再加入），或直接上傳 pdf、docx、pptx（後端取出文字，#66）。
// 後端：/api/courses/{course_id}/materials、/materials/upload（backend/api/materials.py、core/file_text.py）
// 學生可不可以看（migration 033）：加入前一定要選；選「可以」的教材學生在課程頁的「教材」看得到全文，之後也能切換
// 原始檔（#112、#137，migration 034）：上傳時選「給機器人參考」（切段、學習助教會查）與「學生可以下載原始檔」；
//   GET /api/courses/{id}/files 列出原始檔，教材旁可以下載、開關學生下載（PATCH /api/files/{id}）、只刪原始檔（DELETE /api/files/{id}）
//   只勾「學生可以下載」的檔不切段、不在教材清單，列在「只給學生下載的檔案」

import { useEffect, useState } from "react";
import { ApiError, apiFetch, apiUpload } from "@/utils/api";
import { A } from "../../../theme";
import { PrivacyHint, UploadPrivacyCheck } from "@/components/PrivacyNotice";
import FileDownload from "@/components/FileDownload";
import { formatBytes } from "@/utils/api";

type Material = { id: string; title: string; source_type: string; char_count: number; chunk_count: number; created_at: string; visible_to_students?: boolean };
type Chunk = { chunk_index: number; content: string };
type StoredFile = { id: string; purpose: string; material_id: string | null; filename: string; file_type: string; size_bytes: number; char_count: number | null; for_bot: boolean; downloadable: boolean; created_at: string };

const MAX_CHARS = 200_000;
const MAX_FILE_MB = 20;
const SOURCE_LABEL: Record<string, string> = { pdf: "PDF", docx: "Word", pptx: "PowerPoint", text: "文字" };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontSize: "13px", outline: "none" };
const smallBtn: React.CSSProperties = { padding: "4px 10px", fontSize: "12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: "transparent", color: A.ink2, cursor: "pointer" };

export default function MaterialsTab({ courseId }: { courseId: string }) {
  const [items, setItems] = useState<Material[] | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  // 上傳前要先勾選「已移除個資」（PRI-001）
  const [uploadChecked, setUploadChecked] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<{ id: string; chunks: Chunk[] } | null>(null);
  // 學生可不可以看：每次加入前都要選（null＝還沒選，不能加入）
  const [visible, setVisible] = useState<boolean | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  // 上傳檔案時：給機器人參考（切段、學習助教會查）、學生可以下載原始檔（至少選一個）
  const [forBot, setForBot] = useState(true);
  const [downloadable, setDownloadable] = useState(false);
  const [files, setFiles] = useState<StoredFile[]>([]);

  const base = `/api/courses/${courseId}/materials`;
  const [reloadKey, setReloadKey] = useState(0); // 新增、刪除後 +1 重新讀清單
  const load = () => setReloadKey((k) => k + 1);

  useEffect(() => {
    let active = true;
    apiFetch<{ data: Material[] }>(base).then(
      (res) => active && setItems(res.data),
      (err) => {
        if (!active) return;
        setItems([]);
        setNotice({ ok: false, text: err instanceof ApiError ? err.message : "讀不到教材清單" });
      }
    );
    // 原始檔（還沒跑 migration 034 時讀不到，當作沒有）
    apiFetch<{ data: StoredFile[] }>(`/api/courses/${courseId}/files`).then(
      (res) => active && setFiles(res.data),
      () => active && setFiles([])
    );
    return () => {
      active = false;
    };
  }, [base, courseId, reloadKey]);

  const fileOf = new Map(files.filter((f) => f.material_id).map((f) => [f.material_id as string, f]));
  const looseFiles = files.filter((f) => !f.material_id || !items?.some((m) => m.id === f.material_id));
  // 貼文字一定給機器人；上傳檔案只給學生下載時不用選學生可不可以看
  const needVisible = forBot;

  const errorText = (err: unknown, fallback: string) => {
    const types = err instanceof ApiError ? ((err.detail as { detected_types?: string[] })?.detected_types ?? []) : [];
    return `${err instanceof ApiError ? err.message : fallback}${types.length ? `（偵測到：${types.join("、")}）` : ""}`;
  };

  // .txt / .md：放進文字框，老師可以先改再加入；pdf、docx、pptx：直接上傳，由後端取出文字
  const readFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = ""; // 同一個檔案再選一次也會觸發
    if (!file) return;
    if (/\.(txt|md)$/i.test(file.name)) {
      const text = await file.text();
      setContent(text.slice(0, MAX_CHARS));
      if (!title) setTitle(file.name.replace(/\.(txt|md)$/i, ""));
      return;
    }
    if (!forBot && !downloadable) {
      setNotice({ ok: false, text: "請至少選一個用途：給機器人參考，或學生可以下載" });
      return;
    }
    if (forBot && visible === null) {
      setNotice({ ok: false, text: "請先選「學生可不可以看這份教材」再上傳" });
      return;
    }
    if (!/\.(pdf|docx|pptx)$/i.test(file.name)) {
      setNotice({ ok: false, text: "只支援 pdf、docx、pptx、txt、md；舊版 .doc / .ppt 請另存成新格式" });
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      setNotice({ ok: false, text: `檔案太大（上限 ${MAX_FILE_MB} MB）` });
      return;
    }
    setBusy(true);
    setNotice({ ok: true, text: `正在讀取「${file.name}」並建立索引，頁數多的檔案要等一下…` });
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("title", title.trim());
      if (forBot) form.append("visible_to_students", String(visible));
      form.append("for_bot", String(forBot));
      form.append("downloadable", String(downloadable));
      const res = await apiUpload<{ data: Material & { file?: StoredFile }; message?: string }>(`${base}/upload`, form);
      setTitle("");
      setVisible(null);
      setNotice({
        ok: true,
        text: forBot
          ? `已加入「${res.data.title}」（${res.data.chunk_count} 段），學習助教之後回答會參考它${visible ? "；學生在課程頁的「教材」看得到" : ""}${downloadable ? (visible ? "，也能下載原始檔" : "。注意：學生要能看這份教材才下載得到原始檔") : ""}`
          : res.message ?? `已上傳「${file.name}」，這門課的學生可以下載`,
      });
      load();
    } catch (err) {
      setNotice({ ok: false, text: errorText(err, "上傳失敗，請稍後再試") });
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!title.trim() || !content.trim()) {
      setNotice({ ok: false, text: "請填教材名稱與內容" });
      return;
    }
    if (visible === null) {
      setNotice({ ok: false, text: "請選「學生可不可以看這份教材」" });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(base, { method: "POST", body: JSON.stringify({ title, content, visible_to_students: visible }) });
      setTitle("");
      setContent("");
      setVisible(null);
      setNotice({ ok: true, text: `已加入教材，學習助教之後回答會參考它${visible ? "；學生在課程頁的「教材」看得到" : ""}` });
      load();
    } catch (err) {
      setNotice({ ok: false, text: errorText(err, "加入失敗，請稍後再試") });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: Material) => {
    if (!window.confirm(`確定要刪除教材「${m.title}」嗎？學習助教之後不會再引用它。`)) return;
    try {
      await apiFetch(`${base}/${m.id}`, { method: "DELETE" });
      if (preview?.id === m.id) setPreview(null);
      load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError ? err.message : "刪除失敗" });
    }
  };

  // 事後切換學生可不可以看
  const toggleVisible = async (m: Material) => {
    const next = !m.visible_to_students;
    if (next && !window.confirm(`確定要讓學生看到「${m.title}」的全文嗎？請先確認內容沒有個案資料或不該公開的評分參考。`)) return;
    setToggling(m.id);
    try {
      const res = await apiFetch<{ message: string }>(`${base}/${m.id}`, { method: "PATCH", body: JSON.stringify({ visible_to_students: next }) });
      setNotice({ ok: true, text: `「${m.title}」：${res.message}` });
      load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError ? err.message : "修改失敗" });
    } finally {
      setToggling(null);
    }
  };

  // 原始檔：開關學生下載、只刪原始檔（取出的文字保留）
  const toggleDownload = async (f: StoredFile) => {
    setToggling(f.id);
    try {
      const res = await apiFetch<{ message: string }>(`/api/files/${f.id}`, { method: "PATCH", body: JSON.stringify({ downloadable: !f.downloadable }) });
      setNotice({ ok: true, text: `「${f.filename}」：${res.message}` });
      load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError ? err.message : "修改失敗" });
    } finally {
      setToggling(null);
    }
  };

  const removeFile = async (f: StoredFile, loose: boolean) => {
    const msg = loose ? `確定要刪除「${f.filename}」嗎？學生之後不能下載。` : `只刪除原始檔「${f.filename}」？取出的文字（學習助教查的、學生看的全文）會保留，只是不能再下載原始檔。`;
    if (!window.confirm(msg)) return;
    try {
      await apiFetch(`/api/files/${f.id}`, { method: "DELETE" });
      setNotice({ ok: true, text: `已刪除「${f.filename}」` });
      load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError ? err.message : "刪除失敗" });
    }
  };

  const togglePreview = async (m: Material) => {
    if (preview?.id === m.id) return setPreview(null);
    try {
      const res = await apiFetch<{ data: Chunk[] }>(`${base}/${m.id}/chunks`);
      setPreview({ id: m.id, chunks: res.data });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError ? err.message : "讀不到切段結果" });
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <p style={{ margin: 0, fontSize: "13px", color: A.ink2, lineHeight: 1.6 }}>
        這裡的教材給聊天室裡的「學習助教」參考：學生問問題時，助教會先找教材裡相關的段落再回答，並標出引用哪一段；找不到就會說教材裡沒有。
        要讓某個機器人變成學習助教，到「模組管理」的聊天室設定勾選「學習助教」。
        加入時可以選「學生可以看」，學生就能在課程頁的「教材」讀到全文；上傳的檔案會保存原始檔，可以再選「學生可以下載原始檔」。
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "14px", borderRadius: "10px", border: `1px dashed ${A.line}` }}>
        <h4 style={{ fontSize: "13px", fontWeight: 700, margin: 0 }}>加入教材</h4>
        <input maxLength={100} placeholder="教材名稱，例如：IEP 撰寫指引" value={title} onChange={(e) => setTitle(e.target.value)} style={input} />
        {/* 加入前一定要選：學生可不可以看（沒選不能加入或上傳） */}
        {needVisible && (
        <fieldset style={{ margin: 0, padding: "10px 12px", borderRadius: "6px", border: `1px solid ${visible === null ? A.warnLine : A.line}`, backgroundColor: visible === null ? A.warnSoft : "transparent" }}>
          <legend style={{ fontSize: "13px", fontWeight: 700, padding: "0 4px", color: A.ink }}>學生可以看這份教材嗎？（必選）</legend>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px", color: A.ink2 }}>
            <label style={{ display: "flex", gap: "6px", alignItems: "center", cursor: "pointer" }}>
              <input type="radio" name="material-visible" checked={visible === true} onChange={() => setVisible(true)} style={{ accentColor: A.primary }} />
              可以，學生在課程頁的「教材」看得到全文
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center", cursor: "pointer" }}>
              <input type="radio" name="material-visible" checked={visible === false} onChange={() => setVisible(false)} style={{ accentColor: A.primary }} />
              不可以，只給學習助教參考
            </label>
          </div>
        </fieldset>
        )}
        <textarea rows={8} maxLength={MAX_CHARS} placeholder="貼上教材文字，或在下面選檔案（pdf、docx、pptx 直接上傳；txt、md 會先放進這裡）" value={content} onChange={(e) => setContent(e.target.value)} style={{ ...input, resize: "vertical", lineHeight: 1.6 }} />
        <PrivacyHint />
        {/* 上傳 pdf、docx、pptx 時的用途（貼文字一律給機器人參考） */}
        <fieldset style={{ margin: 0, padding: "10px 12px", borderRadius: "6px", border: `1px solid ${!forBot && !downloadable ? A.warnLine : A.line}` }}>
          <legend style={{ fontSize: "13px", fontWeight: 700, padding: "0 4px", color: A.ink }}>上傳檔案的用途（至少選一個）</legend>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px", color: A.ink2 }}>
            <label style={{ display: "flex", gap: "6px", alignItems: "flex-start", cursor: "pointer" }}>
              <input type="checkbox" checked={forBot} onChange={(e) => setForBot(e.target.checked)} style={{ accentColor: A.primary, marginTop: "3px" }} />
              <span>給機器人參考：取出文字、切段，學習助教回答會查它（出現在下面的教材清單）</span>
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "flex-start", cursor: "pointer" }}>
              <input type="checkbox" checked={downloadable} onChange={(e) => setDownloadable(e.target.checked)} style={{ accentColor: A.primary, marginTop: "3px" }} />
              <span>學生可以下載原始檔{forBot ? "（還要選上面的「學生可以看」才下載得到）" : "（只給下載，不給機器人參考）"}</span>
            </label>
          </div>
        </fieldset>
        <UploadPrivacyCheck checked={uploadChecked} onChange={setUploadChecked} />
        <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="file"
            disabled={busy || (needVisible && visible === null) || !uploadChecked || (!forBot && !downloadable)}
            title={needVisible && visible === null ? "請先選學生可不可以看" : !forBot && !downloadable ? "請至少選一個用途" : !uploadChecked ? "請先勾選上方的個資確認" : undefined}
            accept=".pdf,.docx,.pptx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/markdown"
            onChange={(e) => readFile(e.currentTarget)}
            style={{ fontSize: "12px", color: A.ink2 }}
          />
          <span style={{ fontSize: "11px", color: A.muted }}>{content.length.toLocaleString()} / {MAX_CHARS.toLocaleString()} 字</span>
          <button type="button" disabled={busy || visible === null || !forBot} onClick={add} title={!forBot ? "貼上的文字一定給機器人參考，請勾「給機器人參考」" : visible === null ? "請先選學生可不可以看" : undefined} style={{ ...smallBtn, marginLeft: "auto", backgroundColor: A.primary, color: A.onPrimary, border: "none", opacity: busy || visible === null || !forBot ? 0.5 : 1 }}>
            {busy ? "處理中…" : "加入教材"}
          </button>
        </div>
        {notice && <p style={{ margin: 0, fontSize: "12px", color: notice.ok ? A.primary : A.bad }}>{notice.text}</p>}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <h4 style={{ fontSize: "14px", fontWeight: 700, margin: 0 }}>這門課的教材（{items?.length ?? 0}）</h4>
        {items === null && <p style={{ margin: 0, fontSize: "13px", color: A.muted }}>載入中…</p>}
        {items?.length === 0 && <p style={{ margin: 0, fontSize: "13px", color: A.muted }}>還沒有教材。</p>}
        {items?.map((m) => (
          <div key={m.id} style={{ padding: "10px 12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.card }}>
            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <strong style={{ fontSize: "13px" }}>{m.title}</strong>
              <span
                style={{ fontSize: "11px", padding: "1px 8px", borderRadius: "9999px", whiteSpace: "nowrap", color: m.visible_to_students ? A.primary : A.muted, backgroundColor: m.visible_to_students ? A.primarySoft : A.card, border: m.visible_to_students ? "none" : `1px solid ${A.line}` }}
              >
                {m.visible_to_students ? "學生看得到" : "只給助教"}
              </span>
              <span style={{ fontSize: "11px", color: A.muted }}>
                {SOURCE_LABEL[m.source_type] ?? m.source_type}・{m.char_count.toLocaleString()} 字・{m.chunk_count} 段・{new Date(m.created_at).toLocaleDateString("zh-TW")}
              </span>
              <span style={{ marginLeft: "auto", display: "flex", gap: "6px" }}>
                <button type="button" disabled={toggling === m.id} onClick={() => toggleVisible(m)} style={smallBtn}>
                  {m.visible_to_students ? "不給學生看" : "給學生看"}
                </button>
                <button type="button" onClick={() => togglePreview(m)} style={smallBtn}>{preview?.id === m.id ? "收起" : "看切段"}</button>
                <button type="button" onClick={() => remove(m)} style={{ ...smallBtn, color: A.bad }}>刪除</button>
              </span>
            </div>
            {fileOf.get(m.id) && (() => {
              const f = fileOf.get(m.id)!;
              return (
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginTop: "8px", paddingTop: "8px", borderTop: `1px dashed ${A.line}`, fontSize: "12px", color: A.ink2 }}>
                  <span>原始檔：{f.filename}・{formatBytes(f.size_bytes)}</span>
                  <span style={{ color: f.downloadable && m.visible_to_students ? A.primary : A.muted }}>
                    {f.downloadable ? (m.visible_to_students ? "學生可以下載" : "已開放下載，但學生看不到這份教材") : "學生不能下載"}
                  </span>
                  <span style={{ marginLeft: "auto", display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <FileDownload fileId={f.id} />
                    <button type="button" disabled={toggling === f.id} onClick={() => toggleDownload(f)} style={smallBtn}>
                      {f.downloadable ? "不給學生下載" : "給學生下載"}
                    </button>
                    <button type="button" onClick={() => removeFile(f, false)} style={{ ...smallBtn, color: A.bad }}>刪原始檔</button>
                  </span>
                </div>
              );
            })()}
            {preview?.id === m.id && (
              <ol style={{ margin: "8px 0 0", paddingLeft: "20px", display: "flex", flexDirection: "column", gap: "6px" }}>
                {preview.chunks.map((c) => (
                  <li key={c.chunk_index} style={{ fontSize: "12px", color: A.ink2, whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{c.content}</li>
                ))}
              </ol>
            )}
          </div>
        ))}
      </div>

      {looseFiles.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <h4 style={{ fontSize: "14px", fontWeight: 700, margin: 0 }}>只給學生下載的檔案（{looseFiles.length}）</h4>
          <p style={{ margin: 0, fontSize: "12px", color: A.muted }}>這些檔案沒有給機器人參考，不會出現在學習助教的回答裡。</p>
          {looseFiles.map((f) => (
            <div key={f.id} style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", padding: "10px 12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.card }}>
              <strong style={{ fontSize: "13px", overflowWrap: "anywhere" }}>{f.filename}</strong>
              <span style={{ fontSize: "11px", color: A.muted }}>
                {formatBytes(f.size_bytes)}・{new Date(f.created_at).toLocaleDateString("zh-TW")}
              </span>
              <span style={{ fontSize: "11px", color: f.downloadable ? A.primary : A.muted }}>{f.downloadable ? "學生可以下載" : "學生不能下載"}</span>
              <span style={{ marginLeft: "auto", display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <FileDownload fileId={f.id} />
                <button type="button" disabled={toggling === f.id} onClick={() => toggleDownload(f)} style={smallBtn}>
                  {f.downloadable ? "不給學生下載" : "給學生下載"}
                </button>
                <button type="button" onClick={() => removeFile(f, true)} style={{ ...smallBtn, color: A.bad }}>刪除</button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
