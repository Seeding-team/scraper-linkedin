"""Tests for isolated single-owner Dev auth allowlist & proxy URL credential encoding."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.core.config import settings
from app.modules.all_platform import auth_deps
from app.modules.all_platform.routers import auth as auth_router
from app.modules.all_platform.services import auth_service
from app.modules.all_platform.services.socks5_http_bridge import (
    mask_proxy_url,
    normalize_proxy_list,
    parse_proxy_entry,
    parse_proxy_url,
)


def _dummy_request(path: str = "/api/all-platform/auth/me", method: str = "GET") -> Request:
    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "headers": [],
        "query_string": b"",
    }
    return Request(scope)


def test_proxy_entry_url_encodes_at_and_bang_in_password():
    raw = "http://clarabreiten180:Markeeai@123!@103.216.74.218:4554"
    canon = parse_proxy_entry(raw)
    assert canon == "http://clarabreiten180:Markeeai%40123%21@103.216.74.218:4554"

    # Must be idempotent when already URL-encoded
    assert parse_proxy_entry(canon) == canon
    assert normalize_proxy_list([raw, canon]) == [canon]

    parsed = parse_proxy_url(canon)
    assert parsed["host"] == "103.216.74.218"
    assert parsed["port"] == 4554
    assert parsed["username"] == "clarabreiten180"
    assert parsed["password"] == "Markeeai@123!"
    assert "clar***:****@103.216.74.218:4554" in mask_proxy_url(raw)


def test_allowlist_blocks_non_owner_register_login_reset_and_jwt(monkeypatch):
    monkeypatch.setattr(settings, "allowed_login_emails", ("ngminhhoang0934@gmail.com",))
    monkeypatch.setattr(settings, "disable_public_register", True)

    assert settings.is_email_allowed("ngminhhoang0934@gmail.com") is True
    assert settings.is_email_allowed("NGMINHHOANG0934@gmail.com") is True
    assert settings.is_email_allowed("intruder@company.com") is False

    # 1. Public register blocked even for owner when DISABLE_PUBLIC_REGISTER=1
    with pytest.raises(ValueError, match="tắt"):
        auth_service.register_user("intruder@company.com", "Pass12345!", "Intruder")

    # 2. Password login blocked for non-allowlisted email
    with pytest.raises(ValueError, match="quyền sử dụng"):
        auth_service.login_user("intruder@company.com", "Pass12345!")

    # 3. Password reset blocked for non-allowlisted email
    with pytest.raises(ValueError, match="quyền sử dụng"):
        auth_service.reset_password_without_old("intruder@company.com", "NewPass123!")

    # 4. Existing/legacy JWT belonging to another user is blocked with 403 at auth_deps & auth router
    token = auth_service.create_access_token("u-other", "intruder@company.com", "admin")
    fake_user = {"id": "u-other", "email": "intruder@company.com", "role": "admin", "is_active": True}

    with patch.object(auth_deps, "get_user_by_id", return_value=fake_user):
        with pytest.raises(HTTPException) as exc_info:
            auth_deps.get_current_user(_dummy_request(), authorization=f"Bearer {token}")
        assert exc_info.value.status_code == 403

    with patch.object(auth_router, "get_user_by_id", return_value=fake_user):
        with pytest.raises(HTTPException) as exc_info2:
            auth_router._get_user_from_header(f"Bearer {token}", _dummy_request())
        assert exc_info2.value.status_code == 403

    # 5. Owner JWT passes cleanly
    owner_token = auth_service.create_access_token("u-owner", "ngminhhoang0934@gmail.com", "admin")
    owner_user = {"id": "u-owner", "email": "ngminhhoang0934@gmail.com", "role": "admin", "is_active": True}
    with patch.object(auth_deps, "get_user_by_id", return_value=owner_user):
        resolved = auth_deps.get_current_user(_dummy_request(), authorization=f"Bearer {owner_token}")
        assert resolved["email"] == "ngminhhoang0934@gmail.com"


def test_multi_email_allowlist_and_dual_4g_proxies(monkeypatch):
    monkeypatch.setattr(
        settings,
        "allowed_login_emails",
        ("ngminhhoang0934@gmail.com", "lenhuquynh18432@gmail.com"),
    )
    monkeypatch.setattr(settings, "disable_public_register", True)

    assert settings.is_email_allowed("ngminhhoang0934@gmail.com") is True
    assert settings.is_email_allowed("lenhuquynh18432@gmail.com") is True
    assert settings.is_email_allowed("LeNhuQuynh18432@gmail.com") is True
    assert settings.is_email_allowed("stranger@example.com") is False

    # Second allowlisted user JWT passes cleanly
    quynh_token = auth_service.create_access_token("u-quynh", "lenhuquynh18432@gmail.com", "admin")
    quynh_user = {"id": "u-quynh", "email": "lenhuquynh18432@gmail.com", "role": "admin", "is_active": True}
    with patch.object(auth_deps, "get_user_by_id", return_value=quynh_user):
        resolved = auth_deps.get_current_user(_dummy_request(), authorization=f"Bearer {quynh_token}")
        assert resolved["email"] == "lenhuquynh18432@gmail.com"

    # Third stranger email stays blocked across all entrypoints
    with pytest.raises(ValueError, match="tắt"):
        auth_service.register_user("stranger@example.com", "Pass12345!", "Stranger")
    with pytest.raises(ValueError, match="quyền sử dụng"):
        auth_service.login_user("stranger@example.com", "Pass12345!")
    with pytest.raises(ValueError, match="quyền sử dụng"):
        auth_service.reset_password_without_old("stranger@example.com", "NewPass123!")

    # Both 4G proxies normalize identically from raw or URL-encoded format
    p4434_raw = "http://stanford8630:Markeeai@123!@103.216.74.218:4434"
    p4554_raw = "http://clarabreiten180:Markeeai@123!@103.216.74.218:4554"
    normalized = normalize_proxy_list([p4434_raw, p4554_raw])
    assert normalized == [
        "http://stanford8630:Markeeai%40123%21@103.216.74.218:4434",
        "http://clarabreiten180:Markeeai%40123%21@103.216.74.218:4554",
    ]

    # Active Dev proxy explicitly specifying http:// keeps HTTP scheme (shorthand defaults to socks5://)
    assert (
        parse_proxy_entry("http://mileswest806:nzu4otq3njcx@180.93.2.171:3131")
        == "http://mileswest806:nzu4otq3njcx@180.93.2.171:3131"
    )
    assert (
        parse_proxy_entry("180.93.2.171:3131:mileswest806:nzu4otq3njcx")
        == "socks5://mileswest806:nzu4otq3njcx@180.93.2.171:3131"
    )
