"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Loader2, Phone, PhoneOff, Video, Volume2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ZaloDirectCallSession } from "@/services/zaloCrawlerService";

export interface IncomingCallConvCandidate {
  conv_id?: string;
  conversation_id?: string;
  name?: string | null;
  conversation_name?: string | null;
  avatar_url?: string | null;
}

export function enrichIncomingCallWithConversation(
  call: ZaloDirectCallSession | null,
  conversations: IncomingCallConvCandidate[],
): ZaloDirectCallSession | null {
  if (!call) return null;
  const targetId = (call.conversation_id || call.callee_id || "").trim();
  if (!targetId) return call;
  const matched = conversations.find(
    (c) => (c.conv_id || c.conversation_id || "").trim() === targetId,
  );
  if (!matched) return call;
  const convName = (matched.name || matched.conversation_name || "").trim();
  const hasRealName = Boolean(
    call.customer_name && call.customer_name.trim() && call.customer_name.trim() !== targetId,
  );
  return {
    ...call,
    customer_name: hasRealName ? call.customer_name : convName || call.customer_name,
    caller_avatar: call.caller_avatar || matched.avatar_url || null,
  };
}

export interface IncomingZaloCallBannerProps {
  incomingCall: ZaloDirectCallSession | null;
  accountLabel?: string | null;
  onAccept: (call: ZaloDirectCallSession) => Promise<void> | void;
  onReject: (call: ZaloDirectCallSession) => Promise<void> | void;
}

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

// Singleton AudioContext toàn cục: tự động unlock ở lần tương tác đầu tiên
// (click/keydown/touchstart) ở bất kỳ trang nào để khi có cuộc gọi đến chuông nổ ngay.
let sharedRingtoneCtx: AudioContext | null = null;
let sharedUnlockerInstalled = false;

export function getUnlockedRingtoneAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedRingtoneCtx || sharedRingtoneCtx.state === "closed") {
    try {
      sharedRingtoneCtx = new AudioCtx();
    } catch {
      return null;
    }
  }
  return sharedRingtoneCtx;
}

export function ensureGlobalRingtoneAudioUnlocked(): void {
  if (typeof window === "undefined" || sharedUnlockerInstalled) return;
  sharedUnlockerInstalled = true;
  const unlock = () => {
    const ctx = getUnlockedRingtoneAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock, { passive: true });
  window.addEventListener("touchstart", unlock, { passive: true });
}

/**
 * Hiển thị Popup cuộc gọi đến + phát nhạc chuông 2 âm sắc bằng Web Audio API
 * (không phụ thuộc file âm thanh ngoài, tự mở khóa khi trình duyệt chặn autoplay).
 */
