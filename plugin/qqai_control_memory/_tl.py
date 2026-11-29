import json
import sys
import types

sys.path.insert(0, ".")
import main as m

STATE = "/AstrBot/data/qqai_control/auto_speak_state.json"
backup = open(STATE, encoding="utf-8").read()


class At:
    def __init__(self, qq):
        self.qq = qq


class FakeEv:
    def __init__(self, gid, text="", msgs=None):
        self.unified_msg_origin = f"snowluma:GroupMessage:{gid}"
        self.message_str = text
        self.is_at_or_wake_command = False
        self.is_wake = True  # 模拟被别的 handler 污染
        self._msgs = msgs or []
        self.message_obj = types.SimpleNamespace(message=[])
        self.self_id = "3889000001"

    def is_private_chat(self):
        return False

    def get_messages(self):
        return self._msgs

    def get_self_id(self):
        return self.self_id

    def get_sender_id(self):
        return "10001"

    def get_sender_name(self):
        return "测试"


def run(text="", msgs=None):
    m._AUTO_SPEAK_SESSION.clear()
    m._AUTO_SPEAK_RECENT.clear()
    json.dump({"groups": {}}, open(STATE, "w"), ensure_ascii=False, indent=2)
    ev = FakeEv("839118952", text, msgs)
    return m.AutoSpeakFilter().filter(ev, None)


try:
    print("提问 wake=True(被污染) ->", run("很多按键冲突怎么办"), "(dry-run 应为 False)")
    print("提问2                  ->", run("这个下载版本默认是C盘么"))
    print("@机器人                ->", run("你在干嘛", [At("3889000001")]))
    print("@别人                  ->", run("你问他", [At("99999")]))
    print("闲聊                   ->", run("哈哈今天真热"))
finally:
    open(STATE, "w", encoding="utf-8").write(backup)
    print("state restored")
