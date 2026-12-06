"""Regression & isolation tests for the Dev-only Niche Shoe Seeding Bot."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.core.config import settings
from app.modules.all_platform.services import (
    ai_comment_service,
    auto_seeding_comment_service,
    lead_score_service,
    niche_bot_service,
    post_deduplication_service,
)


def test_prod_mode_remains_completely_untouched(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NICHE_BOT_PROFILE", raising=False)
    monkeypatch.setattr(settings, "niche_bot_profile", "")
    monkeypatch.setattr(settings, "openai_api_key", "")
    niche_bot_service.invalidate_profile_cache()

    assert niche_bot_service.is_active() is False
    assert lead_score_service.is_lead_scoring_configured() is False

    # Existing agency competitor detection still behaves identically
    is_comp, _ = post_deduplication_service.is_obvious_competitor_seller(
        "Bên em chuyên nhận thiết kế website chuẩn SEO, inbox em tư vấn ngay."
    )
    assert is_comp is True

    # Existing Markee AI comment template unchanged
    comment = auto_seeding_comment_service._build_comment("website")
    assert "Markee AI" in comment
    assert "markee.vn" in comment


def test_dev_shoe_mode_scores_buyers_and_filters_sellers_and_memes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("NICHE_BOT_PROFILE", "shoes_authentic")
    monkeypatch.setattr(settings, "niche_bot_profile", "shoes_authentic")
    monkeypatch.setattr(settings, "openai_api_key", "")
    niche_bot_service.invalidate_profile_cache()

    assert niche_bot_service.is_active() is True
    assert lead_score_service.is_lead_scoring_configured() is True

    # Fail-soft test without hitting remote DB
    sample_profile = {
        **niche_bot_service.DEFAULT_SHOE_BOT_PROFILE,
        "shop_name": "Hoàng Authentic Shoes",
        "purchase_channels": "https://shopee.vn/hoang-shoes · Zalo 0909123456",
    }
    monkeypatch.setattr(niche_bot_service, "get_profile_sync", lambda force_refresh=False: sample_profile)

    # 1. Real gym buyer -> high score + gym_indoor + shop channel in reply
    gym_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Mọi người tư vấn giúp mình giày tập gym đế bằng squat deadlift tầm 2tr mua ở đâu uy tín?"
        )
    )
    assert gym_res is not None
    assert gym_res["is_buyer"] is True
    assert gym_res["is_competitor"] is False
    assert gym_res["score"] >= 70
    assert gym_res["need_category"] == "gym_indoor"
    assert "Hoàng Authentic Shoes" in (gym_res.get("suggested_comment") or "")
    assert "https://shopee.vn/hoang-shoes" in (gym_res.get("suggested_comment") or "")

    # 2. Trail/Trekking buyer -> high score + trail_trekking
    trail_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Cuối tháng đi trekking Tà Năng nên mang giày trail nào chống trượt chống nước ạ?"
        )
    )
    assert trail_res is not None
    assert trail_res["is_buyer"] is True
    assert trail_res["score"] >= 70
    assert trail_res["need_category"] == "trail_trekking"

    # 3. Competitor rep 1:1 seller -> fast-filtered score=0, is_competitor=True
    rep_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Xưởng chuyên sỉ lẻ giày rep 1:1 siêu cấp fullbox bill túi ship cod toàn quốc ib em báo giá"
        )
    )
    assert rep_res is not None
    assert rep_res["is_competitor"] is True
    assert rep_res["is_buyer"] is False
    assert rep_res["score"] == 0

    # 4. Real noise post from Dev DB ("tháo giày") -> low score (< 40), deleted
    noise_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "nhân: chọc bạn Long Hưng Yên tứk tới mức tháo giày \nquả: bị thg em Nam Hưng Yên chọc tới mức tháo giày"
        )
    )
    assert noise_res is not None
    assert noise_res["is_buyer"] is False
    assert noise_res["score"] < 40

    # 5. ai_comment_service gracefully generates shop reply even without OPENAI_API_KEY
    ai_reply = asyncio.run(
        ai_comment_service.generate_comment("Cho hỏi shop nào bán giày chạy trail chính hãng ở HN?")
    )
    assert "Hoàng Authentic Shoes" in ai_reply
    assert "https://shopee.vn/hoang-shoes" in ai_reply
