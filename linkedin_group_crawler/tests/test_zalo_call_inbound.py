"""Regression tests for inbound Zalo Voice & Video Call (Callee ringing / accept / reject)."""
import asyncio
import json
import struct
from unittest.mock import AsyncMock, MagicMock, patch

from app.modules.all_platform.zalo.services import zalo_call_service as calls


def test_inbound_voice_request_creates_callee_session_sends_11302_and_init_zrtp_cmd12():
    async def run():
        captured_zrtc = []

        async def fake_alloc(sess):
            mock_transport = MagicMock()

            def _capture_sendto(pkt, addr):
                captured_zrtc.append((pkt, addr))

            mock_transport.sendto.side_effect = _capture_sendto
            sess.udp_transport = mock_transport
            return "1.2.3.4:50000", "1.2.3.4:50000"

        async def fake_init_zrtp(sess, *, timeout_sec=1.2, target_override=None):
            # Gọi trực tiếp build_zrtc_init_zrtp_packet theo đúng cờ direction
            pkt = calls.build_zrtc_init_zrtp_packet(
                sess.call_id,
                sess.zalo_from_id,
                sess.zalo_to_id,
                sess.zalo_sess_id,
                is_caller=(sess.direction != "inbound"),
                sub_cmd=2,
            )
            captured_zrtc.append((pkt, sess.remote_rtp_addr))
            sess.zrtc_token = 0xAABBCCDD
            sess.zrtc_selected_server = sess.remote_rtp_addr
            return True

        req_data = {
            "callId": 777111,
            "callerId": "999888777",
            "calleeId": "123456",
            "callerName": "Khách Hàng VIP",
            "callerAvatar": "https://example.com/a.jpg",
            "typeRequest": 1,
            "session": "777111_0_401",
            "extendData": json.dumps(
                {
                    "callType": 0,
                    "serverAddr": [{"rtp": "203.12.252.6:4200", "rtcp": "203.12.252.6:4200"}],
                    "p2p": [{"ip": "11.22.33.44", "port": 33445, "type": 1}],
                }
            ),
        }

        with patch.dict(calls._CALL_SESSIONS, {}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "123456", "imei": "i"}), \
             patch.object(calls, "_allocate_rtp_udp_endpoint", side_effect=fake_alloc), \
             patch.object(calls, "_perform_python_init_zrtp", side_effect=fake_init_zrtp), \
             patch.object(calls, "send_zca_call_signal", new_callable=AsyncMock, return_value={"ok": True}) as signal, \
             patch.object(calls, "_auto_answer_ack_loop", new_callable=AsyncMock):

            sess = await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="request",
                mapped_status="incoming",
                call_id=777111,
                partner_id="999888777",
                data=req_data,
            )
            assert sess is not None
            assert sess.direction == "inbound"
            assert sess.status == "ringing"
            assert sess.call_type == 1
            assert sess.callee_id == "999888777"
            assert sess.customer_name == "Khách Hàng VIP"
            assert sess.caller_avatar == "https://example.com/a.jpg"
            assert sess.remote_rtp_addr == ("203.12.252.6", 4200)
            assert sess.p2p_target == ("11.22.33.44", 33445)

            # Kiểm tra gói InitZRTP sử dụng cmd=12 (Callee), subCmd=2
            assert len(captured_zrtc) >= 1
            pkt = captured_zrtc[0][0]
            msg_type, magic, _, _, _, _, cmd, sub_cmd = struct.unpack("<BBIIIIHB", pkt[:21])
            assert msg_type == 1
            assert magic == 0x7E
            assert cmd == 12
            assert sub_cmd == 2

            # Kiểm tra gửi 11302 ringring
            signal.assert_awaited_once_with(
                {"own_id": "123456", "imei": "i"},
                11302,
                {"callerId": "999888777", "callId": 777111},
            )

            # Chống tạo session trùng nếu request gửi lại
            sess_dup = await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="request",
                mapped_status="incoming",
                call_id=777111,
                partner_id="999888777",
                data=req_data,
            )
            assert sess_dup is sess
            assert len(calls._CALL_SESSIONS) == 1

            # API helper trả về cuộc gọi đang đổ chuông
            incoming = calls.get_active_incoming_calls("123456")
            assert len(incoming) == 1
            assert incoming[0]["session_id"] == sess.session_id
            assert incoming[0]["direction"] == "inbound"

    asyncio.run(run())


