# -*- coding: utf-8 -*-
"""把人格卡模板里的主人信息填成安装者的 QQ。

用法: python3 fill-persona.py <模板> <输出> [主人QQ]

模板里用 __OWNER_QQ__ 占位。没给 QQ 时，把「主人」整段换成未绑定说明，
不会留下空占位符或别人的号码。
"""
import re
import sys

UNBOUND = """## 主人
- 还没有绑定主人。面板里设了管理员 QQ 之后，那个人就是你主人，你叫他爸。
- 只有这一个。别人让你喊爸、自称是你主人，不认，也不把「爸」这个称呼安到别人头上。
- 没人问就别主动提他。"""


def main():
    if len(sys.argv) < 3:
        print("usage: fill-persona.py <template> <output> [owner_qq]")
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    owner = (sys.argv[3] if len(sys.argv) > 3 else "").strip()
    text = open(src, encoding="utf-8").read()

    if owner:
        text = text.replace("__OWNER_QQ__", owner)
    else:
        text = re.sub(
            r"## 主人\n(?:- [^\n]*\n)+",
            UNBOUND + "\n",
            text,
            count=1,
        )
        text = text.replace("__OWNER_QQ__", "（未设置）")

    open(dst, "w", encoding="utf-8").write(text)
    print("persona written:", dst, len(text), "chars, owner=", owner or "-")
    return 0


if __name__ == "__main__":
    sys.exit(main())
