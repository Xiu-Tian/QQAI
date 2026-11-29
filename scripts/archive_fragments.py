#!/usr/bin/env python3
"""把已经并进档案、长期停用的碎片记忆挪到归档文件，给检索腾地方。

这些条目 enabled=False，本来就不参与注入，但堆在 memory.json 里会让
每次读写解析变慢，也容易在面板上看得眼花。合并目标（个人档案）里已经
包含了它们的内容，归档不丢信息。

用法：
  python3 archive_fragments.py            # 只看，不写
  python3 archive_fragments.py --apply    # 真写
"""
import json
import shutil
import sys
import time

MEM = "/opt/qqai/astrbot/data/qqai_control/memory.json"

apply = "--apply" in sys.argv

with open(MEM, encoding="utf-8") as f:
    payload = json.load(f)

items = payload.get("memories") or []
dead = [
    m
    for m in items
    if not m.get("enabled", True) and str(m.get("topic") or "") == "fragment"
]
keep = [m for m in items if m not in dead]

print("总计 %d 条，停用碎片 %d 条，清理后剩余 %d 条" % (len(items), len(dead), len(keep)))
if not dead:
    sys.exit(0)

by_src = {}
for m in dead:
    by_src[str(m.get("source_session") or "无会话")] = (
        by_src.get(str(m.get("source_session") or "无会话"), 0) + 1
    )
for k, v in sorted(by_src.items(), key=lambda x: -x[1])[:8]:
    print("   %-42s %d" % (k, v))

if not apply:
    print("\n（预演，未写入；加 --apply 执行）")
    sys.exit(0)

ts = time.strftime("%Y%m%d-%H%M%S")
bak = MEM + ".bak.archive-" + ts
shutil.copy2(MEM, bak)
arc = MEM.replace("memory.json", "memory_archive_frag-%s.json" % ts)
with open(arc, "w", encoding="utf-8") as f:
    json.dump({"at": ts, "count": len(dead), "items": dead}, f, ensure_ascii=False, indent=2)

payload["memories"] = keep
payload["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + ".000Z"
tmp = MEM + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False, indent=2)
import os

os.replace(tmp, MEM)

print("\n已归档 %d 条 → %s" % (len(dead), arc))
print("原文件备份 → %s" % bak)