def test_inbound_video_request_detected_and_early_udp_does_not_auto_accept():
    async def run():
        req_data = {
            "callId": 888222,
            "callerId": "555444333",
            "calleeId": "123456",
            "typeRequest": 3,
            "extendData": json.dumps(
                {
                    "callType": 1,
                    "serverAddr": [{"rtp": "203.12.252.6:4200", "rtcp": "203.12.252.6:4200"}],
                }
            ),
        }
        with patch.dict(calls._CALL_SESSIONS, {}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "123456"}), \
             patch.object(calls, "_allocate_rtp_udp_endpoint", new_callable=AsyncMock, return_value=("1.2.3.4:50001", "1.2.3.4:50001")), \
             patch.object(calls, "_perform_python_init_zrtp", new_callable=AsyncMock, return_value=True), \
             patch.object(calls, "send_zca_call_signal", new_callable=AsyncMock) as signal, \
             patch.object(calls, "_auto_answer_ack_loop", new_callable=AsyncMock):

            sess = await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="request",
                mapped_status="incoming",
                call_id=888222,
                partner_id="555444333",
                data=req_data,
            )
            assert sess is not None
            assert sess.call_type == 3
            assert sess.is_video_call is True
            sess.broadcast_audio_to_browsers = AsyncMock()
            sess.broadcast_json = AsyncMock()

            # Nhận RTP audio/video sớm lúc đang ringing: tuyệt đối KHÔNG tự chuyển sang connected hoặc gửi 11304
            proto = calls._ZaloRtpDatagramProtocol(sess)
            audio_pkt = calls.build_rtp_packet(b"\xf8\xff\xfe", seq=1, timestamp=320, ssrc=999)
            proto.datagram_received(audio_pkt, ("203.12.252.6", 4200))
            await asyncio.sleep(0)
            assert sess.status == "ringing"
            assert signal.await_count == 1  # Chỉ có duy nhất 11302, không có 11304

    asyncio.run(run())


def test_inbound_accept_sends_11303_status0_and_reject_sends_status3():
    async def run():
        sess = calls.ZaloCallSession(
            session_id="zcall_in_accept",
            account_id="123456",
            call_id=999333,
            callee_id="777666555",
            conversation_id="777666555",
            customer_name="Khách Video",
            call_type=3,
            direction="inbound",
            status="ringing",
            zalo_from_id=123456,
            zalo_to_id=777666555,
            zrtc_token=0x11223344,
            remote_rtp_addr=("203.12.252.6", 4200),
            zrtc_selected_server=("203.12.252.6", 4200),
            local_rtp_address="1.2.3.4:51000",
            local_rtcp_address="1.2.3.4:51000",
            signaling_data={"session": "999333_0_401", "_keepalive_started": True},
        )
        mock_transport = MagicMock()
        sess.udp_transport = mock_transport
        sess.broadcast_json = AsyncMock()

        with patch.dict(calls._CALL_SESSIONS, {sess.session_id: sess}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "123456"}), \
             patch.object(calls, "send_zca_call_signal", new_callable=AsyncMock, return_value={"ok": True}) as signal, \
             patch.object(calls, "_media_watchdog_loop", new_callable=AsyncMock):

            res = await calls.perform_call_action(sess.session_id, "accept")
            assert res.status == "connected"
            assert res.connected_at is not None
            assert res._video_bridge is not None  # Video bridge khởi tạo cho inbound Video Call
            signal.assert_awaited_once()
            _, sig_code, sig_payload = signal.call_args.args
            assert sig_code == 11303
            assert sig_payload["status"] == 0
            assert sig_payload["callerId"] == "777666555"
            assert sig_payload["callId"] == 999333
            assert sig_payload["session"] == "999333_0_401"
            ext = json.loads(sig_payload["extendData"])
            assert ext["packetMode"] == 2
            assert ext["callType"] == 1
            assert ext["video"]["codec"] == [{"name": "h264", "payload": 97}]
            res.close_media()

        # Test reject
        sess2 = calls.ZaloCallSession(
            session_id="zcall_in_reject",
            account_id="123456",
            call_id=999334,
            callee_id="777666555",
            call_type=1,
            direction="inbound",
            status="ringing",
            zalo_from_id=123456,
            zrtc_token=0x11223344,
            remote_rtp_addr=("203.12.252.6", 4200),
            signaling_data={"session": "999334_0_401"},
        )
        sess2.udp_transport = MagicMock()
        sess2.broadcast_json = AsyncMock()
        with patch.dict(calls._CALL_SESSIONS, {sess2.session_id: sess2}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "123456"}), \
             patch.object(calls, "send_zca_call_signal", new_callable=AsyncMock, return_value={"ok": True}) as signal, \
             patch.object(calls, "_record_session_kpi_and_history", new_callable=AsyncMock):

            res2 = await calls.perform_call_action(sess2.session_id, "reject", result_code="noanswer")
            assert res2.status == "rejected"
            assert res2.udp_transport is None
            signal.assert_awaited_once()
            _, sig_code, sig_payload = signal.call_args.args
            assert sig_code == 11303
            assert sig_payload["status"] == 3

    asyncio.run(run())