export function IncomingZaloCallBanner({
  incomingCall,
  accountLabel,
  onAccept,
  onReject,
}: IncomingZaloCallBannerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, getClientSnapshot, getServerSnapshot);
  const [busyState, setBusyState] = useState<{
    sessionId: string;
    action: "accept" | "reject";
  } | null>(null);
  const [blockedSessionId, setBlockedSessionId] = useState<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const ringIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const activeSessionId = incomingCall?.session_id || "";
  const busyAction =
    busyState && activeSessionId && busyState.sessionId === activeSessionId
      ? busyState.action
      : null;
  const audioBlocked = Boolean(activeSessionId && blockedSessionId === activeSessionId);

  // Phát chuông Web Audio API lặp lại mỗi 2.6s khi có incomingCall
  useEffect(() => {
    ensureGlobalRingtoneAudioUnlocked();

    const stopRingtone = () => {
      if (ringIntervalRef.current) {
        clearInterval(ringIntervalRef.current);
        ringIntervalRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current !== sharedRingtoneCtx) {
        const ctx = audioCtxRef.current;
        audioCtxRef.current = null;
        void ctx.close().catch(() => {});
      } else {
        audioCtxRef.current = null;
      }
    };

    if (!incomingCall || typeof window === "undefined") {
      stopRingtone();
      return;
    }

    let cancelled = false;
    const sid = incomingCall.session_id;

    const playBurst = (ctx: AudioContext) => {
      if (cancelled || ctx.state !== "running") return;
      try {
        const now = ctx.currentTime;
        const scheduleTone = (offset: number, dur: number) => {
          const osc1 = ctx.createOscillator();
          const osc2 = ctx.createOscillator();
          const gain = ctx.createGain();
          osc1.type = "sine";
          osc2.type = "sine";
          osc1.frequency.setValueAtTime(440, now + offset);
          osc2.frequency.setValueAtTime(480, now + offset);

          gain.gain.setValueAtTime(0.001, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.14, now + offset + 0.03);
          gain.gain.setValueAtTime(0.14, now + offset + Math.max(0.05, dur - 0.04));
          gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);

          osc1.connect(gain);
          osc2.connect(gain);
          gain.connect(ctx.destination);

          osc1.start(now + offset);
          osc2.start(now + offset);
          osc1.stop(now + offset + dur + 0.02);
          osc2.stop(now + offset + dur + 0.02);
        };

        // Hai hồi chuông ngắn chuẩn điện thoại: reng-reng ... nghỉ ... reng-reng
        scheduleTone(0, 0.42);
        scheduleTone(0.55, 0.45);
      } catch {
        /* ignore WebAudio scheduling failure */
      }
    };

    const ctx = getUnlockedRingtoneAudioContext();
    if (ctx) {
      try {
        audioCtxRef.current = ctx;

        const tryStartRing = () => {
          if (cancelled) return;
          if (ctx.state === "suspended") {
            void ctx
              .resume()
              .then(() => {
                if (!cancelled && ctx.state === "running") {
                  setBlockedSessionId((cur) => (cur === sid ? null : cur));
                  playBurst(ctx);
                }
              })
              .catch(() => {
                if (!cancelled) setBlockedSessionId(sid);
              });
          } else {
            void Promise.resolve().then(() => {
              if (!cancelled) setBlockedSessionId((cur) => (cur === sid ? null : cur));
            });
            playBurst(ctx);
          }
        };

        tryStartRing();
        ringIntervalRef.current = setInterval(() => {
          if (ctx.state === "running") {
            playBurst(ctx);
          } else {
            setBlockedSessionId(sid);
          }
        }, 2600);

        const unlockOnGesture = () => {
          if (ctx.state === "suspended") {
            tryStartRing();
          }
        };
        window.addEventListener("pointerdown", unlockOnGesture, { passive: true });
        window.addEventListener("keydown", unlockOnGesture, { passive: true });
        window.addEventListener("touchstart", unlockOnGesture, { passive: true });

        // Gửi thông báo Desktop nếu user đã cấp quyền Notification
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          try {
            const isVid = incomingCall.call_type === 2 || incomingCall.call_type === 3;
            new Notification(
              isVid ? "📹 Cuộc gọi Video Zalo đến" : "📞 Cuộc gọi thoại Zalo đến",
              {
                body: `${incomingCall.customer_name || incomingCall.callee_id} đang gọi cho ${accountLabel || incomingCall.account_id}`,
                tag: `zalo-call-${sid}`,
              },
            );
          } catch {
            /* ignore Notification error */
          }
        }

        return () => {
          cancelled = true;
          window.removeEventListener("pointerdown", unlockOnGesture);
          window.removeEventListener("keydown", unlockOnGesture);
          window.removeEventListener("touchstart", unlockOnGesture);
          stopRingtone();
        };
      } catch {
        void Promise.resolve().then(() => {
          if (!cancelled) setBlockedSessionId(sid);
        });
      }
    }

    return () => {
      cancelled = true;
      stopRingtone();
    };
  }, [incomingCall, accountLabel]);

  if (!mounted || !incomingCall) return null;

  const isVideo = incomingCall.call_type === 2 || incomingCall.call_type === 3;
  const callerName = incomingCall.customer_name || incomingCall.callee_id || "Khách hàng Zalo";
  const initials =
    callerName
      .split(/\s+/)
      .filter(Boolean)
      .slice(-2)
      .map((w) => w[0]?.toUpperCase() || "")
      .join("") || "ZL";

  return createPortal(
    <div
      role="alertdialog"
      aria-live="assertive"
      className="fixed top-4 right-4 z-[100050] w-[360px] max-w-[calc(100vw-24px)] rounded-2xl border border-emerald-400/50 bg-slate-900/95 p-4 text-white shadow-2xl shadow-emerald-950/50 backdrop-blur-md animate-in slide-in-from-top-3 duration-200"
    >
      <div className="flex items-center gap-3.5">
        <div className="relative shrink-0">
          <span className="absolute -inset-1 rounded-full bg-emerald-400/40 animate-ping" />
          {incomingCall.caller_avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={incomingCall.caller_avatar}
              alt={callerName}
              className="relative h-12 w-12 rounded-full object-cover ring-2 ring-emerald-400"
            />
          ) : (
            <div className="relative flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#0068FF] to-emerald-500 text-sm font-bold text-white ring-2 ring-emerald-400">
              {initials}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide",
                isVideo ? "bg-emerald-500/25 text-emerald-300" : "bg-blue-500/25 text-blue-200",
              )}
            >
              {isVideo ? <Video className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
              {isVideo ? "Video Call Zalo đến" : "Cuộc gọi Zalo đến"}
            </span>
          </div>
          <p className="mt-1 truncate text-sm font-bold text-white">{callerName}</p>
          <p className="truncate text-[11px] text-slate-300">
            Nick nhận: <span className="font-semibold text-white">{accountLabel || incomingCall.account_id}</span>
          </p>
        </div>
      </div>

      {audioBlocked && (
        <button
          type="button"
          onClick={() => {
            if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
              void audioCtxRef.current.resume().then(() => setBlockedSessionId(null));
            }
          }}
          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30 transition cursor-pointer"
        >
          <Volume2 className="h-3.5 w-3.5 animate-pulse" />
          Bấm để bật âm thanh chuông trình duyệt
        </button>
      )}

      <div className="mt-3.5 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => {
            const sid = incomingCall.session_id;
            setBusyState({ sessionId: sid, action: "reject" });
            void Promise.resolve(onReject(incomingCall)).finally(() =>
              setBusyState((cur) => (cur?.sessionId === sid ? null : cur)),
            );
          }}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 active:scale-[0.98] px-3 py-2.5 text-xs font-bold text-white shadow-md transition cursor-pointer disabled:opacity-60"
        >
          {busyAction === "reject" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <PhoneOff className="h-4 w-4" />
          )}
          <span>Từ chối</span>
        </button>

        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => {
            const sid = incomingCall.session_id;
            setBusyState({ sessionId: sid, action: "accept" });
            void Promise.resolve(onAccept(incomingCall)).finally(() =>
              setBusyState((cur) => (cur?.sessionId === sid ? null : cur)),
            );
          }}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] px-3 py-2.5 text-xs font-bold text-white shadow-md shadow-emerald-600/30 transition cursor-pointer disabled:opacity-60"
        >
          {busyAction === "accept" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : isVideo ? (
            <Video className="h-4 w-4" />
          ) : (
            <Phone className="h-4 w-4 fill-white" />
          )}
          <span>Nghe máy</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
