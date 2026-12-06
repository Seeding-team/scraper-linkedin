"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAppAuth } from "@/contexts/AppAuthContext";
import {
  buildZaloRealtimeStreamUrl,
  controlZaloDirectCall,
  getIncomingZaloCalls,
  getZaloAccounts,
  type ZaloDirectCallSession,
} from "@/services/zaloCrawlerService";
import {
  ensureGlobalRingtoneAudioUnlocked,
  IncomingZaloCallBanner,
} from "./IncomingZaloCallBanner";
import { ZaloCallModal } from "./ZaloCallModal";

const TERMINAL_VOIP_ACTS = new Set(["cancel", "reject", "endcall", "end_call", "busy"]);
const TERMINAL_VOIP_STATUSES = new Set(["cancelled", "rejected", "ended", "busy", "failed"]);
const ANSWERED_ACTS = new Set(["answer", "answer_call", "accept", "accept_call", "group_answer"]);

/**
 * GlobalZaloIncomingCallProvider:
 * Mounted 1 lần trong AllPlatformShell để lắng nghe cuộc gọi Zalo ĐẾN (Audio + Video)
 * cho TẤT CẢ tài khoản Zalo được phân quyền trên MỌI trang /all-platform/*.
 */
export function GlobalZaloIncomingCallProvider() {
  const { user, isAuthenticated } = useAppAuth();
  const [incomingCall, setIncomingCall] = useState<ZaloDirectCallSession | null>(null);
  const [acceptedSession, setAcceptedSession] = useState<ZaloDirectCallSession | null>(null);
  const [callModalOpen, setCallModalOpen] = useState(false);
  const [callModalMode, setCallModalMode] = useState<"voice" | "video">("voice");
  const [accountLabels, setAccountLabels] = useState<Record<string, string>>({});

  const acceptedSessionRef = useRef<ZaloDirectCallSession | null>(null);

  useEffect(() => {
    acceptedSessionRef.current = acceptedSession;
  }, [acceptedSession]);

  // Auto-unlock AudioContext trên thao tác đầu tiên của user ở bất kỳ trang nào
  useEffect(() => {
    if (typeof window === "undefined") return;
    ensureGlobalRingtoneAudioUnlocked();
  }, []);

  // Tải danh sách nhãn nick Zalo user được phép thấy để hiển thị "Nick nhận: ..."
  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    let cancelled = false;
    void getZaloAccounts(user.id, user.id, user.email)
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const acc of res?.accounts || []) {
          const aid = String(acc.account_id || "").trim();
          if (!aid) continue;
          const lbl = String(acc.label || acc.phone || aid).trim();
          map[aid.toLowerCase()] = lbl;
        }
        setAccountLabels(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, user?.id, user?.email]);

  // Lắng nghe SSE VoIP toàn cục + Poll dự phòng 2.5s cho mọi nick Zalo (account_id=all)
  useEffect(() => {
    if (typeof window === "undefined" || !isAuthenticated || !user?.id) {
      return;
    }

    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const syncActiveCalls = () => {
      void getIncomingZaloCalls("all")
        .then((res) => {
          if (cancelled) return;
          const calls = Array.isArray(res?.calls) ? res.calls : [];
          const activeModalId = acceptedSessionRef.current?.session_id;
          const next = calls.find((c) => c.session_id !== activeModalId) || null;
          if (next) {
            setIncomingCall(next);
          } else {
            setIncomingCall((cur) => (cur && cur.status === "ringing" ? null : cur));
          }
        })
        .catch(() => {});
    };

    const clearMatchingIncoming = (payload: Record<string, unknown>) => {
      setIncomingCall((cur) => {
        if (!cur) return null;
        const sid = typeof payload.session_id === "string" ? payload.session_id : "";
        const cid = payload.call_id;
        const pid = typeof payload.partner_id === "string" ? payload.partner_id : "";
        const acc = typeof payload.account_id === "string" ? payload.account_id : "";
        if (
          (sid && cur.session_id === sid) ||
          (cid != null && String(cur.call_id) === String(cid)) ||
          (pid && cur.callee_id === pid && (!acc || cur.account_id === acc)) ||
          (!sid && cid == null && !pid)
        ) {
          return null;
        }
        return cur;
      });
    };

    const handleSsePayload = (rawData: string) => {
      try {
        const payload = JSON.parse(rawData) as Record<string, unknown>;
        if (String(payload?.type || "").toLowerCase() !== "voip_signal") return;

        const act = String(payload.act || "").toLowerCase();
        const status = String(payload.status || "").toLowerCase();

        if (act === "request" || act === "group_request" || status === "incoming") {
          const sessObj =
            payload.session && typeof payload.session === "object"
              ? (payload.session as ZaloDirectCallSession)
              : null;
          if (sessObj && sessObj.session_id) {
            if (acceptedSessionRef.current?.session_id !== sessObj.session_id) {
              setIncomingCall(sessObj);
            }
          } else {
            syncActiveCalls();
          }
          return;
        }

        if (
          payload.answered_elsewhere === true ||
          TERMINAL_VOIP_ACTS.has(act) ||
          TERMINAL_VOIP_STATUSES.has(status) ||
          ANSWERED_ACTS.has(act)
        ) {
          clearMatchingIncoming(payload);
        }
      } catch {
        /* ignore malformed SSE frame */
      }
    };

    const connectSse = () => {
      if (cancelled) return;
      if (es) {
        es.close();
        es = null;
      }
      try {
        const url = buildZaloRealtimeStreamUrl({ userId: user.id, email: user.email });
        es = new EventSource(url);
        es.addEventListener("zalo-message", (ev: MessageEvent) => {
          if (!cancelled) handleSsePayload(ev.data);
        });
        es.onmessage = (ev: MessageEvent) => {
          if (!cancelled) handleSsePayload(ev.data);
        };
        es.onerror = () => {
          if (cancelled) return;
          es?.close();
          es = null;
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(connectSse, 4000);
        };
      } catch {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectSse, 5000);
      }
    };

    syncActiveCalls();
    connectSse();
    const pollTimer = setInterval(syncActiveCalls, 2500);

    return () => {
      cancelled = true;
      clearInterval(pollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [isAuthenticated, user?.id, user?.email]);

  const handleAccept = useCallback(async (call: ZaloDirectCallSession) => {
    const acc = call.account_id || "default";
    try {
      const res = await controlZaloDirectCall(call.session_id, "accept", "called", acc);
      const sess = res?.session || { ...call, status: "connected" as const };
      setIncomingCall(null);
      setAcceptedSession(sess);
      setCallModalMode(sess.call_type === 2 || sess.call_type === 3 ? "video" : "voice");
      setCallModalOpen(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? `Không thể nhận cuộc gọi: ${err.message}` : "Không thể nhận cuộc gọi Zalo.",
      );
    }
  }, []);

  const handleReject = useCallback(async (call: ZaloDirectCallSession) => {
    const acc = call.account_id || "default";
    try {
      await controlZaloDirectCall(call.session_id, "reject", "noanswer", acc);
    } catch {
      /* ignore */
    } finally {
      setIncomingCall(null);
    }
  }, []);

  if (!isAuthenticated || !user?.id) return null;

  const activeCallForLabel = incomingCall || acceptedSession;
  const activeAccountLabel = (() => {
    if (!activeCallForLabel) return null;
    if (activeCallForLabel.account_label) return activeCallForLabel.account_label;
    const key = String(activeCallForLabel.account_id || "").trim().toLowerCase();
    return accountLabels[key] || activeCallForLabel.account_id || null;
  })();

  return (
    <>
      <IncomingZaloCallBanner
        incomingCall={incomingCall}
        accountLabel={activeAccountLabel}
        onAccept={handleAccept}
        onReject={handleReject}
      />
      {acceptedSession && (
        <ZaloCallModal
          open={callModalOpen}
          onClose={() => {
            setCallModalOpen(false);
            setAcceptedSession(null);
          }}
          accountId={acceptedSession.account_id || "default"}
          accountLabel={activeAccountLabel || undefined}
          conversationId={acceptedSession.conversation_id || acceptedSession.callee_id || undefined}
          customerName={acceptedSession.customer_name || acceptedSession.callee_id || undefined}
          phoneNumber={null}
          isGroup={false}
          initialMode={callModalMode}
          incomingSession={acceptedSession}
        />
      )}
    </>
  );
}