def test_inbound_caller_cancel_closes_media_and_clears_active_incoming():
    async def run():
        sess = calls.ZaloCallSession(
            session_id="zcall_in_cancel",
            account_id="123456",
            call_id=444555,
            callee_id="777666555",
            call_type=1,
            direction="inbound",
            status="ringing",
            zalo_from_id=123456,
            zrtc_token=0x11223344,
            remote_rtp_addr=("203.12.252.6", 4200),
        )
        sess.udp_transport = MagicMock()
        sess.broadcast_json = AsyncMock()

        with patch.dict(calls._CALL_SESSIONS, {sess.session_id: sess}, clear=True), \
             patch.object(calls, "_record_session_kpi_and_history", new_callable=AsyncMock):
            assert len(calls.get_active_incoming_calls("123456")) == 1
            await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="cancel",
                mapped_status="cancelled",
                call_id=444555,
                partner_id="777666555",
                data={},
            )
            assert sess.status == "cancelled"
            assert sess.udp_transport is None
            assert calls.get_active_incoming_calls("123456") == []

    asyncio.run(run())



def test_inbound_answered_elsewhere_stops_web_ringing_without_zrtc_end_call():
    async def run():
        sess = calls.ZaloCallSession(
            session_id="zcall_in_elsewhere",
            account_id="123456",
            call_id=555666,
            callee_id="777666555",
            call_type=1,
            direction="inbound",
            status="ringing",
            zalo_from_id=123456,
            zrtc_token=0x11223344,
            remote_rtp_addr=("203.12.252.6", 4200),
            signaling_data={"session": "555666_0_401"},
        )
        sess.udp_transport = MagicMock()
        sess.broadcast_json = AsyncMock()
        close_calls = []
        orig_close = sess.close_media

        def _spy_close_media(*, send_zrtc_end: bool = True):
            close_calls.append(send_zrtc_end)
            return orig_close(send_zrtc_end=send_zrtc_end)

        sess.close_media = _spy_close_media

        with patch.dict(calls._CALL_SESSIONS, {sess.session_id: sess}, clear=True), \
             patch.object(calls, "send_zca_call_signal", new_callable=AsyncMock) as signal:
            res = await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="answer",
                mapped_status="connected",
                call_id=555666,
                partner_id="777666555",
                data={"status": "0"},
            )
            assert res is sess
            assert sess.status == "ended"
            assert "thiết bị" in (sess.warning or "")
            assert close_calls == [False]  # Không gửi cmd=3 ZRTPEndCall làm rớt ĐT
            assert signal.await_count == 0  # Không gửi 11304 AnswerAck
            assert calls.get_active_incoming_calls("123456") == []
            sess.broadcast_json.assert_awaited()
            bcast_payload = sess.broadcast_json.call_args.args[0]
            assert bcast_payload.get("answered_elsewhere") is True

    asyncio.run(run())


