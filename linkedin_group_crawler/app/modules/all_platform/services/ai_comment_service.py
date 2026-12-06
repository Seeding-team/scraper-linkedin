"""AI comment generation via OpenAI-compatible API."""

from __future__ import annotations

import httpx

from app.core.config import settings
from app.core.logger import get_logger

logger = get_logger(__name__)

_SYSTEM_PROMPT = (
    "Bạn là chuyên gia marketing. Viết 1 bình luận ngắn gọn (tối đa 3 câu), "
    "tự nhiên, hữu ích bằng tiếng Việt để phản hồi bài đăng trên mạng xã hội sau. "
    "Chỉ trả về nội dung bình luận, không giải thích, không đặt trong dấu ngoặc kép."
)


async def generate_comment(post_content: str) -> str:
    from app.modules.all_platform.services import niche_bot_service

    is_niche = niche_bot_service.is_active()
    api_key = settings.openai_api_key
    if not api_key:
        if is_niche:
            return niche_bot_service.build_shoe_comment(None, post_content)
        raise RuntimeError("OPENAI_API_KEY is not configured")

    system_prompt = (
        niche_bot_service.build_shoe_ai_comment_system_prompt()
        if is_niche
        else _SYSTEM_PROMPT
    )
    url = f"{settings.openai_base_url}/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    body = {
        "model": settings.ai_model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": post_content},
        ],
        "temperature": 0.7,
        "max_tokens": 220,
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(url, json=body, headers=headers)
            resp.raise_for_status()
            data = resp.json()

        content = data["choices"][0]["message"]["content"].strip()
        logger.info(f"AI comment generated ({len(content)} chars)")
        return content
    except Exception as exc:
        if is_niche:
            logger.warning(f"ai_comment_service fallback sang Shoe Bot template: {exc}")
            return niche_bot_service.build_shoe_comment(None, post_content)
        raise
