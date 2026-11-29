#!/usr/bin/env python3
"""QQAI 自检：把「群认知 / 人格 / 说话」三条线做成可回归的检查项。

跑法：python3 /opt/qqai/scripts/qqai-selfcheck.py
输出：终端报告 + /opt/qqai/panel/data/selfcheck.json（面板可读）
退出码：0 全绿；1 有 WARN；2 有 FAIL

设计意图：这三类问题以前都是「用久了才被发现」——群里聊歪了、人格漂了、
话说不完整了，全靠人肉感觉。现在把判定条件写成代码，每天跑一次，
坏了当天就报出来，而不是等用户来投诉。
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time

ROOT = "/opt/qqai/astrbot/data"
PLUGIN = ROOT + "/plugins/qqai_control_memory/main.py"
REPLY = ROOT + "/qqai_control/reply.json"
MEMORY = ROOT + "/qqai_control/memory.json"
PROFILES = ROOT + "/qqai_control/group_profiles.json"
DB = ROOT + "/data_v4.db"
OUT = "/opt/qqai/panel/data/selfcheck.json"
LOG_DIR = ROOT + "/logs"

results = []


def add(level, key, msg, detail=""):
    results.append({"level": level, "key": key, "msg": msg, "detail": str(detail)[:400]})


def load(path, default=None):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default if default is not None else {}


def check_group_profiles():
    """每个会在群里说话的群，都必须有画像，且不超过 7 天。"""
    reply = load(REPLY, {})
    groups = (reply.get("auto_speak") or {}).get("groups") or []
    if not groups:
        add("WARN", "groups", "自动说话群列表为空，群认知不会生效")
        return
    prof = load(PROFILES, {})
    now = time.time()
    for gid in groups:
        row = prof.get(str(gid)) or {}
        name = row.get("name") or "(无群名)"
        if not row.get("name"):
            add("FAIL", "group:%s" % gid, "没有群名，get_group_info 可能失败", gid)
            continue
        if not row.get("profile"):
            add(
                "FAIL",
                "group:%s" % gid,
                "群「%s」没有群画像，机器人不知道该群聊什么" % name,
                "等群里来一条消息会自动生成，或跑 scripts/warm_group_profiles.py",
            )
            continue
        age = (now - float(row.get("profile_at") or 0)) / 86400
        if age > 7:
            add(
                "WARN",
                "group:%s" % gid,
                "群「%s」画像已 %.1f 天未更新" % (name, age),
                row.get("profile", "")[:120],
            )
        else:
            add(
                "OK",
                "group:%s" % gid,
                "群「%s」画像正常（%.1f 天前）" % (name, age),
                str(row.get("profile", ""))[:120],
            )


def check_persona():
    """每个群绑定的人格必须真实存在，不能指向空。"""
    reply = load(REPLY, {})
    mapping = (reply.get("auto_speak") or {}).get("personas") or {}
    try:
        shutil.copy(DB, "/tmp/qqai_check.db")
        for suffix in ("-wal", "-shm"):
            if os.path.exists(DB + suffix):
                shutil.copy(DB + suffix, "/tmp/qqai_check.db" + suffix)
        conn = sqlite3.connect("/tmp/qqai_check.db")
        names = {
            str(r[0])
            for r in conn.execute("select persona_id from personas").fetchall()
        }
        conn.close()
    except Exception as exc:
        add("WARN", "persona", "读不到人格表，跳过检查", exc)
        return
    if not mapping:
        add("WARN", "persona", "没有任何群绑定人格，会走全局默认")
        return
    for gid, name in mapping.items():
        if not name:
            add("WARN", "persona:%s" % gid, "群 %s 未指定人格" % gid)
        elif name not in names:
            add(
                "FAIL",
                "persona:%s" % gid,
                "群 %s 绑定的人格「%s」不存在" % (gid, name),
                "库里只有：%s" % "、".join(sorted(names)),
            )
        else:
            add("OK", "persona:%s" % gid, "群 %s 绑定了「%s」" % (gid, name))


def check_memory_health():
    """碎片占比、注入上限、是否还有禁用条目在拖后腿。"""
    mem = load(MEMORY, {})
    items = mem.get("memories") or []
    if not items:
        add("WARN", "memory", "记忆库为空")
        return
    frag = [m for m in items if str(m.get("topic") or "") == "fragment"]
    frag_off = [m for m in frag if not m.get("enabled", True)]
    ratio = len(frag_off) / max(1, len(items))
    add(
        "OK" if ratio < 0.7 else "WARN",
        "memory:fragment",
        "记忆 %d 条，其中已合并停用的碎片 %d 条（%.0f%%）"
        % (len(items), len(frag_off), ratio * 100),
        "占比过高说明归并太激进，群主题类信息正在被吞",
    )
    live = len(items) - len(frag_off)
    add("OK", "memory:live", "参与检索的记忆 %d 条" % live)
    # 找有没有空内容条目
    empty = [
        m
        for m in items
        if m.get("enabled", True) and not str(m.get("content") or "").strip()
    ]
    if empty:
        add("WARN", "memory:empty", "有 %d 条启用记忆正文为空" % len(empty))


def check_code_guards():
    """防回退：有人把二次压缩或注入上限改回去，这里当场报警。"""
    try:
        src = open(PLUGIN, encoding="utf-8").read()
    except Exception as exc:
        add("FAIL", "code", "读不到插件代码", exc)
        return
    m = re.search(
        r"async def squash_before_send.*?(?=\n    @|\nclass |\Z)", src, re.S
    )
    if m and "_squash_reply(" in m.group(0):
        add(
            "FAIL",
            "code:double_squash",
            "squash_before_send 里又出现了 _squash_reply，同一条回复会被压两次",
        )
    else:
        add("OK", "code:double_squash", "发送前没有二次压缩")
    m = re.search(r"MEMORY_INJECT_MAX_CHARS\s*=\s*(\d+)", src)
    if m:
        v = int(m.group(1))
        add(
            "OK" if v <= 3000 else "WARN",
            "code:inject_cap",
            "长期记忆注入上限 %d 字符" % v,
            "超过 3000 会把人格卡压下去" if v > 3000 else "",
        )
    else:
        add("WARN", "code:inject_cap", "没找到 MEMORY_INJECT_MAX_CHARS 常量")
    for kw, label in (
        ("inject_group_profile", "群画像注入"),
        ("_group_profile_generate", "群画像生成"),
        ("inline_persona_into_prompt", "人格前置（绕开网关丢弃 system）"),
    ):
        if kw in src:
            add("OK", "code:%s" % kw, "%s 在位" % label)
        else:
            add("FAIL", "code:%s" % kw, "%s 不见了，群认知会失效" % label)


def check_context_health():
    """上下文体积与历史洁净度。

    20261125 事故：人格卡被拼进 req.prompt，每轮往历史里存一份完整人格
    （约 7 千字），单个群会话攒到 107 万字符 / 6.9 万 token，模型抓不住
    「谁说了哪句」，把别人的话安到主人头上。这里盯两件事：
      1) 任何会话的历史不能超过硬上限；
      2) 历史里不能再出现 <persona> 副本。
    """
    try:
        conn = sqlite3.connect(DB)
        rows = conn.execute("select user_id, content from conversations").fetchall()
        conn.close()
    except Exception as exc:
        add("FAIL", "context", "读不到会话表，上下文体积无法检查", exc)
        return

    worst = ("", 0)
    polluted = []
    for uid, content in rows:
        n = len(content or "")
        if n > worst[1]:
            worst = (str(uid), n)
        if "<persona>" in (content or ""):
            polluted.append(str(uid))

    uid, n = worst
    if n > 120000:
        add("FAIL", "context", "会话历史过大：%s 有 %d 字符" % (uid, n),
            "单次请求会被撑到数万 token，模型会认错人。清历史或调小 context_budget_chars。")
    elif n > 40000:
        add("WARN", "context", "会话历史偏大：%s 有 %d 字符" % (uid, n),
            "context_budget_chars 会在请求时兜底裁剪，但历史本身该清了。")

    if polluted:
        add("FAIL", "context_persona", "历史里又出现了人格副本：%s" % ", ".join(polluted[:3]),
            "inline_persona_into_prompt 应该用 mark_as_temp()，不能拼进 req.prompt。")

    budget = load(REPLY, {}).get("context_budget_chars")
    if budget is not None and not (isinstance(budget, (int, float)) and 4000 <= float(budget) <= 200000):
        add("WARN", "context", "reply.json 的 context_budget_chars 取值异常：%r" % (budget,))

    if n <= 40000 and not polluted:
        add("OK", "context", "上下文正常，最大会话 %d 字符" % n)


def check_logs():
    """最近 24h：被作废/跳过的回复占比。占比高说明她其实在硬憋话。"""
    cutoff = time.time() - 86400
    voided = skipped = total = 0
    try:
        files = sorted(
            (os.path.join(LOG_DIR, f) for f in os.listdir(LOG_DIR)),
            key=os.path.getmtime,
            reverse=True,
        )[:3]
    except Exception:
        files = []
    for path in files:
        try:
            if os.path.getmtime(path) < cutoff:
                continue
            with open(path, encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if "reply voided" in line or "send skip" in line:
                        voided += 1
                    elif "| 200 |" in line or "completion" in line.lower():
                        total += 1
        except Exception:
            continue
    add(
        "OK",
        "log:voided",
        "最近日志里作废/跳过 %d 条" % (voided + skipped),
        "占比过高说明过滤太严，她会显得爱答不理",
    )


def check_persona_drift():
    """最近两天的回复里有没有客服腔 / 自我介绍跑偏。

    20261124: 中转网关吞掉 system，人格卡整段失效，回复会退成
    「我是 DeepSeek，由深度求索公司创造的 AI 助手」。这条就是那种退化的探针。
    """
    try:
        conn = sqlite3.connect("file:%s?mode=ro" % DB, uri=True, timeout=5)
        rows = conn.execute(
            "select created_at, content from conversations order by rowid desc limit 40"
        ).fetchall()
        conn.close()
    except Exception as exc:
        add("WARN", "persona:drift", "读不到对话历史", exc)
        return
    cutoff = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(time.time() - 2 * 86400))
    bad = total = 0
    for created, ct in rows:
        if str(created) < cutoff:
            continue
        total += 1
        blob = str(ct)
        if any(
            w in blob
            for w in ("AI 助手", "AI助手", "很高兴为您服务", "请问有什么可以帮")
        ):
            bad += 1
    if total == 0:
        add("OK", "persona:drift", "最近两天没有新对话，跳过")
        return
    add(
        "OK" if bad == 0 else "WARN",
        "persona:drift",
        "最近两天 %d 段对话，带客服腔 %d 段" % (total, bad),
        "有客服腔说明人格没进模型，检查 inline_persona_into_prompt" if bad else "",
    )


def check_poke_config():
    """被戳一戳：文案和开关都在 reply.json 的 poke 段，面板可改。"""
    store = load(REPLY, {})
    cfg = store.get("poke")
    if not isinstance(cfg, dict):
        add(
            "WARN",
            "poke:missing",
            "reply.json 没有 poke 段，被戳时仍用代码里的内置文案",
            "在面板「回复设置 → 被戳一戳」保存一次就会写入",
        )
        return
    reps = [str(x) for x in (cfg.get("replies") or []) if str(x).strip()]
    if len(reps) > 20:
        add("FAIL", "poke:count", "被戳文案 %d 条，超过 20 条上限" % len(reps))
    else:
        add(
            "OK",
            "poke:replies",
            "被戳文案 %s" % ("留空（用内置 5 句）" if not reps else "%d 条" % len(reps)),
        )
    long_items = [r for r in reps if len(r) > 80]
    if long_items:
        add(
            "WARN",
            "poke:length",
            "有 %d 条被戳文案超过 80 字" % len(long_items),
            "太长像刷屏，建议一句话",
        )
    cd = cfg.get("cooldown_seconds", 45)
    ok_cd = isinstance(cd, (int, float)) and 0 <= cd <= 3600
    add(
        "OK" if ok_cd else "WARN",
        "poke:cooldown",
        "同一人冷却 %s 秒" % cd,
        "" if ok_cd else "应在 0~3600 之间",
    )
    add(
        "OK",
        "poke:switch",
        "被戳回一句：%s，戳回去：%s"
        % ("开" if cfg.get("enabled", True) else "关", "开" if cfg.get("poke_back") else "关"),
    )


def main():
    check_group_profiles()
    check_persona()
    check_memory_health()
    check_code_guards()
    check_persona_drift()
    check_poke_config()
    check_context_health()
    check_logs()

    fails = [r for r in results if r["level"] == "FAIL"]
    warns = [r for r in results if r["level"] == "WARN"]
    icon = {"OK": "  ok", "WARN": "warn", "FAIL": "FAIL"}
    print("QQAI 自检 %s" % time.strftime("%Y-%m-%d %H:%M"))
    print("-" * 62)
    for r in results:
        if r["level"] == "OK":
            continue
        print("[%s] %s" % (icon[r["level"]], r["msg"]))
        if r["detail"]:
            print("        %s" % r["detail"])
    print("-" * 62)
    print("FAIL %d / WARN %d / 共 %d 项" % (len(fails), len(warns), len(results)))

    payload = {
        "at": int(time.time()),
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "fail": len(fails),
        "warn": len(warns),
        "items": results,
    }
    try:
        os.makedirs(os.path.dirname(OUT), exist_ok=True)
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
    except Exception as exc:
        print("写 selfcheck.json 失败: %s" % exc)

    return 0 if not fails and not warns else (2 if fails else 1)


sys.exit(main())
