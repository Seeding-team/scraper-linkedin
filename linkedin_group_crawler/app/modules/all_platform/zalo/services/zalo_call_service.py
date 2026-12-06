from __future__ import annotations

import asyncio
import json
import os
import random
import socket
import struct
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from fastapi import WebSocket
from loguru import logger

from app.modules.all_platform.zalo.services.zca_api_bridge import (
    cancel_zca_voice_call,
    end_zca_voice_call,
    find_zca_user_by_phone,
    send_zca_call_signal,
    start_zca_voice_call,
)
from app.modules.all_platform.zalo.services.zca_auth_store import load_zca_auth

import base64
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives import padding

try:
    import av as _av  # type: ignore[import-untyped]
except Exception:
    _av = None

CALL_V2_TRANSPORT_AES_KEY = "yjAF9oqMWl6XfXYJn9mA7w=="
CALL_V2_ZERO_IV = b"\x00" * 16

# Chuẩn Opus ZRTC Native của Zalo (CallController::ctor 0x008ede19: opus/16000/1, PT=112, 20ms=320 samples)
OPUS_PAYLOAD_TYPE = 112
OPUS_TIMESTAMP_STEP = 320  # 16000 Hz * 0.02s
OPUS_SILENCE_FRAME = bytes([0xF8, 0xFF, 0xFE])
PCM16_16K_20MS_BYTES = 640  # 320 samples * 2 bytes (mono s16 @ 16kHz)


class _ZaloOpusCodec:
    """Bộ mã hóa/giải mã Opus 16kHz mono 20ms dùng PyAV (libopus/libswresample)."""

    def __init__(self) -> None:
        self._enc: Any = None
        self._dec: Any = None
        self._rx_resampler: Any = None
        self._tx_pts: int = 0

    def _ensure_encoder(self) -> Any:
        if self._enc is False or _av is None:
            return None
        if self._enc is None:
            try:
                enc = _av.CodecContext.create("libopus", "w")
                enc.sample_rate = 16000
                enc.layout = "mono"
                enc.format = "s16"
                enc.bit_rate = 20000
                enc.options = {"application": "voip", "frame_duration": "20"}
                enc.open()
                self._enc = enc
            except Exception as exc:
                logger.warning(f"[OPUS-CODEC] Cannot initialize libopus encoder: {exc}")
                self._enc = False
                return None
        return self._enc

    def _ensure_decoder(self) -> Tuple[Any, Any]:
        if self._dec is False or _av is None:
            return None, None
        if self._dec is None:
            try:
                dec = _av.CodecContext.create("libopus", "r")
                dec.sample_rate = 48000
                dec.layout = "mono"
                dec.format = "s16"
                dec.open()
                self._dec = dec
                self._rx_resampler = _av.AudioResampler(format="s16", layout="mono", rate=16000)
            except Exception as exc:
                logger.warning(f"[OPUS-CODEC] Cannot initialize libopus decoder: {exc}")
                self._dec = False
                self._rx_resampler = None
                return None, None
        return self._dec, self._rx_resampler

    def encode_pcm16_frame(self, pcm_bytes: bytes) -> bytes:
        """Mã hóa đúng 1 khung 20ms (640B) PCM16 16kHz mono -> Opus payload PT=112."""
        enc = self._ensure_encoder()
        if enc is None or len(pcm_bytes) != PCM16_16K_20MS_BYTES or _av is None:
            return pcm_bytes
        try:
            af = _av.AudioFrame(format="s16", layout="mono", samples=320)
            af.sample_rate = 16000
            af.pts = self._tx_pts
            self._tx_pts += 320
            af.planes[0].update(pcm_bytes)
            pkts = enc.encode(af)
            if pkts:
                return bytes(pkts[0])
        except Exception as exc:
            logger.debug(f"[OPUS-CODEC] Encode error: {exc}")
        return pcm_bytes

    def decode_opus_to_pcm16(self, opus_bytes: bytes) -> bytes:
        """Giải mã 1 gói Opus nhận từ Relay/P2P -> PCM16 16kHz mono để trình duyệt phát trực tiếp."""
        dec, resampler = self._ensure_decoder()
        if dec is None or not opus_bytes or _av is None:
            return opus_bytes
        try:
            frames = dec.decode(_av.Packet(opus_bytes))
            chunks: List[bytes] = []
            for frame in frames:
                if resampler is not None:
                    for rf in resampler.resample(frame):
                        n_bytes = rf.samples * 2
                        if n_bytes > 0:
                            chunks.append(bytes(rf.planes[0])[:n_bytes])
                else:
                    n_bytes = frame.samples * 2
                    if n_bytes > 0:
                        chunks.append(bytes(frame.planes[0])[:n_bytes])
            return b"".join(chunks)
        except Exception as exc:
            logger.debug(f"[OPUS-CODEC] Decode error: {exc}")
            return b""


def build_zrtc_init_zrtp_packet(
    call_id: int,
    from_id: int,
    to_id: int,
    sess_id: str,
    *,
    is_caller: bool = True,
    sub_cmd: int = 1,
) -> bytes:
    """Đóng gói gói tin nhị phân ZrtcPacket InitZRTP (msgType=1, magic=0x7E, cmd=11 cho Caller / 12 cho Callee).
    Trích xuất chính xác từ ZrtcPacket::buildInitZRTP (0x00894cc7) & ZrtcPacket::serialize (0x00893a2c).
    """
    sess_bytes = (sess_id or f"{call_id}_0_401").encode("utf-8")
    cmd = 11 if is_caller else 12
    header = struct.pack(
        "<BBIIIIHB",
        1,  # msgType = 1
        0x7E,  # magic = 0x7E ('~')
        0,  # field_08 = 0
        0,  # field_0C = 0
        int(from_id) & 0xFFFFFFFF,  # field_10 = userId (32-bit internal fromId)
        0,  # field_14 = token (0 when requesting InitZRTP)
        cmd & 0xFFFF,  # field_18 = cmd (11=Caller, 12=Callee)
        int(sub_cmd) & 0xFF,  # field_1A = subCmd (1=RTP, 2=RTCP)
    )
    body = (
        struct.pack(
            "<IIH",
            int(call_id) & 0xFFFFFFFF,
            int(to_id) & 0xFFFFFFFF,
            len(sess_bytes) & 0xFFFF,
        )
        + sess_bytes
    )
    return header + body


def build_zrtc_end_call_packet(
    call_id: int,
    from_id: int,
    token: int = 0,
    sub_cmd: int = 0,
) -> bytes:
    """Đóng gói gói tin nhị phân ZrtcPacket EndCall (msgType=1, magic=0x7E, cmd=3).
    Trích xuất chính xác từ _sendRequestZRTPEndCall -> 0x00894b8e trong ZaloCall.exe.
    CHỈ gửi khi chủ động hủy/kết thúc cuộc gọi — TUYỆT ĐỐI KHÔNG gửi khi đang ringing/connected!
    """
    effective_token = (int(token) or int(from_id)) & 0xFFFFFFFF
    header = struct.pack(
        "<BBIIIIHB",
        1,
        0x7E,
        0,
        0,
        int(from_id) & 0xFFFFFFFF,
        effective_token,
        3,
        int(sub_cmd) & 0xFF,
    )
    body = struct.pack("<I", int(call_id) & 0xFFFFFFFF)
    return header + body


def build_zrtc_ping_packet(
    from_id: int,
    token: int = 0,
    sess_id: str = "",
) -> bytes:
    """Đóng gói gói tin nhị phân ZrtcPacket ZRTPPing (msgType=1, magic=0x01, cmd=2, subCmd=1).
    Trích xuất chính xác từ _sendRequestZRTPPing -> 0x00894eb3 & ZrtcPacket::serialize (0x00893ba0) trong ZaloCall.exe.
    """
    effective_token = (int(token) or int(from_id)) & 0xFFFFFFFF
    sess_bytes = (sess_id or "").encode("utf-8")
    header = struct.pack(
        "<BBIIIIHB",
        1,
        0x01,
        0,
        0,
        int(from_id) & 0xFFFFFFFF,
        effective_token,
        2,
        1,
    )
    body = struct.pack("<H", len(sess_bytes) & 0xFFFF) + sess_bytes
    return header + body


def build_zrtc_echo_packet(
    call_id: int = 0,
    from_id: int = 0,
    token: int = 0,
    seq: int = 1,
    data: bytes = b"4130",
) -> bytes:
    """Đóng gói gói tin nhị phân ZrtcPacket Echo (msgType=1, magic=0x01, cmd=5, subCmd=0).
    Trích xuất chính xác từ _sendEchoRequestToServers -> 0x00894b2e trong ZaloCall.exe.
    """
    del call_id, from_id, token
    payload = data if isinstance(data, (bytes, bytearray)) else str(data).encode("utf-8")
    header = struct.pack(
        "<BBIIIIHB",
        1,
        0x01,
        0,
        int(seq) & 0xFFFFFFFF,
        0x003E9765,
        0x012F833C,
        5,
        0,
    )
    body = struct.pack("<H", len(payload) & 0xFFFF) + bytes(payload)
    return header + body


def wrap_zrtc_audio_rtp_packet(
    rtp_packet: bytes,
    token: int = 0,
    *,
    is_rtcp: bool = False,
) -> bytes:
    """Bọc 5-byte ZRTC Media Header (msgType=3 cho Audio RTP, msgType=5 cho Audio RTCP + uint32_le token).
    Xác thực trực tiếp từ gói UDP live của ZaloCall.exe:
      - 03 <tok_4B_LE> 80 70 ... -> Audio RTP (PT=112, opus/16000/1)
      - 05 <tok_4B_LE> 80 c8 ... -> Audio RTCP (SR PT=200 + SDES PT=202)
    """
    msg_type = 5 if is_rtcp else 3
    return struct.pack("<BI", msg_type, int(token) & 0xFFFFFFFF) + rtp_packet


def build_rtcp_sr_packet(ssrc: int, packets_sent: int = 0) -> bytes:
    """Đóng gói gói tin RTCP Sender Report (PT=200) + SDES (PT=202) chuẩn RFC 3550."""
    now = time.time()
    ntp_sec = int(now) + 2208988800
    ntp_frac = int((now - int(now)) * (1 << 32)) & 0xFFFFFFFF
    sr = struct.pack(
        "!BBHIIIIII",
        0x80,
        200,
        6,
        int(ssrc) & 0xFFFFFFFF,
        ntp_sec & 0xFFFFFFFF,
        ntp_frac,
        0,
        int(packets_sent) & 0xFFFFFFFF,
        0,
    )
    sdes = struct.pack("!BBHIBBBB", 0x81, 202, 2, int(ssrc) & 0xFFFFFFFF, 1, 0, 0, 0)
    return sr + sdes


def parse_zrtc_packet(packet: bytes) -> Optional[Dict[str, Any]]:
    """Giải mã gói tin ZrtcPacket nhận từ Media Relay Server (:4200).
    Trích xuất từ ZrtcPacket::deserialize (0x00893fe3).
    """
    if not packet or len(packet) < 5:
        return None
    msg_type = packet[0]
    if msg_type in (1, 2) and len(packet) >= 21 and packet[1] in (0x7E, 0x01):
        _, _, _, _, user_id, header_token, cmd, sub_cmd = struct.unpack("<BBIIIIHB", packet[:21])
        res = struct.unpack("<i", packet[21:25])[0] if len(packet) >= 25 else 0
        call_id = 0
        token = header_token
        public_addr = ""
        if msg_type == 2 and cmd in (11, 12) and res == 0 and len(packet) >= 35:
            call_id, token, addr_len = struct.unpack("<IIH", packet[25:35])
            if addr_len > 0 and len(packet) >= 35 + addr_len:
                public_addr = packet[35 : 35 + addr_len].decode("utf-8", errors="replace")
        return {
            "msg_type": msg_type,
            "magic": packet[1],
            "user_id": user_id,
            "cmd": cmd,
            "sub_cmd": sub_cmd,
            "res": res,
            "call_id": call_id,
            "token": token,
            "public_addr": public_addr,
        }
    if msg_type in (4, 7, 14) and len(packet) >= 13:
        # Theo ZrtcPacket::deserialize (0x0089419a..0x008941cf) trong ZaloCall.exe:
        # Relay -> Client Audio RTP (msgType=4), Video RTP (msgType=14), Data/P2P (msgType=7)
        # chỉ mang 1-byte header (KHÔNG có 4-byte token; payload_len = total - 1 -> packet[1:]).
        return {
            "msg_type": msg_type,
            "token": 0,
            "rtp_payload": packet[1:],
        }
    if (msg_type in (3, 5, 13) and len(packet) >= 17) or (msg_type == 15 and len(packet) >= 13):
        # Client -> Relay Audio RTP (3), Audio RTCP (5), Video RTP (13), Video RTCP (15): 5-byte header.
        # Video RTCP (15) cho phép >= 13 byte (5B header + 8B RR/PLI tối thiểu).
        _, token = struct.unpack("<BI", packet[:5])
        return {
            "msg_type": msg_type,
            "token": token,
            "rtp_payload": packet[5:],
        }
    return None


def encrypt_zcall_transport_frame(header: str, payload: dict) -> bytes:
    """Mã hóa AES-128-CBC ZCall Transport Frame gửi tới máy chủ Relay :4200."""
    key_bytes = base64.b64decode(CALL_V2_TRANSPORT_AES_KEY)
    json_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    padder = padding.PKCS7(128).padder()
    padded_data = padder.update(json_bytes) + padder.finalize()
    cipher = Cipher(algorithms.AES(key_bytes), modes.CBC(CALL_V2_ZERO_IV))
    encryptor = cipher.encryptor()
    ct = encryptor.update(padded_data) + encryptor.finalize()
    return f"{header}${ct.hex()}$".encode("utf-8")


# ── RFC 3550 RTP Packet Builder & Parser ──────────────────────────────────────

def build_rtp_packet(
    payload: bytes,
    *,
    seq: int,
    timestamp: int,
    ssrc: int,
    payload_type: int = OPUS_PAYLOAD_TYPE,
    marker: bool = False,
) -> bytes:
    """Đóng gói khung âm thanh Opus PT=113 vào gói tin RTP 12-byte chuẩn RFC 3550."""
    b0 = 0x80  # Version 2, P=0, X=0, CC=0
    b1 = (0x80 if marker else 0x00) | (payload_type & 0x7F)
    header = struct.pack(
        "!BBHII",
        b0,
        b1,
        seq & 0xFFFF,
        timestamp & 0xFFFFFFFF,
        ssrc & 0xFFFFFFFF,
    )
    return header + payload


