"""把寫死的方案 A 色碼換成 theme.ts 的 A.xxx（#64；可重複執行，跑完要人工檢查）
用法：python frontend/scripts/tokenize_colors.py [--legacy] frontend/src/app/某頁/page.tsx ...
  --legacy：連舊深藍主題的色碼一起換（對應表見 LEGACY）
"""
import re, sys, os
MAP = {
 "#f4efe4":"page","#fbf8f1":"card","#fffdf8":"input","#e4dccb":"line","#26221c":"ink","#3d372e":"ink2",
 "#6b6255":"muted","#7a6f60":"muted","#cfc6b4":"faint","#1f6b47":"primary","#185a3b":"primaryHover",
 "#fff":"onPrimary","#ffffff":"onPrimary","#2a9763":"brand","#e6efe4":"primarySoft","#f4d35e":"highlight",
 "#8a5a00":"warn","#f7ecd2":"warnSoft","#a3361f":"bad","#f6e3dc":"badSoft",
 "#b9cfb6":"goodLine","#e3cf9f":"warnLine","#e6b9ab":"badLine","rgba(38,34,28,0.45)":"overlay",
}
# 舊深藍主題（slate／Tailwind 色）→ 方案 A 的對應；加 --legacy 才會用（跑完一定要人工看過）
LEGACY = {
 "#0f172a":"page","#020617":"page","#1e293b":"card","#1f2937":"card","#f8fafc":"ink","#e2e8f0":"ink","#f1f5f9":"ink",
 "#cbd5e1":"ink2","#bae6fd":"ink2","#7dd3fc":"primary","#a5b4fc":"ink2","#94a3b8":"muted","#64748b":"muted","#475569":"faint",
 "#2563eb":"primary","#1d4ed8":"primaryHover","#3b82f6":"primary","#38bdf8":"primary","#16a34a":"primary","#22c55e":"brand",
 "#4ade80":"primary","#86efac":"primary","#7c3aed":"primary","#fbbf24":"warn","#f59e0b":"warn","#fcd34d":"warn",
 "#f87171":"bad","#fca5a5":"bad","#ef4444":"bad","#dc2626":"bad",
 "rgba(255,255,255,0.03)":"page","rgba(255,255,255,0.04)":"page","rgba(255,255,255,0.05)":"input","rgba(255,255,255,0.06)":"page",
 "rgba(255,255,255,0.08)":"page","rgba(255,255,255,0.1)":"line","rgba(255,255,255,0.12)":"line","rgba(255,255,255,0.15)":"line",
 "rgba(255,255,255,0.2)":"line","rgba(255,255,255,0.25)":"faint",
 "rgba(34,197,94,0.12)":"primarySoft","rgba(34,197,94,0.15)":"primarySoft","rgba(34,197,94,0.4)":"goodLine",
 "rgba(56,189,248,0.08)":"primarySoft","rgba(56,189,248,0.12)":"primarySoft","rgba(56,189,248,0.35)":"goodLine","rgba(56,189,248,0.4)":"goodLine",
 "rgba(245,158,11,0.12)":"warnSoft","rgba(245,158,11,0.15)":"warnSoft","rgba(245,158,11,0.4)":"warnLine",
 "rgba(239,68,68,0.12)":"badSoft","rgba(239,68,68,0.15)":"badSoft","rgba(239,68,68,0.4)":"badLine",
 "#93c5fd":"primary","#c4b5fd":"primary","#fdba74":"warn","#fde68a":"warn","#334155":"line","#dcfce7":"primarySoft",
 "rgba(249,115,22,0.15)":"warnSoft","rgba(59,130,246,0.12)":"primarySoft","rgba(59,130,246,0.15)":"primarySoft","rgba(56,189,248,0.15)":"primarySoft",
 "rgba(34,197,94,0.14)":"primarySoft","rgba(139,92,246,0.15)":"primarySoft","rgba(74,222,128,0.45)":"goodLine","rgba(239,68,68,0.5)":"badLine",
 "rgba(148,163,184,0.35)":"faint","rgba(148,163,184,0.45)":"faint","rgba(255,255,255,0.01)":"page","rgba(255,255,255,0.02)":"page",
 "rgba(2,6,23,0.7)":"overlay","rgba(0,0,0,0.5)":"overlay","rgba(0,0,0,0.6)":"overlay",
}
if "--legacy" in sys.argv:
    MAP.update(LEGACY)
def norm(c): return re.sub(r"\s+", "", c.lower())
HEX = re.compile(r'#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)')
def sub_inner(s, tmpl):
    def r(m):
        k = MAP.get(norm(m.group(0)))
        return "${A.%s}" % k if k else m.group(0)
    return HEX.sub(r, s)
def run(path, imp):
    src = open(path, encoding="utf-8").read(); orig = src
    def dq(m):
        body = m.group(1)
        if norm(body) in MAP: return "A." + MAP[norm(body)]
        new = sub_inner(body, False)
        return "`%s`" % new if new != body else m.group(0)
    # 只處理 style 相關：雙引號字串
    src = re.sub(r'"([^"\n`$]*)"', lambda m: dq(m) if HEX.search(m.group(1)) else m.group(0), src)
    src = re.sub(r"'([^'\n`$]*)'", lambda m: dq(m) if HEX.search(m.group(1)) else m.group(0), src)
    src = re.sub(r'`([^`]*)`', lambda m: "`%s`" % sub_inner(m.group(1), True), src)
    if src != orig and not re.search(r'import \{[^}]*\bA\b[^}]*\} from "[./]*theme"|from "@/app/theme"', src):
        m = re.search(r'import \{([^}]*)\} from "([./]*theme)";', src)
        if m:
            src = src.replace(m.group(0), 'import { A,%s} from "%s";' % (m.group(1), m.group(2)), 1)
        else:
            lines = src.split("\n"); idx = max(i for i,l in enumerate(lines) if l.startswith("import "))
            lines.insert(idx+1, 'import { A } from "%s";' % imp); src = "\n".join(lines)
    if src != orig: open(path, "w", encoding="utf-8").write(src); print("changed", path)
    left = sorted(set(x for x in HEX.findall(src) if norm(x) not in MAP))
    if left: print("  remaining:", path, left)
if __name__ == "__main__":
    theme = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "app", "theme"))
    for p in [a for a in sys.argv[1:] if not a.startswith("--")]:
        rel = os.path.relpath(theme, os.path.dirname(os.path.abspath(p))).replace(os.sep, "/")
        run(p, rel if rel.startswith(".") else "./" + rel)
