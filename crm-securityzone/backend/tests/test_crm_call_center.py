"""Lead 360 + Call Center (Task 1): trang thai, ghi cuoc goi (idempotency), khoa sua (mac dinh 24h), Khong lien he lai,
quy tac nhap lieu theo tai lieu (ghi chu toi thieu, gio hen, Nong can nhu cau+mong muon), Danh dau Sai so, ban giao Nong,
quyen xem/ghi sau ban giao (tinh huong A-E), nhan tin dry-run, khong lo gia von. DB gia (khong cham DB that)."""
from __future__ import annotations

import itertools
from datetime import datetime, timedelta, timezone
from unittest import mock

import pytest

from app.modules.all_platform.services import crm_call_center_service as svc
from app.modules.all_platform.services import crm_lead_service as lead_svc
from app.modules.all_platform.services import crm_permission_service as perm


# ── fake Supabase toi gian (co UNIQUE nhu migration 206) ─────────────────────────────────────
class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.op, self.payload, self.filters, self._limit, self._order = db, table, "select", None, [], None, None
        self._single = False

    def select(self, *_a, **_k): self.op = "select"; return self
    def insert(self, payload): self.op, self.payload = "insert", payload; return self
    def update(self, payload): self.op, self.payload = "update", payload; return self
    def eq(self, k, v): self.filters.append((k, "eq", v)); return self
    def in_(self, k, v): self.filters.append((k, "in", list(v))); return self
    def gte(self, k, v): self.filters.append((k, "gte", v)); return self
    def limit(self, n): self._limit = n; return self
    def maybe_single(self): self._single = True; return self

    def order(self, col, desc=False): self._order = (col, desc); return self

    def _match(self, row):
        for k, op, v in self.filters:
            if op == "eq" and row.get(k) != v:
                return False
            if op == "in" and row.get(k) not in v:
                return False
            if op == "gte" and not (str(row.get(k) or "") >= str(v)):
                return False
        return True

    def execute(self):
        rows = self.db.tables.setdefault(self.table, [])
        if self.op == "insert":
            row = dict(self.payload)
            row.setdefault("id", f"{self.table}-{next(self.db.seq)}")
            row.setdefault("created_at", self.db.now().isoformat())
            if self.table == "crm_lead_calls":
                if row.get("idempotency_key") and any(r.get("idempotency_key") == row["idempotency_key"] and r.get("instance") == row.get("instance") for r in rows):
                    raise Exception('duplicate key value violates unique constraint "uq_crm_lead_calls_idem" (23505)')
                if any(r["lead_id"] == row["lead_id"] and r["call_no"] == row["call_no"] for r in rows):
                    raise Exception('duplicate key value violates unique constraint "uq_crm_lead_calls_lead_callno" (23505)')
                row.setdefault("called_at", self.db.now().isoformat())
            rows.append(row)
            return mock.Mock(data=[dict(row)])
        matched = [r for r in rows if self._match(r)]
        if self.op == "update":
            for r in matched:
                r.update(self.payload)
            return mock.Mock(data=[dict(r) for r in matched])
        if self._order:
            matched = sorted(matched, key=lambda r: r.get(self._order[0]) or 0, reverse=self._order[1])
        out = [dict(r) for r in (matched[: self._limit] if self._limit else matched)]
        if self._single:
            return mock.Mock(data=out[0] if out else None)
        return mock.Mock(data=out)


class _DB:
    def __init__(self):
        self.t0 = datetime.now(timezone.utc)
        self.shift = timedelta(0)
        self.seq = itertools.count(1)
        self.tables = {
            "app_users": [{"id": u, "name": u.upper(), "email": f"{u}@x.vn"} for u in ("cc1", "cc2", "sale1", "tl", "admin")],
            "crm_teams": [{"id": "T1", "leader_user_id": "tl"}],
            "crm_leads": [{"id": "L1", "instance": "markee", "sdr_id": "cc1", "team_id": "T1", "qualification_ae_id": None,
                           "created_by": "cc1", "converted_deal_id": None, "status": "mql", "lead_name": "A", "phone": "0901234567", "qualification_need": None,
                           "cc_wrong_marked_at": None, "cc_wrong_marked_by": None,
                           "cc_status": "new", "cc_call_count": 0, "cc_do_not_contact": False, "cc_dnc_cleared_at": None,
                           "cc_discovery": {}, "cc_next_call_at": None, "cc_status_at": None, "source_detail": {}}],
            "crm_lead_calls": [], "crm_lead_activity_log": [], "crm_cc_settings": [],
        }

    def now(self): return datetime.now(timezone.utc) + self.shift
    def table(self, name): return _Q(self, name)
    def lead(self): return self.tables["crm_leads"][0]


CC1 = {"id": "cc1", "role": "member"}
CC2 = {"id": "cc2", "role": "member"}
SALE = {"id": "sale1", "role": "member"}
TL = {"id": "tl", "role": "member"}
ADMIN = {"id": "admin", "role": "admin"}


@pytest.fixture()
def db(monkeypatch):
    d = _DB()
    _CUR["db"] = d
    monkeypatch.setattr(svc, "_db", lambda: d)
    monkeypatch.setattr(svc, "get_cc_state", svc.get_cc_state)  # dung ban that, doc tu fake db
    monkeypatch.setattr(svc, "_utcnow", lambda: d.now())
    monkeypatch.setattr(svc.settings.__class__, "crm_instance", property(lambda self: "markee"), raising=False)
    # quyen: khong ai la full-access tru admin/leader (member thuong = nhan vien Call Center)
    monkeypatch.setattr(perm, "is_sale_member", lambda uid: uid == "sale1")
    monkeypatch.setattr(perm, "has_quote_business_role", lambda u, t: False)
    monkeypatch.setattr(perm, "get_linked_member_team", lambda uid: None)
    # truong nhom CRM Team (tl) co Nhom quyen scope 'team' (de MO duoc lead cua team minh); con lai chua gan Nhom quyen
    monkeypatch.setattr(perm, "get_effective_permissions", lambda u: {"modules": set(), "scope": "team", "group": {}} if (u or {}).get("id") == "tl" else {"modules": None, "scope": None, "group": None})
    monkeypatch.setattr(perm, "get_crm_team_ids_for_user", lambda uid: {"T1"})
    monkeypatch.setattr(perm, "get_crm_team_member_ids", lambda t: {"cc1", "cc2", "tl"})
    monkeypatch.setattr(svc, "_lead_for", lambda lead_id, user: _lead_view(d, user))
    return d


def _lead_view(d, user):
    """Mo phong get_lead(): cung logic _called_by_user/_view_only_by_calls, tu choi (PermissionError) neu khong xem duoc."""
    lead = dict(d.lead())
    if not perm.can_view_lead(user, lead) and svc.viewer_has_called(lead["id"], user["id"]):
        lead["_called_by_user"] = True
        lead["_view_only_by_calls"] = True
    if not perm.can_view_lead(user, lead):
        raise PermissionError("Khong co quyen xem lead nay.")
    lead.pop("_called_by_user", None)
    return lead


NOTE = "khach hoi gia goi Cloud, can bao gia"


def _log(user, result="no_answer", **kw):
    """Ghi 1 cuoc goi HOP LE theo quy tac moi (tu bu gio hen cho Hen lai/Am, nhu cau+mong muon cho Nong) de test gon."""
    payload = {"result": result, "note": kw.pop("note", NOTE), **kw}
    if result in ("callback", "warm") and "callback_at" not in payload:
        payload["callback_at"] = (_DB_NOW() + timedelta(hours=26)).isoformat()
    if result == "hot" and "discovery" not in payload:
        payload["discovery"] = {"need": "website", "expectation": "Them khach hang"}
    return svc.log_call("L1", payload, user)


_CUR = {}


def _DB_NOW():
    return _CUR["db"].now()


# ── 1. Trang thai Call Center (thuan) ────────────────────────────────────────────────────────
def test_ten_trang_thai_call_center_dung_10_gia_tri():
    assert list(svc.CC_STATUS_LABELS.values()) == [
        "Mới", "Không nghe máy", "Hẹn gọi lại", "Nóng", "Ấm", "Lạnh", "Đã chốt", "Không nhu cầu", "Sai số / Không đăng ký", "Không liên hệ lại"]
    assert "new" not in svc.CALL_RESULTS