def parse_rtp_packet(packet: bytes) -> Optional[Dict[str, Any]]:
    """Bóc tách gói tin RTP 12-byte nhận từ máy chủ Zalo Relay."""
    if not packet or len(packet) < 12:
        return None
    b0, b1, seq, ts, ssrc = struct.unpack("!BBHII", packet[:12])
    version = (b0 >> 6) & 0x03
    if version != 2:
        return None
    cc = b0 & 0x0F
    extension = bool((b0 >> 4) & 0x01)
    marker = bool((b1 >> 7) & 0x01)
    payload_type = b1 & 0x7F

    offset = 12 + (cc * 4)
    if len(packet) < offset:
        return None
    if extension:
        if len(packet) < offset + 4:
            return None
        _, ext_len_words = struct.unpack("!HH", packet[offset : offset + 4])
        offset += 4 + (ext_len_words * 4)
        if len(packet) < offset:
            return None

    end = len(packet)
    if b0 & 0x20:
        padding_size = packet[-1]
        if padding_size == 0 or padding_size > end - offset:
            return None
        end -= padding_size

    return {
        "version": version,
        "marker": marker,
        "payload_type": payload_type,
        "seq": seq,
        "timestamp": ts,
        "ssrc": ssrc,
        "payload": packet[offset:end],
    }


# ── RFC 5389 STUN Binding Discovery (0-dependency) ───────────────────────────

_STUN_MAGIC_COOKIE = 0x2112A442


def _build_stun_binding_request() -> Tuple[bytes, bytes]:
    tx_id = os.urandom(12)
    header = struct.pack("!HHI12s", 0x0001, 0, _STUN_MAGIC_COOKIE, tx_id)
    return header, tx_id


def _parse_stun_binding_response(data: bytes, expected_tx_id: bytes) -> Optional[Tuple[str, int]]:
    if not data or len(data) < 20:
        return None
    msg_type, msg_len, cookie, tx_id = struct.unpack("!HHI12s", data[:20])
    if msg_type != 0x0101 or cookie != _STUN_MAGIC_COOKIE or tx_id != expected_tx_id:
        return None
    pos = 20
    end = min(len(data), 20 + msg_len)
    while pos + 4 <= end:
        attr_type, attr_len = struct.unpack("!HH", data[pos : pos + 4])
        val = data[pos + 4 : pos + 4 + attr_len]
        # 0x0020: XOR-MAPPED-ADDRESS, 0x0001: MAPPED-ADDRESS
        if attr_type == 0x0020 and len(val) >= 8:
            family = val[1]
            if family == 0x01:  # IPv4
                xport = struct.unpack("!H", val[2:4])[0] ^ (_STUN_MAGIC_COOKIE >> 16)
                xip = struct.unpack("!I", val[4:8])[0] ^ _STUN_MAGIC_COOKIE
                ip_str = socket.inet_ntoa(struct.pack("!I", xip))
                return ip_str, int(xport)
        elif attr_type == 0x0001 and len(val) >= 8:
            family = val[1]
            if family == 0x01:
                port = struct.unpack("!H", val[2:4])[0]
                ip_str = socket.inet_ntoa(val[4:8])
                return ip_str, int(port)
        padded_len = (attr_len + 3) & ~3
        pos += 4 + padded_len
    return None


def _parse_stun_binding_request(data: bytes) -> Optional[bytes]:
    """Nhận diện RFC 5389 STUN Binding Request (0x0001) để phản hồi ICE/P2P từ máy khách."""
    if not data or len(data) < 20:
        return None
    msg_type, _msg_len, cookie, tx_id = struct.unpack("!HHI12s", data[:20])
    if msg_type == 0x0001 and cookie == _STUN_MAGIC_COOKIE:
        return tx_id
    return None


def _build_stun_binding_response(tx_id: bytes, peer_ip: str, peer_port: int) -> bytes:
    """Đóng gói RFC 5389 STUN Binding Success Response (0x0101) kèm XOR-MAPPED-ADDRESS."""
    try:
        ip_int = struct.unpack("!I", socket.inet_aton(peer_ip))[0]
    except OSError:
        ip_int = struct.unpack("!I", socket.inet_aton("127.0.0.1"))[0]
    xport = (int(peer_port) & 0xFFFF) ^ (_STUN_MAGIC_COOKIE >> 16)
    xip = ip_int ^ _STUN_MAGIC_COOKIE
    attr = struct.pack("!HHBBHI", 0x0020, 8, 0, 0x01, xport, xip)
    header = struct.pack("!HHI12s", 0x0101, len(attr), _STUN_MAGIC_COOKIE, tx_id[:12].ljust(12, b"\x00"))
    return header + attr


class _ZaloRtpDatagramProtocol(asyncio.DatagramProtocol):
    def __init__(self, session: "ZaloCallSession") -> None:
        self.session = session
        self.transport: Optional[asyncio.DatagramTransport] = None
        self.stun_waiter: Optional[Tuple[bytes, asyncio.Future]] = None
        self._logged_first_rx_rtp: bool = False
        self._logged_unknown_rx_count: int = 0

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport  # type: ignore[assignment]

    def datagram_received(self, data: bytes, addr: Tuple[str, int]) -> None:
        # Kiểm tra nếu là gói phản hồi STUN của chính socket lúc khởi tạo
        if self.stun_waiter is not None:
            tx_id, fut = self.stun_waiter
            if not fut.done():
                parsed_stun = _parse_stun_binding_response(data, tx_id)
                if parsed_stun:
                    fut.set_result(parsed_stun)
                    return

        # Phản hồi STUN Binding Request từ máy khách để thông lỗ NAT P2P (ICE)
        peer_stun_tx = _parse_stun_binding_request(data)
        if peer_stun_tx is not None and self.transport is not None:
            try:
                self.transport.sendto(_build_stun_binding_response(peer_stun_tx, addr[0], addr[1]), addr)
                if not self.session.p2p_target:
                    self.session.p2p_target = addr
            except Exception:
                pass
            return

        allowed_sources = set(self.session.relay_servers)
        if self.session.remote_rtp_addr:
            allowed_sources.add(self.session.remote_rtp_addr)
        if self.session.p2p_target:
            allowed_sources.add(self.session.p2p_target)
        same_p2p_ip = bool(self.session.p2p_target and addr[0] == self.session.p2p_target[0])
        if addr not in allowed_sources and not same_p2p_ip:
            return

        # Kiểm tra gói tin ZrtcPacket từ Media Relay (:4200)
        zrtc = parse_zrtc_packet(data)
        if zrtc is not None and zrtc.get("msg_type") in (1, 2):
            if zrtc.get("msg_type") == 2 and zrtc.get("cmd") in (11, 12):
                if zrtc.get("res") == 0 and zrtc.get("token"):
                    tok = int(zrtc["token"]) & 0xFFFFFFFF
                    self.session.zrtc_ready_servers[addr] = tok
                    pub_addr = str(zrtc.get("public_addr") or "").strip()
                    if pub_addr and not self.session.zrtc_public_addr:
                        self.session.zrtc_public_addr = pub_addr
                    if not self.session.zrtc_token or self.session.remote_rtp_addr == addr:
                        self.session.zrtc_token = tok
                        self.session.zrtc_selected_server = addr
                        self.session.remote_rtp_addr = addr
                    self.session.notify_init_zrtp()
                    logger.info(
                        f"[ZRTC-INIT] Received InitZRTP token={tok:#x} from={addr} "
                        f"public_addr={pub_addr!r} for session={self.session.session_id}"
                    )
                else:
                    logger.warning(
                        f"[ZRTC-INIT] Relay returned error from={addr} cmd={zrtc.get('cmd')} "
                        f"sub_cmd={zrtc.get('sub_cmd')} res={zrtc.get('res')} session={self.session.session_id}"
                    )
            return

        # msgType=5 là Audio RTCP -> bỏ qua không giải mã Opus
        if zrtc is not None and zrtc.get("msg_type") == 5:
            return

        # msgType=13/14 là Video RTP, msgType=15 là Video RTCP:
        # - Với Audio Call (call_type == 1): bỏ qua 100% như cũ (KHÔNG đụng packets_received hay luồng thoại).
        # - Với Video Call (call_type in (2, 3)): định tuyến sang Video Engine độc lập (zalo_video_codec.py).
        if zrtc is not None and zrtc.get("msg_type") in (13, 14, 15):
            if self.session.is_video_call and zrtc.get("rtp_payload"):
                mt_vid = zrtc["msg_type"]
                if mt_vid == 15:
                    self.session.handle_incoming_video_rtcp(zrtc["rtp_payload"])
                else:
                    parsed_vid = parse_rtp_packet(zrtc["rtp_payload"])
                    if parsed_vid and parsed_vid["payload"]:
                        if (
                            self.session.status == "ringing"
                            and self.session.direction != "inbound"
                            and parsed_vid["ssrc"] != self.session.ssrc
                        ):
                            asyncio.create_task(_promote_connected_from_media(self.session))
                        self.session.handle_incoming_video_rtp(parsed_vid)
            return

        # Relay -> Client Audio RTP mang msgType=4 (1-byte header); Client/Loopback có thể mang msgType=3 (5-byte header)
        rtp_bytes = (
            zrtc["rtp_payload"]
            if (zrtc is not None and zrtc.get("msg_type") in (3, 4) and zrtc.get("rtp_payload"))
            else data
        )

        # Transport/STUN/RTCP replies are not evidence that the callee answered.
        parsed = parse_rtp_packet(rtp_bytes)
        if parsed and self.session.is_video_call and parsed["payload_type"] in (97, 98, 100) and parsed["payload"]:
            self.session.handle_incoming_video_rtp(parsed)
            return
        if not parsed or parsed["payload_type"] not in (111, 112, 113) or not parsed["payload"]:
            if self.session.status == "connected" and self._logged_unknown_rx_count < 3:
                self._logged_unknown_rx_count += 1
                logger.info(
                    f"[VOIP-RX-SKIP] Ignored UDP from={addr} len={len(data)} "
                    f"mt={data[0] if data else -1} head={data[:16].hex()} session={self.session.session_id}"
                )
            return
        if parsed["ssrc"] == self.session.ssrc:
            return  # Ignore our own RTP reflected by the relay.

        if self.session.status in ("dialing", "ringing", "connected") and len(rtp_bytes) >= 12:
            self.session.packets_received += 1
            if self.session.warning and "Chưa nhận được tín hiệu âm thanh" in self.session.warning:
                self.session.warning = None
                asyncio.create_task(
                    self.session.broadcast_json({"type": "call_state", "session": self.session.to_dict(), **self.session.to_dict()})
                )
            if not self.session.remote_rtp_addr and addr in self.session.relay_servers:
                self.session.remote_rtp_addr = addr
            if self.session.status == "ringing" and self.session.direction != "inbound":
                asyncio.create_task(_promote_connected_from_media(self.session))

            pcm_audio = self.session.decode_rx_opus(parsed["payload"])
            if not self._logged_first_rx_rtp:
                self._logged_first_rx_rtp = True
                logger.info(
                    f"[VOIP-RX] First audio RTP received: session={self.session.session_id} from={addr} "
                    f"zrtc_mt={zrtc.get('msg_type') if zrtc else 'raw'} pt={parsed['payload_type']} "
                    f"ssrc={parsed['ssrc']} opus_len={len(parsed['payload'])} pcm_len={len(pcm_audio)} "
                    f"ws_clients={len(self.session.ws_clients)}"
                )
            if pcm_audio:
                asyncio.create_task(self.session.broadcast_audio_to_browsers(pcm_audio))


# ── Active Call Session Model ─────────────────────────────────────────────────