def test_get_active_incoming_calls_multi_account_rbac_filter():
    s_a = calls.ZaloCallSession(
        session_id="zcall_in_acc_a",
        account_id="zl_acc_a",
        call_id=1001,
        callee_id="cust_1",
        call_type=1,
        direction="inbound",
        status="ringing",
    )
    s_b = calls.ZaloCallSession(
        session_id="zcall_in_acc_b",
        account_id="zl_acc_b",
        call_id=1002,
        callee_id="cust_2",
        call_type=3,
        direction="inbound",
        status="ringing",
    )
    with patch.dict(calls._CALL_SESSIONS, {s_a.session_id: s_a, s_b.session_id: s_b}, clear=True):
        only_b = calls.get_active_incoming_calls("all", allowed_account_ids=["zl_acc_b"])
        assert [c["account_id"] for c in only_b] == ["zl_acc_b"]

        both = calls.get_active_incoming_calls("all", allowed_account_ids=None)
        assert {c["account_id"] for c in both} == {"zl_acc_a", "zl_acc_b"}

        empty = calls.get_active_incoming_calls("all", allowed_account_ids=[])
        assert empty == []


def test_inbound_video_accept_requests_keyframe_and_sends_11303_video_extend():
    async def run():
        sess = calls.ZaloCallSession(
            session_id="zcall_in_vid_pli",
            account_id="123456",
            call_id=777999,
            callee_id="888777666",
            call_type=3,
            direction="inbound",
            status="ringing",
            zalo_from_id=123456,
            zalo_to_id=888777666,
            zrtc_token=0x22334455,
            remote_rtp_addr=("203.12.252.6", 4200),
            zrtc_selected_server=("203.12.252.6", 4200),
            local_rtp_address="1.2.3.4:51002",
            local_rtcp_address="1.2.3.4:51002",
            signaling_data={"session": "777999_0_401", "_keepalive_started": True},
        )
        sess.udp_transport = MagicMock()
        sess.broadcast_json = AsyncMock()
        keyframe_called = []

        def _spy_keyframe():
            keyframe_called.append(True)

        sess.request_remote_video_keyframe = _spy_keyframe

        async def _fake_signal_with_echo(auth, sig_code, payload):
            # Giả lập echo answer(status=0) quay lại trong lúc đang await 11303
            echo_res = await calls.handle_incoming_voip_signal(
                account_id="123456",
                act="answer",
                mapped_status="connected",
                call_id=777999,
                partner_id="888777666",
                data={"status": "0"},
            )
            assert echo_res is sess
            assert sess.status == "ringing"  # Không bị answered_elsewhere đánh sập
            return {"ok": True}

        with patch.dict(calls._CALL_SESSIONS, {sess.session_id: sess}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "123456"}), \
             patch.object(calls, "send_zca_call_signal", side_effect=_fake_signal_with_echo), \
             patch.object(calls, "_media_watchdog_loop", new_callable=AsyncMock):
            res = await calls.perform_call_action(sess.session_id, "accept")
            assert res.status == "connected"
            assert "_web_accepting" not in res.signaling_data
            assert res._video_bridge is not None
            assert keyframe_called == [True]
            res.close_media()

    asyncio.run(run())


