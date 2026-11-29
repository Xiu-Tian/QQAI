# -*- coding: utf-8 -*-
"""把线上配置清成可发布的模板：去掉群号、好友号、token 等个人数据。"""
import json
import os
import shutil
import sys
import time

src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)


def load(name, default=None):
    p = os.path.join(src, name)
    if not os.path.exists(p):
        return default
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def save(name, data):
    with open(os.path.join(dst, name), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z")

reply = load("reply.json")
if reply:
    a = reply.setdefault("auto_speak", {})
    a["groups"] = []
    a["personas"] = {}
    reply["other_bots"] = None
    reply["updated_at"] = now
    save("reply.json", reply)

likes = load("qq_likes.json")
if likes:
    likes["history"] = {}
    likes["enabled"] = False
    save("qq_likes.json", likes)

caps = load("capabilities.json")
if caps:
    save("capabilities.json", caps)

adm = load("group_admin.json")
if adm:
    save("group_admin.json", adm)

save("onebot.json", {"base_url": "http://snowluma:3000", "token": "__ONEBOT_TOKEN__"})

print("config cleaned ->", dst)
