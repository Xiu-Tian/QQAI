#!/usr/bin/env python3
"""一次性预热：给已配置的群生成群画像，写入 group_profiles.json。

跑一次就能让机器人立刻知道每个群是什么群，不用等群里有人说话。
之后 7 天过期会由插件自动重刷。
"""
import json
import os
import sqlite3
import time
import urllib.request

DB = "/opt/qqai/astrbot/data/data_v4.db"
OUT = "/opt/qqai/astrbot/data/qqai_control/group_profiles.json"
CFG = "/opt/qqai/astrbot/data/cmd_config.json"
REPLY = "/opt/qqai/astrbot/data/qqai_control/reply.json"
ONEBOT = "/opt/qqai/astrbot/data/qqai_control/onebot.json"

API_BASE = os.environ.get("QQAI_API_BASE", "https://api.deepseek.com/v1")
MODEL = "cn:deepseek-v4.1-flash"


def api_key():
    d = json.load(open(CFG, encoding="utf-8-sig"))
    for p in d.get("provider") or []:
        keys = p.get("key") or []
        if keys:
            return str(keys[0])
    raise SystemExit("no api key")


def onebot(action, payload):
    b = json.load(open(ONEBOT, encoding="utf-8"))
    # 容器内地址（snowluma:3000）在宿主机上解析不到，换成本地回环
    base = b["base_url"].rstrip("/")
    base = base.replace("//snowluma:", "//127.0.0.1:")
    req = urllib.request.Request(
        base + "/" + action,
        data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + b["token"],
                 "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


def recent_messages(umo, limit=60):
    conn = sqlite3.connect("file:%s?mode=ro" % DB, uri=True, timeout=5)
    try:
        rows = conn.execute(
            "SELECT sender_id, content FROM platform_message_history "
            "WHERE user_id = ? ORDER BY id DESC LIMIT ?", (umo, limit)
        ).fetchall()
    finally:
        conn.close()
    out = []
    for sid, content in rows:
        text, kind = "", ""
        try:
            p = json.loads(content)
            if isinstance(p, dict):
                kind = str(p.get("type") or "").lower()
                segs = p.get("message")
                if isinstance(segs, list):
                    buf = []
                    for seg in segs:
                        if not isinstance(seg, dict):
                            continue
                        st = str(seg.get("type") or "")
                        if st == "plain":
                            buf.append(str(seg.get("text") or ""))
                        elif st in ("image", "mface", "face"):
                            buf.append("[图]")
                    text = "".join(buf)
                else:
                    text = str(p.get("text") or "")
            else:
                text = str(content or "")
        except Exception:
            text = str(content or "")
        text = " ".join(text.split())
        if not text or len(text) < 2:
            continue
        if kind == "bot":
            continue          # 只看群友说的话
        out.append(text[:120])
    return list(reversed(out))


def summarize(name, memo, lines):
    sample = "\n".join(lines[-50:])[:4000]
    prompt = (
        "下面是一个 QQ 群的近期聊天记录，已隐去昵称。请判断这是一群什么人在什么群里聊天。\n"
        f"群名：{name or '未知'}\n群公告：{str(memo or '')[:300]}\n\n"
        "输出一段 80~150 字的中文描述，写清三件事：\n"
        "① 这个群的主题，主要聊什么（游戏名、领域要写具体，别写「各种话题」）；\n"
        "② 平时的氛围和常见话题；\n③ 群友之间的称呼、黑话或梗（有就写，没有就略过）。\n"
        "要求：不分点、不标题、不评价、不用「本群」开头，直接陈述。\n\n"
        f"聊天记录：\n{sample}"
    )
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.3,
        "max_tokens": 1500,
    }).encode()
    req = urllib.request.Request(
        API_BASE + "/chat/completions", data=body,
        headers={"Authorization": "Bearer " + api_key(),
                 "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as r:
        d = json.loads(r.read().decode())
    return d["choices"][0]["message"]["content"].strip()


def main():
    reply = json.load(open(REPLY, encoding="utf-8"))
    groups = (reply.get("auto_speak") or {}).get("groups") or []
    try:
        data = json.load(open(OUT, encoding="utf-8"))
    except Exception:
        data = {}
    for gid in groups:
        umo = "snowluma:GroupMessage:%s" % gid
        try:
            info = (onebot("get_group_info", {"group_id": int(gid)}) or {}).get("data") or {}
        except Exception as e:
            print(gid, "info failed", e)
            info = {}
        lines = []
        try:
            lines = recent_messages(umo)
        except Exception as e:
            print(gid, "history failed", e)
        row = data.get(str(gid)) or {}
        row.update({
            "name": str(info.get("group_name") or row.get("name") or ""),
            "memo": str(info.get("group_memo") or row.get("memo") or "")[:400],
            "members": int(info.get("member_count") or 0),
            "info_at": time.time(),
        })
        print("=== %s %s | 消息 %d 条" % (gid, row["name"], len(lines)))
        if len(lines) >= 12:
            body = ""
            for attempt in range(3):
                try:
                    body = (summarize(row["name"], row["memo"], lines) or "").strip()
                except Exception as e:
                    print("   生成失败(%d/3): %s" % (attempt + 1, e))
                    body = ""
                if len(body) >= 30:
                    break
                time.sleep(2)
            if len(body) >= 30:
                row["profile"] = body[:600]
                row["profile_at"] = time.time()
                row["profile_ver"] = int(row.get("profile_ver") or 0) + 1
                print("   画像:", body[:200])
            else:
                # 模型返回空就保留上次的画像，别把好数据覆盖成空白
                print("   画像为空，保留旧值")
        else:
            print("   消息太少，先只存群名")
        data[str(gid)] = row
    json.dump(data, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print("\n写入", OUT)


main()
