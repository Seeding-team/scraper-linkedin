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


def test_dev_shoe_mode_barefoot_flat_feet_foot_health_sneaker_and_hard_noise(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("NICHE_BOT_PROFILE", "shoes_authentic")
    monkeypatch.setattr(settings, "niche_bot_profile", "shoes_authentic")
    monkeypatch.setattr(settings, "openai_api_key", "")
    niche_bot_service.invalidate_profile_cache()

    sample_profile = {
        **niche_bot_service.DEFAULT_SHOE_BOT_PROFILE,
        "shop_name": "Hoàng Authentic Shoes",
        "purchase_channels": "https://shopee.vn/hoang-shoes · Zalo 0909123456",
    }
    monkeypatch.setattr(niche_bot_service, "get_profile_sync", lambda force_refresh=False: sample_profile)

    # 1. Barefoot shoes buyer (gym + trail/trekking)
    bf_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Tìm đôi barefoot shoes mũi rộng zero drop vừa tập gym vừa đi trekking trail cuối tuần thì chọn dòng nào ạ?"
        )
    )
    assert bf_res is not None
    assert bf_res["is_buyer"] is True
    assert bf_res["is_competitor"] is False
    assert bf_res["score"] >= 75
    assert bf_res["need_category"] == "barefoot_shoes"
    assert "barefoot" in (bf_res.get("suggested_comment") or "").lower()
    assert "https://shopee.vn/hoang-shoes" in (bf_res.get("suggested_comment") or "")

    # 2. Flat feet post WITHOUT typing the word "giày"
    flat_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Mình bị bàn chân bẹt nên đi bộ nhiều hay bị mỏi lòng bàn chân với đổ cổ chân, có cách nào chọn đồ hỗ trợ đỡ đau không mọi người?"
        )
    )
    assert flat_res is not None
    assert flat_res["is_buyer"] is True
    assert flat_res["is_competitor"] is False
    assert flat_res["score"] >= 70
    assert flat_res["need_category"] == "flat_feet"
    assert "bàn chân bẹt" in (flat_res.get("suggested_comment") or "").lower()

    # 3. Foot health pathology post (viêm cân gan chân / đau gót chân / hallux valgus)
    health_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Có ai bị viêm cân gan chân với đau gót chân sáng ngủ dậy bước xuống đất nhói không, giờ phải đổi sang loại nào cho đỡ?"
        )
    )
    assert health_res is not None
    assert health_res["is_buyer"] is True
    assert health_res["score"] >= 70
    assert health_res["need_category"] == "foot_health"

    # 4. Sneaker buyer
    sneaker_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Mọi người gợi ý giúp mình đôi sneaker chính hãng đi êm hàng ngày cho chân hơi bè tầm 2tr với!"
        )
    )
    assert sneaker_res is not None
    assert sneaker_res["is_buyer"] is True
    assert sneaker_res["score"] >= 70
    assert sneaker_res["need_category"] in ("foot_health", "authentic_shoes")

    # 5. Dev DB false positives now rejected cleanly
    cabinet_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Tớ cần tìm shop nào bán tủ giày và kệ gương như ảnh ở Hà Nội ạ"
        )
    )
    assert cabinet_res is not None
    assert cabinet_res["is_buyer"] is False
    assert cabinet_res["score"] < 30

    safety_boot_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Đầu tuần hơi thiếu năng lượng! Còn giày bảo hộ thì bên em vẫn luôn sẵn sàng phục vụ anh chị đi công trình inbox em tư vấn nhé!"
        )
    )
    assert safety_boot_res is not None
    assert safety_boot_res["is_competitor"] is True
    assert safety_boot_res["is_buyer"] is False
    assert safety_boot_res["score"] == 0

    clinic_res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Phòng khám chuyên khoa bàn chân bẹt chuẩn Mỹ, đặt lịch thăm khám miễn phí ngay hôm nay!"
        )
    )
    assert clinic_res is not None
    assert clinic_res["is_competitor"] is True
    assert clinic_res["is_buyer"] is False
    assert clinic_res["score"] == 0


def test_dev_shoe_llm_prompt_kept_when_keywords_passed_and_threads_in_all_feed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import MagicMock
    from app.modules.all_platform.services import unified_posts_service

    monkeypatch.setenv("NICHE_BOT_PROFILE", "shoes_authentic")
    monkeypatch.setattr(settings, "niche_bot_profile", "shoes_authentic")
    monkeypatch.setattr(settings, "openai_api_key", "sk-test-dummy-key")
    niche_bot_service.invalidate_profile_cache()

    sample_profile = {**niche_bot_service.DEFAULT_SHOE_BOT_PROFILE}
    monkeypatch.setattr(niche_bot_service, "get_profile_sync", lambda force_refresh=False: sample_profile)

    captured: dict = {}

    class _FakeResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {
                "choices": [
                    {
                        "message": {
                            "content": '{"score": 88, "is_competitor": false, "is_buyer": true, "reason": "Khách hỏi mua giày chạy bộ", "need_category": "running_outdoor"}'
                        }
                    }
                ]
            }

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["system"] = json["messages"][0]["content"]
            return _FakeResp()

    monkeypatch.setattr(lead_score_service.httpx, "AsyncClient", _FakeAsyncClient)

    res = asyncio.run(
        lead_score_service.score_text_for_lead(
            "Em muốn mua giày chạy bộ và trekking, mọi người tư vấn giúp",
            keywords=["giày chạy bộ", "giày trekking"],
        )
    )
    assert res is not None
    assert res["score"] == 88
    assert res["is_buyer"] is True
    assert "lập trình" not in captured["system"].lower()
    assert "website" not in captured["system"].lower()
    assert "giày" in captured["system"].lower()

    # Seller ad with "Order 7-15 ngày" is caught cleanly by fast rule
    order_res = niche_bot_service.score_shoe_post_offline(
        "Order 7-15 ngày Giày sneaker trắng nữ hoạ tiết dễ thương Size: 35-40"
    )
    assert order_res["score"] == 0
    assert order_res["is_competitor"] is True
    assert order_res["is_buyer"] is False

    # All-platform feed on Dev must include threads_posts
    assert "threads_posts" in unified_posts_service._tables_for_platform("all")
    assert "threads_posts" in unified_posts_service._tables_for_platform("")
