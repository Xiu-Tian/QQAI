from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import ProviderRequest
from astrbot.api.star import Context, Star, register
from astrbot.core.agent.message import TextPart

# 面板（/opt/qqai/panel/app/server.js）在主动聊天发送成功后写入本文件。
SENT_FILE = Path("/AstrBot/data/qqai_control/proactive_sent.json")

MAX_AGE_HOURS = 168     # 只回放最近 7 天发出去的主动消息（与记录文件保留期一致）
MAX_ITEMS = 4           # 最多注入 4 条，避免占用上下文
CST = timezone(timedelta(hours=8))


def _load_items() -> list[dict]:
    try:
        payload = json.loads(SENT_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    items = payload.get("items") if isinstance(payload, dict) else payload
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, dict) and item.get("text")]


def _parse_at(raw) -> datetime | None:
    if isinstance(raw, (int, float)):
        try:
            return datetime.fromtimestamp(float(raw), tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def _match(event: AstrMessageEvent, item: dict) -> bool:
    umo = str(item.get("umo") or "")
    origin = str(getattr(event, "unified_msg_origin", "") or "")
    if umo and origin and umo == origin:
        return True
    # 兜底：平台 + 私聊 + 发送者 QQ
    uin = str(item.get("uin") or "")
    sender = str(event.get_sender_id() or "")
    if not uin or uin != sender:
        return False
    try:
        return bool(event.is_private_chat())
    except Exception:
        return False


@register(
    "qqai_proactive_memory",
    "QQAI Control",
    "Remind the bot of messages it proactively sent, so it does not deny having said them.",
    "1.0.0",
)
class QQAIProactiveMemory(Star):
    def __init__(self, context: Context):
        super().__init__(context)
        self._cache: dict[str, tuple[float, list[dict]]] = {}

    def _recent_for(self, event: AstrMessageEvent) -> list[dict]:
        origin = str(getattr(event, "unified_msg_origin", "") or "")
        now = time.time()
        cached = self._cache.get(origin)
        if cached and now - cached[0] < 5:
            return cached[1]

        deadline = datetime.now(timezone.utc) - timedelta(hours=MAX_AGE_HOURS)
        picked: list[dict] = []
        for item in _load_items():
            at = _parse_at(item.get("at"))
            if at is None or at < deadline:
                continue
            if not _match(event, item):
                continue
            picked.append({**item, "dt": at})
        picked.sort(key=lambda it: it["dt"])
        picked = picked[-MAX_ITEMS:]
        self._cache[origin] = (now, picked)
        return picked

    @filter.on_llm_request()
    async def inject_proactive_messages(
        self,
        event: AstrMessageEvent,
        req: ProviderRequest,
    ) -> None:
        try:
            items = self._recent_for(event)
            if not items:
                return
            lines = []
            for item in items:
                stamp = item["dt"].astimezone(CST).strftime("%m月%d日 %H:%M")
                text = str(item.get("text") or "").strip().replace("\n", " ")
                lines.append(f"- [{stamp}] 你说：{text}")
            block = (
                "<my_proactive_messages>\n"
                "下面这些是你主动发给对方的消息（对方没有先开口，是你自己先发的）。\n"
                "它们确实出自你自己，如果对方提起或追问，要顺着承认，"
                "不要说「我没说过」「我不记得」「不是我发的」，也不要当成别人说的。\n"
                "不要主动复述这个标签，也不要逐条念给对方听，只在相关时自然承接。\n"
                + "\n".join(lines)
                + "\n</my_proactive_messages>"
            )
            parts = getattr(req, "extra_user_content_parts", None)
            if parts is None:
                parts = []
                req.extra_user_content_parts = parts
            parts.append(TextPart(text=block).mark_as_temp())
            logger.info(f"proactive memory injected: {event.unified_msg_origin} x{len(items)}")
        except Exception as exc:
            logger.warning(f"proactive memory skipped: {exc}")
