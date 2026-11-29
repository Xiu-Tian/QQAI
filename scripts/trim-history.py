#!/usr/bin/env python3
"""把 conversations 表里被撑肥的历史压回去。

20261125 事故：AstrBot 会把群友发的图整张 base64 存进会话历史，一张十几万
字符；再加上当时人格卡被拼进 prompt，每轮又存一份七千字的人格副本。单个群
会话攒到 107 万字符 / 6.9 万 token，模型在上文里抓不住「谁说了哪句」，把别人
的话安到主人头上。

插件侧已经不再把人格写进 prompt，请求时也有字符预算兜底。这个脚本管数据侧：
每小时压一次历史，把 base64 图换成 [图片]、去掉思考过程、去掉人格副本、
单条截断、每会话只留最近 20 条。

跑法：python3 /opt/qqai/scripts/trim-history.py [--dry]
"""
import datetime
import json
import os
import re
import shutil
import sqlite3
import sys

DB = "/opt/qqai/astrbot/data/data_v4.db"
BACKUP_DIR = "/opt/qqai/backups"
KEEP_MSGS = 20
MAX_CHARS = 2000
DRY = "--dry" in sys.argv

MEDIA_TYPES = {"image_url", "image", "audio", "video", "file"}


def strip_persona(text: str) -> str:
    if "<persona>" not in text:
        return text
    idx = text.rfind("</persona>")
    return text[idx + len("</persona>"):].strip() if idx != -1 else ""


BASE64_RE = re.compile(r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{200,}")
CQ_IMG_RE = re.compile(r"\[CQ:image,[^\]]{200,}\]")


def clean_message(msg):
    content = msg.get("content")
    if isinstance(content, str):
        text = strip_persona(content)
        # 图已经落地成文件、也做过 OCR，历史里再留 base64 只是白占几十万字符
        text = BASE64_RE.sub("[图片]", text)
        text = CQ_IMG_RE.sub("[图片]", text)
        text = text[:MAX_CHARS]
        return {**msg, "content": text} if text.strip() else None
    if not isinstance(content, list):
        return msg

    parts = []
    for part in content:
        if not isinstance(part, dict):
            continue
        if part.get("_no_save"):
            continue
        ptype = str(part.get("type") or "")
        if ptype in MEDIA_TYPES:
            has_label = any(
                isinstance(x, dict)
                and x.get("type") == "text"
                and str(x.get("text") or "").strip() in ("[图片]", "[附件]")
                for x in parts
            )
            if not has_label:
                label = "[图片]" if ptype.startswith("image") else "[附件]"
                parts.append({"type": "text", "text": label})
            continue
        if ptype == "think":
            continue
        if ptype == "text":
            text = strip_persona(str(part.get("text") or ""))
            if not text.strip():
                continue
            parts.append({**part, "text": text[:MAX_CHARS]})
            continue
        parts.append(part)

    if not parts:
        return None
    return {**msg, "content": parts}


def main() -> int:
    if not os.path.exists(DB):
        print("找不到数据库：%s" % DB)
        return 2

    if not DRY:
        os.makedirs(BACKUP_DIR, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d")
        bak = os.path.join(BACKUP_DIR, "data_v4.db.hourly-%s" % stamp)
        if not os.path.exists(bak):
            shutil.copy(DB, bak)
            # 只留最近 3 天
            olds = sorted(
                f for f in os.listdir(BACKUP_DIR) if f.startswith("data_v4.db.hourly-")
            )
            for name in olds[:-3]:
                try:
                    os.remove(os.path.join(BACKUP_DIR, name))
                except OSError:
                    pass

    conn = sqlite3.connect(DB)
    rows = conn.execute(
        "select inner_conversation_id, user_id, content from conversations"
    ).fetchall()

    changed = 0
    saved = 0
    for cid, uid, raw in rows:
        before = len(raw or "")
        try:
            msgs = json.loads(raw or "[]")
        except Exception:
            continue
        if not isinstance(msgs, list):
            continue

        out = []
        for msg in msgs[-KEEP_MSGS:]:
            cleaned = clean_message(msg)
            if cleaned is not None:
                out.append(cleaned)
        new = json.dumps(out, ensure_ascii=False)
        after = len(new)
        if after < before:
            changed += 1
            saved += before - after
            if not DRY:
                conn.execute(
                    "update conversations set content=? where inner_conversation_id=?",
                    (new, cid),
                )
            print("  %-44s %8d -> %6d" % (str(uid)[:44], before, after))

    if not DRY:
        conn.commit()
    conn.close()
    print("trimmed %d conversations, saved %d chars%s" % (changed, saved, " (dry)" if DRY else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
