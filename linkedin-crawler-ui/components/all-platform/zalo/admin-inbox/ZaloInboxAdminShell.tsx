"use client";

import { useMemo, useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { useAppAuth } from "@/contexts/AppAuthContext";
import { useZaloAdminInbox, type ZaloConv } from "@/hooks/useZaloAdminInbox";
import { useZaloPushNotifications } from "@/hooks/useZaloPushNotifications";
import { useSlaLiveBadges } from "@/hooks/useSlaLiveBadges";
import { SlaBadgePill } from "@/components/all-platform/sla-alerts/SlaBadgePill";
import { Avatar } from "../dashboard/Avatar";
import ZaloTeamAccountTree from "./ZaloTeamAccountTree";
import ZaloAccountAuthView from "./ZaloAccountAuthView";
import ZaloBotChip, { zaloBotModeOf } from "./bot/ZaloBotChip";
import ZaloBotSettingsDrawer from "./bot/ZaloBotSettingsDrawer";
import ZaloBotLogsDrawer from "./bot/ZaloBotLogsDrawer";
import ZaloBotThreadBar, { ZaloBotMessageBadge } from "./bot/ZaloBotThreadBar";
import { useZaloBotConfig } from "./bot/useZaloBotConfig";
import { useZaloBotThread, useZaloBotPausedThreads } from "./bot/useZaloBotThread";
import { isZaloGroupConversationId, zaloThreadIdFromConversationId } from "@/lib/zaloBotClient";
import { ZaloAccountsModal } from "../chat/ZaloAccountsModal";
import { CrmCustomerModal } from "@/components/all-platform/components/CrmCustomerModal";
import { SalesAssetPickerModal } from "@/components/all-platform/sales-assets/SalesAssetPickerModal";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { allPlatformQuickInboxService } from "@/services/all-platform.service";
import type { QuickInboxTemplate } from "@/types/unified.types";
import { resolveZaloConversationAccount } from "@/services/zaloCrawlerService";
import { KpiProgressCard } from "@/components/all-platform/components/kpi-progress-card";
import { ZaloKpiStatusBadge } from "@/components/all-platform/components/ZaloKpiStatusBadge";
import { MaterialIcon } from "@/components/ui";
import { cn } from "@/lib/utils";
import { ZaloStickerPicker } from "../centralized-shared/ZaloStickerPicker";
import { ZaloReactionQuickPicker, ZaloReactionBadges } from "../centralized-shared/ZaloReactionPicker";
import { ZaloMessageSearchPanel } from "../centralized-shared/ZaloMessageSearchPanel";
import { ZaloForwardModal } from "../centralized-shared/ZaloForwardModal";
import { ZaloCallModal } from "../centralized-shared/ZaloCallModal";
import {
  IncomingZaloCallBanner,
  enrichIncomingCallWithConversation,
} from "../centralized-shared/IncomingZaloCallBanner";
import {
  normalizeStoredMessage,
  formatZaloAnySidebarPreview,
  formatBytes,
  type NormalizedZaloMessage,
  type ZaloAttachment,
} from "@/lib/zaloMessageContent";
import {
  formatConversationSidebarPreview,
  isSidebarSystemNoticePreview,
} from "../centralized-shared/zaloUi";
import {
  ZaloRichMessageContent,
  ZaloSystemEventBanner,
  isCenteredZaloSystemMessage,
  isBareZaloRichMessage,
  buildDownloadProxyUrl,
} from "../centralized-shared/ZaloRichMessageCard";
import { ZaloSwipeableMessageItem } from "../centralized-shared/ZaloSwipeableMessageItem";
import { ZaloNewChatModal } from "../dashboard/ZaloNewChatModal";
import type { ZaloConversationSummary, ZaloLibraryMessage } from "@/types/zalo-api";
import {
  restartZaloAccountListener,
  updateZaloAccount,
  deleteZaloAccount,
  deleteZaloAccountFull,
  createZaloAccount,
  createZaloBroadcast,
  createZaloUserThread,
  saveConversationPhone,
  getConversationPhone,
  findZaloUser,
  type ZaloFoundUser,
  updateZaloLibraryMessage,
  getZaloQuickReplies,
  createZaloQuickReply,
  deleteZaloQuickReply,
  controlZaloDirectCall,
  type ZaloDirectCallSession,
  type ZaloQuickReply,
} from "@/services/zaloCrawlerService";
import type { ZaloBroadcastTarget } from "@/types/zalo-api";
import { customerLeadService, type Customer } from "@/services/customer-lead.service";
import type { SalesAsset } from "@/services/sales-asset.service";
import { QuickCreateOpportunityFromInbox } from "@/modules/omnichannel/components/QuickCreateOpportunityFromInbox";
import { seedingCrmRepository } from "@/modules/crm/repositories/SeedingCrmRepository";
import type { CrmUserOption, Deal as CrmDeal } from "@/modules/crm/types";
import { QuoteWorkspaceModal } from "@/modules/crm/components/QuoteWorkspaceModal";
import { CrmQuote360Panel } from "@/components/all-platform/inbox/CrmQuote360Panel";
import { CustomerAddDrawer } from "@/modules/crm/components/CustomerAddDrawer";
import { AssignUserModal } from "@/modules/omnichannel/components/AssignUserModal";
import {
  Sparkles,
  Paperclip,
  Image as ImageIcon,
  Smile,
  Star,
  StickyNote,
  CheckSquare,
  Briefcase,
  FileSpreadsheet,
  Eye,
  Building2,
  ExternalLink,
  X,
  UserCheck,
  Phone,
  Video,
  Mic,
  MoreVertical,
  BarChart3,
  Download,
  Search,
  Plus,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  User,
  MessageCircle,
  Inbox as InboxIcon,
  CheckCircle2,
  Zap,
  Settings,
} from "lucide-react";

// ─── Constants & Templates ──────────────────────────────────────────────────

/** Chuẩn hóa và format số điện thoại dạng đẹp mắt: 0245 123 456 hoặc 0902 355 083 */
function formatZaloPhoneDisplay(rawPhone?: string | null): string {
  if (!rawPhone) return "";
  let digits = rawPhone.replace(/\D/g, "");
  if (digits.startsWith("84") && digits.length >= 10) {
    digits = "0" + digits.slice(2);
  }
  if (!digits.startsWith("0")) return rawPhone.trim();
  if (digits.length === 10) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  return digits;
}

/** Trích xuất SĐT từ nội dung văn bản hoặc object card liên hệ */
function extractPhoneFromTextOrCard(text?: string | null): string | null {
  if (!text) return null;
  // Bắt các mẫu SĐT Việt Nam: 10-11 số di động hoặc cố định
  const pattern = /(?:(?:\+?84|0)[235789](?:[.\s-]?\d){8,9})/g;
  const matches = text.match(pattern);
  if (!matches) return null;
  for (const m of matches) {
    const digits = m.replace(/\D/g, "");
    let clean = digits;
    if (clean.startsWith("84") && clean.length >= 10) {
      clean = "0" + clean.slice(2);
    }
    if ((clean.length === 10 || clean.length === 11) && clean.startsWith("0")) {
      return clean;
    }
  }
  return null;
}


const QUICK_REPLY_GROUPS = [
  {
    id: "greeting",
    label: "Chào hỏi",
    items: [
      "Chào bạn, bên mình có thể hỗ trợ bạn phần nào ạ?",
      "Dạ mình đang xem thông tin, bạn cho mình xin thêm nhu cầu cụ thể nhé.",
      "Cảm ơn bạn đã nhắn tin. Mình hỗ trợ bạn ngay đây ạ.",
    ],
  },
  {
    id: "quote",
    label: "Báo giá",
    items: [
      "Dạ để báo giá chính xác, bạn cho mình xin số lượng và khu vực cần triển khai nhé.",
      "Mình gửi bạn gói phù hợp trước, nếu cần mình sẽ tư vấn thêm để tối ưu chi phí ạ.",
      "Bên mình có thể làm theo ngân sách của bạn, bạn dự kiến khoảng bao nhiêu để mình tư vấn đúng hơn?",
    ],
  },
  {
    id: "followup",
    label: "Follow-up",
    items: [
      "Bạn cần mình hỗ trợ thêm thông tin nào trước khi chốt không ạ?",
      "Mình nhắc nhẹ để bạn khỏi trôi tin, phần này bên mình vẫn đang giữ slot hỗ trợ nhé.",
      "Nếu tiện, mình có thể gọi nhanh 3-5 phút để nắm nhu cầu và tư vấn sát hơn ạ.",
    ],
  },
  {
    id: "handoff",
    label: "Chuyển lead",
    items: [
      "Mình đã ghi nhận nhu cầu của bạn, bên mình sẽ liên hệ lại để tư vấn chi tiết hơn nhé.",
      "Bạn cho mình xin số điện thoại/Zalo để team tư vấn gửi thông tin nhanh hơn ạ.",
      "Dạ mình chuyển thông tin qua bộ phận phụ trách, bạn để ý tin nhắn giúp mình nhé.",
    ],
  },
];

const AI_SUGGESTIONS = [
  "Giới thiệu dịch vụ",
  "Gửi bảng báo giá chi tiết",
  "Hỗ trợ triển khai",
  "Cảm ơn khách hàng",
];

const EMOJIS = ["👍", "❤️", "😊", "🙏", "🔥", "🎉", "👌", "👏", "😃", "📞", "💼", "✨"];

type PanelTab = "templates" | "customer" | "kpi" | "account" | "campaign" | "crm360";
type ZaloInboxFilter = "all" | "unread" | "customer" | "need_reply" | "need_verify";
type CampaignMode = "both" | "text" | "image";

function formatTime(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = String(value).trim();
  const num = Number(trimmed);
  const ms = !Number.isNaN(num) && /^\d+$/.test(trimmed)
    ? (num < 1e11 ? num * 1000 : num)
    : Date.parse(trimmed);

  if (!ms || Number.isNaN(ms)) return trimmed;
  return new Date(ms).toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Ho_Chi_Minh",
  });
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = String(value).trim();
  const num = Number(trimmed);
  const ms = !Number.isNaN(num) && /^\d+$/.test(trimmed)
    ? (num < 1e11 ? num * 1000 : num)
    : Date.parse(trimmed);

  if (!ms || Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Asia/Ho_Chi_Minh",
  });
}

