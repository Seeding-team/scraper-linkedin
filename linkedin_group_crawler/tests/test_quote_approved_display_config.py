"""Bao gia da duyet van doi duoc cau hinh hien thi (cot/tong hop/khach/section), khong doi gia/hang muc."""
from unittest import mock

from app.modules.all_platform.services import supabase_quote_service as svc


def test_display_only_picks_changed_display_keys_and_ignores_rest():
    current = {"visibleColumns": ["a", "b"], "quoteTitle": "X"}
    payload = {"data": {"visibleColumns": ["a"], "quoteTitle": "HACK", "hiddenDocumentSections": ["s1"]}, "items": [{"x": 1}]}
    assert svc._approved_display_only_data(payload, current) == {
        "visibleColumns": ["a"],
        "hiddenDocumentSections": ["s1"],
    }


def test_display_only_none_when_unchanged_or_no_data():
    current = {"visibleColumns": ["a"]}
    assert svc._approved_display_only_data({"data": {"visibleColumns": ["a"]}}, current) is None
    assert svc._approved_display_only_data({"items": []}, current) is None
    assert svc._approved_display_only_data({"data": {"quoteTitle": "Y"}}, current) is None


def test_update_quote_approved_writes_only_display_keys_without_rpc():
    current = {"id": "q1", "status": "approved", "data": {"visibleColumns": ["a", "b"], "quoteTitle": "X"}}
    client = mock.MagicMock()
    with mock.patch.object(svc, "_ensure_quote_in_instance", return_value=current), \
         mock.patch.object(svc, "get_supabase_client", return_value=client), \
         mock.patch.object(svc, "_crm_instance", return_value="i"), \
         mock.patch.object(svc, "get_quote", return_value={"id": "q1"}):
        out = svc.update_quote("q1", {"data": {"visibleColumns": ["a"], "quoteTitle": "HACK"}, "items": []}, "u1")
    assert out == {"id": "q1"}
    client.rpc.assert_not_called()
    written = client.table.return_value.update.call_args[0][0]["data"]
    assert written == {"visibleColumns": ["a"], "quoteTitle": "X"}


def test_public_allowlist_includes_hidden_sections():
    out = svc._public_data_allowlist({"hiddenDocumentSections": ["s"], "internalNote": "no"}, {"sections": []})
    assert out == {"hiddenDocumentSections": ["s"]}