@dataclass
class ZaloCallSession:
    session_id: str
    account_id: str
    call_id: int
    callee_id: str
    conversation_id: str = ""
    customer_name: str = ""
    phone_number: str = ""
    call_type: int = 1
    direction: str = "outbound"  # outbound | inbound
    caller_avatar: Optional[str] = None
    status: str = "dialing"  # dialing | ringing | connected | ended | cancelled | rejected | busy | failed
    started_at: float = field(default_factory=time.time)
    connected_at: Optional[float] = None
    ended_at: Optional[float] = None
    local_rtp_address: str = "0.0.0.0:0"
    local_rtcp_address: str = "0.0.0.0:0"
    remote_rtp_addr: Optional[Tuple[str, int]] = None
    relay_servers: List[Tuple[str, int]] = field(default_factory=list)
    signaling_data: Dict[str, Any] = field(default_factory=dict)
    warning: Optional[str] = None
    source_post_id: Optional[str] = None
    source_platform: str = "zalo"
    caller_email: Optional[str] = None
    caller_user_id: Optional[str] = None
    caller_name: Optional[str] = None
    kpi_recorded: bool = False
    kpi_attempts: int = 0
    kpi_result_code: Optional[str] = None

    # RTP / ZRTC Worker state
    ssrc: int = field(default_factory=lambda: random.randint(100000, 0x7FFFFFFF))
    seq: int = 0
    rtp_timestamp: int = 0
    packets_sent: int = 0
    packets_received: int = 0
    zalo_from_id: int = 0
    zalo_to_id: int = 0
    zrtc_token: int = 0
    zrtc_public_addr: str = ""
    zrtc_selected_server: Optional[Tuple[str, int]] = None
    zrtc_ready_servers: Dict[Tuple[str, int], int] = field(default_factory=dict)
    echo_seq: int = 0
    last_browser_audio_at: float = 0.0
    zrtc_worker_id: Optional[str] = None
    udp_transport: Optional[asyncio.DatagramTransport] = None
    ws_clients: Set[WebSocket] = field(default_factory=set)
    p2p_target: Optional[Tuple[str, int]] = None
    _init_zrtp_event: Optional[asyncio.Event] = field(default=None, repr=False, compare=False)
    _pcm_tx_buffer: bytearray = field(default_factory=bytearray, repr=False, compare=False)
    _opus_codec: _ZaloOpusCodec = field(default_factory=_ZaloOpusCodec, repr=False, compare=False)
    _video_bridge: Optional[Any] = field(default=None, repr=False, compare=False)

    @property
    def is_video_call(self) -> bool:
        return int(self.call_type or 1) in (2, 3)

    def _get_or_create_video_bridge(self) -> Optional[Any]:
        """Khởi tạo lười Video Engine (chỉ chạy cho call_type in (2, 3); Audio Call luôn trả None)."""
        if not self.is_video_call:
            return None
        if self._video_bridge is None:
            from app.modules.all_platform.zalo.services.zalo_video_codec import ZaloVideoSessionBridge

            def _send_video_udp(zrtc_pkt: bytes, raw_pkt: bytes) -> None:
                if not self.udp_transport:
                    return
                if self.remote_rtp_addr:
                    try:
                        self.udp_transport.sendto(zrtc_pkt, self.remote_rtp_addr)
                    except Exception:
                        pass
                if self.p2p_target and self.p2p_target != self.remote_rtp_addr:
                    try:
                        self.udp_transport.sendto(raw_pkt, self.p2p_target)
                    except Exception:
                        pass

            self._video_bridge = ZaloVideoSessionBridge(
                session_id=self.session_id,
                send_udp_cb=_send_video_udp,
                broadcast_browser_cb=self.broadcast_audio_to_browsers,
                get_ssrc_cb=lambda: self.ssrc,
                get_token_cb=lambda: self.zrtc_token or self.zalo_from_id,
                packet_mode=2,
            )
        return self._video_bridge

    def send_video_from_browser(self, jpeg_bytes: bytes) -> None:
        if self.status != "connected" or not self.is_video_call or not jpeg_bytes:
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is not None:
            bridge.enqueue_browser_jpeg(jpeg_bytes)

    def set_video_camera_muted(self, muted: bool) -> None:
        if not self.is_video_call:
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is not None:
            bridge.set_camera_muted(muted)

    def request_remote_video_keyframe(self) -> None:
        if not self.is_video_call:
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is not None:
            bridge.send_pli_if_needed(force=True)

    def handle_incoming_video_rtp(self, parsed_rtp: Dict[str, Any]) -> None:
        if not self.is_video_call or self.status not in ("dialing", "ringing", "connected"):
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is not None:
            bridge.handle_incoming_video_rtp(
                payload_type=int(parsed_rtp.get("payload_type") or 0),
                seq=int(parsed_rtp.get("seq") or 0),
                timestamp=int(parsed_rtp.get("timestamp") or 0),
                ssrc=int(parsed_rtp.get("ssrc") or 0),
                marker=bool(parsed_rtp.get("marker")),
                payload=parsed_rtp.get("payload") or b"",
            )

    def handle_incoming_video_rtcp(self, rtcp_bytes: bytes) -> None:
        if not self.is_video_call or self.status not in ("dialing", "ringing", "connected"):
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is not None:
            bridge.handle_incoming_video_rtcp(rtcp_bytes)

    def tick_video_keepalive(self, tick_idx: int) -> None:
        """Nhịp Video RTCP SR+RR mỗi 1.0s (5 tick) + PLI xin IDR + khung giữ nhịp khi tắt/thiếu webcam."""
        if not self.is_video_call or self.status != "connected":
            return
        bridge = self._get_or_create_video_bridge()
        if bridge is None:
            return
        if bridge.video_rtcp_sent == 0 or tick_idx % 5 == 0:
            bridge.send_video_rtcp_sr_rr()
            bridge.send_pli_if_needed(force=False)
        if bridge.video_frames_sent == 0 or tick_idx % 3 == 0:
            bridge.send_placeholder_if_idle()

    def notify_init_zrtp(self) -> None:
        if self._init_zrtp_event is not None and not self._init_zrtp_event.is_set():
            self._init_zrtp_event.set()

    def decode_rx_opus(self, opus_payload: bytes) -> bytes:
        return self._opus_codec.decode_opus_to_pcm16(opus_payload)

    @property
    def zalo_sess_id(self) -> str:
        req_res = self.signaling_data.get("requestcall_result") or {}
        if isinstance(req_res, dict):
            s = req_res.get("sessId") or req_res.get("session")
            if s:
                return str(s)
        s2 = self.signaling_data.get("session")
        if s2:
            return str(s2)
        return str(self.call_id)

    @property
    def duration_sec(self) -> int:
        if self.connected_at is None:
            return 0
        end_ref = self.ended_at or time.time()
        return max(0, int(round(end_ref - self.connected_at)))

    def to_dict(self) -> Dict[str, Any]:
        parsed_local = _parse_host_port(self.local_rtp_address)
        public_ip = parsed_local[0] if parsed_local else None
        rtp_port = parsed_local[1] if parsed_local else 0
        vstats = self._video_bridge.stats_dict() if self._video_bridge is not None else {}
        return {
            "session_id": self.session_id,
            "account_id": self.account_id,
            "call_id": self.call_id,
            "callee_id": self.callee_id,
            "conversation_id": self.conversation_id or self.callee_id,
            "customer_name": self.customer_name,
            "caller_avatar": self.caller_avatar,
            "phone_number": self.phone_number,
            "call_type": self.call_type,
            "direction": self.direction,
            "status": self.status,
            "codec": "Opus/H264" if self.is_video_call else "Opus/PCM16",
            "rtp_port": rtp_port,
            "public_ip": public_ip,
            "public_port": rtp_port or None,
            "relay_host": self.remote_rtp_addr[0] if self.remote_rtp_addr else None,
            "relay_port": self.remote_rtp_addr[1] if self.remote_rtp_addr else None,
            "created_at_ms": int(self.started_at * 1000),
            "started_at": int(self.started_at * 1000),
            "connected_at": int(self.connected_at * 1000) if self.connected_at else None,
            "connected_at_ms": int(self.connected_at * 1000) if self.connected_at else None,
            "ended_at": int(self.ended_at * 1000) if self.ended_at else None,
            "ended_at_ms": int(self.ended_at * 1000) if self.ended_at else None,
            "duration_sec": self.duration_sec,
            "local_rtp_address": self.local_rtp_address,
            "remote_rtp_address": (
                f"{self.remote_rtp_addr[0]}:{self.remote_rtp_addr[1]}"
                if self.remote_rtp_addr
                else None
            ),
            "p2p_target": (
                f"{self.p2p_target[0]}:{self.p2p_target[1]}"
                if self.p2p_target
                else None
            ),
            "packets_sent": self.packets_sent,
            "packets_received": self.packets_received,
            "video_packets_sent": int(vstats.get("video_packets_sent") or 0),
            "video_packets_received": int(vstats.get("video_packets_received") or 0),
            "video_frames_sent": int(vstats.get("video_frames_sent") or 0),
            "video_frames_received": int(vstats.get("video_frames_received") or 0),
            "camera_muted": bool(vstats.get("camera_muted", False)),
            "zrtc_worker_id": self.zrtc_worker_id,
            "zrtc_worker_connected": bool(self.zrtc_worker_id and self.zrtc_worker_id in _ZRTC_WORKERS) or is_zrtc_worker_connected(),
            "kpi_recorded": self.kpi_recorded,
            "kpi_attempts": self.kpi_attempts,
            "kpi_result_code": self.kpi_result_code,
            "warning": self.warning,
            "error": self.warning,
        }

    async def broadcast_json(self, event: Dict[str, Any]) -> None:
        dead: List[WebSocket] = []
        text = json.dumps(event, ensure_ascii=False)
        for ws in list(self.ws_clients):
            try:
                await ws.send_text(text)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    async def broadcast_audio_to_browsers(self, pcm_or_opus_bytes: bytes) -> None:
        dead: List[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_bytes(pcm_or_opus_bytes)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    def _send_encoded_rtp_frame(self, encoded_payload: bytes, payload_type: int = OPUS_PAYLOAD_TYPE) -> None:
        self.seq = (self.seq + 1) & 0xFFFF
        self.rtp_timestamp = (self.rtp_timestamp + OPUS_TIMESTAMP_STEP) & 0xFFFFFFFF
        self.packets_sent += 1
        if self.udp_transport and (self.remote_rtp_addr or self.p2p_target):
            pkt = build_rtp_packet(
                encoded_payload,
                seq=self.seq,
                timestamp=self.rtp_timestamp,
                ssrc=self.ssrc,
                payload_type=payload_type,
            )
            if self.remote_rtp_addr:
                try:
                    zrtc_pkt = wrap_zrtc_audio_rtp_packet(pkt, self.zrtc_token or self.zalo_from_id)
                    self.udp_transport.sendto(zrtc_pkt, self.remote_rtp_addr)
                except Exception as exc:
                    logger.debug(f"UDP RTP sendto failed for session={self.session_id}: {exc}")
            if self.p2p_target:
                try:
                    self.udp_transport.sendto(pkt, self.p2p_target)
                except Exception as exc:
                    logger.debug(f"UDP RTP sendto P2P failed for session={self.session_id}: {exc}")

    def send_audio_from_browser(self, audio_frame: bytes, payload_type: int = OPUS_PAYLOAD_TYPE) -> None:
        """Nhận khung âm thanh PCM16 16kHz (hoặc Opus) từ trình duyệt Sale -> nén Opus PT=112 20ms và đẩy qua UDP RTP."""
        if self.status != "connected":
            return
        if self.zrtc_worker_id and self.zrtc_worker_id in _ZRTC_WORKERS and audio_frame:
            self.seq = (self.seq + 1) & 0xFFFF
            self.rtp_timestamp = (self.rtp_timestamp + OPUS_TIMESTAMP_STEP) & 0xFFFFFFFF
            self.packets_sent += 1
            _schedule_zrtc_worker_audio(self.zrtc_worker_id, self.session_id, audio_frame)
            return
        if not audio_frame or audio_frame == OPUS_SILENCE_FRAME or payload_type != OPUS_PAYLOAD_TYPE:
            self._send_encoded_rtp_frame(audio_frame or OPUS_SILENCE_FRAME, payload_type=payload_type)
            return
        # Với khung PCM16 16kHz từ trình duyệt (>= 640B), gom thành từng chunk 20ms (640B = 320 samples) và encode libopus
        if len(audio_frame) >= PCM16_16K_20MS_BYTES:
            self.last_browser_audio_at = time.time()
            self._pcm_tx_buffer.extend(audio_frame)
            while len(self._pcm_tx_buffer) >= PCM16_16K_20MS_BYTES:
                pcm_chunk = bytes(self._pcm_tx_buffer[:PCM16_16K_20MS_BYTES])
                del self._pcm_tx_buffer[:PCM16_16K_20MS_BYTES]
                opus_payload = self._opus_codec.encode_pcm16_frame(pcm_chunk)
                self._send_encoded_rtp_frame(opus_payload, payload_type=payload_type)
            return
        # Tương thích test/những gói nhỏ đơn lẻ (< 640B)
        self._send_encoded_rtp_frame(audio_frame, payload_type=payload_type)

    def close_media(self, *, send_zrtc_end: bool = True) -> None:
        if self._video_bridge is not None:
            try:
                self._video_bridge.close()
            except Exception:
                pass
            self._video_bridge = None
        if self.udp_transport is not None:
            if send_zrtc_end and self.remote_rtp_addr and self.zalo_from_id and self.zrtc_token:
                try:
                    end_pkt = build_zrtc_end_call_packet(
                        self.call_id,
                        self.zalo_from_id,
                        self.zrtc_token,
                        sub_cmd=0,
                    )
                    self.udp_transport.sendto(end_pkt, self.remote_rtp_addr)
                except Exception:
                    pass
            try:
                self.udp_transport.close()
            except Exception:
                pass
            self.udp_transport = None


# ── In-Memory Registry ────────────────────────────────────────────────────────

_CALL_SESSIONS: Dict[str, ZaloCallSession] = {}


# ── ZRTC Media Worker Hub (Hướng A: Server-Side Native ZRTC Bridge) ──────────

@dataclass
class _ZrtcWorkerConn:
    worker_id: str
    ws: WebSocket
    connected_at: float = field(default_factory=time.time)
    last_seen_at: float = field(default_factory=time.time)
    capabilities: Dict[str, Any] = field(default_factory=dict)
    pending_rpcs: Dict[str, asyncio.Future] = field(default_factory=dict)


_ZRTC_WORKERS: Dict[str, _ZrtcWorkerConn] = {}


def is_zrtc_worker_connected() -> bool:
    return len(_ZRTC_WORKERS) > 0


def get_active_zrtc_worker() -> Optional[_ZrtcWorkerConn]:
    if not _ZRTC_WORKERS:
        return None
    # Chọn worker hoạt động gần nhất
    return max(_ZRTC_WORKERS.values(), key=lambda w: w.last_seen_at)


def register_zrtc_worker(worker_id: str, ws: WebSocket, capabilities: Optional[Dict[str, Any]] = None) -> _ZrtcWorkerConn:
    conn = _ZrtcWorkerConn(
        worker_id=worker_id,
        ws=ws,
        capabilities=capabilities or {},
    )
    _ZRTC_WORKERS[worker_id] = conn
    logger.info(f"[ZRTC-WORKER] Registered worker={worker_id} total={len(_ZRTC_WORKERS)}")
    return conn


def unregister_zrtc_worker(worker_id: str) -> None:
    conn = _ZRTC_WORKERS.pop(worker_id, None)
    if conn:
        for fut in conn.pending_rpcs.values():
            if not fut.done():
                fut.set_exception(RuntimeError("ZRTC worker disconnected"))
        conn.pending_rpcs.clear()
        logger.info(f"[ZRTC-WORKER] Unregistered worker={worker_id} remaining={len(_ZRTC_WORKERS)}")


def _schedule_zrtc_worker_audio(worker_id: str, session_id: str, pcm_bytes: bytes) -> None:
    conn = _ZRTC_WORKERS.get(worker_id)
    if not conn:
        return
    sid_b = session_id.encode("utf-8")[:255]
    frame = b"ZPCM" + bytes([len(sid_b)]) + sid_b + pcm_bytes

    async def _send() -> None:
        try:
            await conn.ws.send_bytes(frame)
        except Exception:
            pass

    try:
        asyncio.get_running_loop().create_task(_send())
    except RuntimeError:
        pass


async def dispatch_zrtc_worker_rpc(
    worker_id: str,
    msg_type: str,
    payload: Dict[str, Any],
    timeout_sec: float = 6.0,
) -> Dict[str, Any]:
    conn = _ZRTC_WORKERS.get(worker_id)
    if not conn:
        raise RuntimeError(f"ZRTC worker {worker_id} is not connected")
    req_id = f"rpc_{uuid.uuid4().hex[:12]}"
    loop = asyncio.get_running_loop()
    fut: asyncio.Future = loop.create_future()
    conn.pending_rpcs[req_id] = fut
    try:
        await conn.ws.send_text(json.dumps({"type": msg_type, "req_id": req_id, **payload}, ensure_ascii=False))
        return await asyncio.wait_for(fut, timeout=timeout_sec)
    finally:
        conn.pending_rpcs.pop(req_id, None)


async def notify_zrtc_worker_event(worker_id: Optional[str], msg_type: str, payload: Dict[str, Any]) -> None:
    if not worker_id:
        return
    conn = _ZRTC_WORKERS.get(worker_id)
    if not conn:
        return
    try:
        await conn.ws.send_text(json.dumps({"type": msg_type, **payload}, ensure_ascii=False))
    except Exception as exc:
        logger.debug(f"[ZRTC-WORKER] Failed to send {msg_type} to worker={worker_id}: {exc}")


async def handle_zrtc_worker_text(worker_id: str, text: str) -> None:
    conn = _ZRTC_WORKERS.get(worker_id)
    if not conn:
        return
    conn.last_seen_at = time.time()
    try:
        data = json.loads(text)
    except Exception:
        return
    msg_type = str(data.get("type") or "").lower()
    if msg_type == "ping":
        try:
            await conn.ws.send_text(json.dumps({"type": "pong", "ts": int(time.time() * 1000)}))
        except Exception:
            pass
        return
    if msg_type == "rpc_result":
        req_id = str(data.get("req_id") or "")
        fut = conn.pending_rpcs.get(req_id)
        if fut and not fut.done():
            fut.set_result(data)
        return
    if msg_type == "worker_call_event":
        sid = str(data.get("session_id") or "")
        session = _CALL_SESSIONS.get(sid)
        if not session:
            return
        ev = str(data.get("event") or "").lower()
        detail = data.get("detail")
        if detail:
            session.warning = str(detail)
        if ev in ("ended", "failed", "rejected") and session.status in ("dialing", "ringing", "connected"):
            session.status = ev
            session.ended_at = time.time()
            session.close_media()
            await _record_session_kpi_and_history(session)
        await session.broadcast_json({"type": "call_state", "session": session.to_dict(), **session.to_dict()})


async def handle_zrtc_worker_binary(worker_id: str, frame: bytes) -> None:
    conn = _ZRTC_WORKERS.get(worker_id)
    if conn:
        conn.last_seen_at = time.time()
    if not frame or len(frame) < 6 or frame[:4] != b"ZPCM":
        return
    sid_len = frame[4]
    if len(frame) < 5 + sid_len:
        return
    sid = frame[5 : 5 + sid_len].decode("utf-8", errors="ignore")
    pcm = frame[5 + sid_len :]
    session = _CALL_SESSIONS.get(sid)
    if not session or not pcm or session.status not in ("ringing", "connected"):
        return
    session.packets_received += 1
    await session.broadcast_audio_to_browsers(pcm)


async def _media_watchdog_loop(session: ZaloCallSession) -> None:
    """Kiểm tra sau 5 giây kể từ khi connected: nếu 0 gói audio nhận về, cập nhật cảnh báo nhẹ."""
    await asyncio.sleep(5.0)
    if session.status != "connected":
        return
    if session.packets_received == 0 and not (session.zrtc_worker_id and session.zrtc_worker_id in _ZRTC_WORKERS):
        session.warning = (
            "Chưa nhận được tín hiệu âm thanh từ máy khách qua Relay Zalo. "
            "Đang tiếp tục giữ thông luồng UDP RTP."
        )
        await session.broadcast_json({"type": "call_state", "session": session.to_dict(), **session.to_dict()})


def get_call_session(session_id: str) -> Optional[ZaloCallSession]:
    return _CALL_SESSIONS.get(session_id)


def _parse_host_port(addr_str: Any) -> Optional[Tuple[str, int]]:
    if not addr_str or not isinstance(addr_str, str):
        return None
    raw = addr_str.strip()
    sep = "|" if ("|" in raw and ":" not in raw) else (":" if ":" in raw else "")
    if not sep:
        return None
    host, _, port_s = raw.rpartition(sep)
    host = host.strip()
    if not host or host == "0.0.0.0":
        return None
    try:
        port = int(port_s.strip())
        if 1 <= port <= 65535:
            return host, port
    except ValueError:
        pass
    return None


async def _allocate_rtp_udp_endpoint(session: ZaloCallSession) -> Tuple[str, str]:
    """Mở cổng UDP cho RTP và tự động khám phá IP:Port public qua STUN."""
    loop = asyncio.get_running_loop()
    protocol = _ZaloRtpDatagramProtocol(session)
    transport, _ = await loop.create_datagram_endpoint(
        lambda: protocol,
        local_addr=("0.0.0.0", 0),
    )
    session.udp_transport = transport  # type: ignore[assignment]
    sock = transport.get_extra_info("socket")
    local_port = sock.getsockname()[1] if sock else 50000

    public_ip = "127.0.0.1"
    public_port = local_port
    try:
        stun_req, tx_id = _build_stun_binding_request()
        fut: asyncio.Future = loop.create_future()
        protocol.stun_waiter = (tx_id, fut)
        stun_addr = await loop.run_in_executor(
            None, lambda: socket.gethostbyname("stun.l.google.com")
        )
        transport.sendto(stun_req, (stun_addr, 19302))
        ip_res, port_res = await asyncio.wait_for(fut, timeout=1.0)
        public_ip, public_port = ip_res, port_res
    except Exception:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("8.8.8.8", 80))
                public_ip = s.getsockname()[0]
        except Exception:
            public_ip = "127.0.0.1"
    finally:
        protocol.stun_waiter = None

    rtp_addr = f"{public_ip}:{public_port}"
    rtcp_addr = rtp_addr  # RFC 5761 RTP/RTCP mux trên cùng socket UDP đang mở
    return rtp_addr, rtcp_addr