def test_derive_state_khong_cuoc_goi_la_moi():
    s = svc.derive_state([])
    assert s["cc_status"] == "new" and s["cc_call_count"] == 0 and s["cc_next_call_at"] is None and s["cc_do_not_contact"] is False


def test_derive_state_lay_cuoc_goi_cuoi_va_lich_hen():
    calls = [{"result": "no_answer", "called_at": "2026-12-01T01:00:00+00:00"},
             {"result": "callback", "callback_at": "2026-12-02T03:00:00+00:00", "called_at": "2026-12-01T02:00:00+00:00"}]
    s = svc.derive_state(calls)
    assert s["cc_status"] == "callback" and s["cc_call_count"] == 2 and s["cc_next_call_at"] == "2026-12-02T03:00:00+00:00"


def test_derive_state_ket_qua_dong_xoa_lich_hen_va_dnc_la_trang_thai_rieng():
    assert svc.derive_state([{"result": "won", "callback_at": "2026-12-02T03:00:00+00:00"}])["cc_next_call_at"] is None
    s = svc.derive_state([{"result": "warm", "callback_at": "x"}, {"result": "do_not_contact", "called_at": "2026-12-01T00:00:00+00:00"}])
    assert s["cc_status"] == "do_not_contact" and s["cc_do_not_contact"] is True and s["cc_next_call_at"] is None


def test_derive_state_go_co_dnc_thi_cuoc_goi_dnc_cu_khong_con_tinh():
    calls = [{"result": "warm", "called_at": "2026-12-01T00:00:00+00:00"}, {"result": "do_not_contact", "called_at": "2026-12-01T01:00:00+00:00"}]
    s = svc.derive_state(calls, "2026-12-02T00:00:00+00:00")
    assert s["cc_do_not_contact"] is False and s["cc_status"] == "warm" and s["cc_call_count"] == 2


def test_ghi_cuoc_goi_khong_dong_vao_cot_status_mql_sql(db):
    _log(CC1, "hot")
    lead = db.lead()
    assert lead["status"] == "mql" and lead["cc_status"] == "hot"  # Nong != tu chuyen SQL


# ── 2. Ghi cuoc goi: idempotency ─────────────────────────────────────────────────────────────
def test_ghi_cuoc_goi_trung_idempotency_key_khong_dem_trung(db):
    a = _log(CC1, "no_answer", idempotency_key="k-1")
    b = _log(CC1, "no_answer", idempotency_key="k-1")
    assert a["replayed"] is False and b["replayed"] is True
    assert a["call"]["id"] == b["call"]["id"] and len(db.tables["crm_lead_calls"]) == 1
    assert db.lead()["cc_call_count"] == 1


def test_khoa_khac_nhau_tao_cuoc_goi_moi_va_call_no_tang(db):
    _log(CC1, "no_answer", idempotency_key="k-1")
    r = _log(CC1, "warm", idempotency_key="k-2")
    assert r["call"]["callNo"] == 2 and db.lead()["cc_call_count"] == 2 and db.lead()["cc_status"] == "warm"


def test_dong_thoi_trung_call_no_thu_lai_so_ke_tiep(db, monkeypatch):
    real = svc._next_call_no
    seq = iter([1, 1])  # lan dau tra 1 (trung vi da co cuoc goi so 1), lan sau tra so that
    _log(CC1, "no_answer", idempotency_key="k-1")
    monkeypatch.setattr(svc, "_next_call_no", lambda lid: next(seq, None) or real(lid))
    r = _log(CC1, "warm", idempotency_key="k-2")
    assert r["call"]["callNo"] == 2 and len(db.tables["crm_lead_calls"]) == 2


def test_khoa_idempotency_cua_lead_khac_bi_tu_choi(db):
    _log(CC1, "no_answer", idempotency_key="k-x")
    db.tables["crm_leads"].append({**db.lead(), "id": "L2"})
    with pytest.raises(svc.CallCenterConflict):
        svc.log_call("L2", {"result": "no_answer", "idempotency_key": "k-x"}, CC1)


def test_validate_hen_lai_thieu_gio_va_chot_thieu_ghi_chu(db):
    with pytest.raises(svc.CallCenterError):
        svc.log_call("L1", {"result": "callback", "note": NOTE}, CC1)
    with pytest.raises(svc.CallCenterError):
        svc.log_call("L1", {"result": "won", "note": "  "}, CC1)
    with pytest.raises(svc.CallCenterError):
        svc.log_call("L1", {"result": "khong_hop_le"}, CC1)
    future = (db.now() + timedelta(hours=3)).isoformat()
    r = svc.log_call("L1", {"result": "callback", "callback_at": future, "note": NOTE}, CC1)
    assert db.lead()["cc_next_call_at"] is not None and r["callCenter"]["status"] == "callback"
    with pytest.raises(svc.CallCenterError):  # gio hen o qua khu
        svc.log_call("L1", {"result": "callback", "callback_at": (db.now() - timedelta(hours=3)).isoformat(), "note": NOTE}, CC1)


def test_khai_thac_nhu_cau_gop_vao_lead(db):
    _log(CC1, "warm", discovery={"company": "Alpha", "industry": "Logistics", "need": "website", "expectation": "Gia tot"})
    _log(CC1, "warm", discovery={"need": "other", "need_other": "Thue VPS 4 may", "available_time": "Sau 17h"})
    d = db.lead()["cc_discovery"]
    assert d == {"company": "Alpha", "industry": "Logistics", "need": "other", "need_other": "Thue VPS 4 may", "expectation": "Gia tot", "available_time": "Sau 17h"}


