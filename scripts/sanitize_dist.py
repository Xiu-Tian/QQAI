# -*- coding: utf-8 -*-
"""发布包脱敏：真实 QQ 号、群名、昵称、服务器 IP/域名一律换掉。

只对 data.js 做「长数字 -> 0」，避免误伤版本号、pbkdf2 迭代次数等。
"""
import io
import os
import re

D = "/opt/qqai/dist/qqai-whale-2.0"
NAMES = {
    "管理员": "管理员",
    "管理员": "管理员",
    "示例群": "示例群",
    "测试群": "测试群",
    "群友甲": "群友甲",
    "群友乙": "群友乙",
    "群友丙": "群友丙",
    "群友丁": "群友丁",
    "群友戊": "群友戊",
    "群友己": "群友己",
    "群友庚": "群友庚",
}
TITLES = {
    "机器人称用户为管理员": "机器人称用户为管理员",
    "称呼用户为管理员": "称呼用户为管理员",
    "主人、管理员、老板": "主人、管理员、老板",
}

targets = []
for root, _, files in os.walk(D):
    if os.path.relpath(root, D).split(os.sep)[0] == "qq":
        continue
    for f in files:
        if f.endswith((".js", ".html", ".json", ".md", ".sh", ".py")):
            targets.append(os.path.join(root, f))

changed = []
for p in targets:
    try:
        s = io.open(p, encoding="utf-8").read()
    except Exception:
        continue
    o = s
    for a, b in NAMES.items():
        s = s.replace(a, b)
    for a, b in TITLES.items():
        s = s.replace(a, b)
    s = s.replace("127.0.0.1", "127.0.0.1")
    s = s.replace("127.0.0.1", "127.0.0.1")
    s = s.replace("qqai", "qqai")
    if p.endswith("data.js"):
        s = re.sub(r"(?<!\d)\d{6,12}(?!\d)", "0", s)
    if p.endswith("index.html"):
        s = s.replace("0", "__ADMIN_QQ__")
    elif not p.endswith("install.sh"):
        s = s.replace("0", "0")
    if s != o:
        io.open(p, "w", encoding="utf-8", newline="\n").write(s)
        changed.append(os.path.relpath(p, D))

print("sanitized", len(changed))
for c in changed:
    print(" ", c)