async def _record_session_kpi_and_history(
    session: ZaloCallSession,
    *,
    result_code: Optional[str] = None,
) -> None:
    """Module 4: Tự động cộng +1 KPI CALL vào post_call_results và lưu lịch sử cuộc gọi."""
    if session.kpi_recorded:
        return
    session.kpi_recorded = True

    resolved_code = result_code or (
        "consulting" if session.duration_sec >= 5 else "noanswer"
    )
    session.kpi_result_code = resolved_code

    target_post_id = (
        (session.source_post_id or "").strip()
        or f"zalo:{session.account_id}:{session.conversation_id or session.callee_id or session.phone_number or 'direct'}"
    )
    target_platform = (
        session.source_platform
        if (session.source_post_id and session.source_platform)
        else "zalo"
    )

    def _sync_upsert_kpi() -> Optional[Dict[str, Any]]:
        from app.modules.all_platform.services.post_call_result_service import (
            update_call_result,
        )
        from app.core.supabase_client import get_supabase_client

        user_id = session.caller_user_id
        if not user_id and session.caller_email:
            try:
                sb = get_supabase_client()
                u_res = (
                    sb.table("app_users")
                    .select("id,name,email")
                    .eq("email", session.caller_email.strip().lower())
                    .limit(1)
                    .execute()
                )
                if u_res.data:
                    user_id = str(u_res.data[0]["id"])
            except Exception:
                pass
        if not user_id:
            return None
        return update_call_result(
            target_post_id,
            {"result_code": resolved_code, "platform": target_platform},
            {"id": user_id, "email": session.caller_email, "name": session.caller_name},
        )

    try:
        kpi_row = await asyncio.to_thread(_sync_upsert_kpi)
        if isinstance(kpi_row, dict):
            session.kpi_attempts = int(kpi_row.get("attempts") or 1)
    except Exception as exc:
        logger.warning(f"Auto KPI call recording failed for session={session.session_id}: {exc}")


_DEFAULT_ZRTC_CODECS_JSON = json.dumps(
    [
        {"dynamicFptime": 0, "frmPtime": 20, "name": "opus/16000/1", "payload": 112},
    ],
    separators=(",", ":"),
)


def _is_valid_ipv4(ip_str: str) -> bool:
    try:
        socket.inet_aton(ip_str)
        return True
    except OSError:
        return False


def _is_private_ipv4(ip_str: str) -> bool:
    try:
        b0, b1, _, _ = socket.inet_aton(ip_str)
    except OSError:
        return False
    return (
        b0 == 10
        or (b0 == 172 and 16 <= b1 <= 31)
        or (b0 == 192 and b1 == 168)
        or (b0 == 100 and 64 <= b1 <= 127)
        or b0 == 127
    )


def _unwrap_zca_signal_data(resp: Any) -> Optional[Dict[str, Any]]:
    """Bóc lớp vỏ {ok, signal_code, response: {callId, data: {...}}} của zca_api_server/zca_call_engine."""
    if not isinstance(resp, dict):
        return None
    inner = resp.get("response")
    if not isinstance(inner, dict):
        return None
    nested = inner.get("data")
    if isinstance(nested, dict):
        merged = dict(nested)
        if "id" not in merged and "callId" not in merged and inner.get("callId") is not None:
            merged["callId"] = inner["callId"]
        return merged
    return inner