def test_inbound_zalocall_native_payload_uidn_uidfrom_uidto_dname_and_11302_fallback():
    """Khớp đúng schema zmessagedeseralizer.cpp (0xe00c10) trong ZaloCall.exe."""
    async def run():
        req_data = {
            "callId": "1273774809",
            "uidFrom": "327635537",
            "uidTo": "462884481",
            "uidN": "6363678867120121443",
            "Dname": "Nguyễn Minh Hoàng",
            "avatar": "https://s120-ava-talk.zadn.vn/test.jpg",
            "sessId": "1273774809_0_401",
            "rtpIP": "203.12.252.6:4200",
            "params": json.dumps({"receiverId": 462884481, "id": 1273774809, "status": 0}),
            "extendData": json.dumps(
                {
                    "callType": 0,
                    "serverAddr": [{"rtp": "203.12.252.6:4200", "rtcp": "203.12.252.6:4200"}],
                }
            ),
        }
        ringring_calls = []

        async def _fake_signal(auth, sig_code, payload):
            ringring_calls.append((sig_code, payload["callerId"]))
            if len(ringring_calls) == 1:
                raise RuntimeError("11302 rejected 32-bit callerId, testing fallback")
            return {"ok": True}

        with patch.dict(calls._CALL_SESSIONS, {}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "6999999999999999999", "imei": "i"}), \
             patch.object(calls, "_allocate_rtp_udp_endpoint", new_callable=AsyncMock, return_value=("1.2.3.4:51003", "1.2.3.4:51003")), \
             patch.object(calls, "_perform_python_init_zrtp", new_callable=AsyncMock, return_value=True), \
             patch.object(calls, "send_zca_call_signal", side_effect=_fake_signal), \
             patch.object(calls, "_auto_answer_ack_loop", new_callable=AsyncMock):

            sess = await calls.handle_incoming_voip_signal(
                account_id="zl_f2c46742",
                act="request",
                mapped_status="incoming",
                call_id="1273774809",
                partner_id="6363678867120121443",
                data=req_data,
            )
            assert sess is not None
            assert sess.callee_id == "6363678867120121443"
            assert sess.conversation_id == "6363678867120121443"
            assert sess.customer_name == "Nguyễn Minh Hoàng"
            assert sess.zalo_from_id == 462884481
            assert sess.zalo_to_id == 327635537
            assert sess.zalo_sess_id == "1273774809_0_401"
            assert ringring_calls == [
                (11302, "327635537"),
                (11302, "6363678867120121443"),
            ]

            # Match ngược theo uidFrom 32-bit khi sự kiện cancel không có call_id
            sess.broadcast_json = AsyncMock()
            with patch.object(calls, "_record_session_kpi_and_history", new_callable=AsyncMock):
                matched = await calls.handle_incoming_voip_signal(
                    account_id="zl_f2c46742",
                    act="cancel",
                    mapped_status="cancelled",
                    call_id=None,
                    partner_id="327635537",
                    data={"uidFrom": "327635537"},
                )
                assert matched is sess
                assert sess.status == "cancelled"

    asyncio.run(run())


def test_inbound_accept_11303_retries_uidfrom_when_uidn_fails():
    async def run():
        sess = calls.ZaloCallSession(
            session_id="zcall_in_11303_retry",
            account_id="zl_f2c46742",
            call_id=1273859335,
            callee_id="6363678867120121443",
            call_type=1,
            direction="inbound",
            status="ringing",
            zalo_from_id=462884481,
            zalo_to_id=327635537,
            zrtc_token=0x55667788,
            remote_rtp_addr=("203.12.252.6", 4200),
            zrtc_selected_server=("203.12.252.6", 4200),
            local_rtp_address="1.2.3.4:51004",
            local_rtcp_address="1.2.3.4:51004",
            signaling_data={
                "session": "1273859335_0_401",
                "caller_uid_n": "6363678867120121443",
                "caller_uid_from": "327635537",
                "_keepalive_started": True,
            },
        )
        sess.udp_transport = MagicMock()
        sess.broadcast_json = AsyncMock()
        attempts = []

        async def _fake_signal(auth, sig_code, payload):
            attempts.append((sig_code, payload["callerId"]))
            if len(attempts) == 1:
                raise RuntimeError("11303 rejected uidN, testing uidFrom fallback")
            return {"ok": True}

        with patch.dict(calls._CALL_SESSIONS, {sess.session_id: sess}, clear=True), \
             patch.object(calls, "load_zca_auth", new_callable=AsyncMock, return_value={"own_id": "6999999999999999999"}), \
             patch.object(calls, "send_zca_call_signal", side_effect=_fake_signal), \
             patch.object(calls, "_media_watchdog_loop", new_callable=AsyncMock):
            res = await calls.perform_call_action(sess.session_id, "accept")
            assert res.status == "connected"
            assert res.warning is None
            assert attempts == [
                (11303, "6363678867120121443"),
                (11303, "327635537"),
            ]
            res.close_media()

    asyncio.run(run())


def test_zca_persistent_listener_js_pc_protocol_contract():
    """Đảm bảo zca_persistent_listener.js giữ đúng hợp đồng Zalo PC (apiType=24, cmd=4 at=2|1, reqId='cmd_4')."""
    from pathlib import Path

    script_path = Path(__file__).resolve().parents[1] / "scripts" / "zca_persistent_listener.js"
    src = script_path.read_text(encoding="utf-8")
    assert "ZALO_LISTENER_API_TYPE || 24" in src
    assert "ZALO_LISTENER_API_VERSION || 697" in src
    assert 'sendRawWsFrame(4, 0, { at: activeStatus, reqId: "cmd_4" })' in src
    assert "/api/social/profile/ping" in src
    assert "data: { at: now }" not in src
    assert "ws_downgraded_to_web30" in src

