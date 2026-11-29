# -*- coding: utf-8 -*-
import sys, time
sys.path.insert(0, "/AstrBot/data/plugins/qqai_control_memory")
import main as m

class Ev:
    def __init__(self, gid, uid, text, at=False):
        self.unified_msg_origin = f"snowluma:GroupMessage:{gid}"
        self._uid = uid
        self.message_str = text
        self.is_wake = at
        self.is_at_or_wake_command = at
    def is_private_chat(self):
        return False
    def get_sender_id(self):
        return self._uid

cfg = m._auto_speak_cfg()
print("cfg.groups:", cfg["groups"], "enabled:", cfg["enabled"])
print("在名单内:", "839118952" in cfg["groups"])
print("state:", m._auto_speak_state()["groups"].get("839118952"))
print("recent:", len(m._AUTO_SPEAK_RECENT.get("839118952") or []))
print("session:", m._AUTO_SPEAK_SESSION.get("839118952"))

tests = [
    "可以教教我怎么下载吗",
    "这个报错怎么解决啊",
    "有人要跟我来试试怎么联机嘛",
    "我现在已经是一名mc玩家了",
]
f = m.AutoSpeakFilter()
for t in tests:
    ev = Ev("839118952", "9001", t)
    print(f"{t[:18]:20s} question={m._looks_like_question(t)!s:5s} -> {f.filter(ev, None)}")