def _build_zrtc_extend_data(
    *,
    call_type: int = 1,
    p2p_addrs: Optional[List[Tuple[str, int]]] = None,
    server_items: Optional[List[Dict[str, Any]]] = None,
    remote_rtp_addr: Optional[Tuple[str, int]] = None,
) -> str:
    """Đóng gói extendData chuẩn ZaloCall.exe 416 để máy khách đàm phán ZRTC/codec thành công."""
    p2p_list: List[Dict[str, Any]] = []
    seen_p2p: Set[Tuple[str, int]] = set()
    for ip, port in p2p_addrs or []:
        if not ip or ip in ("0.0.0.0", "127.0.0.1") or port <= 0 or (ip, port) in seen_p2p:
            continue
        if not _is_valid_ipv4(ip):
            continue
        seen_p2p.add((ip, port))
        cand_type = 0 if _is_private_ipv4(ip) else 1
        p2p_list.append({"ip": ip, "port": int(port), "type": cand_type})

    def _make_srv_entry(rtp_s: str, rtcp_s: str, srv: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        entry: Dict[str, Any] = {
            "rtcp": rtcp_s,
            "rtp": rtp_s,
            "tpType": int((srv or {}).get("tpType") or 0),
        }
        rtcp_v6 = str((srv or {}).get("rtcpIPv6") or "").strip()
        rtp_v6 = str((srv or {}).get("rtpIPv6") or "").strip()
        parsed_rtcp = _parse_host_port(rtcp_s)
        parsed_rtp = _parse_host_port(rtp_s)
        if not rtcp_v6 and parsed_rtcp and _is_valid_ipv4(parsed_rtcp[0]):
            rtcp_v6 = f"::FFFF:{parsed_rtcp[0]}:{parsed_rtcp[1]}"
        if not rtp_v6 and parsed_rtp and _is_valid_ipv4(parsed_rtp[0]):
            rtp_v6 = f"::FFFF:{parsed_rtp[0]}:{parsed_rtp[1]}"
        if rtcp_v6:
            entry["rtcpIPv6"] = rtcp_v6
        if rtp_v6:
            entry["rtpIPv6"] = rtp_v6
        return entry

    srv_list: List[Dict[str, Any]] = []
    seen_srv: Set[str] = set()
    for srv in server_items or []:
        if not isinstance(srv, dict):
            continue
        rtp_s = str(srv.get("rtpaddr") or srv.get("rtp") or "").strip()
        rtcp_s = str(srv.get("rtcpaddr") or srv.get("rtcp") or rtp_s).strip()
        if not rtp_s or rtp_s in seen_srv:
            continue
        seen_srv.add(rtp_s)
        srv_list.append(_make_srv_entry(rtp_s, rtcp_s, srv))

    if not srv_list and remote_rtp_addr:
        addr_s = f"{remote_rtp_addr[0]}:{remote_rtp_addr[1]}"
        srv_list.append(_make_srv_entry(addr_s, addr_s))

    return json.dumps(
        {
            "callType": 1 if int(call_type or 1) in (2, 3) else 0,
            "fecTP": 0,
            "gccAudio": 0,
            "gccEarlyCall": 0,
            "gccMode": 0,
            "gccSVLR": 0,
            "newZrtc": 1,
            "p2p": p2p_list,
            "packetMode": 2,
            "platform": 2,
            "sP2P": 0,
            "serverAddr": srv_list,
            "spTcp": 1,
            "srtcp": 0,
            "srtpMode": 0,
            "supportCallBusy": 1,
            "supportHevcDecode": 0,
            "tpType": 0,
            "video": {"codec": [{"name": "h264", "payload": 97}]},
        },
        separators=(",", ":"),
    )


async def _perform_python_init_zrtp(
    session: ZaloCallSession,
    *,
    timeout_sec: float = 1.2,
    target_override: Optional[Tuple[str, int]] = None,
) -> bool:
    """Thực hiện bắt tay InitZRTP (cmd=11 Caller / cmd=12 Callee, sub_cmd=2 — khớp byte-by-byte ZaloCall.exe) trên socket UDP sống của Python."""
    if not session.udp_transport or not session.zalo_from_id:
        return False
    targets: List[Tuple[str, int]] = []
    if target_override:
        targets.append(target_override)
    else:
        if session.remote_rtp_addr:
            targets.append(session.remote_rtp_addr)
        for srv in session.relay_servers[:6]:
            if srv not in targets:
                targets.append(srv)
    if not targets:
        return False

    session._init_zrtp_event = asyncio.Event()
    is_caller = session.direction != "inbound"
    init_sub2 = build_zrtc_init_zrtp_packet(
        session.call_id,
        session.zalo_from_id,
        session.zalo_to_id,
        session.zalo_sess_id,
        is_caller=is_caller,
        sub_cmd=2,
    )
    for srv in targets:
        try:
            session.udp_transport.sendto(init_sub2, srv)
        except Exception:
            pass
    try:
        await asyncio.wait_for(session._init_zrtp_event.wait(), timeout=min(0.5, timeout_sec))
        return bool(session.zrtc_token)
    except asyncio.TimeoutError:
        for srv in targets:
            try:
                session.udp_transport.sendto(init_sub2, srv)
            except Exception:
                pass
        try:
            await asyncio.wait_for(session._init_zrtp_event.wait(), timeout=max(0.25, timeout_sec - 0.5))
        except asyncio.TimeoutError:
            pass
    return bool(session.zrtc_token)


async def _promote_connected_from_media(session: ZaloCallSession) -> None:
    """Chuyển phiên gọi đi sang connected khi thực sự nhận được gói UDP từ Relay (không tự động nhấc máy cho chiều inbound)."""
    if session.status != "ringing" or session.direction == "inbound":
        return
    if session.connected_at is None:
        session.connected_at = time.time()
    session.status = "connected"
    logger.info(
        f"[VOIP-MEDIA] Call connected via Relay UDP packets for session={session.session_id} "
        f"packets_received={session.packets_received}"
    )
    # Gửi 11304 AnswerAck tới Zalo Voice Server để xác nhận khớp kết nối
    try:
        auth = await load_zca_auth(session.account_id)
        if auth and session.callee_id:
            await send_zca_call_signal(
                auth,
                11304,
                {"calleeId": session.callee_id, "callId": session.call_id},
            )
            logger.info(f"[VOIP-MEDIA] 11304 AnswerAck dispatched on media receive for session={session.session_id}")
    except Exception as ack_err:
        logger.debug(f"[VOIP-MEDIA] AnswerAck on media error: {ack_err}")

    await session.broadcast_json({"type": "call_state", "session": session.to_dict(), **session.to_dict()})


def _send_udp_keepalive_tick(
    session: ZaloCallSession,
    *,
    tick_idx: int = 0,
    send_rtp: bool = True,
) -> None:
    """Duy trì kênh ZRTC trên Relay :4200:
    - Giai đoạn ringing (send_rtp=False): chỉ gửi InitZRTP (nếu chưa có token) hoặc Echo (cmd=3).
    - Giai đoạn connected (send_rtp=True): gửi Echo (cmd=3), RTCP SR (msgType=5) và Opus silence RTP (msgType=3) khi rảnh.
    """
    if not session.udp_transport:
        return
    relay_targets: List[Tuple[str, int]] = []
    if session.remote_rtp_addr:
        relay_targets.append(session.remote_rtp_addr)
    for srv in session.relay_servers[:2]:
        if srv not in relay_targets:
            relay_targets.append(srv)
    if not relay_targets and not (session.status == "connected" and session.p2p_target):
        return

    if session.zalo_from_id:
        try:
            if not session.zrtc_token and tick_idx % 5 == 0:
                init_sub2 = build_zrtc_init_zrtp_packet(
                    session.call_id,
                    session.zalo_from_id,
                    session.zalo_to_id,
                    session.zalo_sess_id,
                    is_caller=(session.direction != "inbound"),
                    sub_cmd=2,
                )
                for addr in relay_targets:
                    session.udp_transport.sendto(init_sub2, addr)
            elif session.zrtc_token and tick_idx > 0 and tick_idx % 15 == 0:
                # Gửi ZRTPPing thật (cmd=2, magic=0x01, subCmd=1 từ 0x00894eb3) mỗi 3 giây để giữ kênh NAT/Relay.
                # TUYỆT ĐỐI KHÔNG gửi cmd=3 vì cmd=3 là ZRTPEndCall (hủy phiên Relay ngay lập tức!).
                ping_pkt = build_zrtc_ping_packet(
                    session.zalo_from_id,
                    session.zrtc_token,
                    session.zalo_sess_id,
                )
                for addr in relay_targets[:1] or relay_targets:
                    session.udp_transport.sendto(ping_pkt, addr)
        except Exception as hs_exc:
            logger.debug(f"[VOIP-HANDSHAKE] ZrtcPacket keepalive error: {hs_exc}")

    if session.status == "connected" and tick_idx % 10 == 0 and session.zalo_from_id:
        try:
            rtcp_pkt = wrap_zrtc_audio_rtp_packet(
                build_rtcp_sr_packet(session.ssrc, session.packets_sent),
                session.zrtc_token or session.zalo_from_id,
                is_rtcp=True,
            )
            for addr in relay_targets:
                session.udp_transport.sendto(rtcp_pkt, addr)
        except Exception:
            pass

    if session.status == "connected" and session.is_video_call and session.zalo_from_id:
        try:
            session.tick_video_keepalive(tick_idx)
        except Exception as vid_exc:
            logger.debug(f"[VOIP-VIDEO] keepalive tick error session={session.session_id}: {vid_exc}")

    if not send_rtp:
        return
    if session.status == "connected" and (time.time() - session.last_browser_audio_at) < 0.25:
        return

    session.seq = (session.seq + 1) & 0xFFFF
    session.rtp_timestamp = (session.rtp_timestamp + OPUS_TIMESTAMP_STEP) & 0xFFFFFFFF
    session.packets_sent += 1
    pkt = build_rtp_packet(
        OPUS_SILENCE_FRAME,
        seq=session.seq,
        timestamp=session.rtp_timestamp,
        ssrc=session.ssrc,
        payload_type=OPUS_PAYLOAD_TYPE,
    )
    zrtc_pkt = wrap_zrtc_audio_rtp_packet(pkt, session.zrtc_token or session.zalo_from_id)
    for addr in relay_targets:
        try:
            session.udp_transport.sendto(zrtc_pkt, addr)
        except Exception:
            pass
    if session.status == "connected" and session.p2p_target and session.p2p_target not in relay_targets:
        try:
            session.udp_transport.sendto(pkt, session.p2p_target)
        except Exception:
            pass


async def _auto_answer_ack_loop(session: ZaloCallSession, auth: Dict[str, Any]) -> None:
    """Duy trì lỗ thông NAT UDP & phiên ZRTC xuyên suốt từ lúc đổ chuông tới khi kết thúc đàm thoại."""
    await asyncio.sleep(0.2)

    tick_idx = 0
    while session.status in ("dialing", "ringing", "connected") and tick_idx < 18000:
        is_connected = session.status == "connected"
        _send_udp_keepalive_tick(session, tick_idx=tick_idx, send_rtp=is_connected)
        tick_idx += 1
        await asyncio.sleep(0.2)

    logger.info(f"[NAT-KEEPALIVE] Loop exited for session={session.session_id} status={session.status} ticks={tick_idx}")


async def start_call_session(
    *,
    account_id: str,
    conversation_id: Optional[str] = None,
    callee_id: Optional[str] = None,
    phone_number: Optional[str] = None,
    customer_name: Optional[str] = None,
    call_type: int = 1,
    source_post_id: Optional[str] = None,
    source_platform: Optional[str] = None,
    caller_email: Optional[str] = None,
    caller_user: Optional[Dict[str, Any]] = None,
) -> ZaloCallSession:
    """Khởi tạo phiên gọi Zalo trực tiếp (Hướng 3: 11300 requestcall + 11301 request + UDP RTP)."""
    auth = await load_zca_auth(account_id)
    if not auth:
        raise RuntimeError("Chưa có phiên ZCA hợp lệ. Hãy đăng nhập Zalo qua Chrome Extension trước.")

    logger.info(f"[CALL-START] Initiating direct call: account={account_id} callee={callee_id or conversation_id} phone={phone_number}")

    # Dọn dẹp/hủy các phiên gọi cũ còn treo của cùng tài khoản để tránh Zalo server báo bận / In-Call
    for existing_id, existing_s in list(_CALL_SESSIONS.items()):
        if existing_s.account_id == account_id and existing_s.status in ("dialing", "ringing", "connected"):
            try:
                await cancel_zca_voice_call(
                    auth,
                    to_id=existing_s.callee_id,
                    call_id=existing_s.call_id,
                    call_type=existing_s.call_type,
                )
            except Exception:
                pass
            existing_s.status = "cancelled"
            existing_s.ended_at = time.time()
            existing_s.close_media()

    session_id = f"zcall_{uuid.uuid4().hex[:16]}"
    initial_callee = (callee_id or conversation_id or "").strip()
    session = ZaloCallSession(
        session_id=session_id,
        account_id=account_id,
        call_id=random.randint(10000000, 0x7FFFFFFF),
        callee_id=initial_callee,
        conversation_id=(conversation_id or initial_callee).strip(),
        customer_name=(customer_name or "").strip(),
        phone_number=(phone_number or "").strip(),
        call_type=int(call_type or 1),
        status="dialing",
        source_post_id=source_post_id,
        source_platform=source_platform or "zalo",
        caller_email=caller_email,
        caller_user_id=str(caller_user.get("id")) if isinstance(caller_user, dict) and caller_user.get("id") else None,
        caller_name=str(caller_user.get("name") or "") if isinstance(caller_user, dict) else None,
    )

    if len(_CALL_SESSIONS) > 200:
        oldest = sorted(_CALL_SESSIONS.keys(), key=lambda k: _CALL_SESSIONS[k].started_at)[:50]
        for ok in oldest:
            old_s = _CALL_SESSIONS.pop(ok, None)
            if old_s:
                old_s.close_media()

    _CALL_SESSIONS[session_id] = session

    # Bước 1: Mở UDP RTP/RTCP socket + khám phá IP:Port qua STUN
    try:
        rtp_addr, rtcp_addr = await _allocate_rtp_udp_endpoint(session)
        session.local_rtp_address = rtp_addr
        session.local_rtcp_address = rtcp_addr
    except Exception as udp_exc:
        logger.warning(f"Could not allocate UDP RTP socket ({udp_exc}); continuing with signaling")

    # Bước 2: Phát lệnh 11300 (/api/voicecall/requestcall) -> InitZRTP trên socket UDP sống -> 11301 (/api/voicecall/request)
    try:
        worker_extend_data = ""
        active_worker = get_active_zrtc_worker()
        pre_s1_data: Optional[Dict[str, Any]] = None
        resolved_profile: Optional[Dict[str, Any]] = None
        target_callee = initial_callee

        if (not target_callee or len(target_callee) < 5) and phone_number:
            clean_digits = "".join(ch for ch in str(phone_number) if ch.isdigit())
            if len(clean_digits) >= 9:
                lookup_phone = f"84{clean_digits[1:]}" if clean_digits.startswith("0") else clean_digits
                try:
                    found_u = await find_zca_user_by_phone(auth, lookup_phone)
                    if isinstance(found_u, dict) and found_u.get("uid"):
                        target_callee = str(found_u["uid"]).strip()
                        session.callee_id = target_callee
                        if not session.conversation_id:
                            session.conversation_id = target_callee
                        resolved_profile = {
                            "uid": target_callee,
                            "display_name": found_u.get("display_name") or found_u.get("zalo_name") or clean_digits,
                            "avatar": found_u.get("avatar"),
                        }
                except Exception as lookup_err:
                    logger.debug(f"[CALL-START] Phone lookup fallback needed for {clean_digits}: {lookup_err}")

        if active_worker and target_callee and len(target_callee) >= 5:
            try:
                s1_resp = await send_zca_call_signal(
                    auth,
                    11300,
                    {
                        "calleeId": target_callee,
                        "callId": session.call_id,
                        "codec": _DEFAULT_ZRTC_CODECS_JSON,
                        "typeRequest": session.call_type,
                    },
                )
                unwrapped_s1 = _unwrap_zca_signal_data(s1_resp)
                if isinstance(unwrapped_s1, dict):
                    pre_s1_data = unwrapped_s1
                    if pre_s1_data.get("status") in (None, 0):
                        rpc_res = await dispatch_zrtc_worker_rpc(
                            active_worker.worker_id,
                            "start_call",
                            {
                                "session_id": session.session_id,
                                "call_id": session.call_id,
                                "callee_id": target_callee,
                                "call_type": session.call_type,
                                "s1_data": pre_s1_data,
                            },
                            timeout_sec=6.0,
                        )
                        if rpc_res.get("ok") and rpc_res.get("extend_data"):
                            worker_extend_data = str(rpc_res["extend_data"])
                            session.zrtc_worker_id = active_worker.worker_id
                            logger.info(
                                f"[ZRTC-WORKER] Attached worker={active_worker.worker_id} "
                                f"to session={session.session_id} extendData_len={len(worker_extend_data)}"
                            )
            except Exception as w_exc:
                logger.warning(f"[ZRTC-WORKER] Pre-call attach failed, falling back to native Python ZRTC: {w_exc}")

        if not worker_extend_data and pre_s1_data is None and target_callee and len(target_callee) >= 5:
            try:
                s1_resp = await send_zca_call_signal(
                    auth,
                    11300,
                    {
                        "calleeId": target_callee,
                        "callId": session.call_id,
                        "codec": _DEFAULT_ZRTC_CODECS_JSON,
                        "typeRequest": session.call_type,
                    },
                )
                unwrapped_s1 = _unwrap_zca_signal_data(s1_resp)
                if isinstance(unwrapped_s1, dict):
                    pre_s1_data = unwrapped_s1
            except Exception as s1_exc:
                logger.warning(f"[CALL-START] Direct 11300 failed, using fallback bridge: {s1_exc}")

        if pre_s1_data is not None:
            s1_raw_status = pre_s1_data.get("status")
            is_s1_blocked = s1_raw_status is not None and int(s1_raw_status) != 0
            eff_call_id = int(pre_s1_data.get("id") or pre_s1_data.get("callId") or session.call_id)
            session.call_id = eff_call_id
            if pre_s1_data.get("fromId"):
                session.zalo_from_id = int(pre_s1_data["fromId"]) & 0xFFFFFFFF
                session.ssrc = session.zalo_from_id
            if pre_s1_data.get("toId"):
                session.zalo_to_id = int(pre_s1_data["toId"]) & 0xFFFFFFFF
            relay_rtp = (
                pre_s1_data.get("rtpIP")
                or pre_s1_data.get("rtpAddress")
                or pre_s1_data.get("rtp_address")
                or pre_s1_data.get("relayAddress")
                or "171.244.25.121:4200"
            )
            relay_rtcp = pre_s1_data.get("rtcpIP") or pre_s1_data.get("rtcpAddress") or relay_rtp
            parsed_remote = _parse_host_port(relay_rtp)
            if parsed_remote:
                session.remote_rtp_addr = parsed_remote
            for srv_item in pre_s1_data.get("servers") or []:
                if isinstance(srv_item, dict):
                    srv_addr = _parse_host_port(srv_item.get("rtpaddr") or srv_item.get("rtcpaddr"))
                    if srv_addr and srv_addr not in session.relay_servers:
                        session.relay_servers.append(srv_addr)
            server_sess = pre_s1_data.get("sessId") or pre_s1_data.get("session") or eff_call_id
            session.signaling_data = {"requestcall_result": pre_s1_data, "session": server_sess}

            if is_s1_blocked:
                sig_res = {
                    "ok": True,
                    "call_ok": False,
                    "call_id": eff_call_id,
                    "callee_id": target_callee,
                    "session": server_sess,
                    "call_type": session.call_type,
                    "status": "privacy_blocked" if int(s1_raw_status) == 7 else "rejected",
                    "profile": resolved_profile,
                    "requestcall_result": pre_s1_data,
                    "request_warning": pre_s1_data.get("msg"),
                }
            else:
                effective_extend = worker_extend_data
                if not effective_extend:
                    init_ok = await _perform_python_init_zrtp(session, timeout_sec=1.2)
                    logger.info(
                        f"[CALL-START] Python InitZRTP done: session={session.session_id} ok={init_ok} "
                        f"token={session.zrtc_token:#x} selected={session.zrtc_selected_server} "
                        f"pub={session.zrtc_public_addr!r} from_id={session.zalo_from_id} "
                        f"to_id={session.zalo_to_id} sess_id={server_sess!r}"
                    )
                    if session.zrtc_selected_server:
                        selected_str = f"{session.zrtc_selected_server[0]}:{session.zrtc_selected_server[1]}"
                        relay_rtp = selected_str
                        relay_rtcp = selected_str
                        session.remote_rtp_addr = session.zrtc_selected_server
                    p2p_candidates: List[Tuple[str, int]] = []
                    for raw_cand in (session.zrtc_public_addr, session.local_rtp_address):
                        parsed_cand = _parse_host_port(raw_cand)
                        if parsed_cand and _is_valid_ipv4(parsed_cand[0]) and parsed_cand not in p2p_candidates:
                            p2p_candidates.append(parsed_cand)
                    raw_servers = pre_s1_data.get("servers") or []
                    if session.zrtc_selected_server:
                        selected_str = f"{session.zrtc_selected_server[0]}:{session.zrtc_selected_server[1]}"
                        matched_srvs = [
                            s for s in raw_servers
                            if isinstance(s, dict) and str(s.get("rtpaddr") or s.get("rtp") or "").strip() == selected_str
                        ]
                        chosen_server_items = matched_srvs or [{"rtpaddr": selected_str, "rtcpaddr": selected_str, "tpType": 0}]
                    else:
                        chosen_server_items = raw_servers
                    effective_extend = _build_zrtc_extend_data(
                        call_type=session.call_type,
                        p2p_addrs=p2p_candidates,
                        server_items=chosen_server_items,
                        remote_rtp_addr=session.remote_rtp_addr,
                    )
                s2_resp: Optional[Dict[str, Any]] = None
                s2_data: Optional[Dict[str, Any]] = None
                s2_error: Optional[str] = None
                try:
                    s2_resp = await send_zca_call_signal(
                        auth,
                        11301,
                        {
                            "calleeId": target_callee,
                            "rtcpAddress": relay_rtcp,
                            "rtpAddress": relay_rtp,
                            "codec": _DEFAULT_ZRTC_CODECS_JSON,
                            "extendData": effective_extend,
                            "session": server_sess,
                            "callId": eff_call_id,
                        },
                    )
                    s2_data = _unwrap_zca_signal_data(s2_resp)
                    if isinstance(s2_data, dict) and s2_data.get("status") not in (None, 0):
                        s2_error = str(s2_data.get("msg") or f"11301 rejected (status={s2_data.get('status')})")
                except Exception as s2_exc:
                    s2_error = str(s2_exc)
                    try:
                        await cancel_zca_voice_call(
                            auth,
                            to_id=target_callee,
                            call_id=eff_call_id,
                            call_type=session.call_type,
                        )
                    except Exception:
                        pass
                sig_res = {
                    "ok": True,
                    "call_ok": s2_error is None,
                    "call_id": eff_call_id,
                    "callee_id": target_callee,
                    "session": server_sess,
                    "call_type": session.call_type,
                    "status": "failed" if s2_error else "ringing",
                    "profile": resolved_profile,
                    "rtp_address": relay_rtp,
                    "rtcp_address": relay_rtcp,
                    "relay_servers": pre_s1_data.get("servers") or [],
                    "requestcall_result": pre_s1_data,
                    "request_result": s2_data if s2_data is not None else (s2_resp.get("response") if isinstance(s2_resp, dict) else s2_resp),
                    "request_warning": s2_error,
                }
        else:
            sig_res = await start_zca_voice_call(
                auth,
                callee_id=target_callee,
                phone=phone_number,
                call_id=session.call_id,
                call_type=session.call_type,
                rtp_address=session.local_rtp_address,
                rtcp_address=session.local_rtcp_address,
                codec=_DEFAULT_ZRTC_CODECS_JSON,
                extend_data=worker_extend_data,
            )
        session.signaling_data = sig_res or {}
        if sig_res.get("call_id"):
            session.call_id = int(sig_res["call_id"])
        if sig_res.get("callee_id"):
            session.callee_id = str(sig_res["callee_id"])
            if not session.conversation_id:
                session.conversation_id = session.callee_id
        profile = sig_res.get("profile")
        if isinstance(profile, dict) and profile.get("display_name") and not session.customer_name:
            session.customer_name = str(profile["display_name"])

        req_res = sig_res.get("requestcall_result")
        sig_status = sig_res.get("status")
        raw_status = None
        if sig_res.get("from_id"):
            session.zalo_from_id = int(sig_res["from_id"]) & 0xFFFFFFFF
        if sig_res.get("to_id"):
            session.zalo_to_id = int(sig_res["to_id"]) & 0xFFFFFFFF
        if sig_res.get("zrtc_token"):
            session.zrtc_token = int(sig_res["zrtc_token"]) & 0xFFFFFFFF
        if isinstance(req_res, dict):
            if req_res.get("fromId"):
                session.zalo_from_id = int(req_res["fromId"]) & 0xFFFFFFFF
            if req_res.get("toId"):
                session.zalo_to_id = int(req_res["toId"]) & 0xFFFFFFFF
            remote_candidate = (
                sig_res.get("rtp_address")
                or req_res.get("rtpIP")
                or req_res.get("rtpAddress")
                or req_res.get("rtp_address")
                or req_res.get("relayAddress")
            )
            parsed_remote = _parse_host_port(remote_candidate)
            if parsed_remote and not session.zrtc_selected_server:
                session.remote_rtp_addr = parsed_remote
            for srv_item in req_res.get("servers") or sig_res.get("relay_servers") or []:
                if isinstance(srv_item, dict):
                    srv_addr = _parse_host_port(srv_item.get("rtpaddr") or srv_item.get("rtcpaddr"))
                    if srv_addr and srv_addr not in session.relay_servers:
                        session.relay_servers.append(srv_addr)
            raw_status = req_res.get("status")
        elif sig_res.get("rtp_address"):
            parsed_remote = _parse_host_port(sig_res.get("rtp_address"))
            if parsed_remote:
                session.remote_rtp_addr = parsed_remote

        logger.info(
            f"[CALL-START] Signaling result: session={session.session_id} call_id={session.call_id} "
            f"status={sig_status} raw_status={raw_status} remote_rtp={session.remote_rtp_addr} "
            f"relays={len(session.relay_servers)} warning={sig_res.get('request_warning')}"
        )

        if sig_status == "privacy_blocked" or (raw_status is not None and int(raw_status) == 7):
            session.status = "privacy_blocked"
            session.warning = str(
                sig_res.get("request_warning")
                or (req_res and req_res.get("msg"))
                or "Đối phương hiện không nhận cuộc gọi từ người lạ (hoặc chưa kết bạn trên Zalo)."
            )
            session.ended_at = time.time()
            session.close_media()
        elif sig_status == "rejected" or (raw_status is not None and int(raw_status) != 0):
            session.status = "rejected"
            session.warning = str(
                sig_res.get("request_warning")
                or (req_res and req_res.get("msg"))
                or f"Cuộc gọi bị từ chối từ Zalo (status: {raw_status})."
            )
            session.ended_at = time.time()
            session.close_media()
        elif sig_res.get("ok") is False or sig_res.get("call_ok") is False:
            session.status = "failed"
            session.warning = str(sig_res.get("request_warning") or "Không thể khởi tạo cuộc gọi.")
            session.ended_at = time.time()
            session.close_media()
        else:
            session.status = "ringing"
            if sig_res.get("request_warning"):
                session.warning = str(sig_res["request_warning"])

            # Đảm bảo socket UDP sống của Python đã bắt tay ZrtcPacket InitZRTP (chỉ gửi thêm nếu chưa có token)
            if not session.zrtc_token and session.udp_transport and session.remote_rtp_addr and session.zalo_from_id:
                try:
                    await _perform_python_init_zrtp(session, timeout_sec=0.45)
                except Exception as hs_err:
                    logger.debug(f"[VOIP-HANDSHAKE] Post-11301 ZrtcPacket InitZRTP error: {hs_err}")

            asyncio.create_task(_auto_answer_ack_loop(session, auth))
    except Exception as sig_exc:
        session.warning = str(sig_exc)
        session.status = "failed"
        session.ended_at = time.time()
        session.close_media()

    await session.broadcast_json({"type": "call_state", **session.to_dict()})
    return session


async def perform_call_action(
    session_id: str,
    action: str,
    *,
    result_code: Optional[str] = None,
) -> ZaloCallSession:
    """Thực thi hành động trên phiên gọi đang mở: cancel (11305), end (11306+11311), answer_ack."""
    session = _CALL_SESSIONS.get(session_id)
    if not session:
        raise KeyError(f"Không tìm thấy phiên gọi: {session_id}")

    act = (action or "").strip().lower()
    auth = await load_zca_auth(session.account_id)

    if act == "cancel":
        session.status = "cancelled"
        session.ended_at = time.time()
        session.close_media()
        asyncio.create_task(notify_zrtc_worker_event(session.zrtc_worker_id, "end_call", {"session_id": session.session_id}))
        if auth and session.callee_id:
            try:
                await cancel_zca_voice_call(
                    auth,
                    to_id=session.callee_id,
                    call_id=session.call_id,
                    call_type=session.call_type,
                )
            except Exception as exc:
                session.warning = str(exc)
        await _record_session_kpi_and_history(session, result_code=result_code or "noanswer")

    elif act in ("end", "hangup"):
        session.status = "ended"
        session.ended_at = time.time()
        dur = session.duration_sec
        session.close_media()
        asyncio.create_task(notify_zrtc_worker_event(session.zrtc_worker_id, "end_call", {"session_id": session.session_id}))
        if auth and session.callee_id:
            try:
                await end_zca_voice_call(
                    auth,
                    uid_to=session.callee_id,
                    call_id=session.call_id,
                    duration=dur,
                    status=3,
                    role=2 if session.direction == "inbound" else 1,
                    log_end=True,
                )
            except Exception as exc:
                session.warning = str(exc)
        await _record_session_kpi_and_history(session, result_code=result_code)

    elif act == "accept":
        if session.status in ("ended", "cancelled", "rejected", "busy", "failed"):
            await session.broadcast_json({"type": "call_state", "session": session.to_dict(), **session.to_dict()})
            return session

        if not session.udp_transport:
            try:
                rtp_addr_local, rtcp_addr_local = await _allocate_rtp_udp_endpoint(session)
                session.local_rtp_address = rtp_addr_local
                session.local_rtcp_address = rtcp_addr_local
            except Exception as udp_exc:
                logger.warning(f"[VOIP-INBOUND] Accept UDP alloc failed for session={session.session_id}: {udp_exc}")

        if not session.zrtc_token and session.udp_transport and (session.remote_rtp_addr or session.relay_servers) and session.zalo_from_id:
            try:
                await _perform_python_init_zrtp(session, timeout_sec=0.8)
            except Exception as hs_exc:
                logger.warning(f"[VOIP-INBOUND] Accept InitZRTP failed for session={session.session_id}: {hs_exc}")

        selected_relay = session.zrtc_selected_server or session.remote_rtp_addr
        relay_addr_str = (
            f"{selected_relay[0]}:{selected_relay[1]}"
            if selected_relay
            else session.local_rtp_address
        )
        p2p_candidates: List[Tuple[str, int]] = []
        for raw_cand in (session.zrtc_public_addr, session.local_rtp_address):
            parsed_cand = _parse_host_port(raw_cand)
            if parsed_cand and _is_valid_ipv4(parsed_cand[0]) and parsed_cand not in p2p_candidates:
                p2p_candidates.append(parsed_cand)
        server_items = (
            [{"rtpaddr": relay_addr_str, "rtcpaddr": relay_addr_str, "tpType": 0}]
            if selected_relay
            else []
        )
        extend_data_str = _build_zrtc_extend_data(
            call_type=session.call_type,
            p2p_addrs=p2p_candidates,
            server_items=server_items,
            remote_rtp_addr=selected_relay,
        )

        if auth and session.callee_id:
            session.signaling_data["_web_accepting"] = True
            ans_candidates = [str(session.callee_id).strip()]
            uid_from_fallback = str(session.signaling_data.get("caller_uid_from") or session.zalo_to_id or "").strip()
            if uid_from_fallback and uid_from_fallback != "0" and uid_from_fallback not in ans_candidates:
                ans_candidates.append(uid_from_fallback)
            last_ans_exc: Optional[Exception] = None
            for idx_cand, cand_caller_id in enumerate(ans_candidates):
                try:
                    ans_res = await send_zca_call_signal(
                        auth,
                        11303,
                        {
                            "callerId": cand_caller_id,
                            "callId": session.call_id,
                            "status": 0,
                            "codec": _DEFAULT_ZRTC_CODECS_JSON,
                            "extendData": extend_data_str,
                            "rtpAddress": relay_addr_str,
                            "rtcpAddress": relay_addr_str,
                            "session": session.zalo_sess_id or session.call_id,
                        },
                    )
                    logger.info(
                        f"[VOIP-INBOUND] Sent 11303 answer(status=0) for session={session.session_id} "
                        f"call_id={session.call_id} caller={cand_caller_id} relay={relay_addr_str} res={ans_res}"
                    )
                    last_ans_exc = None
                    break
                except Exception as exc:
                    last_ans_exc = exc
                    logger.warning(
                        f"[VOIP-INBOUND] 11303 accept attempt {idx_cand + 1} (caller={cand_caller_id}) "
                        f"failed for session={session.session_id}: {exc}"
                    )
            if last_ans_exc is not None:
                session.warning = f"Lỗi gửi tín hiệu nghe máy 11303: {last_ans_exc}"

        if session.connected_at is None:
            session.connected_at = time.time()
        session.status = "connected"
        session.signaling_data.pop("_web_accepting", None)
        if session.is_video_call:
            session._get_or_create_video_bridge()
            try:
                session.request_remote_video_keyframe()
            except Exception:
                pass

        if not session.signaling_data.get("_keepalive_started"):
            session.signaling_data["_keepalive_started"] = True
            asyncio.create_task(_auto_answer_ack_loop(session, auth or {}))
        if not session.zrtc_worker_id:
            asyncio.create_task(_media_watchdog_loop(session))

        async def _accept_burst() -> None:
            try:
                for _ in range(50):
                    if session.status != "connected":
                        break
                    session.send_audio_from_browser(OPUS_SILENCE_FRAME, payload_type=OPUS_PAYLOAD_TYPE)
                    await asyncio.sleep(0.02)
            except Exception:
                pass

        asyncio.create_task(_accept_burst())

    elif act in ("reject", "decline", "busy"):
        reject_status = 1 if act == "busy" else 3
        session.status = "busy" if act == "busy" else "rejected"
        session.ended_at = time.time()
        session.close_media()
        asyncio.create_task(notify_zrtc_worker_event(session.zrtc_worker_id, "end_call", {"session_id": session.session_id}))
        if auth and session.callee_id:
            try:
                rej_res = await send_zca_call_signal(
                    auth,
                    11303,
                    {
                        "callerId": session.callee_id,
                        "callId": session.call_id,
                        "status": reject_status,
                        "codec": _DEFAULT_ZRTC_CODECS_JSON,
                        "session": session.zalo_sess_id or session.call_id,
                    },
                )
                logger.info(
                    f"[VOIP-INBOUND] Sent 11303 reject(status={reject_status}) for session={session.session_id} res={rej_res}"
                )
            except Exception as exc:
                session.warning = str(exc)
        await _record_session_kpi_and_history(session, result_code=result_code or "noanswer")

    elif act in ("mark_connected", "answer_ack", "answer"):
        if session.connected_at is None:
            session.connected_at = time.time()
        session.status = "connected"
        
        # Bắn gói tin keepalive RTP liên tục (burst 50 gói x 20ms = 1 giây) để mở thông cổng NAT
        async def _manual_burst() -> None:
            try:
                for _ in range(50):
                    if session.status != "connected":
                        break
                    session.send_audio_from_browser(OPUS_SILENCE_FRAME, payload_type=OPUS_PAYLOAD_TYPE)
                    await asyncio.sleep(0.02)
            except Exception:
                pass
        asyncio.create_task(_manual_burst())

        if auth and session.callee_id:
            try:
                await send_zca_call_signal(
                    auth,
                    11304,
                    {"calleeId": session.callee_id, "callId": session.call_id},
                )
                logger.info(f"[VOIP] Manual 11304 answerack sent for session={session.session_id}")
            except Exception as exc:
                logger.warning(f"Manual answer_ack signal failed: {exc}")

    await session.broadcast_json({"type": "call_state", "session": session.to_dict(), **session.to_dict()})
    return session


def _safe_uint32(value: Any) -> int:
    if value is None:
        return 0
    raw = str(value).strip()
    if not raw:
        return 0
    try:
        return int(raw) & 0xFFFFFFFF
    except (TypeError, ValueError):
        return 0


def _parse_voip_params(data: Dict[str, Any]) -> Dict[str, Any]:
    raw_params = data.get("params") if isinstance(data, dict) else None
    if isinstance(raw_params, str) and raw_params.strip():
        try:
            parsed = json.loads(raw_params)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}
    if isinstance(raw_params, dict):
        return raw_params
    return {}


