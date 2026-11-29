# -*- coding: utf-8 -*-
"""把默认人格卡写进 AstrBot，并设为全局默认。

用法: python3 bootstrap-persona.py <AstrBot数据目录> <人格卡文本>
已有同名人格时不覆盖（升级重跑安全）。
"""
import glob
import json
import os
import sqlite3
import sys
import time

NAME = "温顺"


def find_db(data_dir):
    p = os.path.join(data_dir, "data_v4.db")
    if os.path.exists(p):
        return p
    cands = sorted(glob.glob(os.path.join(data_dir, "data_v*.db")))
    return cands[-1] if cands else ""


def set_default(data_dir, persona_id):
    cfg_path = os.path.join(data_dir, "cmd_config.json")
    if not os.path.exists(cfg_path):
        return False
    try:
        with open(cfg_path, encoding="utf-8-sig") as f:
            cfg = json.load(f)
    except Exception as exc:
        print("CONFIG_READ_FAIL", exc)
        return False
    runner = cfg.setdefault("agent_runner", {})
    rc = runner.setdefault("config", {})
    persona = rc.get("persona") or {}
    persona["persona_id"] = persona_id
    rc["persona"] = persona
    ps = cfg.setdefault("provider_settings", {})
    ps["persona_pool"] = ["*"]
    with open(cfg_path, "w", encoding="utf-8-sig", newline="\n") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    return True


def main():
    if len(sys.argv) < 3:
        print("USAGE: bootstrap-persona.py <data_dir> <persona.txt>")
        return 1
    data_dir, persona_file = sys.argv[1], sys.argv[2]
    text = open(persona_file, encoding="utf-8").read().strip()
    if not text:
        print("EMPTY_PERSONA")
        return 1

    db = find_db(data_dir)
    if not db:
        print("NO_DB")
        return 1

    con = sqlite3.connect(db)
    tables = {r[0] for r in con.execute(
        "select name from sqlite_master where type='table'")}
    if "personas" not in tables:
        print("NO_TABLE")
        return 1

    row = con.execute(
        "select id from personas where persona_id=?", (NAME,)).fetchone()
    if row:
        print("EXISTS", row[0])
    else:
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        con.execute(
            "insert into personas (created_at, updated_at, persona_id, system_prompt,"
            " begin_dialogs, tools, skills, custom_error_message, folder_id, sort_order)"
            " values (?,?,?,?,?,?,?,?,?,?)",
            (now, now, NAME, text, "[]", None, None,
             "啊，我这会儿卡住了，等我一下咕噜噜", None, 0),
        )
        con.commit()
        print("INSERTED")
    con.close()

    ok = set_default(data_dir, NAME)
    print("DEFAULT_SET" if ok else "DEFAULT_SKIP")
    return 0


if __name__ == "__main__":
    sys.exit(main())
