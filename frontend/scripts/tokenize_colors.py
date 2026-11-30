"""把寫死的方案 A 色碼換成 theme.ts 的 A.xxx（#64；可重複執行，跑完要人工檢查）
用法：python frontend/scripts/tokenize_colors.py frontend/src/app/某頁/page.tsx ...
"""
import re, sys, os
MAP = {
 "#f4efe4":"page","#fbf8f1":"card","#fffdf8":"input","#e4dccb":"line","#26221c":"ink","#3d372e":"ink2",
 "#6b6255":"muted","#7a6f60":"muted","#cfc6b4":"faint","#1f6b47":"primary","#185a3b":"primaryHover",
 "#fff":"onPrimary","#ffffff":"onPrimary","#2a9763":"brand","#e6efe4":"primarySoft","#f4d35e":"highlight",
 "#8a5a00":"warn","#f7ecd2":"warnSoft","#a3361f":"bad","#f6e3dc":"badSoft",
 "#b9cfb6":"goodLine","#e3cf9f":"warnLine","#e6b9ab":"badLine","rgba(38,34,28,0.45)":"overlay",
}
HEX = re.compile(r'#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba\(38,34,28,0\.45\)')
def sub_inner(s, tmpl):
    def r(m):
        k = MAP.get(m.group(0).lower())
        return "${A.%s}" % k if k else m.group(0)
    return HEX.sub(r, s)
def run(path, imp):
    src = open(path, encoding="utf-8").read(); orig = src
    def dq(m):
        body = m.group(1)
        if body.lower() in MAP: return "A." + MAP[body.lower()]
        new = sub_inner(body, False)
        return "`%s`" % new if new != body else m.group(0)
    # 只處理 style 相關：雙引號字串
    src = re.sub(r'"([^"\n`$]*)"', lambda m: dq(m) if HEX.search(m.group(1)) else m.group(0), src)
    src = re.sub(r'`([^`]*)`', lambda m: "`%s`" % sub_inner(m.group(1), True), src)
    if src != orig and not re.search(r'import \{[^}]*\bA\b[^}]*\} from "[./]*theme"|from "@/app/theme"', src):
        m = re.search(r'import \{([^}]*)\} from "([./]*theme)";', src)
        if m:
            src = src.replace(m.group(0), 'import { A,%s} from "%s";' % (m.group(1), m.group(2)), 1)
        else:
            lines = src.split("\n"); idx = max(i for i,l in enumerate(lines) if l.startswith("import "))
            lines.insert(idx+1, 'import { A } from "%s";' % imp); src = "\n".join(lines)
    if src != orig: open(path, "w", encoding="utf-8").write(src); print("changed", path)
    left = sorted(set(HEX.findall(src)))
    if left: print("  remaining:", path, left)
if __name__ == "__main__":
    theme = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "app", "theme"))
    for p in sys.argv[1:]:
        rel = os.path.relpath(theme, os.path.dirname(os.path.abspath(p))).replace(os.sep, "/")
        run(p, rel if rel.startswith(".") else "./" + rel)