def _extract_voip_network_candidates(
    data: Dict[str, Any],
    params_obj: Dict[str, Any],
    *,
    existing_relays: Optional[List[Tuple[str, int]]] = None,
    current_remote: Optional[Tuple[str, int]] = None,
) -> Tuple[List[Tuple[str, int]], Optional[Tuple[str, int]], Optional[int], str]:
    """Trích xuất relay candidates, P2P candidate, extendData.callType và raw extendData."""
    raw_extend = data.get("extendData") or params_obj.get("extendData") or ""
    relay_candidates: List[Tuple[str, int]] = []
    p2p_target: Optional[Tuple[str, int]] = None
    ext_call_type: Optional[int] = None

    ext_json: Optional[Dict[str, Any]] = None
    if isinstance(raw_extend, dict):
        ext_json = raw_extend
    elif isinstance(raw_extend, str) and raw_extend.strip():
        try:
            parsed_ext = json.loads(raw_extend)
            if isinstance(parsed_ext, dict):
                ext_json = parsed_ext
        except Exception:
            ext_json = None

    if ext_json is not None:
        if ext_json.get("callType") is not None:
            try:
                ext_call_type = int(ext_json["callType"])
            except (TypeError, ValueError):
                ext_call_type = None
        for srv in ext_json.get("serverAddr") or []:
            if isinstance(srv, dict):
                srv_addr = _parse_host_port(srv.get("rtp") or srv.get("rtpaddr") or srv.get("rtcp"))
                if srv_addr and _is_valid_ipv4(srv_addr[0]) and srv_addr not in relay_candidates:
                    relay_candidates.append(srv_addr)
        p2p_list = ext_json.get("p2p") or []
        if isinstance(p2p_list, list) and p2p_list:
            valid_p2p: List[Tuple[int, Tuple[str, int]]] = []
            for cand in p2p_list:
                if isinstance(cand, dict) and cand.get("ip") and cand.get("port"):
                    ip_s = str(cand["ip"]).strip()
                    try:
                        port_i = int(cand["port"])
                    except (TypeError, ValueError):
                        continue
                    if _is_valid_ipv4(ip_s) and ip_s not in ("0.0.0.0", "127.0.0.1") and 1 <= port_i <= 65535:
                        prio = 0 if int(cand.get("type") or 0) == 1 else 1
                        valid_p2p.append((prio, (ip_s, port_i)))
            if valid_p2p:
                valid_p2p.sort(key=lambda x: x[0])
                p2p_target = valid_p2p[0][1]

    known_set = set(existing_relays or [])
    for raw_remote in (
        params_obj.get("rtpSerIp"),
        data.get("relayAddress"),
        data.get("rtpIP"),
        params_obj.get("rtpIP"),
        data.get("rtpAddress"),
        data.get("rtp_address"),
    ):
        parsed_addr = _parse_host_port(raw_remote)
        if parsed_addr and _is_valid_ipv4(parsed_addr[0]):
            is_known_relay = (
                not existing_relays
                or parsed_addr in known_set
                or parsed_addr == current_remote
                or parsed_addr[1] == 4200
            )
            if is_known_relay and parsed_addr not in relay_candidates:
                relay_candidates.append(parsed_addr)

    for srv_item in data.get("servers") or params_obj.get("servers") or []:
        if isinstance(srv_item, dict):
            srv_addr = _parse_host_port(srv_item.get("rtpaddr") or srv_item.get("rtp") or srv_item.get("rtcpaddr"))
            if srv_addr and _is_valid_ipv4(srv_addr[0]) and srv_addr not in relay_candidates:
                relay_candidates.append(srv_addr)

    extend_str = raw_extend if isinstance(raw_extend, str) else (json.dumps(raw_extend) if isinstance(raw_extend, dict) else "")
    return relay_candidates, p2p_target, ext_call_type, extend_str