const FILE_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|rtf)(\?|#|$)/i;
const URL_RE = /(https?:\/\/[^\s<>)"']+)/i;

function assetFileName(url: string, message: ZaloLibraryMessage): string {
  const fromContent = (message.content || "").trim();
  if (fromContent && !fromContent.includes("\n") && fromContent.length <= 150 && !URL_RE.test(fromContent)) {
    return fromContent;
  }
  try {
    const base = decodeURIComponent(url.split("/").pop()?.split("?")[0] || "");
    return base || "Tệp đính kèm";
  } catch {
    return "Tệp đính kèm";
  }
}

/**
 * Chuẩn hóa 1 `ZaloLibraryMessage` qua `normalizeStoredMessage`, đồng thời
 * ưu tiên `storage_url` (Supabase Storage) thay cho link CDN Zalo dễ hết hạn
 * và xử lý an toàn các tệp đính kèm lịch sử không có `raw_content`.
 */
function normalizeAdminLibraryMessage(message: ZaloLibraryMessage): NormalizedZaloMessage {
  const storedAssets = Array.isArray(message.assets) ? message.assets : [];
  const httpAssetUrls: string[] = [];
  const sourceToStorage = new Map<string, string>();

  for (const asset of storedAssets) {
    const storageUrl = typeof asset.storage_url === "string" ? asset.storage_url.trim() : "";
    const sourceUrl = typeof asset.source_url === "string" ? asset.source_url.trim() : "";
    const best = storageUrl || sourceUrl;
    if (storageUrl && sourceUrl && /^https?:\/\//i.test(storageUrl)) {
      sourceToStorage.set(sourceUrl, storageUrl);
    }
    if (best && /^https?:\/\//i.test(best) && !httpAssetUrls.includes(best)) {
      httpAssetUrls.push(best);
    }
  }

  let normalized = normalizeStoredMessage({
    msg_kind: message.msg_kind,
    type: message.type,
    is_sent: message.is_sent,
    is_deleted: message.is_deleted,
    raw_content: message.raw_content,
    content: message.content,
    image_urls: httpAssetUrls,
  });

  // Thay thế URL CDN Zalo gốc bằng Supabase storage_url bền vững nếu khớp
  if (normalized.attachments.length > 0 && sourceToStorage.size > 0) {
    let upgraded = false;
    const nextAttachments = normalized.attachments.map((att) => {
      const mappedUrl = att.url ? sourceToStorage.get(att.url) : undefined;
      const mappedThumb = att.thumb_url ? sourceToStorage.get(att.thumb_url) : undefined;
      if (!mappedUrl && !mappedThumb) return att;
      upgraded = true;
      return {
        ...att,
        ...(mappedUrl ? { url: mappedUrl } : {}),
        ...(mappedThumb ? { thumb_url: mappedThumb } : {}),
      };
    });
    if (upgraded) {
      normalized = { ...normalized, attachments: nextAttachments };
    }
  }

  // Tin cũ không có raw_content nhưng assets chứa file PDF/DOCX/XLSX/ZIP
  if (!message.raw_content && normalized.attachments.length > 0) {
    const typeLower = String(message.msg_kind || message.type || "").toLowerCase();
    let changed = false;
    const refined = normalized.attachments.map((att) => {
      if (att.kind === "image" && att.url && (FILE_EXT_RE.test(att.url) || typeLower.includes("file"))) {
        changed = true;
        const name = assetFileName(att.url, message);
        const extMatch = name.match(/\.([a-z0-9]{1,8})$/i);
        return {
          ...att,
          kind: "file" as const,
          name,
          ext: extMatch?.[1]?.toLowerCase(),
        };
      }
      return att;
    });
    if (changed) {
      normalized = {
        ...normalized,
        kind: refined[0]?.kind ?? normalized.kind,
        attachments: refined,
      };
    }
  }

  // Nếu loại tin là file nhưng raw_content thiếu link tải và assets có URL tải hợp lệ
  if (
    (normalized.kind === "file" || normalized.kind === "folder") &&
    normalized.attachments.length === 0 &&
    httpAssetUrls.length > 0
  ) {
    const url = httpAssetUrls[0];
    const name = assetFileName(url, message);
    const extMatch = name.match(/\.([a-z0-9]{1,8})$/i);
    normalized = {
      ...normalized,
      attachments: [
        {
          kind: normalized.kind,
          url,
          name,
          ext: extMatch?.[1]?.toLowerCase(),
          is_folder: normalized.kind === "folder",
        },
      ],
    };
  }

  return normalized;
}

interface OptimisticBlobAsset {
  url: string;
  filename: string;
  mimeType: string;
}

function getOptimisticBlobAssets(message: ZaloLibraryMessage): OptimisticBlobAsset[] {
  if (!Array.isArray(message.assets) || message.assets.length === 0) return [];
  const items: OptimisticBlobAsset[] = [];
  for (const rawAsset of message.assets) {
    const asset = rawAsset as unknown as {
      storage_url?: string | null;
      source_url?: string | null;
      url?: string | null;
      filename?: string;
      mime_type?: string;
    };
    const url = String(asset.storage_url || asset.url || asset.source_url || "").trim();
    if (!url || !/^(blob:|data:)/i.test(url)) continue;
    items.push({
      url,
      filename: asset.filename || "Tệp đính kèm",
      mimeType: asset.mime_type || "",
    });
  }
  return items;
}

function getStaffInitials(name?: string | null): string {
  if (!name || !name.trim()) return "?";
  const clean = name.trim();
  const lower = clean.toLowerCase();
  if (lower === "không rõ nhân viên" || lower === "không rõ" || lower === "khong ro" || lower === "unknown") return "?";
  if (lower === "bạn" || lower === "me") return "NV";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  const first = parts[parts.length - 2][0];
  const second = parts[parts.length - 1][0];
  return (first + second).toUpperCase();
}

function ZaloMessageBody({
  message,
  normalized,
  isSent,
  isSelected,
  onImageClick,
  onCallBack,
  onContactMessage,
}: {
  message: ZaloLibraryMessage;
  normalized: NormalizedZaloMessage;
  isSent: boolean;
  isSelected: boolean;
  onImageClick?: (url: string) => void;
  onCallBack?: (mode: "voice" | "video") => void;
  onContactMessage?: (attachment: ZaloAttachment) => void;
}) {
  const optimisticBlobAssets = getOptimisticBlobAssets(message);
  const isVoiceOnly =
    !normalized.text.trim() &&
    normalized.attachments.length > 0 &&
    normalized.attachments.every((a) => a.kind === "voice");
  const isBare = isBareZaloRichMessage(normalized) || isVoiceOnly;
  const isCall = normalized.kind === "call" || Boolean(normalized.callInfo);

  const bubbleClass = cn(
    "rounded-2xl px-3.5 py-2 text-[13.5px] font-normal leading-relaxed break-words transition-all duration-200 shadow-2xs text-left",
    isSent
      ? "bg-[#e5efff] text-slate-900 border border-blue-200/80 rounded-tr-xs"
      : "bg-white text-slate-900 border border-slate-200/80 rounded-tl-xs",
    isSelected && (isSent ? "ring-2 ring-blue-400 ring-offset-2" : "ring-2 ring-blue-400/50 bg-blue-50/60"),
  );

  const hasRenderableNormalized =
    normalized.attachments.length > 0 ||
    Boolean(normalized.text.trim()) ||
    isCall ||
    normalized.kind !== "text";

  return (
    <div className={cn("flex flex-col gap-1.5", isSent ? "items-end" : "items-start")}>
      {hasRenderableNormalized &&
        (isBare ? (
          <div
            className={cn(
              "max-w-full rounded-2xl transition-all",
              !isCall && isSelected && "ring-2 ring-blue-400 ring-offset-2",
            )}
          >
            <ZaloRichMessageContent
              normalized={normalized}
              isOwn={isSent}
              onDarkSurface={false}
              isSelected={isSelected}
              onCallBack={onCallBack}
              onOpenImage={onImageClick}
              onContactMessage={onContactMessage}
            />
          </div>
        ) : (
          <div className={bubbleClass}>
            <ZaloRichMessageContent
              normalized={normalized}
              isOwn={isSent}
              onDarkSurface={false}
              isSelected={isSelected}
              onCallBack={onCallBack}
              onOpenImage={onImageClick}
              onContactMessage={onContactMessage}
            />
          </div>
        ))}

      {/* Optimistic 0ms preview cho ảnh/file/thoại đang tải lên (blob: URL) */}
      {optimisticBlobAssets.length > 0 && normalized.attachments.length === 0 && (
        <div className={cn("flex flex-col gap-1.5 max-w-[300px]", isSent ? "items-end" : "items-start")}>
          {optimisticBlobAssets.map((asset, idx) => {
            if (asset.mimeType.startsWith("image/")) {
              return (
                <div
                  key={`${asset.url}-${idx}`}
                  className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-1 shadow-xs"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={asset.url}
                    alt={asset.filename}
                    className="max-h-56 max-w-[280px] rounded-xl object-cover"
                  />
                </div>
              );
            }
            if (asset.mimeType.startsWith("audio/") || message.type === "chat.voice") {
              return (
                <div
                  key={`${asset.url}-${idx}`}
                  className="min-w-[232px] max-w-[280px] rounded-2xl border border-slate-200/90 bg-white p-2 shadow-2xs"
                >
                  <audio src={asset.url} controls preload="metadata" className="h-9 w-full" />
                </div>
              );
            }
            return (
              <div
                key={`${asset.url}-${idx}`}
                className="flex items-center gap-2 rounded-2xl border border-blue-200/80 bg-[#f4f8ff] px-3 py-2 text-xs text-slate-800 shadow-2xs"
              >
                <MaterialIcon name="description" className="shrink-0 text-[16px] text-[#0068FF]" />
                <span className="truncate font-semibold">{asset.filename}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Overlay xem ảnh toàn màn hình — bấm vào 1 ảnh trong đoạn chat mở overlay này,
// trượt qua lại (nút mũi tên, phím ←/→, hoặc vuốt trên mobile) để xem hết các
// ảnh khác đã gửi/nhận trong CÙNG hội thoại (urls đã được tính theo đúng thứ
// tự tin nhắn cũ -> mới ở component cha).
function ZaloImageLightbox({
  urls,
  index,
  onClose,
  onNavigate,
}: {
  urls: string[];
  index: number;
  onClose: () => void;
  onNavigate: (nextIndex: number) => void;
}) {
  const touchStartXRef = useRef<number | null>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && urls.length > 1) onNavigate((index - 1 + urls.length) % urls.length);
      else if (e.key === "ArrowRight" && urls.length > 1) onNavigate((index + 1) % urls.length);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [index, urls.length, onClose, onNavigate]);

  const url = urls[index];
  if (!url) return null;

  const goPrev = () => onNavigate((index - 1 + urls.length) % urls.length);
  const goNext = () => onNavigate((index + 1) % urls.length);

  return (
    <div
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/90 backdrop-blur-xs"
      onClick={onClose}
      onTouchStart={(e) => { touchStartXRef.current = e.touches[0]?.clientX ?? null; }}
      onTouchEnd={(e) => {
        const startX = touchStartXRef.current;
        touchStartXRef.current = null;
        if (startX == null || urls.length <= 1) return;
        const deltaX = (e.changedTouches[0]?.clientX ?? startX) - startX;
        if (Math.abs(deltaX) < 50) return;
        if (deltaX > 0) goPrev();
        else goNext();
      }}
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        title="Đóng (Esc)"
        className="absolute top-4 right-4 z-10 text-white/80 transition hover:text-white"
      >
        <MaterialIcon name="close" className="text-3xl" />
      </button>
      {urls.length > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); goPrev(); }}
            title="Ảnh trước (←)"
            className="absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/30 p-2 text-white/80 transition hover:bg-black/50 hover:text-white sm:left-6"
          >
            <MaterialIcon name="chevron_left" className="text-3xl" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); goNext(); }}
            title="Ảnh sau (→)"
            className="absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/30 p-2 text-white/80 transition hover:bg-black/50 hover:text-white sm:right-6"
          >
            <MaterialIcon name="chevron_right" className="text-3xl" />
          </button>
          <div className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-black/40 px-3 py-1 text-xs font-semibold text-white/80">
            {index + 1} / {urls.length}
          </div>
        </>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt="Xem ảnh"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] max-w-[92vw] select-none rounded object-contain shadow-2xl"
      />
    </div>
  );
}

function ZaloFilePreviewItem({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImage = file.type.startsWith("image/");
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage) return;
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file, isImage]);

  if (isImage && objectUrl) {
    return (
      <div className="relative group rounded-lg overflow-hidden border border-slate-200 bg-white shadow-xs">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objectUrl} alt={file.name} className="h-14 w-14 object-cover" />
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-1 right-1 bg-black/60 hover:bg-[#E3000F] text-white rounded-full p-0.5 transition shadow-xs"
          title="Xóa ảnh"
        >
          <MaterialIcon name="close" className="text-[10px]" />
        </button>
        <div className="absolute bottom-0 inset-x-0 bg-black/60 text-[9px] text-white px-1 py-0.5 truncate text-center opacity-0 group-hover:opacity-100 transition-opacity">
          {file.name}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg px-2.5 py-1 text-[11px]">
      <MaterialIcon name="attach_file" className="text-[14px] text-slate-500" />
      <span className="text-slate-700 max-w-[140px] truncate font-medium">{file.name}</span>
      <button
        type="button"
        onClick={onRemove}
        className="text-slate-400 hover:text-[#E3000F] transition ml-1"
        title="Xóa file"
      >
        <MaterialIcon name="close" className="text-[12px]" />
      </button>
    </div>
  );
}
function looksLikeVnPhoneQuery(raw: string): boolean {
  const digits = raw.replace(/[\s.\-()]/g, "");
  return /^(\+?84|0)\d{8,10}$/.test(digits);
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function ZaloInboxAdminShell() {
  const { user } = useAppAuth();
  const inbox = useZaloAdminInbox();
  const push = useZaloPushNotifications();
  const { getBadgeFor: getSlaBadgeFor } = useSlaLiveBadges("zalo");

  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    void Promise.resolve().then(() => setMounted(true));
  }, []);

  const [panelTab, setPanelTab] = useState<PanelTab>("templates");
  const [templateGroupId, setTemplateGroupId] = useState("greeting");
  const [inboxTemplates, setInboxTemplates] = useState<QuickInboxTemplate[]>([]);

  useEffect(() => {
    allPlatformQuickInboxService
      .getAll()
      .then((res) => {
        if (res.success && Array.isArray(res.data) && res.data.length > 0) {
          setInboxTemplates(res.data);
        }
      })
      .catch((err) => console.debug("Load quick inbox templates error:", err));
  }, []);

  const replyGroups = useMemo(() => {
    if (!inboxTemplates || inboxTemplates.length === 0) {
      return QUICK_REPLY_GROUPS;
    }
    const map: Record<string, { id: string; label: string; items: string[] }> = {};
    inboxTemplates.forEach((t) => {
      const label = (t.label || "Chào hỏi").trim();
      const id = label.toLowerCase().replace(/\s+/g, "_");
      if (!map[id]) {
        map[id] = { id, label, items: [] };
      }
      if (t.content) {
        map[id].items.push(t.content);
      }
    });
    const list = Object.values(map);
    return list.length > 0 ? list : QUICK_REPLY_GROUPS;
  }, [inboxTemplates]);
  const [noteDraftState, setNoteDraftState] = useState({ convId: "", value: "" });
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);

  // Auto-expand textarea theo nội dung gõ (Min: 46px, Max: 160px kèm thanh cuộn mượt)
  useEffect(() => {
    if (!chatInputRef.current) return;
    const el = chatInputRef.current;
    el.style.height = "auto";
    const newHeight = Math.min(Math.max(el.scrollHeight, 46), 160);
    el.style.height = `${newHeight}px`;
  }, [inbox.reply]);
  const activeConvIdRef = useRef<string>("");
  const pendingScrollToBottomRef = useRef<boolean>(true);
  const groupMembersLoadKeyRef = useRef<string | null>(null);

  // States for account edit
  const [editLabel, setEditLabel] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [isSavingAccount, setIsSavingAccount] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showAccountsModal, setShowAccountsModal] = useState(false);
  const [isRightPaneOpen, setIsRightPaneOpen] = useState(false);
  const [startingDmSenderId, setStartingDmSenderId] = useState<string | null>(null);

  // States for campaign / multi-message forwarding
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [autoSendTargetIds, setAutoSendTargetIds] = useState<string[]>([]);
  const [autoSendSearchQuery, setAutoSendSearchQuery] = useState("");
  const [manualRecipients, setManualRecipients] = useState("");
  const [campaignMode, setCampaignMode] = useState<CampaignMode>("both");
  const [isSendingCampaign, setIsSendingCampaign] = useState(false);
  const [campaignSuccess, setCampaignSuccess] = useState<string | null>(null);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const [campaignLogs, setCampaignLogs] = useState<{ name: string; status: "sending" | "success" | "failed" }[]>([]);
  const [editedMessagesText, setEditedMessagesText] = useState<Record<string, string>>({});
  const [showCrmModal, setShowCrmModal] = useState(false);

  // Real CRM Modals & Drawers State
  const [showDealModal, setShowDealModal] = useState(false);
  const [showQuoteModal, setShowQuoteModal] = useState(false);
  const [showCustomerDrawer, setShowCustomerDrawer] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showInternalNoteModal, setShowInternalNoteModal] = useState(false);
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const overflowMenuRef = useRef<HTMLDivElement>(null);

  // Confirmation Dialog State
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmText?: string;
    variant?: "destructive" | "default";
    onConfirm: () => void;
  }>({
    open: false,
    title: "",
    description: "",
    confirmText: "Xác nhận",
    variant: "default",
    onConfirm: () => {},
  });

  useEffect(() => {
    if (!showOverflowMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (overflowMenuRef.current && !overflowMenuRef.current.contains(e.target as Node)) {
        setShowOverflowMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showOverflowMenu]);

  // Form State for Drawers
  const [dealTitle, setDealTitle] = useState("");
  const [dealValue, setDealValue] = useState("50.000.000");
  const [quoteTitle, setQuoteTitle] = useState("");
  const [quoteValue, setQuoteValue] = useState("50.000.000");
  const [taskTitle, setTaskTitle] = useState("");
  const [assignee, setAssignee] = useState(user?.name || user?.email || "Chưa phân công");

  // File Input Refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const jumpToConvRef = useRef<string | null>(null);
  const jumpToAccountRef = useRef<string | null>(null);
  const pendingUrlAccountRef = useRef<string | null>(null);
  const jumpToPhoneRef = useRef<string | null>(null);

  const selectedAccountIdRef = useRef(inbox.selectedAccountId);
  selectedAccountIdRef.current = inbox.selectedAccountId;

  const handleSelectAccount = useCallback(
    (accountId: string) => {
      inbox.onSelectAccount(accountId);
      const currentAccountParam = searchParams.get("account") || "";
      const currentConvParam = searchParams.get("conv") || "";
      if (currentAccountParam !== accountId || (currentConvParam && currentAccountParam !== accountId)) {
        pendingUrlAccountRef.current = accountId;
        const nextParams = new URLSearchParams(searchParams.toString());
        if (accountId) {
          nextParams.set("account", accountId);
        } else {
          nextParams.delete("account");
        }
        if (currentConvParam && currentAccountParam !== accountId) {
          nextParams.delete("conv");
        }
        const qs = nextParams.toString();
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      }
    },
    [inbox.onSelectAccount, pathname, router, searchParams]
  );

  const urlAccount = searchParams.get("account");

  useEffect(() => {
    const normalizedUrlAccount = urlAccount || "";
    if (pendingUrlAccountRef.current !== null) {
      if (normalizedUrlAccount !== pendingUrlAccountRef.current) {
        return;
      }
      pendingUrlAccountRef.current = null;
      jumpToAccountRef.current = urlAccount;
      return;
    }
    if (!urlAccount) {
      jumpToAccountRef.current = null;
      return;
    }
    if (jumpToAccountRef.current === urlAccount) return;
    jumpToAccountRef.current = urlAccount;
    if (selectedAccountIdRef.current !== urlAccount) {
      inbox.onSelectAccount(urlAccount);
    }
  }, [urlAccount, inbox.onSelectAccount]);

  useEffect(() => {
    const targetConv = searchParams.get("conv") || searchParams.get("conversation");
    if (!targetConv || jumpToConvRef.current === targetConv) return;
    // SU CO THAT (2026-10-04): useRef chi chan duoc trong CUNG 1 lan mount -
    // neu trang bi reload lien tuc (vd do ket hop voi loi auth/me cham gay
    // "van dang nhap bi vang ra" o thoi diem do), moi lan reload la 1 mount
    // MOI, jumpToConvRef tro ve null, effect nay goi lai resolveZaloConversationAccount
    // tu dau - da gay flood hang nghin request /resolve-account trong vai
    // phut, nghet CPU backend toi 86%+ lam MOI API (ke ca auth/me) bi xep
    // hang/timeout - dung la nguyen nhan goc cua "dang nhap gg xac nhan lau,
    // load lau, reload bi vang login". Them lop chan bang sessionStorage
    // (song qua ca reload trang that, chi mat khi dong tab) voi cooldown
    // ngan - neu da thu goi conv nay trong 15s gan day thi bo qua, tranh
    // vong lap tu tang toc do.
    const cooldownKey = `zalo-resolve-attempt:${targetConv}`;
    try {
      const lastAttempt = Number(window.sessionStorage.getItem(cooldownKey) || 0);
      if (Date.now() - lastAttempt < 15000) {
        jumpToConvRef.current = targetConv;
        return;
      }
      window.sessionStorage.setItem(cooldownKey, String(Date.now()));
    } catch {
      // sessionStorage khong kha dung (vd private mode chan) - van tiep tuc,
      // chi mat lop chan qua-reload, khong chan ca luong binh thuong.
    }
    jumpToConvRef.current = targetConv;
    (async () => {
      try {
        const res = await resolveZaloConversationAccount(targetConv);
        if (res?.account_id) {
          inbox.onSelectAccount(res.account_id);
        }
      } catch (e) {
        console.warn("Không tự động mở được hội thoại từ link Xử lý:", e);
      }
    })();
  }, [searchParams, inbox]);

  useEffect(() => {
    const targetConv = jumpToConvRef.current;
    if (!targetConv || !inbox.selectedAccountId) return;
    if (inbox.filtered.some((c) => c.conv_id === targetConv)) {
      inbox.openChat(targetConv);
      jumpToConvRef.current = null;
    }
  }, [inbox.selectedAccountId, inbox.filtered, inbox]);



  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [showSalesAssetPicker, setShowSalesAssetPicker] = useState(false);
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null);
  const [currentLead, setCurrentLead] = useState<Customer | null>(null);
  const [convPhoneMap, setConvPhoneMap] = useState<Record<string, string>>({});
  const [editingPhoneConvId, setEditingPhoneConvId] = useState<string | null>(null);
  const [inputPhoneDraft, setInputPhoneDraft] = useState<string>("");
  const [isSavingPhone, setIsSavingPhone] = useState<boolean>(false);

  const handleSavePhone = async () => {
    const convId = inbox.openConv;
    if (!convId) return;
    const cleanDigits = inputPhoneDraft.replace(/\D/g, "");
    if (!cleanDigits) {
      inbox.showToast("Vui lòng nhập số điện thoại hợp lệ", false);
      return;
    }
    const formatted = formatZaloPhoneDisplay(cleanDigits);
    setIsSavingPhone(true);
    try {
      // Cập nhật UI lạc quan ngay trong 0ms
      setConvPhoneMap((prev) => ({ ...prev, [convId]: formatted }));
      setEditingPhoneConvId(null);

      // Gọi API lưu vĩnh viễn vào DB
      const res = await saveConversationPhone(convId, cleanDigits, selectedName || "Zalo User");
      if (res?.success) {
        inbox.showToast("Đã lưu số điện thoại cho khách hàng", true);
      }
    } catch (e) {
      console.error("Save phone failed:", e);
    } finally {
      setIsSavingPhone(false);
    }
  };

  // Danh sach Sale/Presale cho form "Tạo cơ hội" (DealFormModal yeu cau chon
  // "Sale phu trach" o nhanh tao moi) - truoc day modal mo voi agents={[]}
  // hardcode (xem thao/CRM_KNOWN_BUGS_FIXED.md muc 3), dropdown rong khong
  // the hoan tat form. Fetch 1 lan khi mount, khong phu thuoc hoi thoai dang mo.
  const [crmAgents, setCrmAgents] = useState<CrmUserOption[]>([]);
  useEffect(() => {
    let alive = true;
    void seedingCrmRepository.getAgents().then(list => { if (alive) setCrmAgents(list); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!inbox.openConv) {
      setCurrentLead(null);
      return;
    }
    let cancelled = false;
    setCurrentLead(null);
    void (async () => {
      try {
        const lead = await customerLeadService.getByConvId(inbox.openConv);
        if (!cancelled) setCurrentLead(lead);
      } catch {
        if (!cancelled) setCurrentLead(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [inbox.openConv]);

  // Tự động tìm kiếm và lưu số điện thoại cho hội thoại Zalo đang mở
  useEffect(() => {
    const convId = inbox.openConv;
    if (!convId) return;

    let cancelled = false;

    // 1. Ưu tiên số từ currentLead
    if (currentLead?.phone) {
      const formatted = formatZaloPhoneDisplay(currentLead.phone);
      if (formatted) {
        setConvPhoneMap((prev) => (prev[convId] === formatted ? prev : { ...prev, [convId]: formatted }));
        return;
      }
    }

    // 2. Quét tin nhắn tìm SĐT (thẻ danh thiếp, SĐT nội tuyến hoặc text thường)
    if (inbox.messages && inbox.messages.length > 0) {
      for (const m of inbox.messages) {
        if (m.is_deleted) continue;
        const norm = normalizeAdminLibraryMessage(m);
        const contactPhone = norm.attachments.find((att) => att.kind === "contact" && att.phone)?.phone;
        const candidatePhone =
          contactPhone ||
          norm.inlinePhones[0]?.normalized ||
          (m.content ? extractPhoneFromTextOrCard(m.content) : null);
        if (candidatePhone) {
          const formatted = formatZaloPhoneDisplay(candidatePhone);
          if (formatted) {
            setConvPhoneMap((prev) => (prev[convId] === formatted ? prev : { ...prev, [convId]: formatted }));
            return;
          }
        }
      }
    }

    // 3. Tra cứu từ backend API (customer_leads hoặc auto_seeding_comments)
    void (async () => {
      try {
        const data = await getConversationPhone(convId);
        if (!cancelled && data?.success && data?.phone) {
          const formatted = formatZaloPhoneDisplay(data.phone);
          if (formatted) {
            setConvPhoneMap((prev) => (prev[convId] === formatted ? prev : { ...prev, [convId]: formatted }));
          }
        }
      } catch {
        // ignore network error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [inbox.openConv, currentLead?.phone, inbox.messages]);

  const [showMentionPicker, setShowMentionPicker] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionAtPos, setMentionAtPos] = useState<number | null>(null);
  const [showStickerPicker, setShowStickerPicker] = useState(false);
  const [reactionPicker, setReactionPicker] = useState<{ id: string; openDown: boolean } | null>(null);
  const [messageMenu, setMessageMenu] = useState<{ id: string; openDown: boolean } | null>(null);
  const [showSearchPanel, setShowSearchPanel] = useState(false);
  const [callModalOpen, setCallModalOpen] = useState(false);
  const [callModalMode, setCallModalMode] = useState<"voice" | "video">("voice");
  const [acceptedInboundSession, setAcceptedInboundSession] = useState<ZaloDirectCallSession | null>(null);

  const resolvedIncomingCall = useMemo(
    () => enrichIncomingCallWithConversation(inbox.incomingCall, inbox.conversations),
    [inbox.incomingCall, inbox.conversations],
  );

  const {
    selectedAccountId: inboxAccountId,
    setIncomingCall: setInboxIncomingCall,
    showToast: showInboxToast,
  } = inbox;

  const handleAcceptIncomingCall = useCallback(
    async (call: ZaloDirectCallSession) => {
      const acc = inboxAccountId || call.account_id || "default";
      try {
        const res = await controlZaloDirectCall(call.session_id, "accept", "called", acc);
        const sess = res?.session || { ...call, status: "connected" as const };
        setInboxIncomingCall(null);
        setAcceptedInboundSession(sess);
        setCallModalMode(sess.call_type === 2 || sess.call_type === 3 ? "video" : "voice");
        setCallModalOpen(true);
      } catch (err) {
        showInboxToast(
          err instanceof Error ? `Không thể nhận cuộc gọi: ${err.message}` : "Không thể nhận cuộc gọi Zalo.",
          false,
        );
      }
    },
    [inboxAccountId, setInboxIncomingCall, showInboxToast],
  );

  const handleRejectIncomingCall = useCallback(
    async (call: ZaloDirectCallSession) => {
      const acc = inboxAccountId || call.account_id || "default";
      try {
        await controlZaloDirectCall(call.session_id, "reject", "noanswer", acc);
      } catch {
        /* ignore network error when dismissing */
      } finally {
        setInboxIncomingCall(null);
      }
    },
    [inboxAccountId, setInboxIncomingCall],
  );

  // Tính toán hướng mở (bung xuống dưới hay lên trên) dựa trên khoảng cách THỰC TẾ tới đỉnh khung cuộn chatScrollRef
  const computeMenuOpenDown = (el: HTMLElement): boolean => {
    const btnRect = el.getBoundingClientRect();
    if (chatScrollRef.current) {
      const containerRect = chatScrollRef.current.getBoundingClientRect();
      const distFromContainerTop = btnRect.top - containerRect.top;
      // Menu cao ~130px. Nếu khoảng cách tới đỉnh khung cuộn < 170px, BẮT BUỘC bung XUỐNG DƯỚI để không bị che
      return distFromContainerTop < 170;
    }
    return btnRect.top < 450;
  };

  // Click outside để tự động đóng menu thao tác 3 chấm và picker cảm xúc
  useEffect(() => {
    if (!messageMenu && !reactionPicker) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (!target.closest("[data-msg-menu]") && !target.closest("[data-msg-menu-btn]")) {
        setMessageMenu(null);
      }
      if (!target.closest("[data-zalo-reaction-ui]") && !target.closest("[data-zalo-reaction-btn]")) {
        setReactionPicker(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [messageMenu, reactionPicker]);

  // Overlay xem ảnh (lightbox) & Kho Ảnh/File/Link cho tab Thông tin (tách từ normalizeStoredMessage)
  const [lightboxState, setLightboxState] = useState<{ urls: string[]; index: number } | null>(null);
  const [infoMediaTab, setInfoMediaTab] = useState<"media" | "files" | "links">("media");

  const conversationAssetsSummary = useMemo(() => {
    const imageUrls: string[] = [];
    const seenImages = new Set<string>();
    const mediaItems: Array<{ kind: "image" | "video"; url: string; thumbUrl?: string; title?: string }> = [];
    const seenMedia = new Set<string>();
    const fileItems: Array<{
      name: string;
      url?: string;
      ext?: string;
      sizeBytes?: number;
      isFolder?: boolean;
      expired?: boolean;
    }> = [];
    const seenFiles = new Set<string>();
    const linkItems: Array<{ url: string; title: string; domain: string }> = [];
    const seenLinks = new Set<string>();

    for (const m of inbox.messages) {
      if (m.is_deleted) continue;
      const norm = normalizeAdminLibraryMessage(m);
      if (norm.isRecalled || norm.kind === "undo") continue;

      for (const att of norm.attachments) {
        if ((att.kind === "image" || att.kind === "gif" || att.kind === "doodle") && att.url) {
          if (!seenImages.has(att.url)) {
            seenImages.add(att.url);
            imageUrls.push(att.url);
          }
          if (!seenMedia.has(att.url)) {
            seenMedia.add(att.url);
            mediaItems.push({ kind: "image", url: att.url, thumbUrl: att.thumb_url, title: att.title });
          }
        } else if (att.kind === "video" && att.url) {
          if (!seenMedia.has(att.url)) {
            seenMedia.add(att.url);
            mediaItems.push({ kind: "video", url: att.url, thumbUrl: att.thumb_url, title: att.title || "Video" });
          }
        } else if (att.kind === "file" || att.kind === "folder") {
          const key = att.url || `${att.name || ""}-${att.size_bytes || ""}`;
          if (key && !seenFiles.has(key)) {
            seenFiles.add(key);
            fileItems.push({
              name: att.name || att.title || (att.kind === "folder" ? "Thư mục được chia sẻ" : "Tệp đính kèm"),
              url: att.url,
              ext: att.ext,
              sizeBytes: att.size_bytes,
              isFolder: att.kind === "folder" || att.is_folder,
              expired: att.expired || !att.url,
            });
          }
        } else if (att.kind === "link" && att.url) {
          if (!seenLinks.has(att.url)) {
            seenLinks.add(att.url);
            let domain = att.domain || "";
            if (!domain) {
              try {
                domain = new URL(att.url).hostname.replace(/^www\./i, "");
              } catch {
                domain = "";
              }
            }
            linkItems.push({
              url: att.url,
              title: att.title || domain || att.url,
              domain,
            });
          }
        }
      }

      for (const inlineUrl of norm.inlineUrls) {
        if (!inlineUrl || seenLinks.has(inlineUrl)) continue;
        seenLinks.add(inlineUrl);
        let domain = "";
        try {
          domain = new URL(inlineUrl).hostname.replace(/^www\./i, "");
        } catch {
          domain = "";
        }
        linkItems.push({
          url: inlineUrl,
          title: domain || inlineUrl,
          domain,
        });
      }
    }

    return {
      chatImageUrls: imageUrls,
      mediaItems: mediaItems.reverse(),
      fileItems: fileItems.reverse(),
      linkItems: linkItems.reverse(),
    };
  }, [inbox.messages]);

  const handleImageClick = (url: string) => {
    if (!url) return;
    const idx = conversationAssetsSummary.chatImageUrls.indexOf(url);
    if (idx >= 0) {
      setLightboxState({ urls: conversationAssetsSummary.chatImageUrls, index: idx });
    } else {
      // Hỗ trợ phóng to ảnh QR ngân hàng hoặc ảnh đơn ngoài luồng chatImageUrls
      setLightboxState({ urls: [url], index: 0 });
    }
  };

  const [forwardingMessage, setForwardingMessage] = useState<ZaloLibraryMessage | null>(null);
  const [newChatModalOpen, setNewChatModalOpen] = useState(false);
  const [phoneSearchQuery, setPhoneSearchQuery] = useState<string | undefined>(undefined);

  // In-Place Zalo Phone Search (Chuẩn Zalo 1:1 - Tự trích xuất tên & SĐT đổ xuống và có nút nhắn tin ngay)
  const [inlinePhoneResult, setInlinePhoneResult] = useState<ZaloFoundUser | null>(null);
  const [isSearchingPhone, setIsSearchingPhone] = useState(false);
  const [inlinePhoneError, setInlinePhoneError] = useState<string | null>(null);
  const [isStartingInlineChat, setIsStartingInlineChat] = useState(false);

  useEffect(() => {
    const rawQuery = inbox.searchQuery.trim();
    if (!looksLikeVnPhoneQuery(rawQuery)) {
      setInlinePhoneResult(null);
      setInlinePhoneError(null);
      setIsSearchingPhone(false);
      return;
    }

    const activeAccountId = inbox.selectedAccountId || inbox.sessions[0]?.account_id;
    if (!activeAccountId) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsSearchingPhone(true);
      setInlinePhoneError(null);
      try {
        const res = await findZaloUser(activeAccountId, rawQuery, "phone");
        if (!cancelled) {
          setInlinePhoneResult(res);
        }
      } catch (err: any) {
        if (!cancelled) {
          setInlinePhoneResult(null);
          setInlinePhoneError(err?.message || "Không tìm thấy người dùng với số điện thoại này");
        }
      } finally {
        if (!cancelled) setIsSearchingPhone(false);
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [inbox.searchQuery, inbox.selectedAccountId, inbox.sessions]);

  const handleOpenInlinePhoneChat = async (targetUser: ZaloFoundUser) => {
    const activeAccountId = inbox.selectedAccountId || inbox.sessions[0]?.account_id;
    if (!activeAccountId) {
      inbox.showToast("Chưa chọn tài khoản Zalo để gửi tin", false);
      return;
    }
    const targetPhone = (targetUser as any).phone_e164 || (inbox.searchQuery || "").replace(/\D/g, "");
    setIsStartingInlineChat(true);
    try {
      const res = await createZaloUserThread(activeAccountId, {
        user_id: targetUser.user_id,
        display_name: targetUser.display_name,
        avatar_url: targetUser.avatar_url ?? null,
        phone: targetPhone || undefined,
      });
      if (res?.conversation_id && targetPhone) {
        try {
          await saveConversationPhone(res.conversation_id, targetPhone, targetUser.display_name);
        } catch {}
      }
      if (res?.conversation_id) {
        inbox.setSearchQuery("");
        setInlinePhoneResult(null);
        void inbox.refreshConversations();
        inbox.openChat(res.conversation_id);
        inbox.showToast(`Đã mở cuộc trò chuyện với ${targetUser.display_name}`, true);
      } else {
        throw new Error("Không nhận được mã cuộc trò chuyện");
      }
    } catch (err: any) {
      inbox.showToast(err?.message || "Không thể mở chat với người này", false);
    } finally {
      setIsStartingInlineChat(false);
    }
  };

  // Luong dong bo tu 4 module CRM qua URL: ?phone=0931969552
  useEffect(() => {
    const rawPhone = searchParams.get("phone");
    if (!rawPhone) return;
    const cleanPhone = rawPhone.replace(/\D/g, "").replace(/^(\+84|84)/, "0");
    if (!cleanPhone || jumpToPhoneRef.current === cleanPhone) return;
    jumpToPhoneRef.current = cleanPhone;

    // Tu dong cap nhat o tim kiem
    inbox.setSearchQuery(cleanPhone);
  }, [searchParams, inbox]);

  useEffect(() => {
    const targetPhone = jumpToPhoneRef.current;
    const activeAccountId = inbox.selectedAccountId || inbox.sessions[0]?.account_id;
    if (!targetPhone || !activeAccountId) return;

    // Check cooldown ngan de khong bi lap lai
    const phoneCooldownKey = `zalo-phone-jump:${targetPhone}`;
    try {
      const last = Number(window.sessionStorage.getItem(phoneCooldownKey) || 0);
      if (Date.now() - last < 10000) return;
      window.sessionStorage.setItem(phoneCooldownKey, String(Date.now()));
    } catch {}

    let cancelled = false;
    (async () => {
      try {
        // 1. Kiem tra xem da co hoi thoai trong danh sach chua
        const existing = inbox.filtered.find((c) =>
          (c.name && c.name.includes(targetPhone)) ||
          (c.latest_sender_name && c.latest_sender_name.includes(targetPhone)) ||
          (c.conv_id && c.conv_id.includes(targetPhone))
        );
        if (existing) {
          inbox.openChat(existing.conv_id);
          jumpToPhoneRef.current = null;
          return;
        }

        // 2. Neu chua co, tu dong tra cuu tren Zalo
        setIsSearchingPhone(true);
        const res = await findZaloUser(activeAccountId, targetPhone, "phone");
        if (cancelled) return;
        if (res && res.user_id) {
          setInlinePhoneResult(res);
          void handleOpenInlinePhoneChat(res);
          jumpToPhoneRef.current = null;
        } else {
          setInlinePhoneError("Không tìm thấy tài khoản Zalo với SĐT " + targetPhone);
        }
      } catch (err: any) {
        if (!cancelled) {
          setInlinePhoneError(err?.message || "Lỗi tra cứu SĐT Zalo");
        }
      } finally {
        if (!cancelled) setIsSearchingPhone(false);
      }
    })();

    return () => { cancelled = true; };
  }, [inbox.selectedAccountId, inbox.sessions, inbox.filtered]);

  const [customQuickReplies, setCustomQuickReplies] = useState<ZaloQuickReply[]>([]);
  const [showSaveTemplateForm, setShowSaveTemplateForm] = useState(false);
  const [newTemplateLabel, setNewTemplateLabel] = useState("");
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);

  useEffect(() => {
    if (!inbox.selectedAccountId) {
      setCustomQuickReplies([]);
      return;
    }
    let cancelled = false;
    getZaloQuickReplies(inbox.selectedAccountId)
      .then((list) => {
        if (!cancelled) setCustomQuickReplies(list);
      })
      .catch(() => {
        if (!cancelled) setCustomQuickReplies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [inbox.selectedAccountId]);

  const handleSaveCurrentAsTemplate = async () => {
    const text = inbox.reply.trim();
    const label = newTemplateLabel.trim();
    if (!text || !label || !inbox.selectedAccountId) return;
    setIsSavingTemplate(true);
    try {
      const created = await createZaloQuickReply(inbox.selectedAccountId, { label, text });
      setCustomQuickReplies((prev) => [created, ...prev]);
      setNewTemplateLabel("");
      setShowSaveTemplateForm(false);
    } catch (e) {
      inbox.showToast(e instanceof Error ? e.message : "Không thể lưu mẫu nhắn nhanh.", false);
    } finally {
      setIsSavingTemplate(false);
    }
  };

  const handleDeleteQuickReply = async (replyId: number) => {
    if (!inbox.selectedAccountId) return;
    setCustomQuickReplies((prev) => prev.filter((r) => r.id !== replyId));
    try {
      await deleteZaloQuickReply(inbox.selectedAccountId, replyId);
    } catch (e) {
      inbox.showToast(e instanceof Error ? e.message : "Không thể xoá mẫu nhắn nhanh.", false);
    }
  };

  // Nhảy tới 1 tin nhắn tìm được — best-effort, chỉ hoạt động nếu tin đang
  // nằm trong danh sách ĐÃ TẢI (data-msg-anchor khớp source_message_id).
  const handleJumpToSearchedMessage = (message: ZaloLibraryMessage): boolean => {
    if (!message.source_message_id) return false;
    const el = chatScrollRef.current?.querySelector(
      `[data-msg-anchor="${CSS.escape(message.source_message_id)}"]`,
    ) as HTMLElement | null;
    if (!el) return false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("ring-2", "ring-[#E3000F]", "ring-offset-2");
    setTimeout(() => el.classList.remove("ring-2", "ring-[#E3000F]", "ring-offset-2"), 1600);
    return true;
  };

  // Tra ngược tin đang được trích dẫn TRONG danh sách đã tải sẵn (không gọi
  // API mới) — nếu tin gốc nằm ngoài phạm vi trang hiện tại, trả về undefined
  // và UI tự hiện fallback "Tin nhắn gốc" không nội dung.
  const findQuotedMessage = (replyToId: string | null | undefined) => {
    if (!replyToId) return undefined;
    return inbox.messages.find((m) => m.source_message_id === replyToId || m.id === replyToId);
  };

  const handleCopyMessage = (message: ZaloLibraryMessage) => {
    const normalized = normalizeAdminLibraryMessage(message);
    const text = (normalized.text || message.content || "").trim();
    if (!text) return;
    navigator.clipboard
      .writeText(text)
      .then(() => inbox.showToast("Đã copy tin nhắn", true))
      .catch(() => inbox.showToast("Không thể copy — trình duyệt chặn quyền clipboard", false));
  };

  const handleContactCardMessage = (attachment: ZaloAttachment) => {
    if (attachment.user_id) {
      void handleMessageSenderPrivately(attachment.user_id, attachment.name || "Người dùng Zalo");
      return;
    }
    if (attachment.phone) {
      setPhoneSearchQuery(attachment.phone);
      setNewChatModalOpen(true);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    setSelectedFiles((prev) => [...prev, ...files]);
    e.target.value = "";
  };

  // Dán hình trực tiếp vào ô nhắn tin (Ctrl+V) để gửi luôn, không cần bấm
  // chọn file — giống hành vi chuẩn của Zalo Web/app thật.
  const handlePasteImage = (e: React.ClipboardEvent<HTMLTextAreaElement | HTMLDivElement>) => {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    const files: File[] = [];

    // 1. Thử lấy từ e.clipboardData.files trực tiếp
    if (clipboardData.files && clipboardData.files.length > 0) {
      for (let i = 0; i < clipboardData.files.length; i += 1) {
        const f = clipboardData.files[i];
        if (f.type.startsWith("image/")) {
          files.push(f);
        }
      }
    }

    // 2. Thử lấy từ e.clipboardData.items (dán từ Snipping Tool, clipboard screenshot, browser copy)
    if (files.length === 0 && clipboardData.items && clipboardData.items.length > 0) {
      for (let i = 0; i < clipboardData.items.length; i += 1) {
        const item = clipboardData.items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            const ext = file.type.split("/")[1] || "png";
            const filename =
              file.name && file.name !== "image.png"
                ? file.name
                : `pasted_image_${Date.now()}_${i + 1}.${ext}`;
            const renamedFile = new File([file], filename, { type: file.type });
            files.push(renamedFile);
          }
        }
      }
    }

    if (files.length > 0) {
      e.preventDefault();
      setSelectedFiles((prev) => [...prev, ...files]);
      inbox.showToast(`Đã dán ${files.length} ảnh trực tiếp`, true);
    }
  };

  const handleSendReply = async () => {
    const text = inbox.reply.trim();
    if (!text && selectedFiles.length === 0) return;

    inbox.setReply("");
    setSelectedFiles([]);

    try {
      await inbox.sendMessage(text, selectedFiles.length > 0 ? selectedFiles : undefined);
    } catch (e) {
      console.error("Failed to send message via ZCA", e);
    }
  };

  const appendEmoji = (emoji: string) => {
    inbox.setReply((prev) => prev + emoji);
  };

  // Zalo tập trung: gõ "@" mở popup chọn thành viên nhóm (cần đã bấm "Quét thành
  // viên" ở tab Thông tin trước — xem inbox.groupMembers) — chèn mention token
  // {pos,uid,len} khớp format sendZaloMessageWithMentions cần.
  const handleReplyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    inbox.setReply(value);
    const caret = e.target.selectionStart ?? value.length;
    const atIdx = value.lastIndexOf("@", caret - 1);
    if (atIdx === -1 || /\s/.test(value.slice(atIdx + 1, caret))) {
      setShowMentionPicker(false);
      setMentionAtPos(null);
      return;
    }
    setMentionAtPos(atIdx);
    setMentionQuery(value.slice(atIdx + 1, caret));
    setShowMentionPicker(true);
  };

  const insertMention = (uid: string, displayName: string) => {
    if (mentionAtPos === null) return;
    const before = inbox.reply.slice(0, mentionAtPos);
    const after = inbox.reply.slice(mentionAtPos + 1 + mentionQuery.length);
    const label = `@${displayName}`;
    inbox.setReply(`${before}${label} ${after}`);
    inbox.setPendingMentions((prev) => [...prev, { pos: before.length, uid, len: label.length }]);
    setShowMentionPicker(false);
    setMentionAtPos(null);
    setMentionQuery("");
  };

  const filteredMentionCandidates = (inbox.groupMembers?.members ?? []).filter((m) =>
    !mentionQuery.trim() || m.display_name.toLowerCase().includes(mentionQuery.trim().toLowerCase())
  );

  const handleSendSticker = (sticker: { id: number; cateId: number }) => {
    setShowStickerPicker(false);
    void inbox.sendStickerAction(sticker);
  };

  // Đóng panel tìm tin nhắn khi đổi hội thoại — tránh tìm nhầm sang hội
  // thoại khác vẫn đang hiện kết quả cũ.
  useEffect(() => {
    setShowSearchPanel(false);
  }, [inbox.openConv]);

  const handleAutoSend = async () => {
    if (!inbox.selectedAccountId || selectedMessageIds.length === 0) return;

    setIsSendingCampaign(true);
    setCampaignError(null);
    setCampaignSuccess(null);
    setCampaignLogs([]);

    const manualLines = manualRecipients
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean);

    const targets: ZaloBroadcastTarget[] = [];

    // System targets
    autoSendTargetIds.forEach(id => {
      const conv = inbox.filtered.find(c => c.conv_id === id);
      if (conv) {
        targets.push({ group_id: conv.conv_id, group_name: conv.name || conv.conv_id });
      }
    });

    // Manual targets
    manualLines.forEach(line => {
      targets.push({ group_id: line, group_name: line });
    });

    if (targets.length === 0) {
      setCampaignError("Không tìm thấy người nhận hợp lệ.");
      setIsSendingCampaign(false);
      return;
    }

    setIsSendingCampaign(true);
    setCampaignError(null);
    setCampaignSuccess(null);
    setCampaignLogs([]);

    // Build text overrides
    const textOverrides: Record<string, string> = {};
    selectedMessageIds.forEach(msgId => {
      const text = editedMessagesText[msgId];
      if (text !== undefined) {
        textOverrides[msgId] = text;
      }
    });

    try {
      await createZaloBroadcast(inbox.selectedAccountId, {
        user_id: inbox.selectedAccountId,
        message_ids: selectedMessageIds,
        targets,
        content_mode: campaignMode,
        text_overrides: textOverrides,
      });

      // Simulate log stream for interactive view
      let currentIdx = 0;
      const logNext = () => {
        if (currentIdx >= targets.length) {
          setCampaignSuccess(`Đã gửi thành công đến ${targets.length} người nhận!`);
          setIsSendingCampaign(false);
          setAutoSendTargetIds([]);
          setSelectedMessageIds([]);
          setManualRecipients("");
        } else {
          const target = targets[currentIdx];
          setCampaignLogs(prev => [...prev, { name: target.group_name, status: "success" }]);
          currentIdx++;
          setTimeout(logNext, 300);
        }
      };
      logNext();
    } catch (e) {
      setCampaignError(e instanceof Error ? e.message : String(e));
      setIsSendingCampaign(false);
    }
  };

  // Reset selected campaign messages and target recipients when conversation or account changes
  useEffect(() => {
    void Promise.resolve().then(() => {
      setSelectedMessageIds([]);
      setEditedMessagesText({});
      setAutoSendTargetIds([]);
    });
  }, [inbox.openConv, inbox.selectedAccountId]);

  // Selected conversation objects mapped
  const selectedConv = useMemo<ZaloConv | null>(
    () => inbox.activeConvs.find((c) => c.conv_id === inbox.openConv) ?? null,
    [inbox.activeConvs, inbox.openConv]
  );
  const selectedArchive = useMemo(() => {
    return inbox.archives.find((a) => a.conv_id === inbox.openConv) ?? null;
  }, [inbox.archives, inbox.openConv]);

  const selectedName = inbox.archiveReading ? selectedArchive?.name : selectedConv?.name;
  const activeConvPhone = useMemo(() => {
    const convId = inbox.openConv;
    if (!convId) return "";
    if (convPhoneMap[convId]) return convPhoneMap[convId];
    if (currentLead?.phone) return formatZaloPhoneDisplay(currentLead.phone);
    return "";
  }, [inbox.openConv, convPhoneMap, currentLead?.phone]);

  const selectedPreview = inbox.archiveReading ? selectedArchive?.preview : selectedConv?.preview;
  const selectedNote = inbox.openConv ? (inbox.customerNotes[inbox.openConv] ?? selectedArchive?.note ?? "") : "";

  const activeTemplateGroup = replyGroups.find((g) => g.id === templateGroupId) || replyGroups[0] || QUICK_REPLY_GROUPS[0];
  const noteDraft = noteDraftState.convId === inbox.openConv ? noteDraftState.value : selectedNote;
  const setNoteDraft = (value: string) => setNoteDraftState({ convId: inbox.openConv, value });
  const noteChanged = noteDraft.trim() !== selectedNote.trim();

  // Hàm cuộn thẳng xuống tin nhắn cuối cùng (đáy feed)
  const scrollToBottom = useCallback((smooth = false) => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({
        behavior: smooth ? "smooth" : "auto",
        block: "end",
      });
    }
  }, []);

  // Khi chuyển sang hội thoại mới: bật cờ bắt buộc cuộn xuống đáy
  useEffect(() => {
    if (activeConvIdRef.current !== (inbox.openConv || "")) {
      activeConvIdRef.current = inbox.openConv || "";
      pendingScrollToBottomRef.current = true;
    }
    setMessageMenu(null);
    setReactionPicker(null);
    setLightboxState(null);
    groupMembersLoadKeyRef.current = null;
  }, [inbox.openConv, inbox.selectedAccountId]);

  // Luôn đảm bảo kéo xuống tin nhắn cuối cùng khi nạp xong hoặc khi có tin mới
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el || !inbox.openConv) return;

    // Nếu vừa đổi hội thoại hoặc đang chờ kéo xuống đáy
    if (pendingScrollToBottomRef.current) {
      if (inbox.messages.length > 0) {
        scrollToBottom(false);
        // Kích hoạt chuỗi kiểm tra đa mốc thời gian để đón đầu ảnh & layout DOM nạp xong
        requestAnimationFrame(() => scrollToBottom(false));
        const t1 = setTimeout(() => scrollToBottom(false), 50);
        const t2 = setTimeout(() => scrollToBottom(false), 150);
        const t3 = setTimeout(() => {
          scrollToBottom(false);
          pendingScrollToBottomRef.current = false;
        }, 350);
        return () => {
          clearTimeout(t1);
          clearTimeout(t2);
          clearTimeout(t3);
        };
      }
      return;
    }

    // Nếu đang ở trong hội thoại và phát sinh tin mới (gửi hoặc nhận):
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const lastMsg = inbox.messages[inbox.messages.length - 1];
    const isLatestSentByMe = Boolean(lastMsg?.is_sent || String(lastMsg?.id).startsWith("optimistic_"));
    
    // Nếu tin mới do mình gửi hoặc người dùng đang ở gần đáy (< 260px): tự động cuộn xuống
    if (isLatestSentByMe || distanceFromBottom < 260) {
      requestAnimationFrame(() => scrollToBottom(false));
      const t = setTimeout(() => scrollToBottom(false), 80);
      return () => clearTimeout(t);
    }
  }, [inbox.messages, inbox.openConv, scrollToBottom]);

  useEffect(() => {
    if (!inbox.openConv || !inbox.selectedAccountId || inbox.loadingGroupMembers) return;
    if (inbox.groupMembers?.group_id === inbox.openConv && inbox.groupMembers.members.length > 0) return;
    const loadKey = `${inbox.selectedAccountId}:${inbox.openConv}`;
    if (groupMembersLoadKeyRef.current === loadKey) return;
    const hasReceivedGroupSender = inbox.messages.some(
      (msg) => !msg.is_sent && msg.sender_id && msg.sender_id !== inbox.openConv,
    );
    if (hasReceivedGroupSender) {
      groupMembersLoadKeyRef.current = loadKey;
      void inbox.loadGroupMembers();
    }
  }, [inbox.openConv, inbox.selectedAccountId, inbox.messages, inbox.loadingGroupMembers, inbox.groupMembers]);

  const groupMemberByUid = useMemo(() => {
    if (!inbox.openConv || inbox.groupMembers?.group_id !== inbox.openConv) {
      return new Map<string, NonNullable<typeof inbox.groupMembers>["members"][number]>();
    }
    const entries = inbox.groupMembers.members.map((member) => [member.uid, member] as const);
    return new Map(entries);
  }, [inbox.groupMembers, inbox.openConv]);

  // Bot AI: cấu hình theo tài khoản + trạng thái từng hội thoại 1-1
  const [showBotSettings, setShowBotSettings] = useState(false);
  const [showBotLogs, setShowBotLogs] = useState(false);
  const botConfig = useZaloBotConfig(inbox.selectedAccountId || "");
  // Khớp backend (direct_thread_ids): hội thoại là 1-1 nếu thread_type='user' HOẶC is_friend=true.
  // Listener đôi khi lưu thread_type='group' cho chat 1-1 với bạn bè, nên không được chỉ nhìn thread_type.
  const openConvIsGroup =
    isZaloGroupConversationId(inbox.openConv || "") ||
    (() => {
      const conv = inbox.conversations.find((c) => c.conversation_id === inbox.openConv);
      return conv?.thread_type === "group" && !conv.is_friend;
    })();
  const botThreadId = inbox.openConv && !openConvIsGroup ? zaloThreadIdFromConversationId(inbox.openConv) : "";
  const botMayBeOn = !(botConfig.config && !botConfig.config.is_enabled);
  const botThread = useZaloBotThread(
    inbox.selectedAccountId || "",
    botThreadId,
    Boolean(botThreadId) && botMayBeOn && !inbox.archiveReading,
    `${inbox.isSending}|${inbox.messages.length}`
  );
  const botPausedThreadIds = useZaloBotPausedThreads(inbox.selectedAccountId || "", Boolean(botConfig.config?.is_enabled));

  // Current owner/account labels for display
  const ownerName = inbox.selectedOwnerInfo?.ownerName ?? inbox.ownerNames[inbox.selectedOwnerId] ?? "";
  const ownerEmail = inbox.selectedOwnerInfo?.ownerEmail ?? inbox.ownerEmails[inbox.selectedOwnerId] ?? "";
  const accountLabel = inbox.selectedAccountInfo
    ? inbox.selectedAccountInfo.label ?? inbox.selectedAccountInfo.phone ?? inbox.selectedAccountId
    : "";
  // Ai được phép bấm "Đăng nhập lại"/gọi extension cho account đang xem — trước đây
  // CHỈ cho phép khi ownerEmail khớp đúng email người gọi (owner_id resolve đúng
  // group của họ), nên admin/leader hoặc bất kỳ ai xem 1 account is_shared_with_all
  // (KHÔNG thuộc team mình, ownerEmail resolve rỗng) không hề thấy nút này — đúng
  // y bug "chưa login mà không có nút nào để gọi extension đăng nhập" report ngày
  // 2026-08-25. Giờ mở rộng: chủ sở hữu thật HOẶC admin/leader HOẶC account đã
  // đánh dấu dùng chung toàn công ty.
  const isOwnAccount = Boolean(
    ownerEmail && inbox.leaderEmail && ownerEmail.toLowerCase() === inbox.leaderEmail.toLowerCase()
  );
  const canManageAccountAuth =
    isOwnAccount ||
    inbox.role === "admin" ||
    inbox.role === "leader" ||
    Boolean(inbox.selectedAccountInfo?.is_shared_with_all);
  const accountStatus = inbox.selectedAccountId ? inbox.getAccountStatus(inbox.selectedAccountId) : "offline";

  // Sync edit account values
  useEffect(() => {
    if (inbox.selectedAccountInfo) {
      void Promise.resolve().then(() => {
        setEditLabel(inbox.selectedAccountInfo?.label || "");
        setEditPhone(inbox.selectedAccountInfo?.phone || "");
      });
    }
  }, [inbox.selectedAccountId, inbox.selectedAccountInfo]);

  // Stats calculation
  const stats = useMemo(() => {
    const activeList = inbox.activeConvs.filter((c) => !c.archived);
    return {
      total: activeList.length,
      unread: activeList.filter((c) => c.unread).length,
      needReply: activeList.filter((c) => c.unread || c.preview !== "").length,
      customers: activeList.filter((c) => c.is_customer).length,
      pushed: activeList.filter((c) => c.is_customer).length,
    };
  }, [inbox.activeConvs]);

  const appendTemplate = (text: string) => {
    inbox.setReply(inbox.reply.trim() ? `${inbox.reply.trim()}\n${text}` : text);
  };

  const appendAiSuggestion = (suggestion: string) => {
    const textToInsert = suggestion === "Giới thiệu dịch vụ"
      ? "Chào bạn, bên mình là Markee AI Agency chuyên cung cấp giải pháp Marketing và CRM cho doanh nghiệp ạ."
      : suggestion === "Gửi bảng báo giá chi tiết"
      ? "Chào anh, em gửi anh bảng báo giá chi tiết dịch vụ nhé ạ. Anh xem qua giúp em nhé."
      : suggestion === "Hỗ trợ triển khai"
      ? "Bên em sẽ hỗ trợ triển khai setup trực tiếp và hướng dẫn nhân sự sử dụng đầy đủ ạ."
      : "Dạ em cảm ơn anh/chị đã phản hồi!";
    inbox.setReply(inbox.reply.trim() ? `${inbox.reply.trim()}\n${textToInsert}` : textToInsert);
  };

  const appendSalesAsset = (asset: SalesAsset) => {
    const link = asset.sourceUrl || asset.shareUrl;
    const meta = [asset.projectName, asset.version].filter(Boolean).join(" - ");
    const text = `${asset.title}${meta ? ` (${meta})` : ""}\n${link}`;
    inbox.setReply(inbox.reply.trim() ? `${inbox.reply.trim()}\n${text}` : text);
    setShowSalesAssetPicker(false);
    inbox.showToast("Đã chèn tài liệu vào ô trả lời.", true);
  };

  const handleDocumentSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleFileChange(e);
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleFileChange(e);
  };
  const insertEmoji = (emoji: string) => {
    inbox.setReply(inbox.reply + emoji);
    setShowEmojiPicker(false);
  };

  const handleUpdateAccount = async () => {
    if (!inbox.selectedAccountId) return;
    setIsSavingAccount(true);
    try {
      await updateZaloAccount(inbox.selectedAccountId, {
        label: editLabel.trim() || undefined,
        phone: editPhone.trim() || undefined,
      });
      inbox.showToast("Đã cập nhật thông tin tài khoản Zalo", true);
      void inbox.refreshAccounts();
    } catch (e) {
      inbox.showToast("Không thể cập nhật tài khoản Zalo", false);
    } finally {
      setIsSavingAccount(false);
    }
  };

  const handleRestartListener = async () => {
    if (!inbox.selectedAccountId) return;
    try {
      await restartZaloAccountListener(inbox.selectedAccountId);
      inbox.showToast("Đã gửi yêu cầu khởi động lại Listener", true);
      void inbox.refreshAccounts();
    } catch (e) {
      inbox.showToast("Lỗi khi khởi động lại Listener", false);
    }
  };

  const handleDeleteAccount = () => {
    if (!inbox.selectedAccountId) return;
    setConfirmDialog({
      open: true,
      title: "Ẩn tài khoản Zalo",
      description: "Bạn có chắc chắn muốn ẩn tài khoản Zalo này khỏi hệ thống? Tài khoản sẽ không hiển thị trên danh sách nhưng dữ liệu vẫn được bảo lưu.",
      confirmText: "Ẩn tài khoản",
      variant: "default",
      onConfirm: async () => {
        try {
          await deleteZaloAccount(inbox.selectedAccountId, false);
          inbox.showToast("Đã ẩn tài khoản Zalo", true);
          handleSelectAccount("");
          void inbox.refreshAccounts();
        } catch (e) {
          inbox.showToast("Lỗi khi ẩn tài khoản Zalo", false);
        }
      },
    });
  };

  const handleDeleteFull = () => {
    if (!inbox.selectedAccountId) return;
    setConfirmDialog({
      open: true,
      title: "CẢNH BÁO: Xoá hoàn toàn tài khoản Zalo",
      description: "Hành động này sẽ xoá hoàn toàn file session đăng nhập Zalo trên VPS và toàn bộ dữ liệu chat trong hệ thống. Thao tác này không thể hoàn tác!",
      confirmText: "Xoá vĩnh viễn",
      variant: "destructive",
      onConfirm: async () => {
        try {
          await deleteZaloAccountFull(inbox.selectedAccountId, inbox.selectedOwnerId);
          inbox.showToast("Đã xoá hoàn toàn tài khoản Zalo", true);
          handleSelectAccount("");
          void inbox.refreshAccounts();
        } catch (e) {
          inbox.showToast("Lỗi khi xoá hoàn toàn tài khoản", false);
        }
      },
    });
  };

  const handleMessageSenderPrivately = async (senderId: string, senderName: string) => {
    if (!inbox.selectedAccountId || !senderId || startingDmSenderId) return;
    setStartingDmSenderId(senderId);
    try {
      const res = await createZaloUserThread(inbox.selectedAccountId, {
        user_id: senderId,
        display_name: senderName || `User ${senderId}`,
      });
      await inbox.refreshConversations();
      inbox.openChat(res.conversation_id);
      inbox.showToast(`Da mo hoi thoai rieng voi ${senderName || senderId}`, true);
    } catch (error) {
      inbox.showToast(error instanceof Error ? error.message : "Khong the mo hoi thoai rieng voi nguoi nay", false);
    } finally {
      setStartingDmSenderId(null);
    }
  };
  const handleVerifyKpi = async () => {
    if (!inbox.openConv || !inbox.selectedAccountId) return;
    try {
      await inbox.onSyncConversationMessages(inbox.openConv);
      inbox.showToast("Đã duyệt KPI hội thoại này!", true);
    } catch {
      inbox.showToast("Lỗi duyệt KPI", false);
    }
  };

  const handleSuggestKpi = async () => {
    if (!inbox.selectedAccountId) return;
    try {
      await inbox.bulkSuggestKpi();
      inbox.showToast("Đã đề xuất tính KPI hàng loạt thành công!", true);
    } catch {
      inbox.showToast("Lỗi đề xuất tính KPI", false);
    }
  };

  const groupedMessages = useMemo(() => {
    // ⚡ CLUSTER STAFF INHERITANCE:
    // Khi nhân viên gửi nhiều ảnh cùng lúc, Zalo tạo tin nhắn album chính kèm các tin con riêng lẻ.
    // Các tin ảnh con echo từ websocket không có staff_name nên được thừa hưởng từ tin nhắn cùng đợt gửi (<= 30s).
    const clonedMsgs: ZaloLibraryMessage[] = inbox.messages.map((m) => ({ ...m }));
    let currentCluster: ZaloLibraryMessage[] = [];

    const applyCluster = (cluster: ZaloLibraryMessage[]) => {
      if (cluster.length === 0) return;
      let clusterStaffName: string | null = null;
      let clusterStaffAvatar: string | null = null;

      for (const m of cluster) {
        const rawName =
          (m.staff_name && String(m.staff_name).trim()) ||
          ((m.raw_content as any)?.staff_name && String((m.raw_content as any).staff_name).trim()) ||
          ((m.raw_content as any)?.sender_staff?.name && String((m.raw_content as any).sender_staff.name).trim()) ||
          ((m.raw_content as any)?.sent_by_staff_name && String((m.raw_content as any).sent_by_staff_name).trim()) ||
          ((m.raw_content as any)?.sender?.name && String((m.raw_content as any).sender.name).trim()) ||
          null;
        if (rawName && !rawName.toLowerCase().includes("không rõ")) {
          clusterStaffName = rawName;
          clusterStaffAvatar =
            m.staff_avatar ||
            (m.raw_content as any)?.staff_avatar ||
            (m.raw_content as any)?.sender_staff?.avatar ||
            null;
          break;
        }
      }

      if (clusterStaffName) {
        for (const m of cluster) {
          if (!m.staff_name) {
            m.staff_name = clusterStaffName;
            if (clusterStaffAvatar && !m.staff_avatar) {
              m.staff_avatar = clusterStaffAvatar;
            }
          }
        }
      }
    };

    for (const msg of clonedMsgs) {
      const isSent = Boolean(msg.is_sent);
      if (!isSent) {
        applyCluster(currentCluster);
        currentCluster = [];
        continue;
      }
      const ts = Number(msg.ts) || 0;
      if (currentCluster.length === 0) {
        currentCluster.push(msg);
      } else {
        const prevTs = Number(currentCluster[currentCluster.length - 1].ts) || 0;
        if (ts > 0 && prevTs > 0 && Math.abs(ts - prevTs) <= 30000) {
          currentCluster.push(msg);
        } else {
          applyCluster(currentCluster);
          currentCluster = [msg];
        }
      }
    }
    applyCluster(currentCluster);

    const groups: { date: string; msgs: ZaloLibraryMessage[] }[] = [];
    for (const msg of clonedMsgs) {
      const date = formatDate(msg.timestamp_text ?? msg.time_text) || "Hom nay";
      const last = groups[groups.length - 1];
      if (!last || last.date !== date) {
        groups.push({ date, msgs: [msg] });
      } else {
        last.msgs.push(msg);
      }
    }
    return groups;
  }, [inbox.messages]);
  const panelH = "h-[620px]";

  return (
    <div className="w-full max-w-full text-[#1A1A1A] flex flex-col bg-white h-full min-h-0 overflow-hidden font-sans">
      {/* Hidden File Inputs for Native Attachments */}
      <input type="file" ref={documentInputRef} onChange={handleDocumentSelect} className="hidden" />
      <input type="file" accept="image/*" ref={imageInputRef} onChange={handleImageSelect} className="hidden" />

      <div className={cn(inbox.openConv ? "hidden lg:contents" : "contents")}>
        {/* ── Ultra-Compact Single-Tier Operational Toolbar (Tiết kiệm >100px chiều cao cho khung Chat) ── */}
        <div className="mb-2 flex-shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white px-2.5 py-1.5 shadow-2xs">
          {/* Cụm Trái: Nút Quay lại Tài khoản + KPI Stats Strip */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => router.push("/all-platform/tai-khoan")}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50/80 px-2 py-1 text-xs font-semibold text-slate-700 transition hover:border-[#E3000F] hover:text-[#E3000F] shrink-0"
              title="Quay lại danh sách tài khoản"
            >
              <MaterialIcon name="arrow_back" className="text-[14px]" />
              <span className="hidden sm:inline">Tài khoản</span>
            </button>

            <span className="text-slate-200 hidden sm:inline">|</span>

            {/* KPI Counter Chips */}
            <div className="flex items-center gap-2 text-xs font-medium text-slate-600 overflow-x-auto no-scrollbar py-0.5">
              <span className="shrink-0">
                Hội thoại <strong className="text-slate-900 font-bold">{stats.total}</strong>
                {stats.unread > 0 && <span className="text-red-600 font-bold ml-1">· {stats.unread} chưa đọc</span>}
              </span>
              <span className="text-slate-200 hidden md:inline">|</span>
              <span className="shrink-0 hidden md:inline">
                Cần trả lời <strong className="text-[#E3000F] font-bold">{stats.needReply}</strong>
              </span>
              <span className="text-slate-200 hidden lg:inline">|</span>
              <span className="shrink-0 hidden lg:inline">
                Lead <strong className="text-slate-900 font-bold">{stats.customers}</strong>
              </span>
              <span className="text-slate-200">|</span>
              <span className="shrink-0 inline-flex items-center gap-1 font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-200/60">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                Online {inbox.sessions.filter((s) => s.listener?.connected).length}/{inbox.sessions.length}
              </span>
            </div>
          </div>

          {/* Cụm Phải: Bộ chọn tài khoản + Bot AI + Date & KPI Action */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Account Tree Selector */}
            <ZaloTeamAccountTree
              sessions={inbox.sessions}
              ownerNames={inbox.ownerNames}
              teams={inbox.teams}
              selectedAcc={inbox.selectedAccountId}
              onSelect={handleSelectAccount}
              role={inbox.role}
              owner={inbox.leaderEmail}
              onManageAccounts={() => setShowAccountsModal(true)}
            />

            {/* Bot AI Chip */}
            {inbox.selectedAccountId && (
              <ZaloBotChip
                mode={zaloBotModeOf(botConfig.config)}
                onOpenSettings={() => setShowBotSettings(true)}
                onOpenLogs={() => setShowBotLogs(true)}
              />
            )}

            {/* KPI Controls */}
            {inbox.role === "admin" || inbox.role === "leader" ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={inbox.targetDate}
                  onChange={(e) => inbox.setTargetDate(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs outline-none focus:border-[#E3000F] hidden sm:inline-block"
                />
                <button
                  onClick={() => inbox.onBulkVerifyKpi({ leader_email: inbox.leaderEmail, target_date: inbox.targetDate })}
                  disabled={inbox.isBulkVerifying}
                  className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50 shadow-2xs whitespace-nowrap"
                  title="Tính KPI hàng loạt"
                >
                  {inbox.isBulkVerifying ? "ĐANG TÍNH..." : "TÍNH KPI"}
                </button>
              </div>
            ) : (
              <button
                onClick={handleSuggestKpi}
                disabled={inbox.isBulkSuggesting || !inbox.selectedAccountId}
                className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-bold text-white transition hover:bg-blue-700 disabled:opacity-50 shadow-2xs whitespace-nowrap"
              >
                {inbox.isBulkSuggesting ? "ĐỀ XUẤT..." : "ĐỀ XUẤT KPI"}
              </button>
            )}
          </div>
        </div>

        {/* Toast Alert */}
        {inbox.toast && (
          <div
            className={cn(
              "mb-2 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold shadow-xs flex-shrink-0 animate-in fade-in slide-in-from-top-2 duration-300",
              inbox.toast.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"
            )}
          >
            <MaterialIcon
              name={inbox.toast.ok ? "check_circle" : "error"}
              className={cn("text-[16px] shrink-0", inbox.toast.ok ? "text-emerald-600" : "text-red-600")}
            />
            <span className="flex-1">{inbox.toast.msg}</span>
          </div>
        )}
      </div>

      {/* ── 3-Pane Viewport Grid (Responsive chống co rúm trên laptop) ── */}
      <div
        className={cn(
          "grid min-w-0 flex-1 min-h-0 overflow-hidden grid-cols-1 gap-3 h-full",
          isRightPaneOpen ? "lg:grid-cols-[290px_1fr_340px]" : "lg:grid-cols-[320px_1fr]"
        )}
      >
        {/* Pane 1: Conversations List */}
        <section
          className={cn(
            "min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs flex-col",
            inbox.openConv ? "hidden lg:flex" : "flex"
          )}
        >
          <div className="border-b border-slate-200/80 p-3.5 flex-shrink-0 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-sm font-bold text-slate-900">Hộp thư</h2>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600">
                  {inbox.filtered.length}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!inbox.selectedAccountId && inbox.sessions.length > 0) {
                      handleSelectAccount(inbox.sessions[0].account_id);
                    }
                    setPhoneSearchQuery(inbox.searchQuery.trim() || undefined);
                    setNewChatModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-white bg-[#0068FF] hover:bg-[#0052cc] shadow-xs hover:shadow-md transition-all cursor-pointer"
                  title="Tìm kiếm người lạ bằng số điện thoại hoặc Username để nhắn tin mới"
                >
                  <MaterialIcon name="person_search" className="text-[15px]" />
                  <span>Tìm người lạ</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="relative">
                <MaterialIcon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[14px] text-slate-400" />
                <input
                  type="text"
                  value={inbox.searchQuery}
                  onChange={(e) => inbox.setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && looksLikeVnPhoneQuery(inbox.searchQuery)) {
                      setPhoneSearchQuery(inbox.searchQuery.trim());
                      setNewChatModalOpen(true);
                    }
                  }}
                  placeholder="Tìm theo tên hoặc SĐT..."
                  className="h-8 w-full rounded-xl border border-slate-200 bg-white pl-8 pr-8 text-xs outline-none focus:border-[#0068FF]"
                />
                {inbox.searchQuery && (
                  <button
                    type="button"
                    onClick={() => inbox.setSearchQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    title="Xóa tìm kiếm"
                  >
                    <MaterialIcon name="close" className="text-[14px]" />
                  </button>
                )}
              </div>

              {/* DROPDOWN KẾT QUẢ TÌM BẠN QUA SỐ ĐIỆN THOẠI (CHUẨN ZALO 1:1 THEO ẢNH MASTER) */}
              {looksLikeVnPhoneQuery(inbox.searchQuery) && (
                <div className="rounded-2xl border border-blue-100 bg-gradient-to-b from-blue-50/60 to-white p-3 shadow-md space-y-2.5 animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                    <span>Tìm bạn qua số điện thoại:</span>
                    {isSearchingPhone && (
                      <span className="flex items-center gap-1 text-[11px] text-[#0068FF] font-medium">
                        <MaterialIcon name="sync" className="text-xs animate-spin" />
                        Đang tìm...
                      </span>
                    )}
                  </div>

                  {inlinePhoneResult ? (
                    <div
                      onClick={() => void handleOpenInlinePhoneChat(inlinePhoneResult)}
                      className="flex items-center gap-3 p-2 rounded-xl bg-white border border-slate-200/80 hover:border-[#0068FF] hover:shadow-xs transition cursor-pointer group"
                    >
                      {inlinePhoneResult.avatar_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={inlinePhoneResult.avatar_url}
                          alt={inlinePhoneResult.display_name}
                          className="w-11 h-11 rounded-full object-cover shrink-0 border border-slate-200"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-gradient-to-br from-[#0068FF] to-[#0040aa] flex items-center justify-center text-white text-base font-bold shrink-0">
                          {inlinePhoneResult.display_name?.[0]?.toUpperCase() || "?"}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-[13px] text-slate-900 truncate group-hover:text-[#0068FF] transition">
                          {inlinePhoneResult.display_name}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          Số điện thoại: <span className="font-bold text-[#0068FF]">{inbox.searchQuery.trim()}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isStartingInlineChat}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenInlinePhoneChat(inlinePhoneResult);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[#0068FF] hover:bg-[#0052cc] text-white text-xs font-bold transition shadow-xs flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {isStartingInlineChat ? (
                          <MaterialIcon name="sync" className="text-[13px] animate-spin" />
                        ) : (
                          <MaterialIcon name="chat" className="text-[13px]" />
                        )}
                        <span>Nhắn tin</span>
                      </button>
                    </div>
                  ) : isSearchingPhone ? (
                    <div className="p-3 text-center text-xs text-slate-400 bg-white rounded-xl border border-slate-100 flex items-center justify-center gap-2">
                      <MaterialIcon name="sync" className="text-sm animate-spin text-[#0068FF]" />
                      <span>Đang tra cứu trên Zalo...</span>
                    </div>
                  ) : inlinePhoneError ? (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200/80 text-[11px] text-amber-800 flex items-center justify-between">
                      <span>{inlinePhoneError}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setPhoneSearchQuery(inbox.searchQuery.trim());
                          setNewChatModalOpen(true);
                        }}
                        className="text-[#0068FF] font-bold hover:underline shrink-0 ml-2 cursor-pointer"
                      >
                        Mở modal →
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
              {[
                { id: "all", label: "Tất cả" },
                { id: "need_reply", label: "Cần trả lời" },
                { id: "unread", label: "Chưa đọc" },
                { id: "customer", label: "Khách hàng" },
                { id: "need_verify", label: "Chưa KPI" },
              ].map((tab) => {
                const isActive = inbox.filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => inbox.setFilter(tab.id as ZaloInboxFilter)}
                    className={cn(
                      "shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-all duration-150",
                      isActive
                        ? "bg-[#d81b60] text-white shadow-2xs"
                        : "bg-slate-100/90 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900"
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 rounded-xl bg-slate-100/80 p-1 text-xs font-bold">
              <button
                onClick={() => inbox.setArchiveReading(false)}
                className={cn(
                  "rounded-lg py-1.5 transition text-center",
                  !inbox.archiveReading ? "bg-[#fce4ec] text-[#d81b60]" : "text-slate-500"
                )}
              >
                Hộp thư
              </button>
              <button
                onClick={() => inbox.setArchiveReading(true)}
                className={cn(
                  "rounded-lg py-1.5 transition text-center",
                  inbox.archiveReading ? "bg-[#fce4ec] text-[#d81b60]" : "text-slate-500"
                )}
              >
                Lưu trữ
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5 no-scrollbar">
            {inbox.archiveReading ? (
              inbox.archives.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">Chưa có hội thoại lưu trữ.</div>
              ) : (
                inbox.archives.map((item) => (
                  <button
                    key={item.conv_id}
                    onClick={() => inbox.openArchive(item.conv_id)}
                    className={cn(
                      "w-full rounded-xl border p-2.5 text-left transition-all duration-150 text-xs",
                      inbox.openConv === item.conv_id && inbox.archiveReading
                        ? "border-[#d81b60] bg-[#fce4ec]/40 shadow-xs"
                        : "border-transparent bg-white hover:bg-slate-50 hover:translate-x-0.5"
                    )}
                  >
                    <div className="truncate font-bold text-slate-900">{item.name}</div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-500">
                      {formatConversationSidebarPreview({ latest_content: item.preview }) || "—"}
                    </div>
                  </button>
                ))
              )
            ) : inbox.loadingConvs && inbox.filtered.length === 0 ? (
              <div className="p-2 space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="flex items-center gap-3 p-2 rounded-xl bg-slate-50/60 animate-pulse">
                    <div className="size-10 rounded-full bg-slate-200 shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 bg-slate-200 rounded-md w-3/4" />
                      <div className="h-2.5 bg-slate-200 rounded-md w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : inbox.filtered.length === 0 ? (
              <div className="py-8 px-4 text-center flex flex-col items-center gap-2 text-slate-500">
                <div className="size-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-400">
                  <MaterialIcon name="person_search" className="text-xl" />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-700">
                    {inbox.searchQuery ? `Không có hội thoại nào khớp với "${inbox.searchQuery}"` : "Chưa có hội thoại nào."}
                  </p>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    {inbox.searchQuery
                      ? "Bạn có thể tìm kiếm người lạ trực tiếp trên Zalo bằng số điện thoại này để nhắn tin."
                      : "Tìm kiếm người lạ qua số điện thoại để bắt đầu trò chuyện mới."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPhoneSearchQuery(inbox.searchQuery.trim() || undefined);
                    setNewChatModalOpen(true);
                  }}
                  className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold text-white bg-[#0068FF] hover:bg-[#0052cc] transition shadow-xs cursor-pointer"
                >
                  <MaterialIcon name="person_search" className="text-[15px]" />
                  <span>{inbox.searchQuery ? `Tìm "${inbox.searchQuery.trim()}" trên Zalo` : "Tìm người lạ bằng SĐT"}</span>
                </button>
              </div>
            ) : (
              inbox.filtered.map((conv) => {
                const active = inbox.openConv === conv.conv_id && !inbox.archiveReading;
                const lastSender = conv.latest_sender_name?.trim();
                const isSelfPreview = !!lastSender && ["__me__", "me", "bạn", "ban"].includes(lastSender.toLowerCase());
                const previewText =
                  formatConversationSidebarPreview(
                    {
                      latest_content: conv.preview,
                      latest_sender_name: conv.latest_sender_name,
                      latest_is_self: isSelfPreview,
                    },
                    { isSelf: isSelfPreview },
                  ) || "—";
                const isSystemPreview = isSidebarSystemNoticePreview(previewText);
                const previewWithSender =
                  !isSystemPreview && lastSender && !isSelfPreview && lastSender !== conv.name && previewText !== "—"
                    ? `${lastSender}: ${previewText}`
                    : previewText;
                const slaBadge = getSlaBadgeFor("zalo", conv.conv_id, inbox.selectedAccountId);
                return (
                  <button
                    key={conv.conv_id}
                    onClick={() => inbox.openChat(conv.conv_id)}
                    className={cn(
                      "relative flex w-full items-center gap-3 rounded-xl p-2.5 text-left transition-all duration-200 border group",
                      active
                        ? "bg-[#fce4ec]/50 border-[#d81b60]/30 shadow-xs border-l-4 border-l-[#d81b60]"
                        : "border-transparent hover:bg-slate-50/90 hover:shadow-2xs"
                    )}
                  >
                    <div className="relative shrink-0">
                      <Avatar src={conv.avatar_url} name={conv.name} className="h-10 w-10 text-xs" />
                      <span
                        className={cn(
                          "absolute bottom-0 right-0 size-2.5 rounded-full border-2 border-white",
                          inbox.accOnline ? "bg-emerald-500 ring-1 ring-emerald-200" : "bg-slate-300"
                        )}
                        title={inbox.accOnline ? "Online" : "Offline"}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-1">
                        <span className={cn("truncate text-xs", conv.unread ? "font-bold text-slate-900" : "font-semibold text-slate-800")}>
                          {conv.name}
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-[10px] text-slate-400">
                          {botPausedThreadIds.has(zaloThreadIdFromConversationId(conv.conv_id)) && (
                            <span title="Nhân viên đang tiếp quản (bot tạm dừng)">⏸</span>
                          )}
                          {conv.time}
                        </span>
                      </div>

                      <p
                        className={cn(
                          "truncate text-[11px]",
                          isSystemPreview
                            ? "italic text-slate-400"
                            : conv.unread
                              ? "font-bold text-slate-900"
                              : "text-slate-500",
                        )}
                      >
                        {previewWithSender}
                      </p>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.2 text-[9px] font-bold text-blue-600 border border-blue-100">
                          Zalo
                        </span>
                        {slaBadge && <SlaBadgePill badge={slaBadge} compact />}
                        {conv.zalo_kpi_source?.startsWith("post_feed") && (
                          <span className="inline-flex rounded-full bg-violet-50 px-2 py-0.2 text-[9px] font-bold text-violet-700 border border-violet-200">
                            Post Feed
                          </span>
                        )}
                        <ZaloKpiStatusBadge compact kpiStatus={conv.zalo_kpi_status} />
                        {conv.zalo_kpi_is_lead && (
                          <span className="inline-flex rounded-full bg-rose-50 px-2 py-0.2 text-[9px] font-bold text-rose-700 border border-rose-200">
                            🔥 Lead
                          </span>
                        )}
                        {conv.is_customer && (
                          <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.2 text-[9px] font-bold text-emerald-700 border border-emerald-100">
                            Khách
                          </span>
                        )}
                        {conv.unread && (
                          <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.2 text-[9px] font-bold text-amber-700 border border-amber-100">
                            ● Cần trả lời
                          </span>
                        )}
                      </div>
                    </div>

                    {conv.unread && (
                      <span className="flex min-w-[18px] h-[18px] px-1 shrink-0 items-center justify-center rounded-full bg-[#E3000F] text-[10px] font-bold text-white shadow-2xs animate-pulse">
                        1
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Pane 2: Chat Workspace (middle) */}
        <section
          className={cn(
            "min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs h-full min-h-0",
            inbox.openConv ? "flex" : "hidden lg:flex"
          )}
        >
          {/* Session Banner States: expired vs offline vs connecting */}
          {inbox.selectedAccountId && accountStatus === "expired" && (
            <div className="bg-rose-50 border-b border-rose-200 px-4 py-2 flex items-center justify-between text-xs text-rose-800 flex-shrink-0">
              <span className="flex items-center gap-1.5 font-semibold">
                <MaterialIcon name="error" className="text-rose-600 text-base" />
                {canManageAccountAuth
                  ? "Phiên đăng nhập Zalo của tài khoản này đã hết hạn hoặc bị đăng xuất. Vui lòng đăng nhập lại."
                  : "Tài khoản của nhân viên đã hết phiên đăng nhập."}
              </span>
              {canManageAccountAuth && (
                <button
                  onClick={() => setShowAuthModal(true)}
                  className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-3 py-1 rounded-xl text-xs transition shadow-xs flex items-center gap-1"
                >
                  <MaterialIcon name="login" className="text-sm" />
                  Đăng nhập lại
                </button>
              )}
            </div>
          )}

          {inbox.selectedAccountId && !inbox.loadingAccounts && accountStatus === "offline" && (
            <div className="bg-amber-50/80 border-b border-amber-200/80 px-4 py-2 flex items-center justify-between text-xs text-amber-800 flex-shrink-0">
              <span className="flex items-center gap-1.5 font-medium">
                <MaterialIcon name="warning_amber" className="text-amber-500 text-base" />
                <span>Tài khoản đang tạm ngắt kết nối nền (tin nhắn mới có thể cập nhật chậm hơn bình thường).</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void inbox.reconnectAccount(inbox.selectedAccountId)}
                  disabled={inbox.isReconnecting}
                  className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-bold px-3 py-1 rounded-xl text-xs transition shadow-xs flex items-center gap-1"
                >
                  <MaterialIcon name="refresh" className={cn("text-sm", inbox.isReconnecting && "animate-spin")} />
                  {inbox.isReconnecting ? "Đang kết nối..." : "Kết nối lại"}
                </button>
                {canManageAccountAuth && (
                  <button
                    onClick={() => setShowAuthModal(true)}
                    className="text-amber-700 hover:text-amber-900 underline text-xs px-1"
                  >
                    Quét QR mới
                  </button>
                )}
              </div>
            </div>
          )}

          {inbox.selectedAccountId && !inbox.loadingAccounts && accountStatus === "connecting" && (
            <div className="bg-sky-50 border-b border-sky-200 px-4 py-1.5 flex items-center justify-between text-xs text-sky-800 flex-shrink-0">
              <span className="flex items-center gap-1.5 font-medium">
                <MaterialIcon name="sync" className="text-sky-500 text-base animate-spin" />
                <span>Đang kết nối tài khoản Zalo với máy chủ...</span>
              </span>
              <button
                type="button"
                onClick={() => void inbox.reconnectAccount()}
                disabled={inbox.isReconnecting}
                className="text-sky-700 hover:text-sky-900 underline font-medium text-xs ml-2 cursor-pointer disabled:opacity-50"
              >
                {inbox.isReconnecting ? "Đang thử lại..." : "Thử kết nối lại"}
              </button>
            </div>
          )}

          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-2.5 bg-white flex-shrink-0 min-h-[58px]">
            {/* Left: Avatar & Customer info (Strict max-width + truncate to NEVER overlap action buttons) */}
            <div className="flex items-center gap-2.5 min-w-0 max-w-[280px] sm:max-w-[380px] md:max-w-[480px] lg:max-w-[600px] xl:max-w-[720px]">
              <Avatar src={selectedConv?.avatar_url} name={selectedName || "Z"} className="h-9 w-9 text-xs shrink-0 ring-1 ring-slate-200/80" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <h2
                      className="truncate max-w-[130px] sm:max-w-[180px] md:max-w-[220px] text-sm font-bold text-slate-900 flex items-center gap-1.5"
                      title={selectedName ? `${selectedName}${activeConvPhone ? ` (${activeConvPhone})` : ""}` : ""}
                    >
                      <span className="truncate">{selectedName || (inbox.openConv ? "Zalo User" : "Chọn hội thoại")}</span>
                    </h2>
                    {inbox.openConv && (
                      editingPhoneConvId === inbox.openConv ? (
                        <div className="flex items-center gap-1 shrink-0 bg-white p-0.5 rounded-lg border border-rose-300 shadow-sm z-10">
                          <input
                            type="text"
                            className="w-28 sm:w-32 px-1.5 py-0.5 text-xs font-mono font-bold border border-slate-200 rounded text-slate-800 focus:outline-none focus:ring-1 focus:ring-rose-500"
                            placeholder="Nhập SĐT..."
                            value={inputPhoneDraft}
                            onChange={(e) => setInputPhoneDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleSavePhone();
                              if (e.key === "Escape") setEditingPhoneConvId(null);
                            }}
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={handleSavePhone}
                            disabled={isSavingPhone}
                            className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-bold"
                          >
                            {isSavingPhone ? "..." : "Lưu"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPhoneConvId(null)}
                            className="px-1 py-0.5 text-slate-400 hover:text-slate-600 text-[11px]"
                          >
                            ✕
                          </button>
                        </div>
                      ) : activeConvPhone ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setInputPhoneDraft(activeConvPhone);
                              setEditingPhoneConvId(inbox.openConv);
                            }}
                            title="Click để chỉnh sửa số điện thoại"
                            className="group inline-flex items-center gap-1 shrink-0 font-bold font-mono tracking-tight text-rose-700 bg-rose-50 hover:bg-rose-100/90 border border-rose-200/80 px-2 py-0.5 rounded-lg text-xs shadow-2xs transition cursor-pointer"
                          >
                            <span>({activeConvPhone})</span>
                            <Pencil className="h-2.5 w-2.5 text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </button>

                          {/* NÚT GỌI ZALO CHUẨN HD & STUDIO KIỂM TRA MIC/LOA */}
                          <button
                            type="button"
                            onClick={() => {
                              setCallModalMode("voice");
                              setCallModalOpen(true);
                            }}
                            title={`Mở Zalo Call Studio cho khách hàng: ${activeConvPhone}`}
                            className="inline-flex items-center gap-1 shrink-0 font-bold text-white bg-emerald-600 hover:bg-emerald-700 active:scale-95 px-2.5 py-0.5 rounded-lg text-xs shadow-xs transition cursor-pointer"
                          >
                            <Phone className="h-3 w-3 fill-white" />
                            <span>Gọi ngay</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setInputPhoneDraft("");
                            setEditingPhoneConvId(inbox.openConv);
                          }}
                          title="Bấm để thêm hoặc cập nhật số điện thoại cho khách hàng"
                          className="inline-flex items-center gap-1 shrink-0 font-medium text-slate-500 hover:text-rose-700 bg-slate-50 hover:bg-rose-50 border border-dashed border-slate-300 hover:border-rose-300 px-2 py-0.5 rounded-lg text-xs transition cursor-pointer"
                        >
                          <Plus className="h-3 w-3 text-slate-400" />
                          <span>Thêm SĐT</span>
                        </button>
                      )
                    )}
                  </div>
                  {selectedConv?.is_customer && <span className="text-amber-500 text-xs shrink-0" title="Khách hàng">⭐</span>}
                </div>
                {inbox.openConv && (
                  <div className="flex items-center flex-wrap gap-1.5 text-xs text-slate-500 mt-0.5 min-w-0">
                    <span className="font-medium text-slate-600 truncate">
                      Zalo • {inbox.selectedAccountInfo ? (inbox.selectedAccountInfo.label || inbox.selectedAccountInfo.account_id) : "Account"}
                    </span>
                    <span className="text-slate-300 shrink-0">•</span>
                    <span className={cn("font-semibold shrink-0 text-[11px]", inbox.accOnline ? "text-emerald-600" : "text-slate-400")}>
                      {inbox.accOnline ? "● Online" : "● Offline"}
                    </span>
                    <ZaloKpiStatusBadge compact kpiStatus={selectedConv?.zalo_kpi_status} />
                    {selectedConv?.zalo_kpi_post_url ? (
                      <a
                        href={selectedConv.zalo_kpi_post_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Mở bài viết Post Feed nguồn"
                        className="inline-flex items-center gap-0.5 rounded-full bg-violet-50 hover:bg-violet-100 px-2 py-0.2 text-[9px] font-bold text-violet-700 border border-violet-200 transition shrink-0"
                      >
                        Post Feed ↗
                      </a>
                    ) : selectedConv?.zalo_kpi_source?.startsWith("post_feed") ? (
                      <span className="rounded-full bg-violet-50 px-2 py-0.2 text-[9px] font-bold text-violet-700 border border-violet-200 shrink-0">
                        Post Feed
                      </span>
                    ) : null}
                    {selectedConv?.zalo_kpi_is_lead && (
                      <span className="rounded-full bg-rose-50 px-1.5 py-0.2 text-[9px] font-bold text-rose-700 border border-rose-200 shrink-0">
                        🔥 Lead
                      </span>
                    )}
                    {!openConvIsGroup && (inbox.role === "admin" || inbox.role === "leader") && inbox.selectedAccountId && (
                      <button
                        type="button"
                        onClick={() =>
                          void inbox.verifyConvKpi(inbox.selectedAccountId, inbox.openConv, {
                            is_confirmed: !selectedConv?.zalo_kpi_confirmed,
                          })
                        }
                        title={
                          selectedConv?.zalo_kpi_confirmed
                            ? "Bấm để hủy duyệt KPI cho hội thoại này"
                            : "Duyệt thủ công +1 KPI Inbox Zalo (bỏ qua chờ khách rep)"
                        }
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.2 text-[9px] font-bold border transition shrink-0 cursor-pointer",
                          selectedConv?.zalo_kpi_confirmed
                            ? "bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
                            : "bg-amber-50 text-amber-800 border-amber-300 hover:bg-emerald-600 hover:text-white hover:border-emerald-600",
                        )}
                      >
                        {selectedConv?.zalo_kpi_confirmed ? "✓ Đã tính KPI" : "+ Duyệt +1 KPI"}
                      </button>
                    )}
                    {selectedConv?.is_customer && (
                      <span className="rounded-full bg-emerald-100 px-1.5 py-0.2 text-[9px] font-bold text-emerald-700 shrink-0">
                        Khách hàng
                      </span>
                    )}
                    {selectedConv?.unread && (
                      <span className="rounded-full bg-amber-100 px-1.5 py-0.2 text-[9px] font-bold text-amber-700 shrink-0">
                        Chưa đọc
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Header Action Buttons (Merged Legacy Zalo + Omni + Toggle CRM) */}
            {inbox.openConv && (
              <div className="flex items-center gap-1.5 sm:gap-2 relative shrink-0">
                {/* ZALO CALL STUDIO (Hoạt động cho cả khách chưa lộ SĐT qua Zalo UID + Ghi âm thoại) */}
                <button
                  type="button"
                  onClick={() => {
                    setCallModalMode("voice");
                    setCallModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border border-[#0068FF] bg-[#0068FF] hover:bg-[#0055D4] px-2.5 sm:px-3 py-1.5 text-xs font-bold text-white transition shadow-xs cursor-pointer"
                  title="Gọi qua Zalo chuẩn HD, kiểm tra Mic/Loa chống lag, gửi ghi âm thoại & chốt +1 KPI Call"
                >
                  <Phone size={14} className="fill-white" />
                  <span className="hidden sm:inline">Gọi Zalo</span>
                </button>

                {/* OMNI ACTION: Gán người */}
                <button
                  type="button"
                  onClick={() => setShowAssignModal(true)}
                  className="inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border border-[#d81b60]/40 bg-[#fce4ec]/50 px-2.5 sm:px-3 py-1.5 text-xs font-bold text-[#d81b60] hover:bg-[#fce4ec] transition shadow-2xs"
                  title="Gắn người phụ trách"
                >
                  <User size={14} />
                  <span className="hidden xl:inline">Gắn người</span>
                </button>

                {/* LEGACY ZALO ACTION: Chia sẻ */}
                <button
                  type="button"
                  onClick={() => inbox.onToggleShare(inbox.openConv)}
                  className={cn(
                    "inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition shadow-2xs",
                    inbox.verifiedConvIds.has(inbox.openConv) || inbox.suggestedConvIds.has(inbox.openConv)
                      ? "border-emerald-300 bg-emerald-50 text-emerald-700 font-bold"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  )}
                  title="Chia sẻ hội thoại lên danh sách KPI team"
                >
                  <MaterialIcon name="share" className="text-sm" />
                  <span className="hidden xl:inline">Chia sẻ</span>
                </button>

                {/* LEGACY ZALO ACTION: Auto Send */}
                <button
                  type="button"
                  onClick={() => {
                    setPanelTab("campaign");
                    setIsRightPaneOpen(true);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition shadow-2xs",
                    panelTab === "campaign" && isRightPaneOpen
                      ? "border-purple-300 bg-purple-50 text-purple-700 font-bold"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  )}
                  title="Mở công cụ gửi tự động / chiến dịch Auto Send"
                >
                  <MaterialIcon name="send" className="text-sm" />
                  <span className="hidden xl:inline">Auto Send</span>
                </button>

                {/* TOGGLE CRM & TEMPLATES PANE */}
                <button
                  type="button"
                  onClick={() => setIsRightPaneOpen((prev) => !prev)}
                  className={cn(
                    "inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border px-2.5 sm:px-3 py-1.5 text-xs font-bold transition shadow-2xs cursor-pointer",
                    isRightPaneOpen
                      ? "border-[#0068FF] bg-[#0068FF] text-white shadow-xs"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  )}
                  title={isRightPaneOpen ? "Thu gọn cột CRM & Mẫu tin" : "Mở rộng cột CRM 360, Mẫu tin & Cài đặt"}
                >
                  <SlidersHorizontal size={14} />
                  <span className="hidden md:inline">{isRightPaneOpen ? "Đóng CRM" : "CRM & Mẫu"}</span>
                </button>

                {/* OVERFLOW MENU BUTTON [...] */}
                <div className="relative" ref={overflowMenuRef}>
                  <button
                    type="button"
                    onClick={() => setShowOverflowMenu((v) => !v)}
                    className="p-1.5 sm:p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition border border-slate-200"
                    title="Thao tác khác"
                  >
                    <MoreVertical size={16} />
                  </button>

                  {/* OVERFLOW MENU DROPDOWN */}
                  {showOverflowMenu && (
                    <div
                      className="absolute right-0 top-full mt-2 z-50 w-56 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xl space-y-0.5 text-xs animate-in fade-in zoom-in-95 duration-150"
                      onClick={() => setShowOverflowMenu(false)}
                    >
                      <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        THAO TÁC ZALO
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setCallModalMode("voice");
                          setCallModalOpen(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-blue-50 font-semibold text-[#0068FF]"
                      >
                        <Phone size={15} className="text-[#0068FF]" /> Gọi Zalo / Kiểm tra Mic & Loa
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setCallModalMode("video");
                          setCallModalOpen(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-emerald-50 font-semibold text-emerald-700"
                      >
                        <Video size={15} className="text-emerald-600" /> Video Call qua Zalo
                      </button>

                      <button
                        type="button"
                        onClick={() => inbox.loadGroupMembers()}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <UserCheck size={15} className="text-slate-500" /> Quét thành viên (Quét TV)
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowSearchPanel(true)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <Search size={15} className="text-slate-500" /> Tìm kiếm tin nhắn
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (push.subscribed) {
                          void push.unsubscribe();
                        } else {
                          void push.subscribe();
                        }
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <MaterialIcon name="notifications" className="text-base text-slate-500" />
                      {push.subscribed ? "Tắt thông báo (Bật TB)" : "Bật thông báo (Bật TB)"}
                    </button>

                    <button
                      type="button"
                      onClick={() => inbox.mark(inbox.openConv, "is_customer", !selectedConv?.is_customer)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <Star size={15} className="text-amber-500" />
                      {selectedConv?.is_customer ? "Bỏ đánh dấu là khách" : "Đánh dấu là khách (Là khách)"}
                    </button>

                    <button
                      type="button"
                      onClick={() => inbox.saveArchive(inbox.openConv)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <InboxIcon size={15} className="text-slate-500" /> Lưu hội thoại (Lưu)
                    </button>

                    <button
                      type="button"
                      onClick={() => inbox.saveArchive(inbox.openConv, true)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <Eye size={15} className="text-slate-500" /> Ẩn hội thoại (Ẩn)
                    </button>

                    <div className="border-t border-slate-100 my-1" />

                    <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      THAO TÁC OMNICHANNEL
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowCustomerDrawer(true)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <Eye size={15} className="text-slate-500" /> Xem hồ sơ khách hàng
                    </button>

                    <button
                      type="button"
                      onClick={() => inbox.mark(inbox.openConv, "unread", true)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <MessageCircle size={15} className="text-slate-500" /> Đánh dấu chưa đọc
                    </button>

                    {!openConvIsGroup && (inbox.role === "admin" || inbox.role === "leader") && inbox.selectedAccountId && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void inbox.verifyConvKpi(inbox.selectedAccountId, inbox.openConv, {
                              is_confirmed: !selectedConv?.zalo_kpi_confirmed,
                            })
                          }
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                        >
                          <MaterialIcon
                            name={selectedConv?.zalo_kpi_confirmed ? "cancel" : "check_circle"}
                            className={cn(
                              "text-base",
                              selectedConv?.zalo_kpi_confirmed ? "text-rose-500" : "text-emerald-600",
                            )}
                          />
                          {selectedConv?.zalo_kpi_confirmed ? "Hủy duyệt KPI Zalo" : "Duyệt +1 KPI Zalo"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void inbox.verifyConvKpi(inbox.selectedAccountId, inbox.openConv, {
                              is_lead: !selectedConv?.zalo_kpi_is_lead,
                            })
                          }
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                        >
                          <Star
                            size={15}
                            className={selectedConv?.zalo_kpi_is_lead ? "text-rose-500" : "text-slate-400"}
                          />
                          {selectedConv?.zalo_kpi_is_lead ? "Bỏ gắn nhãn Lead Zalo" : "Gắn nhãn Lead Zalo"}
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(inbox.openConv);
                        inbox.showToast("Đã sao chép ID hội thoại", true);
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left rounded-xl hover:bg-slate-100 font-medium text-slate-700"
                    >
                      <MaterialIcon name="content_copy" className="text-base text-slate-500" /> Sao chép ID hội thoại
                    </button>
                  </div>
                )}
                </div>
              </div>
            )}
          </div>

          {inbox.openConv && !openConvIsGroup && (
            <ZaloBotThreadBar
              status={botThread.status}
              busy={botThread.busy}
              error={botThread.actionError}
              onTakeover={() => void botThread.takeover()}
              onResume={() => void botThread.resume()}
              onSetRule={(botOn) => void botThread.setRule(botOn)}
            />
          )}

          {/* Messages Feed */}
          <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-auto bg-white p-4 space-y-4 no-scrollbar">
            {groupedMessages.length > 0 ? (
              <div className="space-y-3">
                {inbox.hasMoreMessages && (
                        <div className="flex justify-center my-2 sticky top-0 z-10">
                          <button
                            type="button"
                            onClick={() => void inbox.loadMoreMessages()}
                            disabled={inbox.loadingMore}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-600 transition shadow-2xs disabled:opacity-50"
                          >
                            {inbox.loadingMore ? (
                              <>
                                <span className="w-3 h-3 border-2 border-slate-400 border-t-transparent rounded-full animate-spin"></span>
                                Đang tải tin cũ...
                              </>
                            ) : (
                              <>
                                <MaterialIcon name="history" className="text-[14px]" />
                                Tải thêm tin cũ hơn
                              </>
                            )}
                          </button>
                        </div>
                      )}
                      {groupedMessages.map((group) => (
                  <div key={group.date} className="space-y-2">
                    <div className="flex items-center gap-2 my-3">
                      <div className="flex-1 h-px bg-gradient-to-r from-transparent via-slate-200 to-slate-200" />
                      <span className="rounded-full bg-slate-100/90 border border-slate-200/60 px-2.5 py-0.5 text-[10px] font-semibold text-slate-500 shadow-2xs">
                        {group.date}
                      </span>
                      <div className="flex-1 h-px bg-gradient-to-l from-transparent via-slate-200 to-slate-200" />
                    </div>
                    {group.msgs.map((msg, index) => {
                      const normalized = normalizeAdminLibraryMessage(msg);
                      const isSent = msg.is_sent;
                      const time = formatTime(msg.timestamp_text ?? msg.time_text);
                      const msgRenderKey = msg.source_message_id || msg.id || `${group.date}-${index}`;

                      // Sự kiện hệ thống căn giữa (kết bạn, sự kiện nhóm, actionlist, eCard, bình chọn, nhắc hẹn, công việc, tin thu hồi)
                      if (isCenteredZaloSystemMessage(normalized)) {
                        const fallbackCategory =
                          normalized.isRecalled || normalized.kind === "undo"
                            ? "undo"
                            : normalized.kind === "ecard" ||
                                normalized.kind === "poll" ||
                                normalized.kind === "reminder" ||
                                normalized.kind === "todo"
                              ? normalized.kind
                              : "info";
                        return (
                          <div
                            key={msgRenderKey}
                            data-msg-anchor={msg.source_message_id || undefined}
                            className="flex w-full flex-col items-center py-1"
                          >
                            <ZaloSystemEventBanner
                              event={normalized.systemEvent}
                              title={
                                normalized.systemEvent?.title ||
                                normalized.system_text ||
                                normalized.text ||
                                (normalized.isRecalled ? "Tin nhắn đã được thu hồi" : "Thông báo hệ thống")
                              }
                              category={normalized.systemEvent?.category || fallbackCategory}
                              iconKind={normalized.systemEvent?.iconKind}
                            />
                            {time && <span className="mt-0.5 text-[9px] text-slate-400">{time}</span>}
                          </div>
                        );
                      }

                      const isSelected = selectedMessageIds.includes(msg.source_message_id || msg.id || "");
                      const isCallMsg = normalized.kind === "call" || Boolean(normalized.callInfo);
                      const isSystemOrRecalled =
                        normalized.isRecalled ||
                        normalized.kind === "undo" ||
                        normalized.kind === "system_notice" ||
                        msg.is_deleted;
                      const suppressQuickActions = isCallMsg || isSystemOrRecalled;
                      const senderMember = msg.sender_id ? groupMemberByUid.get(msg.sender_id) : undefined;
                      const senderName = senderMember?.display_name || msg.sender_name || selectedName || "Zalo";
                      const senderAvatar = isSent
                        ? null
                        : senderMember?.avatar_url || (msg as unknown as { sender_avatar_url?: string; avatar_url?: string }).sender_avatar_url || (msg as unknown as { avatar_url?: string }).avatar_url || null;
                      const displayAvatarName = isSent ? "Bạn" : senderName;
                      const isGroupSender = Boolean(msg.sender_id && msg.sender_id !== inbox.openConv);
                      const checkboxEl = !suppressQuickActions ? (
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 cursor-pointer opacity-0 group-hover:opacity-100 checked:opacity-100 transition-opacity shrink-0"
                          checked={isSelected}
                          onChange={() => {
                            const msgId = msg.source_message_id || msg.id || "";
                            if (!msgId) return;
                            setSelectedMessageIds((prev) =>
                              prev.includes(msgId) ? prev.filter((x) => x !== msgId) : [...prev, msgId],
                            );
                          }}
                        />
                      ) : null;

                      return (
                        <ZaloSwipeableMessageItem
                          key={msgRenderKey}
                          disabled={isSystemOrRecalled}
                          onReply={() => inbox.setReplyingTo(msg)}
                          direction={isSent ? "left" : "right"}
                          className="w-full"
                        >
                          <div
                            data-msg-anchor={msg.source_message_id || undefined}
                            className={cn("flex items-start gap-2 group rounded-lg transition-shadow py-1", isSent ? "justify-end" : "justify-start")}
                          >
                            {!isSent && checkboxEl}
                            {!isSent && <Avatar src={senderAvatar} name={displayAvatarName} className="mt-4 h-8 w-8 text-[10px] shrink-0 shadow-sm ring-2 ring-white" />}
                            <div className={cn("max-w-[88%] sm:max-w-[75%]", isSent ? "text-right" : "text-left")}>
                              {!isSent && (
                                <div className="flex items-center gap-1 mb-0.5 px-1">
                                  <span className="text-[11px] font-semibold text-slate-600">{senderName}</span>
                                </div>
                              )}
                              {!isSystemOrRecalled && msg.reply_to_id && (() => {
                                const quoted = findQuotedMessage(msg.reply_to_id);
                                const quotedNormalized = quoted ? normalizeAdminLibraryMessage(quoted) : null;
                                const quotedMember = quoted?.sender_id ? groupMemberByUid.get(quoted.sender_id) : undefined;
                                const quotedSender = quoted
                                  ? quoted.is_sent
                                    ? "Bạn"
                                    : quotedMember?.display_name || quoted.sender_name || senderName || "Zalo"
                                  : "Tin nhắn gốc";
                                const quotedPreviewText = quoted
                                  ? formatZaloAnySidebarPreview({
                                      content: quoted.content,
                                      type: quoted.type,
                                      msg_kind: quoted.msg_kind,
                                      raw_content: quoted.raw_content,
                                      attachments: quotedNormalized?.attachments,
                                      is_sent: quoted.is_sent,
                                      is_deleted: quoted.is_deleted,
                                    }) || "Tin nhắn"
                                  : "Chưa tải được nội dung gốc";
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (quoted) handleJumpToSearchedMessage(quoted);
                                    }}
                                    className={cn(
                                      "mb-1 block w-full rounded-xl border-l-4 px-2.5 py-1.5 text-left shadow-xs",
                                      isSent
                                        ? "border-[#0068FF]/70 bg-blue-50/85 text-slate-700"
                                        : "border-[#E3000F] bg-white text-[#4b5563]",
                                    )}
                                    title={quoted ? "Đi tới tin nhắn gốc" : undefined}
                                  >
                                    <span className={cn("block text-[10px] font-bold", isSent ? "text-[#0068FF]" : "text-[#E3000F]")}>
                                      Trả lời {quotedSender}
                                    </span>
                                    <span className="block truncate text-[10.5px] opacity-90">{quotedPreviewText}</span>
                                  </button>
                                );
                              })()}
                              <ZaloMessageBody
                                message={msg}
                                normalized={normalized}
                                isSent={isSent}
                                isSelected={isSelected}
                                onImageClick={handleImageClick}
                                onContactMessage={handleContactCardMessage}
                                onCallBack={
                                  !inbox.archiveReading && inbox.openConv && !openConvIsGroup
                                    ? (mode) => {
                                        setCallModalMode(mode);
                                        setCallModalOpen(true);
                                      }
                                    : undefined
                                }
                              />
                              {(() => {
                                const msgKey = msg.source_message_id || msg.id || String(index);
                                const canReact =
                                  !suppressQuickActions &&
                                  Boolean(msg.source_message_id && (msg as unknown as { cli_msg_id?: string }).cli_msg_id);
                                const canActOnMessage = !isSystemOrRecalled && !!(msg.source_message_id || msg.id);
                                const canCopyMessage =
                                  canActOnMessage && !suppressQuickActions && Boolean(normalized.text.trim());
                                const canForwardMessage =
                                  canActOnMessage &&
                                  !suppressQuickActions &&
                                  Boolean(
                                    normalized.text.trim() ||
                                      normalized.attachments.length > 0 ||
                                      (msg.assets ?? []).some((asset) => asset.storage_url),
                                  );
                                const isOptimisticMsg = String(msg.id).startsWith("optimistic_");
                                const rawStaffName =
                                  (msg.staff_name && String(msg.staff_name).trim()) ||
                                  ((msg.raw_content as any)?.staff_name && String((msg.raw_content as any).staff_name).trim()) ||
                                  ((msg.raw_content as any)?.sender_staff?.name && String((msg.raw_content as any).sender_staff.name).trim()) ||
                                  ((msg.raw_content as any)?.sent_by_staff_name && String((msg.raw_content as any).sent_by_staff_name).trim()) ||
                                  ((msg.raw_content as any)?.sender?.name && String((msg.raw_content as any).sender.name).trim()) ||
                                  null;

                                let staffName = "Không rõ nhân viên";
                                let staffAvatar: string | null = null;
                                let isUnknownStaff = false;

                                if (isSent) {
                                  if (rawStaffName) {
                                    staffName = rawStaffName;
                                    staffAvatar =
                                      msg.staff_avatar ||
                                      (msg.raw_content as any)?.staff_avatar ||
                                      (msg.raw_content as any)?.sender_staff?.avatar ||
                                      null;
                                  } else if (isOptimisticMsg) {
                                    staffName = user?.name || "Bạn";
                                    staffAvatar = (user as any)?.avatar_url || (user as any)?.avatar || null;
                                  } else {
                                    staffName = "Không rõ nhân viên";
                                    staffAvatar = null;
                                    isUnknownStaff = true;
                                  }
                                } else {
                                  staffName = msg.sender_name || "Khách hàng";
                                }
                                return (
                                  <div className="relative mt-0.5 flex items-center gap-1 px-1" style={{ justifyContent: isSent ? "flex-end" : "flex-start" }}>
                                    {isSent && (
                                      <>
                                        {msg.sent_by === "bot" ? (
                                          <ZaloBotMessageBadge />
                                        ) : (
                                          <div
                                            className={`flex items-center gap-1 rounded-full py-0.5 pl-0.5 pr-2 shadow-2xs transition-colors ${
                                              isUnknownStaff
                                                ? "bg-slate-100/90 border border-slate-200 text-slate-500 hover:bg-slate-200/80"
                                                : "bg-slate-50 border border-slate-200/90 text-slate-700 hover:bg-slate-100"
                                            }`}
                                            title={
                                              isUnknownStaff
                                                ? "Không rõ nhân viên (gửi từ Zalo PC/điện thoại hoặc tin cũ trước khi gắn định danh nhân viên)"
                                                : `Nhân viên gửi: ${staffName}`
                                            }
                                          >
                                            {staffAvatar ? (
                                              <img
                                                src={staffAvatar}
                                                alt={staffName}
                                                className="w-3.5 h-3.5 rounded-full object-cover ring-1 ring-slate-200 shrink-0"
                                              />
                                            ) : (
                                              <span
                                                className={`w-3.5 h-3.5 rounded-full text-[8px] font-bold flex items-center justify-center shrink-0 ${
                                                  isUnknownStaff
                                                    ? "bg-slate-200 text-slate-500"
                                                    : "bg-blue-100 text-[#0084ff]"
                                                }`}
                                              >
                                                {getStaffInitials(staffName)}
                                              </span>
                                            )}
                                            <span
                                              className={`text-[9.5px] font-medium max-w-[140px] truncate leading-none ${
                                                isUnknownStaff ? "text-slate-500 italic" : "text-slate-700"
                                              }`}
                                            >
                                              {staffName}
                                            </span>
                                          </div>
                                        )}
                                      </>
                                    )}
                                    {time && <span className="text-[9px] text-[#A0A0A0]">{time}</span>}
                                    {isSent && (
                                      <span title="Đã gửi qua Zalo" className="inline-flex items-center text-blue-500">
                                        <MaterialIcon name="done_all" className="text-[12px] text-blue-500 font-bold" />
                                      </span>
                                    )}
                                    {canReact && (
                                      <button
                                        type="button"
                                        data-zalo-reaction-ui
                                        data-zalo-reaction-btn
                                        onClick={(e) => {
                                          const openDown = computeMenuOpenDown(e.currentTarget);
                                          setReactionPicker((prev) => (prev?.id === msgKey ? null : { id: msgKey, openDown }));
                                        }}
                                        title="Thả cảm xúc"
                                        className="opacity-0 group-hover:opacity-100 transition-opacity text-[#A0A0A0] hover:text-amber-500 cursor-pointer"
                                      >
                                        <MaterialIcon name="mood" className="text-[12px]" />
                                      </button>
                                    )}
                                    {canActOnMessage && (
                                      <div className="relative">
                                        <button
                                          type="button"
                                          data-msg-menu-btn
                                          onClick={(e) => {
                                            const openDown = computeMenuOpenDown(e.currentTarget);
                                            setMessageMenu((prev) => (prev?.id === msgKey ? null : { id: msgKey, openDown }));
                                          }}
                                          title="Thao tác tin nhắn"
                                          className="flex h-5 w-5 items-center justify-center rounded-full text-[#A0A0A0] opacity-70 transition hover:bg-slate-100 hover:text-slate-700 group-hover:opacity-100 cursor-pointer"
                                        >
                                          <MoreVertical size={13} />
                                        </button>
                                        {messageMenu?.id === msgKey && (
                                          <div
                                            data-msg-menu
                                            className={cn(
                                              "absolute z-50 w-36 rounded-xl border border-slate-200/90 bg-white p-1 shadow-xl transition-all",
                                              messageMenu.openDown ? "top-full mt-1.5 animate-in fade-in slide-in-from-top-1" : "bottom-full mb-1.5 animate-in fade-in slide-in-from-bottom-1",
                                              isSent ? "right-0" : "left-0"
                                            )}
                                          >
                                            <button
                                              type="button"
                                              onClick={() => {
                                                inbox.setReplyingTo(msg);
                                                setMessageMenu(null);
                                              }}
                                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-[#0084ff] cursor-pointer"
                                            >
                                              <MaterialIcon name="reply" className="text-[13px]" /> Trả lời
                                            </button>
                                            {!isSent && isGroupSender && msg.sender_id && (
                                              <button
                                                type="button"
                                                disabled={startingDmSenderId === msg.sender_id}
                                                onClick={() => {
                                                  setMessageMenu(null);
                                                  void handleMessageSenderPrivately(msg.sender_id!, senderName);
                                                }}
                                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-600 hover:bg-blue-50 cursor-pointer disabled:opacity-60"
                                              >
                                                <MaterialIcon
                                                  name={startingDmSenderId === msg.sender_id ? "sync" : "send"}
                                                  className={cn("text-[13px] text-blue-500", startingDmSenderId === msg.sender_id && "animate-spin")}
                                                />
                                                Nhắn riêng với {senderName}
                                              </button>
                                            )}
                                            {!suppressQuickActions && (
                                              <button
                                                type="button"
                                                disabled={!canForwardMessage}
                                                onClick={() => {
                                                  if (!canForwardMessage) return;
                                                  setForwardingMessage(msg);
                                                  setMessageMenu(null);
                                                }}
                                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-[#0084ff] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                                              >
                                                <MaterialIcon name="forward" className="text-[13px]" /> Chuyển tiếp
                                              </button>
                                            )}
                                            {!suppressQuickActions && (
                                              <button
                                                type="button"
                                                disabled={!canCopyMessage}
                                                onClick={() => {
                                                  if (!canCopyMessage) return;
                                                  handleCopyMessage(msg);
                                                  setMessageMenu(null);
                                                }}
                                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-[#0084ff] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                                              >
                                                <MaterialIcon name="content_copy" className="text-[13px]" /> Copy
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    {isSent && !suppressQuickActions && (msg as unknown as { cli_msg_id?: string }).cli_msg_id && (
                                      <button
                                        type="button"
                                        onClick={() => void inbox.recallMessage(msg)}
                                        title="Thu hoi tin nhan"
                                        className="opacity-0 group-hover:opacity-100 transition-opacity text-[#A0A0A0] hover:text-[#E3000F]"
                                      >
                                        <MaterialIcon name="delete" className="text-[11px]" />
                                      </button>
                                    )}
                                    {reactionPicker?.id === msgKey && (
                                      <div
                                        data-zalo-reaction-ui
                                        className={cn(
                                          "absolute z-40 transition-all",
                                          reactionPicker.openDown ? "top-full mt-1.5 animate-in fade-in slide-in-from-top-1" : "bottom-full mb-1.5 animate-in fade-in slide-in-from-bottom-1",
                                          isSent ? "right-0" : "left-0"
                                        )}
                                      >
                                        <ZaloReactionQuickPicker
                                          activeIcon={msg.reactions?.[inbox.myZaloUid || "__me__"] || null}
                                          onPick={(icon) => {
                                            void inbox.reactToMessage(msg, icon);
                                            setReactionPicker(null);
                                          }}
                                        />
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                              {!suppressQuickActions && (
                                <div className={isSent ? "flex justify-end" : "flex justify-start"}>
                                  <ZaloReactionBadges
                                    reactions={msg.reactions}
                                    myUid={inbox.myZaloUid}
                                    onClickIcon={(icon) => void inbox.reactToMessage(msg, icon)}
                                  />
                                </div>
                              )}
                            </div>
                            {isSent && checkboxEl}
                          </div>
                        </ZaloSwipeableMessageItem>
                      );
                    })}
                  </div>
                ))}
                {/* Anchor cuộn tới tin nhắn cuối cùng */}
                <div ref={messagesEndRef} className="h-px shrink-0" />
              </div>
            ) : inbox.loadingMessages ? (
              <div className="flex h-full flex-col justify-end p-4 space-y-4 animate-in fade-in duration-150">
                {/* Chat Skeleton Loader khi đang nạp tin nhắn */}
                <div className="flex items-start gap-2.5 max-w-[75%]">
                  <div className="w-8 h-8 rounded-full bg-slate-200 animate-pulse shrink-0" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-3.5 bg-slate-200 rounded-md w-28 animate-pulse" />
                    <div className="h-10 bg-slate-100 rounded-2xl rounded-tl-xs px-3 py-2 w-64 animate-pulse flex items-center">
                      <div className="h-3 bg-slate-200/80 rounded w-48" />
                    </div>
                  </div>
                </div>
                <div className="flex items-start justify-end gap-2.5 self-end max-w-[75%]">
                  <div className="space-y-1.5 flex-1 flex flex-col items-end">
                    <div className="h-9 bg-blue-100/70 rounded-2xl rounded-tr-xs px-3 py-2 w-56 animate-pulse flex items-center justify-end">
                      <div className="h-3 bg-blue-200/80 rounded w-40" />
                    </div>
                    <div className="h-2.5 bg-slate-200 rounded w-14 animate-pulse" />
                  </div>
                </div>
                <div className="flex items-start gap-2.5 max-w-[75%]">
                  <div className="w-8 h-8 rounded-full bg-slate-200 animate-pulse shrink-0" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-14 bg-slate-100 rounded-2xl rounded-tl-xs px-3 py-2 w-72 animate-pulse space-y-1.5 justify-center flex flex-col">
                      <div className="h-3 bg-slate-200/80 rounded w-56" />
                      <div className="h-3 bg-slate-200/60 rounded w-36" />
                    </div>
                  </div>
                </div>
                <div className="flex items-start justify-end gap-2.5 self-end max-w-[75%]">
                  <div className="space-y-1.5 flex-1 flex flex-col items-end">
                    <div className="h-10 bg-blue-100/70 rounded-2xl rounded-tr-xs px-3 py-2 w-64 animate-pulse flex items-center justify-end">
                      <div className="h-3 bg-blue-200/80 rounded w-48" />
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center text-center p-6 text-slate-400">
                <MessageCircle size={32} className="mb-2 opacity-40 text-slate-400" />
                <p className="text-xs font-semibold text-slate-600">Chưa có tin nhắn</p>
                <p className="text-[11px] text-slate-400 mt-1">Bắt đầu trò chuyện bằng cách nhập nội dung phía dưới.</p>
              </div>
            )}
          </div>
          {/* THƯ VIỆN MẪU CÂU INBOX TRƯỢT NGANG (THAY THẾ GỢI Ý AI THEO YÊU CẦU MASTER) */}
          {inbox.openConv && (
            <div className="shrink-0 border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 flex items-center gap-2 overflow-x-auto no-scrollbar text-xs">
              <span className="shrink-0 flex items-center gap-1 text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200/80 px-2 py-0.5 rounded-lg shadow-2xs">
                <Star size={12} className="text-rose-600 fill-rose-300" />
                <span>Mẫu câu:</span>
              </span>
              <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto no-scrollbar py-0.5">
                {(inboxTemplates.length > 0
                  ? inboxTemplates
                  : (activeTemplateGroup?.items || []).map((text, idx) => ({
                      id: `fallback-${idx}`,
                      title: text.length > 28 ? `${text.slice(0, 28)}...` : text,
                      content: text,
                      label: "Mẫu",
                    }))
                ).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      inbox.setReply((prev) => (prev.trim() ? `${prev.trim()}\n${tpl.content}` : tpl.content));
                    }}
                    title={tpl.content}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white hover:bg-rose-50/70 hover:border-rose-300 hover:text-rose-700 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 shadow-2xs transition cursor-pointer whitespace-nowrap active:scale-95"
                  >
                    {tpl.label && (
                      <span className="text-[9px] px-1 py-0.2 rounded font-bold uppercase bg-slate-100 text-slate-500">
                        {tpl.label}
                      </span>
                    )}
                    <span className="max-w-[200px] truncate">{tpl.title || tpl.content.slice(0, 25)}</span>
                  </button>
                ))}
              </div>
              <Link
                href="/all-platform/quick-comments?tab=inbox"
                target="_blank"
                className="shrink-0 ml-auto inline-flex items-center gap-1 text-[10.5px] font-bold text-slate-500 hover:text-[#E3000F] px-1.5 py-0.5 rounded transition whitespace-nowrap"
                title="Tùy chỉnh và quản lý mẫu câu trong Thư viện mẫu inbox"
              >
                <Settings size={11} />
                <span>Thư viện</span>
              </Link>
            </div>
          )}

          {/* STREAMLINED COMPOSER TOOLBAR & INPUT */}
          <div className="shrink-0 border-t border-slate-200/80 bg-white px-3 pt-2 pb-2.5 space-y-1.5 relative">
            {showEmojiPicker && (
              <div className="absolute bottom-full left-3 mb-2 z-40 flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                {EMOJIS.map(emoji => (
                  <button
                    key={emoji}
                    onClick={() => insertEmoji(emoji)}
                    className="p-1.5 text-base hover:bg-slate-100 rounded-lg transition"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}

            {inbox.replyingTo && (
              <div className="flex items-center gap-2 rounded-xl border border-[#E3000F]/20 bg-[#FFF5F5] px-3 py-2 text-xs">
                <MaterialIcon name="reply" className="shrink-0 text-base text-[#E3000F]" />
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-[#E3000F]">
                    Đang trả lời {inbox.replyingTo.is_sent ? "bạn" : inbox.replyingTo.sender_name || "khách"}
                  </div>
                  <div className="truncate text-slate-600">
                    {formatZaloAnySidebarPreview({
                      content: inbox.replyingTo.content,
                      type: inbox.replyingTo.type,
                      msg_kind: inbox.replyingTo.msg_kind,
                      raw_content: inbox.replyingTo.raw_content,
                      attachments: normalizeAdminLibraryMessage(inbox.replyingTo).attachments,
                      is_sent: inbox.replyingTo.is_sent,
                      is_deleted: inbox.replyingTo.is_deleted,
                    }) || "Tin nhắn"}
                  </div>
                </div>
                <button type="button" onClick={() => inbox.setReplyingTo(null)} className="rounded-full p-1 hover:bg-white" title="Hủy trả lời">
                  <MaterialIcon name="close" className="text-sm text-slate-400" />
                </button>
              </div>
            )}

            {selectedFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-2">
                {selectedFiles.map((file, index) => (
                  <ZaloFilePreviewItem
                    key={`${file.name}-${index}`}
                    file={file}
                    onRemove={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== index))}
                  />
                ))}
                {selectedFiles.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-white hover:text-[#E3000F]"
                  >
                    Xóa tất cả ({selectedFiles.length})
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 pb-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!inbox.openConv || inbox.archiveReading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                title="Đính kèm file"
              >
                <Paperclip size={13} /> File
              </button>
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileChange} />

              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={!inbox.openConv || inbox.archiveReading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ImageIcon size={13} /> Ảnh
              </button>

              <button
                type="button"
                onClick={() => setShowEmojiPicker((value) => !value)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Smile size={13} /> Emoji
              </button>

              <button
                type="button"
                disabled={!inbox.openConv || inbox.archiveReading}
                onClick={() => {
                  setCallModalMode("voice");
                  setCallModalOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-[11px] font-semibold text-[#0068FF] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                title="Thu âm khử ồn gửi tin nhắn thoại trực tiếp hoặc gọi Zalo"
              >
                <Mic size={13} /> Thoại / Gọi
              </button>

              <button
                type="button"
                onClick={() => setShowStickerPicker((value) => !value)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer",
                  showStickerPicker
                    ? "border-blue-400 bg-blue-50 text-blue-600"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                )}
              >
                <MaterialIcon name="mood" className="text-[13px]" /> Sticker
              </button>

              <button
                type="button"
                onClick={() => setPanelTab("templates")}
                className="inline-flex items-center gap-1 rounded-lg border border-[#d81b60]/40 bg-[#fce4ec]/60 px-2.5 py-1 text-[11px] font-bold text-[#d81b60]"
              >
                <Star size={13} /> Mẫu nhanh
              </button>

              <button
                type="button"
                onClick={() => setShowDealModal(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Briefcase size={13} /> Tạo cơ hội
              </button>

              <button
                type="button"
                onClick={() => setShowQuoteModal(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E3000F]/40 bg-[#E3000F]/10 px-2.5 py-1 text-[11px] font-bold text-[#E3000F] hover:bg-[#E3000F]/20"
              >
                <FileSpreadsheet size={13} /> Báo giá CRM
              </button>
            </div>

            {inbox.sendError && (
              <div className="mb-2 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2 shadow-xs animate-in fade-in">
                <div className="flex items-center gap-2 min-w-0">
                  <MaterialIcon name="error" className="text-base text-red-600 shrink-0" />
                  <span className="truncate font-medium">{inbox.sendError}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(inbox.sendError.includes("hết hạn") || inbox.sendError.includes("đăng xuất") || inbox.sendError.includes("Extension")) && (
                    <button
                      type="button"
                      onClick={() => setShowAuthModal(true)}
                      className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] transition cursor-pointer"
                    >
                      Đăng nhập lại
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => inbox.setSendError?.(null)}
                    className="text-red-400 hover:text-red-600 p-0.5 cursor-pointer"
                    title="Đóng thông báo"
                  >
                    <MaterialIcon name="close" className="text-sm" />
                  </button>
                </div>
              </div>
            )}

            <div className="relative flex gap-2 items-end">
              {showMentionPicker && (
                <div className="absolute bottom-full left-0 z-20 mb-1 max-h-48 w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                  {!inbox.groupMembers ? (
                    <div className="px-3 py-2 text-[11px] text-slate-400">Đang lấy thành viên nhóm từ ZCA...</div>
                  ) : filteredMentionCandidates.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-slate-400">Không tìm thấy thành viên.</div>
                  ) : (
                    filteredMentionCandidates.slice(0, 20).map((member) => (
                      <button
                        key={member.uid}
                        type="button"
                        onClick={() => insertMention(member.uid, member.display_name)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] hover:bg-slate-50"
                      >
                        <Avatar src={member.avatar_url} name={member.display_name} className="h-6 w-6 text-[9px]" />
                        <span className="truncate font-semibold text-slate-700">{member.display_name}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
              {showStickerPicker && (
                <div className="absolute bottom-full left-4 z-40 mb-2 shadow-2xl">
                  <div className="flex items-center justify-between px-2 pt-1 pb-1 border-b border-slate-100 mb-1">
                    <span className="text-[11px] font-bold text-slate-700">Bộ nhãn dán Zalo</span>
                    <button
                      type="button"
                      onClick={() => setShowStickerPicker(false)}
                      className="text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <ZaloStickerPicker
                    accountId={inbox.selectedAccountId}
                    onPick={(stk) => {
                      setShowStickerPicker(false);
                      handleSendSticker({ id: Number(stk.id), cateId: Number(stk.cateId) });
                    }}
                  />
                </div>
              )}
              <textarea
                ref={chatInputRef}
                value={inbox.reply}
                onChange={handleReplyChange}
                onPaste={handlePasteImage}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !showMentionPicker) {
                    event.preventDefault();
                    void handleSendReply();
                  }
                }}
                rows={1}
                disabled={!inbox.openConv || inbox.archiveReading || inbox.isSending}
                placeholder="Nhập tin nhắn (nhấn Enter để gửi, Shift+Enter để xuống dòng)..."
                className="flex-1 min-h-[46px] max-h-[160px] overflow-y-auto leading-relaxed rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13px] outline-none focus:border-[#0068FF] disabled:bg-slate-50 disabled:opacity-70 placeholder:text-slate-400 custom-scrollbar transition-[height] duration-75"
                style={{ minHeight: "46px", maxHeight: "160px" }}
              />

              <button
                type="button"
                onClick={() => void handleSendReply()}
                disabled={!inbox.openConv || inbox.archiveReading || inbox.isSending || (!inbox.reply.trim() && selectedFiles.length === 0)}
                className="flex h-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#0068FF] hover:bg-[#0052cc] px-5 text-xs font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-40 shrink-0"
              >
                <MaterialIcon name="send" className="text-[15px]" />
                <span>{inbox.isSending ? "Đang gửi..." : "Gửi"}</span>
              </button>
            </div>
          </div>        </section>

        {/* ── RIGHT PANE: 4 TABS (TƯƠNG TÁC / THÔNG TIN / CRM 360 / CÀI ĐẶT) ── */}
        {isRightPaneOpen && (
          <aside className="flex flex-col min-h-0 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs animate-in fade-in slide-in-from-right-4 duration-200">
            {/* 4 Tabs Navigation Header with Close Button */}
            <div className="shrink-0 flex items-center justify-between border-b border-slate-200/80 bg-slate-50/50 p-1 text-xs font-bold">
              <div className="grid grid-cols-4 gap-1 flex-1">
                <button
                  onClick={() => setPanelTab("templates")}
                  className={cn(
                    "flex items-center justify-center gap-1 py-2 rounded-xl transition-all duration-150 text-[11px]",
                    panelTab === "templates" || panelTab === "campaign"
                      ? "bg-white text-[#d81b60] shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-800 hover:bg-slate-100/60"
                  )}
                >
                  <MessageCircle size={13} /> Tương tác
                </button>

                <button
                  onClick={() => setPanelTab("customer")}
                  className={cn(
                    "flex items-center justify-center gap-1 py-2 rounded-xl transition-all duration-150 text-[11px]",
                    panelTab === "customer"
                      ? "bg-white text-[#d81b60] shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-800 hover:bg-slate-100/60"
                  )}
                >
                  <User size={13} /> Thông tin
                </button>

                <button
                  onClick={() => setPanelTab("crm360")}
                  className={cn(
                    "flex items-center justify-center gap-1 py-2 rounded-xl transition-all duration-150 text-[11px]",
                    panelTab === "crm360"
                      ? "bg-white text-[#d81b60] shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-800 hover:bg-slate-100/60"
                  )}
                >
                  <Building2 size={13} /> CRM 360
                </button>

                <button
                  onClick={() => setPanelTab("account")}
                  className={cn(
                    "flex items-center justify-center gap-1 py-2 rounded-xl transition-all duration-150 text-[11px]",
                    panelTab === "account"
                      ? "bg-white text-[#d81b60] shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-800 hover:bg-slate-100/60"
                  )}
                >
                  <BarChart3 size={13} /> Cài đặt
                </button>
              </div>

              {/* Close Button to collapse right pane */}
              <button
                type="button"
                onClick={() => setIsRightPaneOpen(false)}
                className="p-1.5 ml-1 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-xl transition cursor-pointer"
                title="Đóng thanh CRM & Mẫu để mở rộng khung chat"
              >
                <X size={15} />
              </button>
            </div>

          {/* Scrollable Tab Content */}
          <div ref={panelScrollRef} className="flex-1 min-h-0 overflow-auto p-3.5 space-y-4 no-scrollbar">

            {/* TAB 1: TƯƠNG TÁC (QUICK REPLIES + CAMPAIGN + LỊCH SỬ TƯƠNG TÁC) */}
            {(panelTab === "templates" || panelTab === "campaign") && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-0.5 text-[10px] font-bold">
                  <button
                    onClick={() => setPanelTab("templates")}
                    className={cn(
                      "rounded-lg py-1.5 transition text-center",
                      panelTab === "templates" ? "bg-white text-[#E3000F] shadow-xs" : "text-slate-600"
                    )}
                  >
                    Mẫu nhanh
                  </button>
                  <button
                    onClick={() => setPanelTab("campaign")}
                    className={cn(
                      "rounded-lg py-1.5 transition text-center flex items-center justify-center gap-1",
                      panelTab === "campaign" ? "bg-white text-[#E3000F] shadow-xs" : "text-slate-600"
                    )}
                  >
                    <MaterialIcon name="campaign" className="text-[12px]" /> Gửi Auto
                  </button>
                </div>

                {panelTab === "templates" && (
                  <div className="space-y-3">
                    {/* Header with Direct Link to Customize Templates in Library */}
                    <div className="flex items-center justify-between pb-1 border-b border-slate-100">
                      <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Mẫu tin nhanh</span>
                      <Link
                        href="/all-platform/quick-comments?tab=inbox"
                        target="_blank"
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-[#E3000F] hover:underline bg-red-50 hover:bg-red-100 px-2 py-0.5 rounded-md border border-red-200 transition"
                        title="Mở Thư viện mẫu inbox Zalo để thêm mới, sửa hoặc xóa câu chào hỏi & tư vấn"
                      >
                        <Settings size={12} />
                        <span>Tùy chỉnh mẫu</span>
                        <ExternalLink size={10} />
                      </Link>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {replyGroups.map((group) => (
                        <button
                          key={group.id}
                          onClick={() => setTemplateGroupId(group.id)}
                          className={cn(
                            "rounded-full px-2.5 py-1 text-[10px] font-bold transition",
                            templateGroupId === group.id
                              ? "bg-[#E3000F] text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                          )}
                        >
                          {group.label} ({group.items.length})
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                      {activeTemplateGroup.items.map((item, idx) => (
                        <div key={`${item}-${idx}`} className="flex items-start justify-between gap-2 rounded-xl border border-slate-200/80 bg-white p-2.5 hover:border-slate-300 transition shadow-2xs">
                          <span className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed line-clamp-3">{item}</span>
                          <button
                            onClick={() => appendTemplate(item)}
                            className="rounded-full bg-[#fce4ec] hover:bg-[#f8bbd0] px-2.5 py-1 text-[10px] font-bold text-[#d81b60] shrink-0 transition cursor-pointer"
                          >
                            Chèn
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* Lịch sử tương tác */}
                    <div className="space-y-2 pt-3 border-t border-slate-100">
                      <div className="flex items-center justify-between text-[11px] font-bold tracking-wider text-slate-400">
                        <span>LỊCH SỬ TƯƠNG TÁC</span>
                        <button className="text-slate-500 hover:text-[#d81b60] font-semibold">Xem tất cả &gt;</button>
                      </div>

                      <div className="space-y-2 text-xs">
                        <div className="flex items-start gap-2 rounded-xl border border-slate-200/60 bg-slate-50/50 p-2">
                          <div className="flex size-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700 shrink-0 font-bold">📄</div>
                          <div>
                            <div className="font-bold text-slate-900">Đã gửi bảng báo giá</div>
                            <div className="text-[10px] text-slate-400">11:00 - Markee</div>
                          </div>
                        </div>

                        <div className="flex items-start gap-2 rounded-xl border border-slate-200/60 bg-slate-50/50 p-2">
                          <div className="flex size-7 items-center justify-center rounded-lg bg-blue-100 text-blue-700 shrink-0 font-bold">💬</div>
                          <div>
                            <div className="font-bold text-slate-900">Đã nhắn tin</div>
                            <div className="text-[10px] text-slate-400">10:58 - Markee</div>
                          </div>
                        </div>

                        <div className="flex items-start gap-2 rounded-xl border border-slate-200/60 bg-slate-50/50 p-2">
                          <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700 shrink-0 font-bold">👤</div>
                          <div>
                            <div className="font-bold text-slate-900">Khách hàng đã nhắn tin</div>
                            <div className="text-[10px] text-slate-400">10:58</div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: THÔNG TIN (ZALO CONTACT DETAILS, NOTES & MEDIA/FILES/LINKS) */}
            {panelTab === "customer" && (
              <div className="space-y-3">
                <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Tài khoản Zalo</span>
                  <h3 className="text-xs font-bold text-slate-900">{selectedName || inbox.openConv}</h3>
                  <p className="text-xs text-slate-500">
                    {formatConversationSidebarPreview({ latest_content: selectedPreview }) || "—"}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">Ghi chú nhu cầu</span>
                    {selectedNote && !noteChanged && (
                      <span className="rounded bg-emerald-100 px-2 py-0.2 text-[9px] font-bold text-emerald-700">
                        Đã lưu
                      </span>
                    )}
                  </div>

                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    rows={4}
                    maxLength={1000}
                    placeholder="Nhập ghi chú yêu cầu..."
                    className="w-full resize-none rounded-xl border border-slate-200 bg-white p-2.5 text-xs leading-relaxed outline-none focus:border-[#E3000F]"
                  />

                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-slate-400">{noteDraft.trim().length}/1000</span>
                    <button
                      onClick={() => void inbox.saveCustomerNote(inbox.openConv, noteDraft)}
                      disabled={!inbox.openConv || inbox.savingNoteConv === inbox.openConv || !noteChanged}
                      className="rounded-xl bg-[#E3000F] px-3 py-1 font-bold text-white shadow-xs hover:bg-[#C40009] disabled:opacity-40"
                    >
                      Lưu ghi chú
                    </button>
                  </div>
                </div>

                {/* Kho Ảnh / Tập tin / Liên kết trích xuất từ normalizeStoredMessage */}
                <div className="rounded-2xl border border-slate-200/80 bg-white p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Kho lưu trữ hội thoại
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-0.5 text-[10.5px] font-bold">
                    <button
                      type="button"
                      onClick={() => setInfoMediaTab("media")}
                      className={cn(
                        "rounded-lg py-1 transition text-center cursor-pointer",
                        infoMediaTab === "media" ? "bg-white text-[#d81b60] shadow-2xs" : "text-slate-600",
                      )}
                    >
                      Ảnh ({conversationAssetsSummary.mediaItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setInfoMediaTab("files")}
                      className={cn(
                        "rounded-lg py-1 transition text-center cursor-pointer",
                        infoMediaTab === "files" ? "bg-white text-[#d81b60] shadow-2xs" : "text-slate-600",
                      )}
                    >
                      File ({conversationAssetsSummary.fileItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setInfoMediaTab("links")}
                      className={cn(
                        "rounded-lg py-1 transition text-center cursor-pointer",
                        infoMediaTab === "links" ? "bg-white text-[#d81b60] shadow-2xs" : "text-slate-600",
                      )}
                    >
                      Link ({conversationAssetsSummary.linkItems.length})
                    </button>
                  </div>

                  {infoMediaTab === "media" &&
                    (conversationAssetsSummary.mediaItems.length === 0 ? (
                      <div className="py-4 text-center text-[11px] text-slate-400">Chưa có ảnh/video nào.</div>
                    ) : (
                      <div className="grid grid-cols-3 gap-1.5 max-h-[240px] overflow-y-auto pr-0.5">
                        {conversationAssetsSummary.mediaItems.slice(0, 24).map((item, idx) =>
                          item.kind === "image" ? (
                            <button
                              key={`${item.url}-${idx}`}
                              type="button"
                              onClick={() => handleImageClick(item.url)}
                              className="group relative aspect-square overflow-hidden rounded-lg border border-slate-200/80 bg-slate-100 cursor-zoom-in"
                              title="Xem ảnh"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={item.thumbUrl || item.url}
                                alt={item.title || `Ảnh ${idx + 1}`}
                                loading="lazy"
                                className="h-full w-full object-cover transition group-hover:scale-105"
                              />
                            </button>
                          ) : (
                            <a
                              key={`${item.url}-${idx}`}
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="relative flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-slate-200/80 bg-slate-900 text-white"
                              title={item.title || "Mở video"}
                            >
                              {item.thumbUrl && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={item.thumbUrl}
                                  alt={item.title || "Video"}
                                  loading="lazy"
                                  className="absolute inset-0 h-full w-full object-cover opacity-70"
                                />
                              )}
                              <Video className="relative z-10 h-5 w-5" />
                            </a>
                          ),
                        )}
                      </div>
                    ))}

                  {infoMediaTab === "files" &&
                    (conversationAssetsSummary.fileItems.length === 0 ? (
                      <div className="py-4 text-center text-[11px] text-slate-400">Chưa có tập tin nào.</div>
                    ) : (
                      <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-0.5">
                        {conversationAssetsSummary.fileItems.slice(0, 20).map((f, idx) => {
                          const href = f.url
                            ? f.isFolder
                              ? f.url
                              : buildDownloadProxyUrl(f.url, f.name)
                            : undefined;
                          const sizeLabel = formatBytes(f.sizeBytes);
                          return (
                            <div
                              key={`${f.url || f.name}-${idx}`}
                              className="flex items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 text-xs"
                            >
                              <span className="shrink-0 rounded-md bg-blue-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-[#0068FF]">
                                {f.isFolder ? "DIR" : (f.ext || "FILE").slice(0, 5)}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[11.5px] font-semibold text-slate-800" title={f.name}>
                                  {f.name}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {f.expired ? "Tệp đã hết hạn trên Zalo" : sizeLabel || "Tập tin Zalo"}
                                </div>
                              </div>
                              {href && !f.expired && (
                                <a
                                  href={href}
                                  download={f.isFolder ? undefined : f.name}
                                  target={f.isFolder ? "_blank" : undefined}
                                  rel={f.isFolder ? "noopener noreferrer" : undefined}
                                  className="shrink-0 rounded-lg border border-blue-200 bg-white p-1.5 text-[#0068FF] hover:bg-[#0068FF] hover:text-white transition"
                                  title={f.isFolder ? "Mở thư mục" : "Tải xuống"}
                                >
                                  {f.isFolder ? <ExternalLink size={12} /> : <Download size={12} />}
                                </a>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}

                  {infoMediaTab === "links" &&
                    (conversationAssetsSummary.linkItems.length === 0 ? (
                      <div className="py-4 text-center text-[11px] text-slate-400">Chưa có liên kết nào.</div>
                    ) : (
                      <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-0.5">
                        {conversationAssetsSummary.linkItems.slice(0, 20).map((lk, idx) => (
                          <a
                            key={`${lk.url}-${idx}`}
                            href={lk.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-start gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 hover:border-blue-300 hover:bg-blue-50/40 transition"
                          >
                            <ExternalLink size={13} className="mt-0.5 shrink-0 text-[#0068FF]" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[11.5px] font-semibold text-slate-800" title={lk.title}>
                                {lk.title}
                              </div>
                              <div className="truncate text-[10px] text-slate-500">{lk.domain || lk.url}</div>
                            </div>
                          </a>
                        ))}
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* TAB 3: CRM 360 (FULL OMNI WORKFLOW) */}
            {panelTab === "crm360" && (
              <div className="space-y-4 text-xs">
                {/* SECTION 1: KHÁCH HÀNG */}
                <div className="space-y-3 pb-3 border-b border-slate-100">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">KHÁCH HÀNG</span>
                    {currentLead && (
                      <button onClick={() => setShowCustomerDrawer(true)} className="text-[11px] font-semibold text-slate-500 hover:text-[#E3000F]">
                        Xem chi tiết &gt;
                      </button>
                    )}
                  </div>

                  {currentLead ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex size-9 items-center justify-center rounded-xl bg-red-50 text-[#E3000F] font-bold shrink-0">
                          <Building2 size={18} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <h3 className="text-xs font-bold text-slate-900 truncate">
                              {currentLead.customer_name || currentLead.company_name || selectedName || "Khách hàng"}
                            </h3>
                            <span className="rounded-full bg-emerald-50 px-2 py-0.2 text-[9px] font-bold text-emerald-700 border border-emerald-100/60">
                              ✓ Đã liên kết CRM
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">{currentLead.deal_stage || "Khách hàng"}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-x-3 gap-y-2 pt-1 text-xs">
                        <div>
                          <span className="text-[10px] text-slate-400 block">SĐT</span>
                          <span className="font-semibold text-slate-800">{currentLead.phone || "—"}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block">Email</span>
                          <span className="font-semibold text-slate-800 truncate block">{currentLead.email || "—"}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block">Địa chỉ</span>
                          <span className="font-semibold text-slate-800 truncate block">{currentLead.address || "—"}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block">Người phụ trách</span>
                          <span className="font-semibold text-slate-800 flex items-center gap-1 mt-0.5 truncate">
                            <span className="size-3.5 rounded-full bg-slate-300 inline-block shrink-0" />
                            {currentLead.leaded_by || user?.name || "Chưa phân công"}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          onClick={() => setShowCustomerDrawer(true)}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                        >
                          <Eye size={13} /> Xem hồ sơ
                        </button>
                        <button
                          onClick={() => setShowInternalNoteModal(true)}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                        >
                          <StickyNote size={13} /> Tạo ghi chú
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 p-4 text-center space-y-3">
                      <div className="space-y-1">
                        <div className="text-xs font-bold text-slate-800">Chưa liên kết khách hàng</div>
                        <div className="text-[11px] text-slate-500">Hội thoại này chưa được liên kết với hồ sơ CRM.</div>
                      </div>
                      <div className="flex items-center justify-center gap-2 pt-1">
                        <button
                          onClick={() => setShowCrmModal(true)}
                          className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs"
                        >
                          Tìm khách hàng
                        </button>
                        <button
                          onClick={() => setShowCustomerDrawer(true)}
                          className="rounded-xl bg-[#E3000F] px-3 py-1.5 text-xs font-bold text-white shadow-2xs hover:bg-[#C40009]"
                        >
                          + Tạo mới
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* SECTION 2: CƠ HỘI ĐANG MỞ */}
                <div className="space-y-2 pb-3 border-b border-slate-100">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">CƠ HỘI ĐANG MỞ</span>
                    <button onClick={() => setShowDealModal(true)} className="text-[11px] font-semibold text-slate-500 hover:text-[#E3000F]">
                      + Tạo mới
                    </button>
                  </div>

                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/30 p-3 text-center text-xs text-slate-400">
                    Chưa có dữ liệu do chưa liên kết khách hàng
                  </div>
                </div>

                {/* SECTION 3: BÁO GIÁ LIÊN QUAN */}
                <CrmQuote360Panel
                  currentLead={currentLead}
                  channelName="Zalo"
                  openConvId={inbox.openConv}
                  onOpenCreateQuote={() => {
                    setSelectedQuoteId(null);
                    setShowQuoteModal(true);
                  }}
                  onOpenViewQuote={(quoteId) => {
                    setSelectedQuoteId(quoteId);
                    setShowQuoteModal(true);
                  }}
                  onSendQuoteMessage={(content) => {
                    inbox.setReply(content);
                    setTimeout(() => {
                      inbox.sendReply();
                    }, 100);
                  }}
                  showToast={(msg, ok) => inbox.showToast(msg, ok)}
                />

                {/* SECTION 4: THAO TÁC NHANH */}
                <div className="space-y-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">THAO TÁC NHANH</span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setShowDealModal(true)}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      <Plus size={13} className="text-[#E3000F]" /> Tạo cơ hội
                    </button>

                    <button
                      onClick={() => setShowQuoteModal(true)}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      <FileSpreadsheet size={13} /> Tạo báo giá
                    </button>

                    <button
                      onClick={() => setShowCrmModal(true)}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      <Search size={13} /> Tìm khách hàng
                    </button>

                    <button
                      onClick={() => setShowInternalNoteModal(true)}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200/80 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      <Plus size={13} /> Thêm ghi chú
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: CÀI ĐẶT TÀI KHOẢN & TECHNICAL ACTIONS */}
            {panelTab === "account" && (
              <div className="space-y-3">
                <div className="border border-slate-200 rounded-xl p-3 bg-white space-y-2">
                  <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Tài khoản hiện tại</div>
                  <div className="text-xs font-bold text-slate-900">{inbox.selectedAccountInfo?.label || "Zalo Account"}</div>
                </div>

                <div className="border border-slate-200 rounded-xl p-3 bg-white space-y-2">
                  <button
                    onClick={handleRestartListener}
                    className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 hover:border-[#E3000F] hover:text-[#E3000F] py-2 text-xs font-bold transition bg-white"
                  >
                    <RefreshCw size={14} /> Khởi động lại Listener
                  </button>

                  <button
                    onClick={handleDeleteAccount}
                    className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-red-100 hover:bg-red-50 text-red-600 py-2 text-xs font-bold transition bg-white"
                  >
                    Ẩn tài khoản khỏi Inbox
                  </button>

                  <button
                    onClick={handleDeleteFull}
                    className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white py-2 text-xs font-bold transition shadow-xs"
                  >
                    Xoá hoàn toàn dữ liệu Zalo
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
      </div>

      {/* ── REAL CRM MODALS & DRAWERS ───────────────────────── */}
      <QuickCreateOpportunityFromInbox
        open={showDealModal}
        onClose={() => setShowDealModal(false)}
        prefill={{
          name: selectedName,
          // Fix (2026-11-13, "có sđt mà bên tạo cơ hội k fill dc"): truoc day
          // CHI lay currentLead?.phone - header hien thi activeConvPhone (co
          // them 2 fallback: quet tin nhan tim the danh thiep/so dien thoai,
          // tra cuu backend getConversationPhone) nen nhieu hoi thoai CO so
          // hien o header nhung currentLead (CRM Lead) chua ton tai/chua co
          // phone -> "Them Lead nhanh" mo ra SDT trong trong khi header van
          // dang hien dung so. Dung lai activeConvPhone (nguon hien thi THAT)
          // lam uu tien, fallback currentLead?.phone cho tuong thich nguoc.
          phone: activeConvPhone || currentLead?.phone || undefined,
          email: currentLead?.email || undefined,
          companyName: currentLead?.company_name || undefined,
          customerId: currentLead?.customer_id || undefined,
        }}
        currentUser={user}
        agents={crmAgents}
        onCreated={(_deal: CrmDeal) => {
          inbox.showToast("Đã tạo cơ hội kinh doanh mới!", true);
        }}
      />

      {showQuoteModal && (
        <QuoteWorkspaceModal
          quoteId={selectedQuoteId}
          onClose={() => {
            setShowQuoteModal(false);
            setSelectedQuoteId(null);
          }}
          deals={[]}
          dealsById={new Map()}
          agents={[]}
          user={user}
          initialCustomerId={currentLead?.id}
          lockCustomer={!!currentLead}
          onChanged={() => {
            inbox.showToast("Đã cập nhật dữ liệu báo giá!", true);
          }}
          onEditDraft={() => {}}
        />
      )}

      <CustomerAddDrawer
        open={showCustomerDrawer}
        currentUser={null}
        onClose={() => setShowCustomerDrawer(false)}
        onCreated={(customerId) => {
          setShowCustomerDrawer(false);
          inbox.showToast(`Đã cập nhật thông tin khách hàng ID ${customerId}!`, true);
        }}
      />

      {showSearchPanel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 font-sans text-slate-800">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl">
            <ZaloMessageSearchPanel
              accountId={inbox.selectedAccountId || ""}
              conversationId={inbox.openConv || ""}
              onClose={() => setShowSearchPanel(false)}
            />
          </div>
        </div>
      )}

      {/* Internal Note Modal */}
      {showInternalNoteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <StickyNote size={18} className="text-[#E3000F]" /> Thêm ghi chú nội bộ CRM
              </h3>
              <button onClick={() => setShowInternalNoteModal(false)} className="rounded-full p-1 text-slate-400 hover:bg-slate-100">
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3">
              <div className="text-xs text-slate-500">
                Ghi chú sẽ được gắn trực tiếp vào hồ sơ khách hàng <span className="font-bold text-slate-800">{currentLead?.customer_name || currentLead?.company_name || selectedName || "khách hàng"}</span> và đồng bộ toàn hệ thống CRM.
              </div>
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                rows={5}
                placeholder="Nhập ghi chú yêu cầu, thỏa thuận với khách..."
                className="w-full rounded-xl border border-slate-200 p-3 text-xs outline-none focus:border-[#E3000F]"
              />
              <div className="flex justify-end gap-2">
                <button onClick={() => setShowInternalNoteModal(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold">Hủy</button>
                <button
                  onClick={() => {
                    if (inbox.openConv) void inbox.saveCustomerNote(inbox.openConv, noteDraft);
                    setShowInternalNoteModal(false);
                    inbox.showToast("Đã lưu ghi chú CRM thành công!", true);
                  }}
                  className="rounded-xl bg-[#E3000F] px-4 py-2 text-xs font-bold text-white"
                >
                  Lưu ghi chú
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Task Modal */}
      {showTaskModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <CheckSquare size={18} className="text-[#E3000F]" /> Tạo công việc (Task)
              </h3>
              <button onClick={() => setShowTaskModal(false)} className="rounded-full p-1 text-slate-400 hover:bg-slate-100">
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-700">Tên công việc</label>
                <input
                  type="text"
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  placeholder="VD: Gọi điện tư vấn lại demo dịch vụ Markee AI"
                  className="w-full mt-1 rounded-xl border border-slate-200 p-2.5 text-xs outline-none focus:border-[#E3000F]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => setShowTaskModal(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold">Hủy</button>
                <button
                  onClick={() => {
                    setShowTaskModal(false);
                    inbox.showToast("Đã giao việc thành công!", true);
                  }}
                  className="rounded-xl bg-[#E3000F] px-4 py-2 text-xs font-bold text-white"
                >
                  Tạo việc
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <AssignUserModal
        isOpen={showAssignModal}
        onClose={() => setShowAssignModal(false)}
        currentOwnerName={assignee}
        onAssignUser={(member) => {
          const name = member.display_name || member.full_name || "Nhân viên";
          setAssignee(name);
          setShowAssignModal(false);
          inbox.showToast(`Đã gán người phụ trách: ${name}`, true);
        }}
      />

      {/* Overlay xem ảnh — trượt qua lại giữa các ảnh đã gửi/nhận trong đoạn chat */}
      {mounted && lightboxState !== null && createPortal(
        <ZaloImageLightbox
          urls={lightboxState.urls}
          index={lightboxState.index}
          onClose={() => setLightboxState(null)}
          onNavigate={(nextIndex) =>
            setLightboxState((prev) => (prev ? { ...prev, index: nextIndex } : null))
          }
        />,
        document.body
      )}

      {/* Zalo Accounts Modal (Kho Tri Thức Tổng - Chuẩn 1-Chạm Seeding Zalo Connector) */}
      {(showAccountsModal || showAuthModal) && (
        <ZaloAccountsModal
          onClose={() => {
            setShowAccountsModal(false);
            setShowAuthModal(false);
          }}
          onChanged={() => {
            void inbox.refreshAccounts();
          }}
        />
      )}

      <SalesAssetPickerModal
        open={showSalesAssetPicker}
        onClose={() => setShowSalesAssetPicker(false)}
        onSend={appendSalesAsset}
        customerLeadId={currentLead?.id || null}
        dealId={currentLead?.id || null}
      />

      <CrmCustomerModal
        isOpen={showCrmModal}
        onClose={() => setShowCrmModal(false)}
        defaultConvId={inbox.openConv || undefined}
        defaultCustomerName={selectedName || undefined}
        defaultSourcePlatform="Zalo"
      />

      <ZaloBotSettingsDrawer
        open={showBotSettings}
        onOpenChange={setShowBotSettings}
        accountId={inbox.selectedAccountId || ""}
        accountLabel={accountLabel}
        config={botConfig.config}
        loading={botConfig.loading}
        loadError={botConfig.error}
        forbidden={botConfig.forbidden}
        onReload={() => void botConfig.reload()}
        onSave={botConfig.save}
      />
      <ZaloBotLogsDrawer
        open={showBotLogs}
        onOpenChange={setShowBotLogs}
        accountId={inbox.selectedAccountId || ""}
        accountLabel={accountLabel}
        currentThreadId={botThreadId || null}
        canViewStats={!botConfig.forbidden && botConfig.config?.can_manage === true}
      />

      <ZaloForwardModal
        open={!!forwardingMessage}
        accountId={inbox.selectedAccountId || ""}
        sourceConversationId={inbox.openConv || ""}
        message={forwardingMessage}
        conversations={inbox.conversations}
        onClose={() => setForwardingMessage(null)}
      />

      <IncomingZaloCallBanner
        incomingCall={resolvedIncomingCall}
        accountLabel={accountLabel}
        onAccept={handleAcceptIncomingCall}
        onReject={handleRejectIncomingCall}
      />

      <ZaloCallModal
        open={callModalOpen}
        onClose={() => {
          setCallModalOpen(false);
          setAcceptedInboundSession(null);
        }}
        accountId={inbox.selectedAccountId || "default"}
        accountLabel={accountLabel}
        conversationId={acceptedInboundSession?.conversation_id || inbox.openConv || undefined}
        customerName={acceptedInboundSession?.customer_name || selectedConv?.name || undefined}
        phoneNumber={acceptedInboundSession ? null : activeConvPhone || selectedConv?.zalo_kpi_phone || null}
        isGroup={acceptedInboundSession ? false : openConvIsGroup}
        sourcePostId={(inbox.conversations.find((c) => c.conversation_id === inbox.openConv) as any)?.zalo_kpi_post_id || null}
        sourcePlatform={selectedConv?.zalo_kpi_source ? selectedConv.zalo_kpi_source.replace(/^post_feed_/, "") : "zalo"}
        initialMode={callModalMode}
        incomingSession={acceptedInboundSession}
        onVoiceSendCustom={inbox.sendVoiceAction}
        onPhoneSaved={(savedPhone) => {
          const formatted = formatZaloPhoneDisplay(savedPhone);
          if (formatted && inbox.openConv) {
            setConvPhoneMap((prev) => ({ ...prev, [inbox.openConv]: formatted }));
          }
        }}
      />

      <ZaloNewChatModal
        open={newChatModalOpen}
        accountId={inbox.selectedAccountId || ""}
        initialQuery={phoneSearchQuery}
        onClose={() => {
          setNewChatModalOpen(false);
          setPhoneSearchQuery(undefined);
        }}
        onChatReady={(conversationId) => {
          inbox.setSearchQuery("");
          void inbox.refreshConversations();
          inbox.openChat(conversationId);
          inbox.showToast("Đã mở cuộc trò chuyện với người lạ!", true);
        }}
        onError={(msg) => inbox.showToast(msg, false)}
        onSuccess={(name) => inbox.showToast(`Đã mở chat với ${name}`, true)}
      />

      {/* Confirmation Dialog Portal */}
      {mounted && confirmDialog.open && createPortal(
        <div className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/50 p-4 font-sans text-slate-800 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="relative w-full max-w-[420px] bg-white rounded-2xl shadow-2xl p-5 border border-slate-100 animate-in zoom-in-95 duration-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">{confirmDialog.title}</h3>
            <p className="text-xs text-slate-600 leading-relaxed mb-5">{confirmDialog.description}</p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDialog((prev) => ({ ...prev, open: false }))}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDialog((prev) => ({ ...prev, open: false }));
                  confirmDialog.onConfirm();
                }}
                className={cn(
                  "rounded-xl px-4 py-2 text-xs font-bold text-white shadow-xs transition",
                  confirmDialog.variant === "destructive"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-[#d81b60] hover:bg-[#b0144d]"
                )}
              >
                {confirmDialog.confirmText || "Xác nhận"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