# ── 3. Sua sau 5 phut ────────────────────────────────────────────────────────────────────────
def test_sua_trong_5_phut_nguoi_goi_duoc_khong_ghi_log_khoa(db):
    c = _log(CC1, "no_answer")["call"]
    r = svc.update_call("L1", c["id"], {"result": "warm", "note": "sua lai cho dung ghi chu", "callback_at": (db.now() + timedelta(days=2)).isoformat()}, CC1)
    assert r["changed"] is True and db.lead()["cc_status"] == "warm"
    assert not [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_call_edited_after_lock"]


def test_sua_sau_cua_so_user_thuong_bi_tu_choi(db):
    c = _log(CC1, "no_answer")["call"]
    db.shift = timedelta(minutes=1441)  # mac dinh 1440 phut (24h)
    with pytest.raises(PermissionError) as e:
        svc.update_call("L1", c["id"], {"note": "sua muon"}, CC1)
    assert "khóa" in str(e.value)
    assert db.tables["crm_lead_calls"][0]["note"] == NOTE  # khong doi


def test_sua_sau_cua_so_truong_nhom_crm_team_duoc_va_ghi_log_cu_moi(db):
    c = _log(CC1, "no_answer", note="ban dau")["call"]
    db.shift = timedelta(minutes=1500)
    r = svc.update_call("L1", c["id"], {"result": "hot", "note": "da sua lai thanh nong", "discovery": {"need": "ai", "expectation": "Giam viec thu cong"}}, TL)  # tl = leader_user_id cua T1
    assert r["locked"] is True and db.lead()["cc_status"] == "hot"
    logs = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_call_edited_after_lock"]
    assert len(logs) == 1
    meta = logs[0]["metadata"]
    assert logs[0]["actor_id"] == "tl" and meta["edited_by"] == "tl" and meta["edited_at"]
    assert meta["old"]["result"] == "no_answer" and meta["new"]["result"] == "hot"
    assert meta["old"]["note"] == "ban dau" and meta["new"]["note"] == "da sua lai thanh nong"


def test_sua_sau_cua_so_admin_va_leader_he_thong_duoc_nhung_cc2_khong(db):
    c = _log(CC1, "no_answer")["call"]
    db.shift = timedelta(minutes=1450)
    svc.update_call("L1", c["id"], {"note": "admin sua"}, ADMIN)
    svc.update_call("L1", c["id"], {"note": "leader sua"}, {"id": "ld", "role": "leader"})
    with pytest.raises(PermissionError):
        svc.update_call("L1", c["id"], {"note": "cc2 sua"}, CC2)
    assert len([x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_call_edited_after_lock"]) == 2


def test_cua_so_sua_doc_tu_cau_hinh(db):
    db.tables["crm_cc_settings"].append({"instance": "markee", "key": "call_edit_window_minutes", "value": 1})
    c = _log(CC1, "no_answer")["call"]
    db.shift = timedelta(minutes=2)
    with pytest.raises(PermissionError):
        svc.update_call("L1", c["id"], {"note": "x"}, CC1)


# ── 4. Khong lien he lai ─────────────────────────────────────────────────────────────────────
def test_khong_lien_he_lai_chan_ghi_cuoc_goi_va_nhan_tin(db):
    _log(CC1, "do_not_contact", note="khach bao dung goi nua")
    assert db.lead()["cc_do_not_contact"] is True and db.lead()["cc_status"] == "do_not_contact"
    with pytest.raises(svc.CallCenterConflict):
        _log(CC1, "no_answer")
    with pytest.raises(svc.CallCenterConflict):
        svc.send_message("L1", {"channel": "zalo", "content": "Chao anh"}, CC1)
    with pytest.raises(svc.CallCenterConflict):  # ke ca admin cung bi chan (khach da tu choi)
        svc.send_message("L1", {"channel": "sms", "content": "Chao anh"}, ADMIN)
    assert not [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_message"]
    assert len(db.tables["crm_lead_calls"]) == 1


def test_nhan_tin_dry_run_khong_gui_that_va_ghi_nhat_ky(db):
    r = svc.send_message("L1", {"channel": "zalo", "content": "Chao anh A"}, CC1)
    assert r["status"] == "dry_run" and r["delivered"] is False and r["adapter"] == "dry_run"
    logs = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_message"]
    assert len(logs) == 1 and logs[0]["metadata"]["status"] == "dry_run" and logs[0]["note"] == "Chao anh A"
    with pytest.raises(svc.CallCenterError):
        svc.send_message("L1", {"channel": "telegram", "content": "x"}, CC1)
    with pytest.raises(svc.CallCenterError):
        svc.send_message("L1", {"channel": "zalo", "content": "  "}, CC1)


def test_gia_tri_message_adapter_la_thi_an_toan_ve_dry_run_khong_gui_that(db):
    db.tables["crm_cc_settings"].append({"instance": "markee", "key": "message_adapter", "value": "zalo_real"})
    r = svc.send_message("L1", {"channel": "zalo", "content": "x"}, CC1)
    assert r["status"] == "dry_run" and r["delivered"] is False


def test_go_co_dnc_chi_truong_nhom_leader_admin(db):
    _log(CC1, "do_not_contact")
    with pytest.raises(PermissionError):
        svc.clear_do_not_contact("L1", CC1)
    svc.clear_do_not_contact("L1", TL, "khach goi lai dong y")
    assert db.lead()["cc_do_not_contact"] is False and db.lead()["cc_status"] == "new"
    assert [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_dnc_cleared"]
    _log(CC1, "warm")  # goi lai duoc


# ── 5. Quyen xem / ghi: tinh huong A-E ───────────────────────────────────────────────────────
def _scenario(db, sdr, ae=None, team_scope=False, called=True):
    db.lead().update({"sdr_id": sdr, "qualification_ae_id": ae})
    if called:
        db.tables["crm_lead_calls"].append({"id": "c-old", "lead_id": "L1", "caller_id": "cc1", "call_no": 1, "result": "no_answer", "instance": "markee", "created_at": db.now().isoformat()})
    user = dict(CC1)
    if team_scope:
        user["permission_group_id"] = "g"
    return user


def _verdict(db, user):
    """(xem duoc, ghi duoc cuoc goi, lead, ly do tu choi) - 'xem duoc' = get_lead khong nem PermissionError."""
    try:
        lead = _lead_view(db, user)
    except PermissionError:
        return False, False, dict(db.lead()), ("forbidden", "x")
    denial = svc.call_denial(user, lead, svc.get_cc_state("L1"))
    return True, denial is None, lead, denial


def test_A_nguoi_phu_trach_chua_ban_giao_xem_va_ghi_duoc(db):
    user = _scenario(db, sdr="cc1", called=False)
    view, can_log, lead, _ = _verdict(db, user)
    assert view and can_log and not lead.get("_view_only_by_calls")


def test_B_doi_sdr_sang_sale_cc_cu_tung_goi_xem_duoc_khong_ghi(db):
    user = _scenario(db, sdr="sale1")
    view, can_log, lead, denial = _verdict(db, user)
    assert view and not can_log and lead["_view_only_by_calls"] and denial[0] == "view_only"


def test_C_giao_ae_nhung_sdr_van_la_cc_xem_duoc_khong_ghi_cuoc_goi(db):
    user = _scenario(db, sdr="cc1", ae="sale1")
    view, can_log, lead, denial = _verdict(db, user)
    assert view and not can_log and denial == ("handed_over", "Lead đã bàn giao cho Sale.")
    assert not lead.get("_view_only_by_calls")  # van la sdr nen khong phai "chi xem nho tung goi"


def test_D_doi_sdr_cc_khong_con_lien_quan_nhung_tung_goi_xem_duoc_khong_ghi(db):
    user = _scenario(db, sdr="sale1", ae="sale1")
    view, can_log, lead, _ = _verdict(db, user)
    assert view and not can_log and lead["_view_only_by_calls"]


def test_E_scope_team_cung_crm_team_da_doi_sdr_xem_duoc_khong_ghi_cuoc_goi(db, monkeypatch):
    user = _scenario(db, sdr="sale1", team_scope=True)
    monkeypatch.setattr(perm, "get_effective_permissions", lambda u: {"modules": set(), "scope": "team", "group": {}})
    monkeypatch.setattr(perm, "get_crm_team_ids_for_user", lambda uid: {"T1"})
    monkeypatch.setattr(perm, "get_crm_team_member_ids", lambda t: {"cc1", "cc2", "sale1"})
    view, can_log, lead, denial = _verdict(db, user)
    assert view and not can_log and denial[0] == "not_owner"


def test_user_chua_tung_goi_hanh_vi_cu_khong_doi(db):
    user = _scenario(db, sdr="sale1", called=False)  # cc1 khong con lien quan, chua tung goi
    view, can_log, lead, _ = _verdict(db, user)
    assert not view and not can_log and "_view_only_by_calls" not in lead


def test_sale_nhan_ban_giao_va_admin_ghi_duoc(db):
    _scenario(db, sdr="sale1", ae="sale1")
    assert svc.call_denial(SALE, _lead_view(db, SALE), svc.get_cc_state("L1")) is None
    assert svc.call_denial(ADMIN, _lead_view(db, ADMIN), svc.get_cc_state("L1")) is None


def test_nguoi_chi_xem_khong_ghi_cuoc_goi_nhan_tin_sua_cuoc_goi(db):
    _scenario(db, sdr="sale1", ae="sale1")
    with pytest.raises(PermissionError):
        _log(CC1, "no_answer")
    with pytest.raises(PermissionError):
        svc.send_message("L1", {"channel": "zalo", "content": "x"}, CC1)
    with pytest.raises(PermissionError):
        svc.update_call("L1", "c-old", {"note": "x"}, CC1)
    perms = svc.build_permissions(CC1, _lead_view(db, CC1), svc.get_cc_state("L1"))
    assert perms["viewOnly"] and not perms["canLogCall"] and not perms["canEditLead"] and not perms["canHandover"]
    assert perms["viewOnlyReason"] and perms["denyReason"]


def test_co_xem_nho_tung_goi_chi_tra_khi_mo_mot_lead_khong_nam_trong_danh_sach():
    """can_view_lead KHONG tu tra DB: chi dung co `_called_by_user` do get_lead() dat; list_leads khong dat co nay."""
    lead = {"id": "L1", "sdr_id": "sale1", "created_by": "cc1", "team_id": None}
    assert perm.can_view_lead({"id": "cc1", "role": "member"}, lead) is False
    assert perm.can_view_lead({"id": "cc1", "role": "member"}, {**lead, "_called_by_user": True}) is True
    import inspect
    assert "viewer_has_called" not in inspect.getsource(lead_svc.list_leads)


def test_get_lead_chi_goi_viewer_has_called_khi_bi_tu_choi(monkeypatch):
    calls = []
    lead = {"id": "L1", "sdr_id": "cc1", "created_by": "x", "status": "mql", "converted_deal_id": None, "team_id": None, "qualification_ae_id": None}
    fake = mock.Mock()
    fake.table.return_value.select.return_value.eq.return_value.eq.return_value.maybe_single.return_value.execute.return_value = mock.Mock(data=dict(lead))
    monkeypatch.setattr(lead_svc, "get_supabase_client", lambda: fake)
    monkeypatch.setattr(lead_svc, "execute_supabase_query", lambda fn: fn())
    monkeypatch.setattr(svc, "viewer_has_called", lambda lid, uid: calls.append(uid) or True)
    monkeypatch.setattr(perm, "is_sale_member", lambda uid: False)
    monkeypatch.setattr(perm, "has_quote_business_role", lambda u, t: False)
    monkeypatch.setattr(perm, "get_linked_member_team", lambda uid: None)
    monkeypatch.setattr(perm, "get_effective_permissions", lambda u: {"modules": None, "scope": None, "group": None})
    out = lead_svc.get_lead("L1", {"id": "cc1", "role": "member"})  # la sdr -> xem duoc -> KHONG tra bang cuoc goi
    assert calls == [] and out["can_write"] is True
    lead["sdr_id"] = "sale1"
    fake.table.return_value.select.return_value.eq.return_value.eq.return_value.maybe_single.return_value.execute.return_value = mock.Mock(data=dict(lead))
    out = lead_svc.get_lead("L1", {"id": "cc1", "role": "member"})  # bi tu choi -> moi tra
    assert calls == ["cc1"] and out["_view_only_by_calls"] is True and out["can_write"] is False and "_called_by_user" not in out


# ── 6. Khong lo gia von / margin / markup cho nguoi chi xem ─────────────────────────────────
def test_nguoi_chi_xem_khong_co_quyen_gia_von_margin_markup():
    from app.modules.all_platform.services import supabase_quote_service as qsvc

    viewer = {"id": "cc1", "role": "member"}  # khong phai admin/leader, khong phai technical/quote owner
    quote = {
        "technicalOwnerId": "presale1", "quoteOwnerId": "sale1", "costTotal": 12_000_000, "grossProfit": 8_000_000, "hasCostData": True,
        "marginPercent": 40.0, "markupPercent": 66.7, "netRevenue": 20_000_000,
        "items": [{"description": "VPS", "costPrice": 6_000_000, "markupPercent": 66.7, "unitPrice": 10_000_000, "totalAmount": 22_000_000}],
    }
    out = qsvc.apply_quote_field_permissions(quote, viewer)
    assert out["costViewAllowed"] is False and out["profitabilityViewAllowed"] is False
    assert out["costTotal"] is None and out["grossProfit"] is None
    item = out["items"][0]
    assert item.get("costPrice") is None and item.get("markupPercent") is None


def test_timeline_ghi_cuoc_goi_nhan_tin_va_ghi_chu_deal_cua_sale():
    from app.modules.all_platform.services import lead_overview_service as ov

    nm = lambda i: {"cc1": "CC Mot", "sale1": "Sale Mot"}.get(i)  # noqa: E731
    calls = [{"call_no": 2, "result": "hot", "note": "Quan tam", "callback_at": None, "caller_id": "cc1", "called_at": "2026-12-01T03:00:00+00:00"}]
    logs = [{"action": "cc_message", "metadata": {"channel": "zalo", "status": "dry_run"}, "actor_id": "cc1", "note": "Chao anh", "created_at": "2026-12-01T04:00:00+00:00"},
            {"action": "created", "actor_id": "cc1", "created_at": "2026-12-01T01:00:00+00:00"}]
    deal = [{"action": "note_added", "actor_id": "sale1", "note": "Da gui bao gia", "created_at": "2026-12-02T01:00:00+00:00"},
            {"action": "stage_change", "from_stage": "dealing", "to_stage": "proposal_sent", "actor_id": "sale1", "note": None, "created_at": "2026-12-02T02:00:00+00:00"},
            {"action": "created", "actor_id": "sale1", "created_at": "2026-12-01T05:00:00+00:00"}]
    out = ov._cc_timeline(logs, calls, deal, nm)
    titles = [(t["kind"], t["title"]) for t in out]
    assert ("call", "Gọi lần 2: Nóng") in titles
    assert any(k == "message" and "thử, chưa gửi thật" in t for k, t in titles)
    assert ("deal", "Ghi chú tiến trình của Sale") in titles
    assert any(k == "deal" and t == "Cơ hội: đổi giai đoạn" for k, t in titles)
    assert len(out) == 4  # 'created' cua deal/lead khong lap
    assert [t for t in out if t["kind"] == "deal" and t["detail"] == "Da gui bao gia"][0]["actor"] == "Sale Mot"


# ── 7. Cua so sua mac dinh 24h (phuong an A) ─────────────────────────────────────────────────
def test_cua_so_sua_mac_dinh_1440_phut_van_sua_duoc_sau_6_phut_va_sau_23_gio(db):
    assert svc.edit_window_minutes() == 1440
    c = _log(CC1, "no_answer")["call"]
    db.shift = timedelta(minutes=6)
    assert svc.update_call("L1", c["id"], {"note": "sua sau 6 phut van duoc"}, CC1)["changed"] is True
    db.shift = timedelta(hours=23)
    assert svc.update_call("L1", c["id"], {"note": "sua sau 23 gio van duoc"}, CC1)["changed"] is True
    db.shift = timedelta(hours=25)
    with pytest.raises(PermissionError):
        svc.update_call("L1", c["id"], {"note": "sua sau 25 gio bi khoa"}, CC1)


def test_ghi_moc_bam_nut_goi_started_at_va_bo_gia_tri_vo_ly(db):
    ok = (db.now() - timedelta(minutes=3)).isoformat()
    r = _log(CC1, "no_answer", started_at=ok)
    assert db.tables["crm_lead_calls"][0]["started_at"] == ok and r["call"]["startedAt"] == ok
    _log(CC1, "no_answer", started_at=(db.now() + timedelta(hours=2)).isoformat())   # tuong lai -> bo
    _log(CC1, "no_answer", started_at=(db.now() - timedelta(days=3)).isoformat())    # qua cu -> bo
    _log(CC1, "no_answer")
    assert [c.get("started_at") for c in db.tables["crm_lead_calls"]][1:] == [None, None, None]


# ── 8. Quy tac nhap lieu theo tai lieu ───────────────────────────────────────────────────────
@pytest.mark.parametrize("result", ["no_need", "won", "hot", "warm", "callback"])
def test_ghi_chu_toi_thieu_10_ky_tu_cho_cac_trang_thai_bat_buoc(db, result):
    extra = {"callback_at": (db.now() + timedelta(days=1)).isoformat()} if result in ("warm", "callback") else {}
    if result == "hot":
        extra["discovery"] = {"need": "ai", "expectation": "x"}
    with pytest.raises(svc.CallCenterError) as e:
        svc.log_call("L1", {"result": result, "note": "ngan", **extra}, CC1)  # 4 ky tu
    assert "10" in str(e.value)
    with pytest.raises(svc.CallCenterError):
        svc.log_call("L1", {"result": result, **extra}, CC1)  # khong ghi chu
    assert svc.log_call("L1", {"result": result, "note": "du muoi ky tu", **extra}, CC1)["replayed"] is False


def test_khong_nhu_cau_bat_buoc_ly_do_va_khong_nghe_may_khong_can_ghi_chu(db):
    with pytest.raises(svc.CallCenterError) as e:
        svc.log_call("L1", {"result": "no_need"}, CC1)
    assert "lý do" in str(e.value)
    svc.log_call("L1", {"result": "no_answer"}, CC1)  # khong nghe may / lanh / sai so / DNC: khong bat buoc ghi chu
    svc.log_call("L1", {"result": "cold"}, CC1)
    svc.log_call("L1", {"result": "wrong_number"}, CC1)


def test_ghi_chu_toi_thieu_doc_tu_cau_hinh(db):
    db.tables["crm_cc_settings"].append({"instance": "markee", "key": "call_note_min_length", "value": 20})
    with pytest.raises(svc.CallCenterError):
        svc.log_call("L1", {"result": "no_need", "note": "mười ký tự đủ"}, CC1)
    db.tables["crm_cc_settings"][0]["value"] = 3
    svc.log_call("L1", {"result": "no_need", "note": "abc"}, CC1)


def test_gio_hen_bat_buoc_cho_hen_lai_va_am_khong_bat_buoc_cho_khong_nghe_may(db):
    for result in ("callback", "warm"):
        with pytest.raises(svc.CallCenterError) as e:
            svc.log_call("L1", {"result": result, "note": NOTE}, CC1)
        assert "ngày giờ hẹn" in str(e.value)
    r = svc.log_call("L1", {"result": "no_answer"}, CC1)  # Task 3 se tu tinh lich 6 lan
    assert r["callCenter"]["status"] == "no_answer" and r["callCenter"]["nextCallAt"] is None


def test_nong_bat_buoc_nhu_cau_va_mong_muon_tinh_ca_khai_thac_cac_lan_truoc(db):
    with pytest.raises(svc.CallCenterError) as e:
        svc.log_call("L1", {"result": "hot", "note": NOTE}, CC1)
    assert "Nhu cầu" in str(e.value) and "Mong muốn" in str(e.value)
    with pytest.raises(svc.CallCenterError) as e:
        svc.log_call("L1", {"result": "hot", "note": NOTE, "discovery": {"need": "ai"}}, CC1)
    assert "Mong muốn" in str(e.value) and "Nhu cầu" not in str(e.value)
    _log(CC1, "no_answer", discovery={"need": "ai", "expectation": "Tang doanh so"})  # da hoi o lan truoc
    assert svc.log_call("L1", {"result": "hot", "note": NOTE}, CC1)["callCenter"]["status"] == "hot"


def test_o_nhu_cau_chon_tu_danh_sach_va_khac_can_ghi_chu(db):
    with pytest.raises(svc.CallCenterError):
        _log(CC1, "no_answer", discovery={"need": "vps"})  # khong nam trong danh sach
    with pytest.raises(svc.CallCenterError):
        _log(CC1, "no_answer", discovery={"need": "other"})  # Khac -> bat buoc ghi ro
    r = _log(CC1, "no_answer", discovery={"need": "website", "need_other": "bi bo vi khong phai Khac"})
    assert r["call"]["discovery"] == {"need": "website"}
    # danh sach doc tu crm_cc_settings (khong hardcode)
    db.tables["crm_cc_settings"].append({"instance": "markee", "key": "need_options", "value": [{"code": "seo", "label": "SEO"}]})
    assert [o["code"] for o in svc.need_options()] == ["seo"]
    assert _log(CC1, "no_answer", discovery={"need": "seo"})["call"]["discovery"] == {"need": "seo"}
    with pytest.raises(svc.CallCenterError):
        _log(CC1, "no_answer", discovery={"need": "website"})


# ── 9. Danh dau Sai so (khong ghi cuoc goi) ──────────────────────────────────────────────────
def test_danh_dau_sai_so_khong_tao_cuoc_goi_khong_tang_so_lan_goi_va_ghi_log(db):
    r = svc.mark_wrong_number("L1", CC1, "so khong ton tai")
    assert r["changed"] is True and r["callCenter"]["status"] == "wrong_number"
    lead = db.lead()
    assert lead["cc_status"] == "wrong_number" and lead["cc_call_count"] == 0 and lead["cc_next_call_at"] is None
    assert db.tables["crm_lead_calls"] == []
    assert lead["cc_wrong_marked_by"] == "cc1" and lead["cc_wrong_marked_at"]
    logs = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_marked_wrong_number"]
    assert len(logs) == 1 and logs[0]["actor_id"] == "cc1" and logs[0]["metadata"]["marked_at"] and logs[0]["note"] == "so khong ton tai"
    assert lead["status"] == "mql"  # khong dong vao MQL/SQL


def test_danh_dau_sai_so_bam_lai_khong_ghi_trung(db):
    svc.mark_wrong_number("L1", CC1)
    again = svc.mark_wrong_number("L1", CC1)
    assert again["changed"] is False
    assert len([x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_marked_wrong_number"]) == 1


def test_sau_sai_so_chan_goi_nhan_tin_ke_ca_admin_cho_toi_khi_go_danh_dau(db):
    svc.mark_wrong_number("L1", CC1)
    for who in (CC1, ADMIN):
        with pytest.raises(PermissionError) as e:
            _log(who, "warm")
        assert "Sai số" in str(e.value)
        with pytest.raises(PermissionError):
            svc.send_message("L1", {"channel": "zalo", "content": "xin chao"}, who)
    assert db.tables["crm_lead_calls"] == [] and db.lead()["cc_status"] == "wrong_number"
    perms = svc.build_permissions(ADMIN, db.lead(), db.lead())
    assert perms["canLogCall"] is False and perms["canMessage"] is False and perms["denyCode"] == "wrong_number"
    assert perms["canMarkWrongNumber"] is False and perms["canClearWrongNumber"] is True
    assert svc.build_permissions(CC1, db.lead(), db.lead())["canClearWrongNumber"] is False


def test_go_danh_dau_sai_so_chi_truong_nhom_leader_admin_co_log_va_goi_lai_duoc(db):
    svc.mark_wrong_number("L1", CC1)
    with pytest.raises(PermissionError):
        svc.clear_wrong_number("L1", CC1)  # nhan vien khong tu go
    r = svc.clear_wrong_number("L1", TL, "khach doi so dung")
    assert r["callCenter"]["status"] == "new" and db.lead()["cc_wrong_marked_at"] is None and db.lead()["cc_wrong_marked_by"] is None
    logs = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_wrong_number_cleared"]
    assert len(logs) == 1 and logs[0]["actor_id"] == "tl" and logs[0]["note"] == "khach doi so dung"
    with pytest.raises(svc.CallCenterError):
        svc.clear_wrong_number("L1", ADMIN)  # da het Sai so
    assert _log(CC1, "warm")["callCenter"]["status"] == "warm"  # goi lai duoc


def test_danh_dau_sai_so_bi_chan_boi_dnc_va_quyen(db):
    with pytest.raises(PermissionError):
        svc.mark_wrong_number("L1", CC2)  # khong phai nguoi phu trach, khong xem duoc lead
    _log(CC1, "do_not_contact", note="khach bao dung goi nua")
    with pytest.raises(svc.CallCenterConflict):
        svc.mark_wrong_number("L1", CC1)
    assert db.lead()["cc_wrong_marked_at"] is None


def test_derive_state_sai_so_la_su_kien_sau_cung():
    calls = [{"result": "warm", "called_at": "2026-12-10T08:00:00+00:00", "callback_at": "2026-12-12T08:00:00+00:00"}]
    after = svc.derive_state(calls, None, "2026-12-11T08:00:00+00:00")
    assert after["cc_status"] == "wrong_number" and after["cc_next_call_at"] is None and after["cc_call_count"] == 1
    before = svc.derive_state(calls, None, "2026-12-09T08:00:00+00:00")
    assert before["cc_status"] == "warm"
    dnc = svc.derive_state([{"result": "do_not_contact", "called_at": "2026-12-10T08:00:00+00:00"}], None, "2026-12-11T08:00:00+00:00")
    assert dnc["cc_status"] == "do_not_contact"


# ── 10. Ban giao Nong du 4 thong tin ─────────────────────────────────────────────────────────
def _hot(db, available=None, need="website"):
    disc = {"need": need, "expectation": "Them khach"}
    if available:
        disc["available_time"] = available
    return _log(CC1, "hot", discovery=disc)


def test_ban_giao_nong_thieu_gio_ranh_bao_ro_muc_thieu(db):
    _hot(db)
    check = svc.hot_handover_check(db.lead(), db.lead())
    assert check == {"applies": True, "missing": ["Giờ khách rảnh"]}
    with pytest.raises(ValueError) as e:
        svc.assert_hot_handover_ready(db.lead())
    assert "Giờ khách rảnh" in str(e.value) and "Nhu cầu" not in str(e.value)


def test_ban_giao_nong_du_4_thong_tin_thi_cho_qua(db):
    _hot(db, available="Sau 17h hang ngay")
    assert svc.hot_handover_check(db.lead(), db.lead())["missing"] == []
    svc.assert_hot_handover_ready(db.lead())  # khong nem loi


def test_ban_giao_nong_thieu_ten_sdt_nhu_cau_liet_ke_tat_ca(db):
    _hot(db)
    lead = db.lead()
    lead.update({"lead_name": " ", "phone": None, "cc_discovery": {}, "qualification_need": None})  # _hot da dong bo nhu cau vao ho so
    assert svc.hot_handover_check(lead, lead)["missing"] == ["Tên", "Số điện thoại", "Nhu cầu", "Giờ khách rảnh"]
    lead["qualification_need"] = "Lam website ban hang"  # nhu cau co o ho so Lead cung tinh la co
    assert "Nhu cầu" not in svc.hot_handover_check(lead, lead)["missing"]


def test_ban_giao_khong_ap_dung_cho_lead_khong_phai_nong(db):
    _log(CC1, "warm")
    assert svc.hot_handover_check(db.lead(), db.lead()) == {"applies": False, "missing": []}
    svc.assert_hot_handover_ready(db.lead())


def test_assign_lead_goi_kiem_tra_nong_truoc_khi_ban_giao(db):
    from app.modules.all_platform.services import crm_lead_handover_service as ho

    _hot(db)  # thieu gio ranh
    lead = db.lead()
    with mock.patch.object(lead_svc, "get_lead", return_value=lead), mock.patch.object(perm, "can_write_lead", return_value=True), \
            mock.patch.object(ho, "_find_by_key", return_value=None):
        with pytest.raises(ValueError) as e:
            ho.assign_lead("L1", {"to_user_id": "sale1"}, ADMIN)
    assert "Giờ khách rảnh" in str(e.value)


# ── 11. Dong bo nhu cau sang qualification_need (khong ghi de) ───────────────────────────────
def test_dong_bo_nhu_cau_khi_qualification_need_trong(db):
    _log(CC1, "no_answer", discovery={"need": "ai"})
    assert db.lead()["qualification_need"] == "AI"
    assert [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_need_synced"]


def test_khong_ghi_de_qualification_need_khi_da_co_va_tra_ve_ca_hai(db):
    db.lead()["qualification_need"] = "Goi marketing tong the"
    _log(CC1, "no_answer", discovery={"need": "website"})
    assert db.lead()["qualification_need"] == "Goi marketing tong the"  # giu gia tri cu
    assert not [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_need_synced"]
    block = svc.build_overview_block(db.lead(), CC1)
    assert block["leadNeed"] == "Goi marketing tong the" and block["needText"] == "Website"
    assert block["rules"]["noteMinLength"] == 10 and [o["code"] for o in block["rules"]["needOptions"]] == ["website", "ai", "marketing", "other"]
    assert block["permissions"]["canMarkWrongNumber"] is True and block["handoverCheck"]["applies"] is False


def test_dong_bo_khac_dung_noi_dung_khac(db):
    _log(CC1, "no_answer", discovery={"need": "other", "need_other": "Lam app dat lich"})
    assert db.lead()["qualification_need"] == "Lam app dat lich"


# ── 12. Zalo that: adapter, allowlist, toc do, idempotency, Khong lien he lai ─────────────────
from app.modules.all_platform.services import crm_call_center_adapters as adp  # noqa: E402
from app.modules.all_platform.services import crm_call_center_zalo as zal  # noqa: E402


def _set(db, key, value):
    db.tables["crm_cc_settings"].append({"instance": "markee", "key": key, "value": value})


@pytest.fixture()
def zsend(db, monkeypatch):
    """Thay ZaloMessageAdapter.send bang ban ghi (KHONG goi Zalo that); tra ve danh sach cac lan gui."""
    calls: list[dict] = []

    def fake_send(self, *, lead, channel, content, actor_id):
        calls.append({"lead": lead["id"], "channel": channel, "content": content, "account": self.configured_account, "conv": self.known_conv})
        return {"status": "sent", "adapter": "zalo", "channel": channel, "delivered": True, "zalo_account_id": "acc1", "zalo_conversation_id": "uid9"}

    monkeypatch.setattr(zal.ZaloMessageAdapter, "send", fake_send)
    return calls


def _msg(user=None, **kw):
    payload = {"channel": "zalo", "content": "Chao anh, em goi tu cong ty"}
    payload.update(kw)
    return svc.send_message("L1", payload, user or CC1)


def test_mac_dinh_dry_run_khong_goi_zalo_that(db, zsend):
    r = _msg()
    assert r["status"] == "dry_run" and r["delivered"] is False and r["adapter"] == "dry_run" and zsend == []
    assert svc.message_mode() == "dry_run"
    _set(db, "message_adapter", "bat_ky_gia_tri_la")  # sai -> an toan, van dry-run
    assert svc.message_mode() == "dry_run" and _msg()["delivered"] is False and zsend == []


def test_che_do_zalo_allowlist_rong_chan_va_ghi_nhat_ky(db, zsend):
    _set(db, "message_adapter", "zalo")
    with pytest.raises(svc.CallCenterConflict) as e:
        _msg()
    assert "danh sách được phép" in str(e.value) and zsend == []
    acts = [x["action"] for x in db.tables["crm_lead_activity_log"]]
    assert "cc_message_blocked" in acts and "cc_message" not in acts


def test_che_do_zalo_chi_gui_toi_so_trong_allowlist_khac_dinh_dang(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["+84 912 345 678"])  # so khac -> van chan
    with pytest.raises(svc.CallCenterConflict):
        _msg()
    db.tables["crm_cc_settings"].pop()
    _set(db, "zalo_allowlist", ["+84 901 234 567"])  # cung so voi 0901234567, khac cach viet
    r = _msg()
    assert r["status"] == "sent" and r["delivered"] is True and r["adapter"] == "zalo"
    assert len(zsend) == 1 and zsend[0]["content"].startswith("Chao anh")
    row = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_message"][0]
    assert row["metadata"]["status"] == "sent" and row["metadata"]["zalo_conversation_id"] == "uid9" and row["actor_id"] == "cc1"
    assert "cookie" not in str(row).lower() and "token" not in str(row).lower()


def test_tat_allowlist_moi_gui_duoc_so_ngoai_danh_sach(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist_only", False)
    assert _msg()["delivered"] is True and len(zsend) == 1


def test_sms_va_email_luon_dry_run_ke_ca_khi_bat_zalo(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist_only", False)
    for ch in ("sms", "email"):
        r = _msg(channel=ch)
        assert r["status"] == "dry_run" and r["delivered"] is False and r["adapter"] == "dry_run"
    assert zsend == []


def test_zalo_van_chan_khi_khong_lien_he_lai_va_sai_so(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    svc.mark_wrong_number("L1", CC1)
    with pytest.raises(PermissionError):
        _msg()
    svc.clear_wrong_number("L1", TL)
    _log(CC1, "do_not_contact", note="khach bao dung lien he")
    with pytest.raises(svc.CallCenterConflict):
        _msg()
    assert zsend == []


def test_idempotency_bam_2_lan_chi_gui_1_tin(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    a = _msg(idempotency_key="k-1")
    b = _msg(idempotency_key="k-1")
    assert a["replayed"] is False and b["replayed"] is True and b["status"] == "sent"
    assert len(zsend) == 1
    assert len([x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_message"]) == 1
    _msg(idempotency_key="k-2")  # khoa khac -> gui tin thu 2
    assert len(zsend) == 2


def test_idempotency_hai_request_cung_luc_dong_tao_som_nhat_thang(db, zsend, monkeypatch):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    # request kia da giu cho truoc (cung khoa, dang gui) nhung o thoi diem ta kiem tra dau tien chua thay
    earlier = {"id": "A-early", "lead_id": "L1", "action": "cc_message", "actor_id": "cc1", "note": "x",
               "created_at": "2000-01-01T00:00:00+00:00", "metadata": {"idempotency_key": "k-race", "status": "sending", "adapter": "zalo", "channel": "zalo", "delivered": False}}
    db.tables["crm_lead_activity_log"].append(earlier)
    real = svc._claim_rows
    first = {"done": False}

    def staggered(lead_id, key):
        if not first["done"]:
            first["done"] = True
            return []
        return real(lead_id, key)

    monkeypatch.setattr(svc, "_claim_rows", staggered)
    r = _msg(idempotency_key="k-race")
    assert r["replayed"] is True and zsend == []
    mine = [x for x in db.tables["crm_lead_activity_log"] if x["id"] != "A-early" and x["action"] == "cc_message"]
    assert len(mine) == 1 and mine[0]["metadata"]["status"] == "duplicate_ignored"
    assert svc.list_messages("L1")["items"] == [] or all(i["status"] != "duplicate_ignored" for i in svc.list_messages("L1")["items"])


def test_gui_loi_ghi_failed_va_cho_thu_lai_cung_khoa(db, monkeypatch):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    state = {"fail": True}

    def flaky(self, *, lead, channel, content, actor_id):
        if state["fail"]:
            raise zal.ZaloUnavailable("Phiên Zalo dùng chung chưa đăng nhập hoặc đã hết hạn.")
        return {"status": "sent", "adapter": "zalo", "channel": channel, "delivered": True}

    monkeypatch.setattr(zal.ZaloMessageAdapter, "send", flaky)
    with pytest.raises(svc.CallCenterError) as e:
        _msg(idempotency_key="k-f")
    assert "chưa đăng nhập" in str(e.value)
    row = [x for x in db.tables["crm_lead_activity_log"] if x["action"] == "cc_message"][0]
    assert row["metadata"]["status"] == "failed" and "chưa đăng nhập" in row["metadata"]["error"]
    state["fail"] = False
    assert _msg(idempotency_key="k-f")["delivered"] is True  # failed khong giu cho khoa


def test_gioi_han_toc_do_gui_zalo(db, zsend):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    _set(db, "zalo_max_per_minute", 2)
    _msg(); _msg()
    with pytest.raises(svc.CallCenterConflict) as e:
        _msg()
    assert "2 tin/phút" in str(e.value) and len(zsend) == 2
    db.shift = timedelta(seconds=75)
    assert _msg()["delivered"] is True and len(zsend) == 3
    _set(db, "zalo_max_per_hour", 3)
    with pytest.raises(svc.CallCenterConflict) as e2:
        _msg()
    assert "tin/giờ" in str(e2.value)


def test_dry_run_khong_bi_gioi_han_toc_do_zalo(db, zsend):
    _set(db, "zalo_max_per_minute", 1)
    for _ in range(4):
        assert _msg()["status"] == "dry_run"


def test_adapter_registry_zalo_chi_cho_kenh_zalo():
    assert isinstance(adp.get_message_adapter("zalo", "zalo"), zal.ZaloMessageAdapter)
    assert adp.get_message_adapter("zalo", "sms").name == "dry_run" and adp.get_message_adapter("zalo", "email").name == "dry_run"
    assert adp.get_message_adapter(None, "zalo").name == "dry_run"
    with pytest.raises(ValueError):
        adp.get_message_adapter("telegram", "zalo")


def test_hoi_thoai_gop_tin_call_center_va_zalo_theo_thoi_gian_co_nhan_kenh(db, monkeypatch):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])
    monkeypatch.setattr(zal.ZaloMessageAdapter, "send", lambda self, **k: {"status": "sent", "adapter": "zalo", "channel": "zalo", "delivered": True, "zalo_conversation_id": "uid9"})
    _msg(content="Chao anh A")
    sent_at = db.tables["crm_lead_activity_log"][-1]["created_at"]
    seen = {}

    def fake_read(lead, **kw):
        seen.update(kw)
        return {"state": "ok", "messages": [
            {"at": "2000-01-01T00:00:00+00:00", "content": "Em can bao gia", "direction": "in", "sender": "Khach A"},
            {"at": sent_at, "content": "Chao anh A", "direction": "out", "sender": "Cty"},   # chinh tin vua gui -> khong lap
            {"at": "2999-01-01T00:00:00+00:00", "content": "Vang a", "direction": "in", "sender": "Khach A"},
        ]}

    monkeypatch.setattr(zal, "read_lead_messages", fake_read)
    out = svc.list_messages("L1", lead=db.lead(), include_zalo=True)
    contents = [(i["content"], i["channel"], i["source"], i["status"]) for i in out["items"]]
    assert contents == [("Vang a", "zalo", "zalo_inbox", "received"), ("Chao anh A", "zalo", "call_center", "sent"), ("Em can bao gia", "zalo", "zalo_inbox", "received")]
    assert out["zalo"]["state"] == "ok" and seen["known_conv"] == "uid9"


def test_overview_view_only_khong_doc_tin_zalo_va_co_thong_bao_che_do_thu(db, monkeypatch):
    _set(db, "message_adapter", "zalo")
    called = []
    monkeypatch.setattr(zal, "read_lead_messages", lambda lead, **k: called.append(1) or {"state": "ok", "messages": [{"at": None, "content": "bi mat", "direction": "in"}]})
    lead = dict(db.lead())
    block = svc.build_overview_block(lead, CC1)
    assert block["messageMode"] == "zalo" and called == [1] and "danh sách được phép" in (block["messageNotice"] or "")
    lead["_view_only_by_calls"] = True
    called.clear()
    block2 = svc.build_overview_block(lead, CC1)
    assert called == [] and block2["messages"] == [] and block2["zalo"]["state"] == "off"


# ── Zalo helper (khong goi Zalo that: thay cac ham zca/supabase bang gia lap) ─────────────────
def _patch_zalo(monkeypatch, *, auth=True, linked=None, find=None, accounts=None, send=None):
    from app.modules.all_platform.zalo.services import supabase_service as sb, zca_api_bridge as br, zca_auth_store as st

    log = {"find": [], "send": [], "upsert": [], "persist": []}

    async def rest(method, path, params=None):
        if path == "zalo_accounts":
            return [{"account_id": a} for a in (accounts if accounts is not None else ["shared1"])]
        if path == "customer_leads":
            return [{"conv_id": linked}] if linked else []
        return []

    async def load_auth(uid):
        return {"cookie": "SECRET"} if auth else None

    async def find_user(a, e164):
        log["find"].append(e164)
        if find is None:
            raise RuntimeError("user not found -111")
        return find

    async def send_msg(a, conv, text, *, thread_type=1):
        log["send"].append((conv, text, thread_type))
        if send:
            raise send
        return {"response": {"msgId": "m1"}}

    async def upsert(**kw):
        log["upsert"].append(kw)

    from app.modules.all_platform.zalo.api.routes import conversations as conv_routes

    async def persist(acc, conv, payload, **kw):
        log["persist"].append((acc, conv, kw.get("content")))

    monkeypatch.setattr(conv_routes, "_persist_outgoing_message", persist)
    monkeypatch.setattr(conv_routes, "invalidate_conversation_message_cache", lambda *a, **k: None)
    monkeypatch.setattr(zal, "_rest", rest)
    monkeypatch.setattr(st, "load_zca_auth", load_auth)
    monkeypatch.setattr(br, "find_zca_user_by_phone", find_user)
    monkeypatch.setattr(br, "send_zca_message", send_msg)
    monkeypatch.setattr(sb, "upsert_group", upsert)
    return log


LEAD = {"id": "L1", "lead_name": "Nguyen Van A", "phone": "0901234567"}


def test_zalo_helper_gui_qua_lien_ket_sdt_co_san_khong_tim_nguoi_la(monkeypatch):
    import asyncio

    log = _patch_zalo(monkeypatch, linked="uid555")
    out = asyncio.run(zal._send_async(LEAD, "Xin chao", None, None))
    assert out == {"zalo_account_id": "shared1", "zalo_conversation_id": "uid555"}
    assert log["send"] == [("uid555", "Xin chao", 0)] and log["find"] == [] and log["upsert"] == []
    assert log["persist"] == [("shared1", "uid555", "Xin chao")]  # luu vao hop thu Zalo de hien ngay


def test_zalo_helper_tim_zalo_theo_sdt_roi_tao_hoi_thoai_va_gui_ca_nhan(monkeypatch):
    import asyncio

    log = _patch_zalo(monkeypatch, find={"uid": "777888"})
    out = asyncio.run(zal._send_async(LEAD, "Xin chao", "cfg-acc", None))
    assert out["zalo_conversation_id"] == "777888" and out["zalo_account_id"] == "cfg-acc"  # zalo_account_id cau hinh duoc uu tien
    assert log["find"] == ["+84901234567"] and log["send"] == [("777888", "Xin chao", 0)]
    assert log["upsert"][0]["group_id"] == "777888" and log["upsert"][0]["user_id"] == "cfg-acc"


def test_zalo_helper_loi_co_thong_bao_tieng_viet_khong_lo_phien(monkeypatch):
    import asyncio

    _patch_zalo(monkeypatch, auth=False)
    with pytest.raises(zal.ZaloUnavailable) as e:
        asyncio.run(zal._send_async(LEAD, "x", None, None))
    assert "chưa đăng nhập" in str(e.value) and "SECRET" not in str(e.value)
    _patch_zalo(monkeypatch, find=None)
    with pytest.raises(zal.ZaloUnavailable) as e2:
        asyncio.run(zal._send_async(LEAD, "x", None, None))
    assert "chưa đăng ký Zalo" in str(e2.value)
    _patch_zalo(monkeypatch, linked="u1", send=RuntimeError("boom"))
    with pytest.raises(zal.ZaloUnavailable) as e3:
        asyncio.run(zal._send_async(LEAD, "x", None, None))
    assert "Zalo không gửi được" in str(e3.value)
    with pytest.raises(zal.ZaloUnavailable):
        asyncio.run(zal._send_async({**LEAD, "phone": "123"}, "x", None, None)) if _patch_zalo(monkeypatch, find={"uid": "1"}) is not None else None


def test_zalo_helper_tai_khoan_dung_chung_phai_dung_1_tai_khoan(monkeypatch):
    import asyncio

    _patch_zalo(monkeypatch, accounts=[])
    with pytest.raises(zal.ZaloUnavailable) as e:
        asyncio.run(zal.resolve_account_id(None))
    assert "dùng chung" in str(e.value)
    _patch_zalo(monkeypatch, accounts=["a", "b"])
    with pytest.raises(zal.ZaloUnavailable) as e2:
        asyncio.run(zal.resolve_account_id(None))
    assert "zalo_account_id" in str(e2.value)
    assert asyncio.run(zal.resolve_account_id("x1")) == "x1"


def test_zalo_helper_chay_tren_event_loop_chinh_tu_thread_khac():
    import asyncio, threading

    loop = asyncio.new_event_loop()
    t = threading.Thread(target=loop.run_forever, daemon=True)
    t.start()
    zal.bind_main_loop(None)
    with pytest.raises(zal.ZaloUnavailable):
        zal._run_on_main(asyncio.sleep(0), 2)  # chua khoi tao loop -> thong bao ro, khong treo
    zal.bind_main_loop(loop)
    try:
        async def where():
            return threading.current_thread() is t
        assert zal._run_on_main(where(), 5) is True
    finally:
        zal.bind_main_loop(None)
        loop.call_soon_threadsafe(loop.stop)


def test_zalo_helper_doc_tin_ghep_dinh_dang(monkeypatch):
    import asyncio
    from app.modules.all_platform.zalo.services import supabase_service as sb

    _patch_zalo(monkeypatch, linked="uid555")
    monkeypatch.setattr(sb, "is_supabase_configured", lambda: True)

    async def msgs(acc, conv, limit=100, offset=0):
        assert (acc, conv) == ("shared1", "uid555")
        return ([{"content": "Hi", "is_sent": False, "created_at": "2026-12-01T01:00:00+00:00", "sender_name": "Khach", "id": "1"},
                 {"content": "", "type": "image", "is_sent": True, "created_at": "2026-12-01T02:00:00+00:00", "id": "2"},
                 {"content": "xoa", "is_deleted": True, "id": "3"}], 3)

    monkeypatch.setattr(sb, "list_conversation_messages", msgs)
    res = asyncio.run(zal._read_async(LEAD, None, None, 30))
    assert res["state"] == "ok" and [(m["content"], m["direction"]) for m in res["messages"]] == [("Hi", "in"), ("[Tệp / hình ảnh]", "out")]
    _patch_zalo(monkeypatch, linked=None)
    assert asyncio.run(zal._read_async(LEAD, None, None, 30)) == {"state": "no_conversation", "messages": []}


def test_zalo_helper_doc_khong_bao_gio_nem_loi(monkeypatch):
    zal._READ_CACHE.clear()

    async def boom(*a, **k):
        raise RuntimeError("bang zalo_accounts khong ton tai")

    monkeypatch.setattr(zal, "_read_async", boom)
    assert zal.read_lead_messages({"id": "Lx"})["state"] == "unavailable"


def test_loi_he_thong_zalo_thanh_thong_bao_tieng_viet_khong_lo_noi_dung_loi(db, monkeypatch):
    _set(db, "message_adapter", "zalo")
    _set(db, "zalo_allowlist", ["0901234567"])

    async def boom(*a, **k):
        raise RuntimeError('Supabase GET zalo_accounts failed: 404 {"code":"42P01"}')

    monkeypatch.setattr(zal, "_send_async", boom)
    monkeypatch.setattr(zal, "_run_on_main", lambda coro, t: __import__("asyncio").run(coro))
    with pytest.raises(svc.CallCenterError) as e:
        _msg(idempotency_key="k-sys")
    assert "chưa được gửi" in str(e.value) and "Supabase" not in str(e.value) and "42P01" not in str(e.value)
    row = [r for r in db.tables["crm_lead_activity_log"] if r["action"] == "cc_message"][0]
    assert row["metadata"]["status"] == "failed" and "Supabase" not in row["metadata"]["error"]


def test_hop_dong_chu_ky_cac_ham_zalo_that_ma_adapter_goi():
    """Doi chieu CHU KY THAT cua backend Zalo san co (khong phai ban gia lap trong test): neu ai do doi chu ky,
    test nay do truoc khi gui that bi loi TypeError."""
    import inspect

    from app.modules.all_platform.zalo.api.routes import conversations as cr
    from app.modules.all_platform.zalo.services import supabase_service as sb, zca_api_bridge as br, zca_auth_store as st

    inspect.signature(br.send_zca_message).bind({}, "uid", "noi dung", thread_type=0)
    inspect.signature(br.find_zca_user_by_phone).bind({}, "+84900000000")
    inspect.signature(st.load_zca_auth).bind("acc")
    inspect.signature(sb.upsert_group).bind(user_id="a", group_id="g", group_name="n", avatar_url=None, is_friend=True)
    inspect.signature(sb.list_conversation_messages).bind("acc", "conv", limit=30)
    inspect.signature(sb._rest).bind("GET", "zalo_accounts", params={})
    inspect.signature(sb.is_supabase_configured).bind()
    inspect.signature(cr._persist_outgoing_message).bind("acc", "conv", {}, content="x", message_type="text")
    inspect.signature(cr.invalidate_conversation_message_cache).bind("acc", "conv")
    assert inspect.iscoroutinefunction(br.send_zca_message) and inspect.iscoroutinefunction(sb.list_conversation_messages)