async def _resolve_inbound_caller_profile(
    account_id: str,
    caller_id: str,
    data: Dict[str, Any],
    params_obj: Dict[str, Any],
) -> Tuple[str, Optional[str]]:
    name = str(
        data.get("Dname")
        or params_obj.get("Dname")
        or data.get("dName")
        or data.get("callerName")
        or data.get("caller_name")
        or data.get("fromName")
        or data.get("senderName")
        or data.get("displayName")
        or data.get("name")
        or params_obj.get("callerName")
        or params_obj.get("fromName")
        or ""
    ).strip()
    avatar_raw = (
        data.get("callerAvatar")
        or data.get("avatar")
        or params_obj.get("callerAvatar")
        or params_obj.get("avatar")
    )
    avatar = str(avatar_raw).strip() if avatar_raw else None

    if (not name or not avatar) and caller_id:
        try:
            from app.modules.all_platform.zalo.services.supabase_service import (
                _rest,
                is_supabase_configured,
            )

            if is_supabase_configured():
                rows = await asyncio.wait_for(
                    _rest(
                        "GET",
                        "zalo_groups",
                        params={
                            "select": "group_id,group_name,avatar",
                            "user_id": f"eq.{account_id}",
                            "group_id": f"eq.{caller_id}",
                            "limit": "1",
                        },
                    ),
                    timeout=1.0,
                )
                if isinstance(rows, list) and rows:
                    row = rows[0] or {}
                    if not name and row.get("group_name"):
                        name = str(row["group_name"]).strip()
                    if not avatar and row.get("avatar"):
                        avatar = str(row["avatar"]).strip()
        except Exception:
            pass

    return name or caller_id, avatar


def _detect_inbound_call_type(
    data: Dict[str, Any],
    params_obj: Dict[str, Any],
    ext_call_type: Optional[int],
) -> int:
    for raw_type in (
        data.get("typeRequest"),
        params_obj.get("typeRequest"),
        data.get("call_type"),
        params_obj.get("call_type"),
        data.get("callType"),
        params_obj.get("callType"),
    ):
        if raw_type is None or raw_type == "":
            continue
        raw_s = str(raw_type).strip().lower()
        if raw_s in ("video", "2", "3"):
            return 3
        if raw_s in ("voice", "audio", "1"):
            return 1
    if ext_call_type == 1:
        return 3
    return 1


async def _create_inbound_call_session(
    *,
    account_id: str,
    call_id: Any,
    partner_id: str,
    data: Dict[str, Any],
    params_obj: Dict[str, Any],
) -> Optional[ZaloCallSession]:
    """Khởi tạo phiên nhận cuộc gọi đến (Callee): mở UDP + STUN + InitZRTP cmd=12 + 11302 ringring."""
    acc = (account_id or "").strip().lower()
    try:
        resolved_call_id = int(call_id or 0)
    except (TypeError, ValueError):
        resolved_call_id = 0
    if not resolved_call_id:
        resolved_call_id = random.randint(10000000, 0x7FFFFFFF)

    # Theo ZaloCall.exe zmessagedeseralizer.cpp (0xe00c10):
    # - uidN: UID 19 chữ số (external/noised ID dùng cho hội thoại, zalo_groups, 11303 answer)
    # - uidFrom: ID nội bộ 32-bit của người gọi (dùng cho InitZRTP toId & 11302 ringring)
    # - uidTo / params.receiverId: ID nội bộ 32-bit của người nhận (dùng cho InitZRTP fromId)
    caller_uid_n = str(
        data.get("uidN")
        or params_obj.get("uidN")
        or data.get("callerId")
        or params_obj.get("callerId")
        or partner_id
        or data.get("uidFrom")
        or data.get("fromUid")
        or params_obj.get("uidFrom")
        or ""
    ).strip()
    caller_uid_from_raw = (
        data.get("uidFrom")
        or params_obj.get("uidFrom")
        or params_obj.get("fromId")
        or data.get("fromId")
        or ""
    )
    caller_id = caller_uid_n or str(caller_uid_from_raw).strip()

    for existing in reversed(list(_CALL_SESSIONS.values())):
        if existing.account_id.strip().lower() != acc:
            continue
        if existing.call_id == resolved_call_id and existing.status in ("dialing", "ringing", "connected"):
            return existing

    relay_candidates, p2p_target, ext_call_type, _ = _extract_voip_network_candidates(data, params_obj)
    call_type = _detect_inbound_call_type(data, params_obj, ext_call_type)
    sess_id = str(
        data.get("sessId")
        or params_obj.get("sessId")
        or data.get("session")
        or data.get("session_id")
        or params_obj.get("session")
        or params_obj.get("session_id")
        or resolved_call_id
    ).strip()

    auth = await load_zca_auth(account_id)
    own_uid = str(
        data.get("calleeId")
        or data.get("uidTo")
        or data.get("idTo")
        or params_obj.get("calleeId")
        or params_obj.get("uidTo")
        or params_obj.get("receiverId")
        or (auth.get("own_id") if isinstance(auth, dict) else "")
        or (auth.get("uid") if isinstance(auth, dict) else "")
        or (auth.get("user_id") if isinstance(auth, dict) else "")
        or account_id
    ).strip()

    zalo_from_id = _safe_uint32(
        data.get("uidTo")
        or params_obj.get("uidTo")
        or params_obj.get("receiverId")
        or data.get("receiverId")
        or params_obj.get("toId")
        or data.get("toId")
    )
    if not zalo_from_id:
        if own_uid.isdigit() and int(own_uid) <= 0xFFFFFFFF:
            zalo_from_id = int(own_uid)
        else:
            import zlib

            zalo_from_id = (zlib.crc32(account_id.encode("utf-8")) & 0x7FFFFFFF) or 1
    zalo_to_id = _safe_uint32(caller_uid_from_raw)
    if not zalo_to_id and caller_id.isdigit() and int(caller_id) <= 0xFFFFFFFF:
        zalo_to_id = int(caller_id)

    customer_name, caller_avatar = await _resolve_inbound_caller_profile(
        account_id, caller_id, data, params_obj
    )

    session_id = f"zcall_in_{uuid.uuid4().hex[:10]}"
    session = ZaloCallSession(
        session_id=session_id,
        account_id=account_id,
        call_id=resolved_call_id,
        callee_id=caller_id,
        conversation_id=caller_id,
        customer_name=customer_name,
        caller_avatar=caller_avatar,
        call_type=call_type,
        direction="inbound",
        status="ringing",
        ssrc=zalo_from_id or random.randint(100000, 0x7FFFFFFF),
        zalo_from_id=zalo_from_id,
        zalo_to_id=zalo_to_id,
        remote_rtp_addr=relay_candidates[0] if relay_candidates else None,
        relay_servers=relay_candidates,
        p2p_target=p2p_target,
        signaling_data={
            "session": sess_id,
            "caller_uid_n": caller_uid_n,
            "caller_uid_from": str(zalo_to_id) if zalo_to_id else "",
            "incoming_request": data,
            "_keepalive_started": True,
        },
    )

    if len(_CALL_SESSIONS) > 200:
        oldest = sorted(_CALL_SESSIONS.keys(), key=lambda k: _CALL_SESSIONS[k].started_at)[:50]
        for ok in oldest:
            old_s = _CALL_SESSIONS.pop(ok, None)
            if old_s:
                old_s.close_media()

    _CALL_SESSIONS[session_id] = session

    try:
        rtp_addr, rtcp_addr = await _allocate_rtp_udp_endpoint(session)
        session.local_rtp_address = rtp_addr
        session.local_rtcp_address = rtcp_addr
    except Exception as udp_exc:
        logger.warning(f"[VOIP-INBOUND] Could not allocate UDP RTP socket ({udp_exc}); continuing")

    if session.udp_transport and (session.remote_rtp_addr or session.relay_servers) and session.zalo_from_id:
        try:
            init_ok = await _perform_python_init_zrtp(session, timeout_sec=0.8)
            logger.info(
                f"[VOIP-INBOUND] Callee InitZRTP(cmd=12) done: session={session.session_id} ok={init_ok} "
                f"token={session.zrtc_token:#x} relay={session.zrtc_selected_server}"
            )
        except Exception as hs_exc:
            logger.warning(f"[VOIP-INBOUND] Callee InitZRTP failed for session={session.session_id}: {hs_exc}")

    if auth and (caller_id or zalo_to_id):
        # ZaloCall.exe serializeRingRing (0x72f8b0) truyền uint32 uidFrom cho 11302; fallback sang uidN nếu thất bại.
        rr_candidates: List[str] = []
        if zalo_to_id:
            rr_candidates.append(str(zalo_to_id))
        if caller_id and str(caller_id) not in rr_candidates:
            rr_candidates.append(str(caller_id))
        for idx_rr, rr_caller in enumerate(rr_candidates):
            try:
                rr_res = await send_zca_call_signal(
                    auth,
                    11302,
                    {"callerId": rr_caller, "callId": resolved_call_id},
                )
                logger.info(
                    f"[VOIP-INBOUND] Sent 11302 ringring for session={session.session_id} "
                    f"call_id={resolved_call_id} caller={rr_caller} call_type={call_type} res={rr_res}"
                )
                break
            except Exception as rr_exc:
                logger.warning(
                    f"[VOIP-INBOUND] 11302 ringring attempt {idx_rr + 1} (caller={rr_caller}) "
                    f"failed for session={session.session_id}: {rr_exc}"
                )

    asyncio.create_task(_auto_answer_ack_loop(session, auth or {}))
    return session


def get_active_incoming_calls(
    account_id: Optional[str] = None,
    *,
    allowed_account_ids: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """Trả về các cuộc gọi đến đang đổ chuông (chưa quá 65s) để UI đồng bộ khi mở/F5.

    Hỗ trợ truy vấn 1 tài khoản cụ thể HOẶC toàn bộ tài khoản được phép (`account_id="all"`).
    """
    acc = (account_id or "").strip().lower()
    is_all_mode = acc in ("", "all", "*")
    allowed_set: Optional[Set[str]] = None
    if allowed_account_ids is not None:
        allowed_set = {str(a).strip().lower() for a in allowed_account_ids if str(a).strip()}

    now = time.time()
    active: List[Dict[str, Any]] = []
    for s in reversed(list(_CALL_SESSIONS.values())):
        s_acc = s.account_id.strip().lower()
        if is_all_mode:
            if allowed_set is not None and s_acc not in allowed_set:
                continue
        elif s_acc != acc:
            continue
        if s.direction != "inbound" or s.status != "ringing":
            continue
        if (now - s.started_at) > 65.0:
            continue
        active.append(s.to_dict())
    return active


async def handle_incoming_voip_signal(
    *,
    account_id: str,
    act: str,
    mapped_status: str,
    call_id: Any,
    partner_id: str,
    data: Dict[str, Any],
) -> Optional[ZaloCallSession]:
    """Đồng bộ tín hiệu VoIP từ WebSocket listener vào phiên gọi đang mở (Module 2 -> Module 3/4)."""
    acc = (account_id or "").strip().lower()
    matched: Optional[ZaloCallSession] = None
    signal_params = _parse_voip_params(data)
    if call_id is None and signal_params:
        call_id = signal_params.get("callId") or signal_params.get("call_id") or signal_params.get("id")

    if act in ("request", "group_request") or mapped_status == "incoming":
        return await _create_inbound_call_session(
            account_id=account_id,
            call_id=call_id,
            partner_id=partner_id,
            data=data,
            params_obj=signal_params,
        )

    partner_candidates = {
        str(v).strip()
        for v in (
            partner_id,
            data.get("uidN"),
            data.get("uidFrom"),
            data.get("callerId"),
            data.get("calleeId"),
            signal_params.get("uidN"),
            signal_params.get("uidFrom"),
        )
        if v not in (None, "") and str(v).strip()
    }
    for s in reversed(list(_CALL_SESSIONS.values())):
        if s.account_id.strip().lower() != acc:
            continue
        if call_id is not None and str(s.call_id) == str(call_id):
            matched = s
            break
        if call_id is None and partner_candidates and s.status in ("dialing", "ringing", "connected"):
            session_partners = {
                str(v).strip()
                for v in (
                    s.callee_id,
                    s.zalo_to_id if s.zalo_to_id else "",
                    s.signaling_data.get("caller_uid_n"),
                    s.signaling_data.get("caller_uid_from"),
                )
                if v not in (None, "") and str(v).strip()
            }
            if partner_candidates & session_partners:
                matched = s
                break

    # Only use the sole active session when the signal carries no identity.
    if not matched and call_id is None and not partner_id:
        candidates = [s for s in _CALL_SESSIONS.values()
                      if s.account_id.strip().lower() == acc and s.status in ("dialing", "ringing", "connected")]
        if len(candidates) == 1:
            matched = candidates[0]

    if not matched:
        logger.info(f"[VOIP] No active session matched for user={account_id} act={act} call_id={call_id} partner_id={partner_id}")
        return None

    if matched.status not in ("dialing", "ringing", "connected"):
        return matched

    params_obj = signal_params

    status_val = data.get("status")
    if status_val in (None, ""):
        status_val = params_obj.get("status")
    raw_status = "" if status_val is None else str(status_val).strip()
    is_callee_zrtp_fail = act == "answer" and raw_status == "5"
    if act == "answer" and raw_status in ("1", "3"):
        mapped_status = "busy" if raw_status == "1" else "rejected"
    elif act == "answer" and raw_status not in ("0", "5"):
        logger.info(f"[VOIP] Ignoring unconfirmed answer status={raw_status!r} call_id={matched.call_id}")
        return matched

    callee_relay_candidates, p2p_cand, _, callee_extend = _extract_voip_network_candidates(
        data,
        params_obj,
        existing_relays=matched.relay_servers,
        current_remote=matched.remote_rtp_addr,
    )
    for srv_addr in callee_relay_candidates:
        if srv_addr not in matched.relay_servers:
            matched.relay_servers.append(srv_addr)
    if p2p_cand:
        matched.p2p_target = p2p_cand

    if callee_relay_candidates:
        chosen_relay = callee_relay_candidates[0]
        if chosen_relay not in matched.relay_servers:
            matched.relay_servers.append(chosen_relay)
        if chosen_relay != matched.remote_rtp_addr:
            matched.remote_rtp_addr = chosen_relay
            if chosen_relay in matched.zrtc_ready_servers:
                matched.zrtc_token = matched.zrtc_ready_servers[chosen_relay]
                matched.zrtc_selected_server = chosen_relay
            elif matched.udp_transport and matched.zalo_from_id:
                asyncio.create_task(
                    _perform_python_init_zrtp(matched, timeout_sec=0.8, target_override=chosen_relay)
                )

    # Nếu có ZRTC Media Worker, chuyển ngay codec & extendData của máy khách vào Worker
    if matched.zrtc_worker_id and (data.get("codec") or callee_extend):
        callee_codec = data.get("codec") or params_obj.get("codec") or _DEFAULT_ZRTC_CODECS_JSON
        asyncio.create_task(
            notify_zrtc_worker_event(
                matched.zrtc_worker_id,
                "update_caller_info",
                {
                    "session_id": matched.session_id,
                    "codec": callee_codec if isinstance(callee_codec, str) else json.dumps(callee_codec),
                    "extend_data": callee_extend if isinstance(callee_extend, str) else json.dumps(callee_extend),
                },
            )
        )

    if is_callee_zrtp_fail:
        # Theo ZCallInfoSignal::receiveAnswer (0x007ec17f) trong ZaloCall.exe:
        # act="answer" với status=5 là mã lỗi "callee_init_zrtp_fail" (thiết bị của khách thất bại
        # khởi tạo ZRTP/codec). Đóng phiên và chủ động phát 11305 cancel để điện thoại khách không bị treo chuông/màn hình!
        matched.status = "failed"
        matched.warning = "Thiết bị khách không thể khởi tạo kênh thoại ZRTC (callee_init_zrtp_fail - status 5)."
        matched.ended_at = time.time()
        matched.close_media()
        asyncio.create_task(notify_zrtc_worker_event(matched.zrtc_worker_id, "end_call", {"session_id": matched.session_id}))

        async def _cancel_on_zrtp_fail() -> None:
            try:
                auth = await load_zca_auth(matched.account_id)
                if auth and (auth.get("imei") or auth.get("cookies") or auth.get("cookie") or auth.get("zpw_enk")) and matched.callee_id:
                    await cancel_zca_voice_call(
                        auth,
                        to_id=matched.callee_id,
                        call_id=matched.call_id,
                        call_type=matched.call_type,
                    )
            except Exception as cancel_err:
                logger.debug(f"[VOIP-ZRTP-FAIL] 11305 cancel skipped: {cancel_err}")

        asyncio.create_task(_cancel_on_zrtp_fail())
        logger.warning(
            f"[VOIP-ZRTP-FAIL] Callee reported callee_init_zrtp_fail (status=5) for session={matched.session_id} "
            f"call_id={matched.call_id}. Marking call failed, dispatching 11305 cancel, and closing media."
        )
        await matched.broadcast_json({"type": "call_state", "session": matched.to_dict(), **matched.to_dict()})
        return matched

    if mapped_status in ("ringing", "ring_ring"):
        if matched.status != "connected":
            matched.status = "ringing"
    elif mapped_status == "connected":
        # Guard riêng cho cuộc gọi ĐẾN (inbound):
        # Nếu đang ringing mà có `answer(status=0)` từ Zalo WS (khi Web KHÔNG bấm Nghe),
        # tức là user đã nhấc máy trên điện thoại / Zalo PC khác -> tắt chuông Web êm,
        # TUYỆT ĐỐI KHÔNG gửi cmd=3 ZRTPEndCall để tránh làm rớt cuộc gọi đang nghe trên ĐT!
        if matched.direction == "inbound":
            if act in ("answerack", "answer_ack"):
                logger.info(
                    f"[VOIP-INBOUND] Received {act} for session={matched.session_id} status={matched.status}"
                )
                return matched
            if (
                matched.status == "ringing"
                and not matched.signaling_data.get("_web_accepting")
                and act in ("answer", "answer_call", "accept_call", "accept", "group_answer")
            ):
                matched.status = "ended"
                matched.warning = "Cuộc gọi đã được nghe trên thiết bị Zalo khác."
                matched.ended_at = time.time()
                matched.close_media(send_zrtc_end=False)
                asyncio.create_task(
                    notify_zrtc_worker_event(matched.zrtc_worker_id, "end_call", {"session_id": matched.session_id})
                )
                logger.info(
                    f"[VOIP-INBOUND] Answered on another Zalo device (act={act}) -> stopping Web ringtone for session={matched.session_id}"
                )
                await matched.broadcast_json(
                    {
                        "type": "call_state",
                        "voip_act": act,
                        "answered_elsewhere": True,
                        "session": matched.to_dict(),
                        **matched.to_dict(),
                    }
                )
                return matched
            if matched.status == "connected":
                return matched

        # CHỐT CHẶN: Chỉ chấp nhận chuyển sang connected khi:
        # 1. Khách hàng thực sự bấm nghe: act == "answer" VÀ raw_status == "0"
        # 2. Hoặc có lệnh thao tác chủ động: act in ("mark_connected", "accept_call", "accept")
        # Tuyệt đối không cho phép answerack kích hoạt connected ảo khi máy khách chưa từng nhấc máy!
        if act in ("answerack", "answer_ack") and matched.status != "connected":
            logger.info(f"[VOIP] Ignoring premature {act} for session={matched.session_id} while status={matched.status}")
            return matched
        if act == "answer" and raw_status != "0":
            logger.info(f"[VOIP] Ignoring answer with non-zero status={raw_status!r} for session={matched.session_id}")
            if matched.status != "connected":
                matched.status = "ringing"
            await matched.broadcast_json({"type": "call_state", "session": matched.to_dict(), **matched.to_dict()})
            return matched

        if matched.status == "connected":
            return matched
        if matched.connected_at is None:
            matched.connected_at = time.time()
        matched.status = "connected"

        if not matched.zrtc_worker_id:
            asyncio.create_task(_media_watchdog_loop(matched))

        # Bắn gói tin keepalive RTP liên tục (burst 50 gói x 20ms = 1 giây) để mở thông cổng NAT và đồng bộ media
        async def _keepalive_burst() -> None:
            try:
                for _ in range(50):
                    if matched.status != "connected":
                        break
                    matched.send_audio_from_browser(OPUS_SILENCE_FRAME, payload_type=OPUS_PAYLOAD_TYPE)
                    await asyncio.sleep(0.02)
            except Exception as e:
                logger.debug(f"[VOIP] Keepalive burst error: {e}")
        asyncio.create_task(_keepalive_burst())

        # Tự động gửi ACK 11304 (answerack) giống Zalo PC — luôn ưu tiên matched.callee_id đã thành công ở 11300/11301
        ack_targets: List[str] = []
        for raw_cid in (matched.callee_id, data.get("calleeId"), params_obj.get("calleeId"), partner_id):
            cid_s = str(raw_cid or "").strip()
            if cid_s and cid_s not in ack_targets:
                ack_targets.append(cid_s)
        effective_call_id = int(matched.call_id or data.get("callId") or params_obj.get("callId") or 0)

        async def _dispatch_answer_ack() -> None:
            try:
                auth = await load_zca_auth(matched.account_id)
                if not auth:
                    return
                for idx, cid in enumerate(ack_targets[:2]):
                    try:
                        logger.info(
                            f"[VOIP-ANSWERACK] Sending 11304 (#{idx + 1}) for session={matched.session_id} "
                            f"calleeId={cid} callId={effective_call_id} relay={matched.remote_rtp_addr} "
                            f"token={matched.zrtc_token:#x}"
                        )
                        ack_res = await send_zca_call_signal(
                            auth,
                            11304,
                            {"calleeId": cid, "callId": effective_call_id},
                        )
                        logger.info(f"[VOIP-ANSWERACK] Result (#{idx + 1}): {ack_res}")
                        break
                    except Exception as inner_err:
                        logger.warning(f"[VOIP-ANSWERACK] Attempt #{idx + 1} failed (calleeId={cid}): {inner_err}")
            except Exception as ack_err:
                logger.warning(f"[VOIP-ANSWERACK] Dispatch failed for session={matched.session_id}: {ack_err}")

        asyncio.create_task(_dispatch_answer_ack())
    elif mapped_status in ("ended", "cancelled", "rejected", "busy"):
        matched.status = mapped_status
        matched.ended_at = time.time()
        matched.close_media()
        asyncio.create_task(notify_zrtc_worker_event(matched.zrtc_worker_id, "end_call", {"session_id": matched.session_id}))
        await _record_session_kpi_and_history(matched)

    await matched.broadcast_json(
        {
            "type": "call_state",
            "voip_act": act,
            "session": matched.to_dict(),
            **matched.to_dict(),
        }
    )
    return matched
