'use client';

/** Lead 360 - card "Call Center" (Task 1): trang thai Call Center, ghi nhan cuoc goi, nhan tin (thu), hen lai, ban giao.
 *
 * - KHONG co drawer/trang ho so Lead thu hai: card nay nam TRONG Lead360Drawer hien co.
 * - Form ghi cuoc goi la panel noi tuyen (khong portal/backdrop) de khong dong nham sidebar (CRM_KNOWN_BUGS_FIXED #1/#2).
 * - Du lieu form duoc reset khi doi Lead (key={leadId} o noi dung + reset theo leadId) - bug #20.
 * - Sau khi luu goi onChanged() de Lead 360 tai lai overview - bug #7.
 * - Nut bi khoa luon hien LY DO (khong an trong).
 * - Quyen/ly do do backend quyet dinh (callCenter.permissions); frontend chi hien thi. */

import { useMemo, useRef, useState } from 'react';
import { Ban, Check, CalendarClock, Handshake, Lock, MessageSquare, Phone, TriangleAlert } from 'lucide-react';
import { API_BASE_URL, API_KEY } from '@/lib/env';

export type CcOption = { code: string; label: string };
export type CcCall = {
  id: string; callNo: number; calledAt: string | null; callerId: string | null; callerName: string | null; channel: string;
  result: string; resultLabel: string; note: string | null; callbackAt: string | null; discovery: Record<string, string>;
  editedAt: string | null; editedBy: string | null; createdAt: string | null; lockedAt: string | null; locked: boolean;
  startedAt?: string | null;
};
export type CcMessage = { at: string | null; actor: string | null; content: string | null; channel: string | null; status: string | null; direction?: string | null; source?: string | null };
export type CallCenterBlock = {
  available: boolean;
  status?: string; statusLabel?: string; statusAt?: string | null; callCount?: number; nextCallAt?: string | null; doNotContact?: boolean;
  discovery?: Record<string, string>; sourceDetail?: Record<string, string>;
  results?: CcOption[]; channels?: CcOption[]; statuses?: CcOption[]; messageMode?: string;
  /** Che do thu + Lead chua nam trong danh sach cho phep nhan Zalo -> ly do hien truoc khi gui (backend van chan). */
  messageNotice?: string | null;
  zalo?: { state: string; reason?: string };
  wrongMarkedAt?: string | null;
  /** Quy tac nhap lieu doc tu crm_cc_settings (backend la nguon su that; FE chi bao loi som). */
  rules?: { noteMinLength: number; noteRequiredResults: string[]; callbackRequiredResults: string[]; needOptions: CcOption[] };
  leadNeed?: string | null; needText?: string | null;
  handoverCheck?: { applies: boolean; missing: string[] };
  permissions?: {
    viewOnly: boolean; viewOnlyReason: string | null; canLogCall: boolean; canMessage: boolean; denyCode: string | null; denyReason: string | null;
    canMarkWrongNumber?: boolean; canEditLead: boolean; canHandover: boolean; handoverDenyReason: string | null; canClearDoNotContact: boolean; canClearWrongNumber?: boolean; canEditAfterLock: boolean; editWindowMinutes: number;
  };
  calls?: CcCall[]; messages?: CcMessage[];
};
type HandoverRow = { id: string; kind: string; at: string; from: string | null; to: string | null; emailStatus: string | null };

const EMPTY_DISCOVERY: Record<string, string> = { company: '', industry: '', need: '', need_other: '', expectation: '', available_time: '' };
const OTHER_NEED = 'other';

const CHANNEL_LABEL: Record<string, string> = { zalo: 'Zalo', sms: 'SMS', email: 'Email' };
const MSG_STATUS_LABEL: Record<string, string> = {
  dry_run: 'Thử — chưa gửi', sent: 'Đã gửi', sending: 'Đang gửi', failed: 'Gửi lỗi', received: 'Khách nhắn',
};

function fmtWindow(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440} ngày`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} giờ`;
  return `${minutes} phút`;
}

const norm = (v?: string | null) => (v || '').trim().toLowerCase().replace(/\s+/g, ' ');

function headers(): Record<string, string> {
  const value: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) value['X-API-Key'] = API_KEY;
  return value;
}

function fmtDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; // dd/mm/yyyy hh:mm, cung dinh dang voi o chon ngay
}

/** ISO -> gia tri cho <input type="datetime-local"> (gio dia phuong). */
function toLocalInput(value?: string | null): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "2026-12-17T09:30" -> "17/12/2026 09:30" (luon dd/mm/yyyy, khong phu thuoc locale trinh duyet). */
function fmtLocalInput(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || '');
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : '';
}

/** O chon ngay gio: hien dd/mm/yyyy HH:mm, bam vao la mo bang chon (khong can go). Gia tri van la datetime-local. */
function DateTimeField({ value, onChange, testId }: { value: string; onChange: (v: string) => void; testId: string }) {
  const ref = useRef<HTMLInputElement>(null);
  function open() {
    const el = ref.current;
    if (!el) return;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  }
  return (
    <span className="crm-cc-dt">
      <input type="text" readOnly className="crm-cc-dt-show" value={fmtLocalInput(value)} placeholder="dd/mm/yyyy hh:mm" onClick={open}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }} aria-label="Chọn ngày giờ hẹn gọi lại" />
      <CalendarClock size={15} className="crm-cc-dt-ico" aria-hidden="true" />
      <input ref={ref} data-testid={testId} className="crm-cc-dt-native" type="datetime-local" value={value} tabIndex={-1} aria-hidden="true"
        onChange={e => onChange(e.target.value)} />
    </span>
  );
}

function newKey(): string {
  try { return crypto.randomUUID(); } catch { return `k-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
}

async function ccRequest(path: string, method: string, body?: unknown): Promise<{ ok: boolean; message: string; data: unknown; status: number }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/all-platform/crm/leads/${path}`, { method, credentials: 'include', headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok && json.success !== false, message: json.message || json.detail || '', data: json.data, status: res.status };
  } catch {
    return { ok: false, message: 'Không kết nối được máy chủ. Thử lại sau.', data: null, status: 0 };
  }
}

const STATUS_TONE: Record<string, string> = {
  new: 'new', no_answer: 'muted', callback: 'info', hot: 'hot', warm: 'warm', cold: 'cold', won: 'won', no_need: 'muted', wrong_number: 'bad', do_not_contact: 'bad',
};

type FormState = {
  mode: 'call' | 'callback' | 'edit';
  editId: string | null;
  startedAt: string | null; // luc bam nut Goi (Task 4: canh bao mem "chua ghi nhan sau 5 phut")
  result: string; note: string; callbackAt: string; discovery: Record<string, string>;
};

export function CallCenterCard({
  leadId, phone, cc, handoverHistory, onVerify, onChanged,
}: {
  leadId: string;
  phone: string | null;
  cc: CallCenterBlock;
  handoverHistory?: HandoverRow[];
  onVerify: () => void;
  onChanged: () => void;
}) {
  const perms = cc.permissions;
  const results = cc.results ?? [];
  const [form, setForm] = useState<FormState | null>(null);
  const [msg, setMsg] = useState<{ channel: string; content: string } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [wrong, setWrong] = useState<{ note: string } | null>(null);
  const idemKey = useRef<string>(newKey());
  const msgKey = useRef<string>(newKey()); // bam Gui 2 lan khong gui 2 tin (backend dung chung khoa)
  const rootRef = useRef<HTMLElement>(null);

  // Doi Lead -> bo form/loi dang mo (bug #20): noi dung duoc mount voi key={lead.id} o Lead360Drawer nen state tu reset khi doi Lead.

  const calls = cc.calls ?? [];
  const nextNo = (cc.callCount ?? 0) + 1;
  const locked = !!perms && !perms.canLogCall;
  const lockReason = perms?.denyReason || perms?.viewOnlyReason || '';

  function openCall(mode: 'call' | 'callback') {
    if (locked) return;
    setError(''); setNotice(''); setMsg(null); setWrong(null);
    idemKey.current = newKey();
    setForm({
      mode, editId: null, startedAt: new Date().toISOString(), result: mode === 'callback' ? 'callback' : 'no_answer', note: '', callbackAt: '',
      discovery: { ...EMPTY_DISCOVERY, ...(cc.discovery ?? {}) },
    });
  }

  function openEdit(call: CcCall) {
    setError(''); setNotice(''); setMsg(null); setWrong(null);
    setForm({
      mode: 'edit', editId: call.id, startedAt: null, result: call.result, note: call.note ?? '', callbackAt: toLocalInput(call.callbackAt),
      discovery: { ...EMPTY_DISCOVERY, ...(call.discovery ?? {}) },
    });
  }

  function openMessage() {
    if (!perms?.canMessage) return;
    setError(''); setNotice(''); setForm(null); setWrong(null);
    msgKey.current = newKey();
    setMsg({ channel: cc.channels?.[0]?.code ?? 'zalo', content: '' });
  }

  const rules = cc.rules;
  const resultLabel = (code: string) => results.find(r => r.code === code)?.label ?? code;
  const noteNeeded = (result: string) => !!rules?.noteRequiredResults.includes(result);
  const callbackNeeded = (result: string) => !!rules?.callbackRequiredResults.includes(result) && !['won', 'no_need', 'wrong_number', 'do_not_contact'].includes(result);

  /** Bao loi som theo CUNG quy tac backend (crm_cc_settings); backend van la noi quyet dinh cuoi cung. */
  function validateForm(): string {
    if (!form) return '';
    const minLen = rules?.noteMinLength ?? 10;
    const d = form.discovery;
    if (form.discovery.need === OTHER_NEED && !(d.need_other || '').trim()) return 'Chọn "Khác" thì cần ghi rõ nhu cầu vào ô bên cạnh.';
    if (callbackNeeded(form.result) && !form.callbackAt) return `Kết quả "${resultLabel(form.result)}" cần chọn ngày giờ hẹn gọi lại cụ thể.`;
    if (noteNeeded(form.result) && form.note.trim().length < minLen) {
      return form.result === 'no_need'
        ? `Không nhu cầu: bắt buộc ghi lý do (tối thiểu ${minLen} ký tự).`
        : `Kết quả "${resultLabel(form.result)}" cần ghi chú tối thiểu ${minLen} ký tự (khách nói gì, cần làm gì tiếp).`;
    }
    if (form.result === 'hot') {
      const known = { ...(cc.discovery ?? {}) } as Record<string, string>;
      const need = (d.need || known.need || '').trim();
      const exp = (d.expectation || known.expectation || '').trim();
      const miss = [!need && 'Nhu cầu', !exp && 'Mong muốn'].filter(Boolean);
      if (miss.length) return `Lead Nóng bắt buộc có ${miss.join(' và ')} trong phần Khai thác nhu cầu.`;
    }
    return '';
  }

  async function markWrong() {
    if (!wrong || saving) return;
    setSaving(true); setError('');
    const res = await ccRequest(`${encodeURIComponent(leadId)}/call-center/mark-wrong-number`, 'POST', { note: wrong.note.trim() || null });
    setSaving(false);
    if (!res.ok) { setError(res.message || 'Không đánh dấu được Sai số.'); if (res.status === 409 || res.status === 403) onChanged(); return; }
    setWrong(null);
    setNotice(res.message || 'Đã đánh dấu Sai số.');
    onChanged();
  }

  async function saveCall() {
    if (!form || saving) return;
    setError('');
    const problem = validateForm();
    if (problem) { setError(problem); return; }
    const callbackIso = form.callbackAt ? new Date(form.callbackAt).toISOString() : null;
    const discovery = Object.fromEntries(Object.entries(form.discovery).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    setSaving(true);
    const payload = { result: form.result, note: form.note.trim() || null, callback_at: callbackIso, discovery };
    const res = form.mode === 'edit' && form.editId
      ? await ccRequest(`${encodeURIComponent(leadId)}/calls/${encodeURIComponent(form.editId)}`, 'PUT', payload)
      : await ccRequest(`${encodeURIComponent(leadId)}/calls`, 'POST', { ...payload, idempotency_key: idemKey.current, started_at: form.startedAt });
    setSaving(false);
    if (!res.ok) { setError(res.message || 'Không lưu được cuộc gọi.'); if (res.status === 409 || res.status === 403) onChanged(); return; }
    setForm(null);
    idemKey.current = newKey();
    setNotice(res.message || 'Đã lưu cuộc gọi.');
    onChanged();
  }

  async function sendMessage() {
    if (!msg || saving) return;
    setError('');
    if (!msg.content.trim()) { setError('Nhập nội dung tin nhắn.'); return; }
    setSaving(true);
    const res = await ccRequest(`${encodeURIComponent(leadId)}/messages`, 'POST', { channel: msg.channel, content: msg.content.trim(), idempotency_key: msgKey.current });
    setSaving(false);
    if (!res.ok) { setError(res.message || 'Không gửi được tin nhắn.'); if (res.status === 409 || res.status === 403) onChanged(); return; }
    setMsg(null);
    msgKey.current = newKey();
    setNotice(res.message || 'Đã ghi nhận tin nhắn.');
    onChanged();
  }

  async function clearWrong() {
    if (saving) return;
    setSaving(true); setError('');
    const res = await ccRequest(`${encodeURIComponent(leadId)}/call-center/clear-wrong-number`, 'POST', {});
    setSaving(false);
    if (!res.ok) { setError(res.message || 'Không gỡ được đánh dấu Sai số.'); return; }
    setNotice('Đã gỡ đánh dấu Sai số.');
    onChanged();
  }

  async function clearDnc() {
    if (saving) return;
    setSaving(true); setError('');
    const res = await ccRequest(`${encodeURIComponent(leadId)}/call-center/clear-do-not-contact`, 'POST', {});
    setSaving(false);
    if (!res.ok) { setError(res.message || 'Không gỡ được cờ Không liên hệ lại.'); return; }
    setNotice('Đã gỡ cờ "Không liên hệ lại".');
    onChanged();
  }

  const tone = STATUS_TONE[cc.status || 'new'] || 'new';
  const sourceDetail = cc.sourceDetail ?? {};
  const sourceLine = useMemo(
    () => [sourceDetail.fanpage && `Fanpage: ${sourceDetail.fanpage}`, sourceDetail.campaign && `Chiến dịch: ${sourceDetail.campaign}`, sourceDetail.product && `Sản phẩm: ${sourceDetail.product}`].filter(Boolean).join(' · '),
    [sourceDetail.fanpage, sourceDetail.campaign, sourceDetail.product],
  );

  if (!perms) return null;
  const hot = cc.handoverCheck;
  const hotMissing = hot?.applies ? hot.missing : [];
  const hotReason = hotMissing.length ? `Lead Nóng chưa đủ thông tin để bàn giao, còn thiếu: ${hotMissing.join(', ')}.` : '';
  const handoverBlocked = !perms.canHandover || hotMissing.length > 0;
  const handoverReason = !perms.canHandover ? (perms.handoverDenyReason || '') : hotReason;
  const needDiffers = !!cc.leadNeed && !!cc.needText && norm(cc.leadNeed) !== norm(cc.needText);

  return (
    <section ref={rootRef} className="crm-l360-card crm-cc" data-testid="cc-card" aria-label="Call Center">
      <div className="crm-cc-head">
        <div className="crm-cc-title">
          <h3>Call Center</h3>
          <span className={`crm-cc-chip crm-cc-chip--${tone}`} data-testid="cc-status">{cc.statusLabel || 'Mới'}</span>
          <span className="crm-cc-meta" data-testid="cc-callcount">{cc.callCount ?? 0} cuộc gọi</span>
          {cc.nextCallAt ? <span className="crm-cc-meta crm-cc-meta--next" data-testid="cc-nextcall">Hẹn gọi lại: <b>{fmtDateTime(cc.nextCallAt)}</b></span> : null}
        </div>
        <p className="crm-cc-source">{sourceLine || 'Nguồn / chiến dịch: chưa có chi tiết (Lead nhập tay hoặc chưa kết nối Lead Ads).'}</p>
      </div>

      {perms.viewOnly ? (
        <p className="crm-cc-banner crm-cc-banner--lock" data-testid="cc-viewonly" role="status"><Lock size={13} aria-hidden="true" /> Chỉ xem — {perms.viewOnlyReason}</p>
      ) : null}
      {cc.doNotContact ? (
        <p className="crm-cc-banner crm-cc-banner--dnc" data-testid="cc-dnc" role="status">
          <Ban size={14} aria-hidden="true" /> Khách yêu cầu <b>Không liên hệ lại</b> — đã chặn gọi/nhắn tiếp.
          {perms.canClearDoNotContact ? <button type="button" className="crm-cc-link" onClick={() => void clearDnc()} disabled={saving}>Gỡ cờ (trưởng nhóm)</button> : null}
        </p>
      ) : null}
      {cc.status === 'wrong_number' && !cc.doNotContact ? (
        <p className="crm-cc-banner crm-cc-banner--dnc" data-testid="cc-wrong-banner" role="status">
          <Ban size={14} aria-hidden="true" /> Lead đã đánh dấu <b>Sai số / Không đăng ký</b> — đã chặn gọi/nhắn.
          {perms.canClearWrongNumber ? <button type="button" className="crm-cc-link" data-testid="cc-clear-wrong" onClick={() => void clearWrong()} disabled={saving}>Gỡ đánh dấu (trưởng nhóm)</button> : null}
        </p>
      ) : null}
      {notice ? <p className="crm-cc-banner crm-cc-banner--ok" data-testid="cc-notice" role="status">{notice}</p> : null}

      <div className="crm-cc-actions">
        <button type="button" className="crm-l360-btn crm-l360-btn--primary" data-testid="cc-btn-call" onClick={() => openCall('call')} disabled={locked} title={locked ? lockReason : 'Ghi nhận cuộc gọi'}><Phone size={14} aria-hidden="true" /> Gọi</button>
        <button type="button" className="crm-l360-btn" data-testid="cc-btn-message" onClick={openMessage} disabled={!perms.canMessage} title={!perms.canMessage ? lockReason : 'Nhắn tin cho khách (chế độ thử)'}><MessageSquare size={14} aria-hidden="true" /> Nhắn tin</button>
        <button type="button" className="crm-l360-btn" data-testid="cc-btn-callback" onClick={() => openCall('callback')} disabled={locked} title={locked ? lockReason : 'Hẹn gọi lại'}><CalendarClock size={14} aria-hidden="true" /> Hẹn lại</button>
        <button type="button" className="crm-l360-btn" data-testid="cc-btn-handover" onClick={onVerify} disabled={handoverBlocked} title={handoverBlocked ? handoverReason : 'Bàn giao Leader Sale (mở Xác minh / Chi tiết Lead)'}><Handshake size={14} aria-hidden="true" /> Bàn giao</button>
        <button type="button" className="crm-l360-btn" data-testid="cc-btn-wrong" onClick={() => { setForm(null); setMsg(null); setError(''); setNotice(''); setWrong({ note: '' }); }}
          disabled={!perms.canMarkWrongNumber || cc.status === 'wrong_number'}
          title={!perms.canMarkWrongNumber ? lockReason : cc.status === 'wrong_number' ? 'Lead đã ở trạng thái Sai số' : 'Số sai / không đăng ký — không cần gọi'}><Ban size={14} aria-hidden="true" /> Sai số</button>
      </div>
      {locked && lockReason && !perms.viewOnly ? <p className="crm-cc-lock" data-testid="cc-lock-reason"><Lock size={12} aria-hidden="true" /> {lockReason}</p> : null}
      {!locked && handoverBlocked && handoverReason ? <p className="crm-cc-lock" data-testid="cc-handover-lock"><Lock size={12} aria-hidden="true" /> Bàn giao: {handoverReason}</p> : null}
      {locked && handoverBlocked && handoverReason && handoverReason !== lockReason ? <p className="crm-cc-lock"><Lock size={12} aria-hidden="true" /> Bàn giao: {handoverReason}</p> : null}
      {hot?.applies && !hotMissing.length && perms.canHandover ? <p className="crm-cc-hint" data-testid="cc-handover-ok"><Check size={13} aria-hidden="true" /> Lead Nóng đủ 4 thông tin (tên, SĐT, nhu cầu, giờ khách rảnh) để bàn giao.</p> : null}

      {error ? <p className="crm-cc-banner crm-cc-banner--err" data-testid="cc-error" role="alert">{error}</p> : null}

      {wrong ? (
        <div className="crm-cc-form" data-testid="cc-wrong-form">
          <div className="crm-cc-form-head"><b>Đánh dấu Sai số / Không đăng ký</b></div>
          <p className="crm-cc-hint">Dùng khi số không tồn tại, sai người hoặc khách không đăng ký. <b>Không tính là một cuộc gọi</b>; hệ thống ghi lại ai đánh dấu và lúc nào.</p>
          <label className="crm-cc-field">
            <span>Ghi chú (không bắt buộc)</span>
            <textarea data-testid="cc-wrong-note" rows={2} value={wrong.note} maxLength={2000} onChange={e => setWrong({ note: e.target.value })} />
          </label>
          <div className="crm-cc-form-actions">
            <button type="button" className="crm-l360-btn crm-l360-btn--primary" data-testid="cc-wrong-confirm" onClick={() => void markWrong()} disabled={saving}>{saving ? 'Đang lưu…' : 'Xác nhận Sai số'}</button>
            <button type="button" className="crm-l360-btn crm-l360-btn--ghost" onClick={() => { setWrong(null); setError(''); }} disabled={saving}>Hủy</button>
          </div>
        </div>
      ) : null}

      {form ? (
        <div className="crm-cc-form" data-testid="cc-form">
          <div className="crm-cc-form-head">
            <b>{form.mode === 'edit' ? 'Sửa cuộc gọi' : form.mode === 'callback' ? 'Hẹn gọi lại' : `Ghi nhận kết quả cuộc gọi · lần ${nextNo}`}</b>
            {phone && form.mode !== 'edit' ? <a className="crm-cc-tel" href={`tel:${phone}`}>Gọi {phone}</a> : null}
          </div>
          <p className="crm-cc-hint">Giờ gọi lấy theo máy chủ lúc bấm Lưu. Sau khi lưu, bạn sửa được trong {fmtWindow(perms.editWindowMinutes)}.</p>
          <div className="crm-cc-row2">
            <label className="crm-cc-field">
              <span>Kết quả</span>
              <select data-testid="cc-result" value={form.result} onChange={e => setForm({ ...form, result: e.target.value })}>
                {results.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
            </label>
            {!['won', 'no_need', 'wrong_number', 'do_not_contact'].includes(form.result) ? (
              <label className="crm-cc-field">
                <span>Hẹn gọi lại{callbackNeeded(form.result) ? ' (bắt buộc)' : ''}</span>
                <DateTimeField testId="cc-callback-at" value={form.callbackAt} onChange={v => setForm({ ...form, callbackAt: v })} />
              </label>
            ) : null}
          </div>
          <label className="crm-cc-field">
            <span>Ghi chú{noteNeeded(form.result) ? ` (bắt buộc, tối thiểu ${rules?.noteMinLength ?? 10} ký tự)` : ''}</span>
            <textarea data-testid="cc-note" rows={2} value={form.note} maxLength={2000} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Khách nói gì, cần làm gì tiếp…" />
          </label>
          <fieldset className="crm-cc-discovery">
            <legend>Khai thác nhu cầu (hỏi đủ 4 ý)</legend>
            <label className="crm-cc-field">
              <span>Tên công ty</span>
              <input data-testid="cc-disc-company" type="text" maxLength={500} value={form.discovery.company ?? ''} placeholder="Công ty / thương hiệu của khách"
                onChange={e => setForm({ ...form, discovery: { ...form.discovery, company: e.target.value } })} />
            </label>
            <label className="crm-cc-field">
              <span>Lĩnh vực kinh doanh</span>
              <input data-testid="cc-disc-industry" type="text" maxLength={500} value={form.discovery.industry ?? ''} placeholder="Lĩnh vực hoạt động"
                onChange={e => setForm({ ...form, discovery: { ...form.discovery, industry: e.target.value } })} />
            </label>
            <label className="crm-cc-field">
              <span>Nhu cầu{form.result === 'hot' ? ' (bắt buộc)' : ''}</span>
              <select data-testid="cc-disc-need" value={form.discovery.need ?? ''} onChange={e => setForm({ ...form, discovery: { ...form.discovery, need: e.target.value } })}>
                <option value="">— Chọn —</option>
                {(rules?.needOptions ?? []).map(o => <option key={o.code} value={o.code}>{o.label}</option>)}
              </select>
            </label>
            {form.discovery.need === OTHER_NEED ? (
              <label className="crm-cc-field">
                <span>Nhu cầu khác (ghi rõ)</span>
                <input data-testid="cc-disc-need-other" type="text" maxLength={500} value={form.discovery.need_other ?? ''} placeholder="Khách cần gì"
                  onChange={e => setForm({ ...form, discovery: { ...form.discovery, need_other: e.target.value } })} />
              </label>
            ) : null}
            <label className="crm-cc-field">
              <span>Mong muốn đạt được{form.result === 'hot' ? ' (bắt buộc)' : ''}</span>
              <input data-testid="cc-disc-expectation" type="text" maxLength={500} value={form.discovery.expectation ?? ''} placeholder="Thêm khách hàng / tăng doanh số / giảm việc thủ công…"
                onChange={e => setForm({ ...form, discovery: { ...form.discovery, expectation: e.target.value } })} />
            </label>
            <label className="crm-cc-field">
              <span>Giờ khách rảnh (cần khi bàn giao Lead Nóng)</span>
              <input data-testid="cc-disc-available" type="text" maxLength={500} value={form.discovery.available_time ?? ''} placeholder="VD: sau 17h các ngày trong tuần"
                onChange={e => setForm({ ...form, discovery: { ...form.discovery, available_time: e.target.value } })} />
            </label>
          </fieldset>
          <div className="crm-cc-form-actions">
            <button type="button" className="crm-l360-btn crm-l360-btn--primary" data-testid="cc-save" onClick={() => void saveCall()} disabled={saving}>{saving ? 'Đang lưu…' : 'Lưu'}</button>
            <button type="button" className="crm-l360-btn crm-l360-btn--ghost" data-testid="cc-cancel" onClick={() => { setForm(null); setError(''); }} disabled={saving}>Hủy</button>
          </div>
        </div>
      ) : null}

      {msg ? (
        <div className="crm-cc-form" data-testid="cc-msg-form">
          <div className="crm-cc-form-head"><b>Nhắn tin cho khách</b></div>
          {cc.messageMode === 'zalo' ? (
            <>
              <p className="crm-cc-hint" data-testid="cc-msg-mode">Kênh <b>Zalo gửi thật</b> qua tài khoản Zalo dùng chung của công ty. SMS / Email vẫn ở chế độ thử (<b>chưa gửi thật</b>).</p>
              {msg.channel === 'zalo' && cc.messageNotice ? <p className="crm-cc-banner crm-cc-banner--lock" data-testid="cc-msg-notice" role="status"><TriangleAlert size={14} aria-hidden="true" /> {cc.messageNotice}</p> : null}
            </>
          ) : (
            <p className="crm-cc-hint" data-testid="cc-msg-mode">Chế độ thử: tin nhắn chỉ được ghi vào lịch sử, <b>chưa gửi thật</b> qua Zalo/SMS/Email.</p>
          )}
          <label className="crm-cc-field">
            <span>Kênh</span>
            <select data-testid="cc-msg-channel" value={msg.channel} onChange={e => setMsg({ ...msg, channel: e.target.value })}>
              {(cc.channels ?? []).map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
          </label>
          <label className="crm-cc-field">
            <span>Nội dung</span>
            <textarea data-testid="cc-msg-content" rows={3} value={msg.content} maxLength={2000} onChange={e => setMsg({ ...msg, content: e.target.value })} />
          </label>
          <div className="crm-cc-form-actions">
            <button type="button" className="crm-l360-btn crm-l360-btn--primary" data-testid="cc-msg-send" onClick={() => void sendMessage()} disabled={saving}>{saving ? (cc.messageMode === 'zalo' && msg.channel === 'zalo' ? 'Đang gửi…' : 'Đang ghi…') : (cc.messageMode === 'zalo' && msg.channel === 'zalo' ? 'Gửi Zalo' : 'Ghi nhận tin nhắn')}</button>
            <button type="button" className="crm-l360-btn crm-l360-btn--ghost" onClick={() => { setMsg(null); setError(''); }} disabled={saving}>Hủy</button>
          </div>
        </div>
      ) : null}

      {/* Khai thac nhu cau da luu (doc nhanh) */}
      {(() => {
        const d = cc.discovery ?? {};
        const rows: Array<[string, string | null | undefined]> = [
          ['Tên công ty', d.company], ['Lĩnh vực', d.industry], ['Nhu cầu', cc.needText], ['Mong muốn', d.expectation], ['Giờ khách rảnh', d.available_time],
        ];
        return rows.some(r => r[1]) ? (
          <dl className="crm-cc-discovery-view" data-testid="cc-discovery-view">
            {rows.filter(r => r[1]).map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
          </dl>
        ) : null;
      })()}
      {needDiffers ? (
        <p className="crm-cc-banner crm-cc-banner--lock" data-testid="cc-need-differs" role="status">
          <TriangleAlert size={14} aria-hidden="true" /> Nhu cầu khác nhau — Call Center: <b>{cc.needText}</b> · Hồ sơ Lead: <b>{cc.leadNeed}</b>. Hệ thống giữ giá trị của hồ sơ Lead, không ghi đè.
        </p>
      ) : null}

      <details className="crm-cc-sec" data-testid="cc-sec-calls" open>
        <summary>Cuộc gọi ({calls.length})</summary>
        {calls.length ? (
          <ul className="crm-cc-list">
            {calls.map(c => (
              <li key={c.id} data-testid="cc-call-row">
                <div className="crm-cc-row-top">
                  <b>Lần {c.callNo}</b>
                  <span className={`crm-cc-chip crm-cc-chip--${STATUS_TONE[c.result] || 'muted'}`}>{c.resultLabel}</span>
                  <span className="crm-cc-meta">{fmtDateTime(c.calledAt)} · {c.callerName || '—'}</span>
                </div>
                {c.note ? <p className="crm-cc-note">{c.note}</p> : null}
                {c.callbackAt ? <p className="crm-cc-meta">Hẹn gọi lại: {fmtDateTime(c.callbackAt)}</p> : null}
                {c.editedAt ? <p className="crm-cc-meta">Đã sửa lúc {fmtDateTime(c.editedAt)}{c.editedBy ? ` bởi ${c.editedBy}` : ''}</p> : null}
                {!perms.viewOnly && (!c.locked || perms.canEditAfterLock) ? (
                  <p className="crm-cc-meta">
                    <button type="button" className="crm-cc-link" data-testid="cc-edit-call" onClick={() => openEdit(c)}>Sửa</button>
                    {!c.locked ? ` · còn sửa được đến ${fmtDateTime(c.lockedAt)}` : ' · đã khóa (quyền trưởng nhóm)'}
                  </p>
                ) : c.locked ? <p className="crm-cc-meta"><Lock size={12} aria-hidden="true" /> Đã khóa sau {fmtWindow(perms.editWindowMinutes)} — chỉ trưởng nhóm / leader / admin được sửa.</p> : null}
              </li>
            ))}
          </ul>
        ) : <p className="crm-cc-empty">Chưa có cuộc gọi nào.</p>}
      </details>

      <details className="crm-cc-sec" data-testid="cc-sec-chat">
        <summary>Hội thoại ({(cc.messages ?? []).length})</summary>
        {(cc.messages ?? []).length ? (
          <ul className="crm-cc-list">
            {(cc.messages ?? []).map((m, i) => (
              <li key={`${m.at}-${i}`} data-testid="cc-msg-row" data-channel={m.channel ?? ''} data-source={m.source ?? ''}>
                <div className="crm-cc-row-top"><b>{CHANNEL_LABEL[m.channel ?? ''] ?? m.channel}</b>
                  <span className={`crm-cc-chip crm-cc-chip--${m.status === 'failed' ? 'bad' : m.status === 'received' ? 'info' : m.status === 'sent' ? 'won' : 'muted'}`}>{MSG_STATUS_LABEL[m.status ?? ''] ?? m.status}</span>
                  <span className="crm-cc-meta">{fmtDateTime(m.at)} · {m.direction === 'in' ? (m.actor || 'Khách') : (m.actor || '—')}</span></div>
                <p className="crm-cc-note">{m.content}</p>
              </li>
            ))}
          </ul>
        ) : <p className="crm-cc-empty">Chưa có tin nhắn nào.</p>}
        {cc.zalo?.state === 'no_conversation' ? <p className="crm-cc-hint" data-testid="cc-zalo-none">Chưa có hội thoại Zalo khớp SĐT của Lead này.</p> : null}
        {cc.zalo?.state === 'unavailable' && cc.messageMode === 'zalo' ? <p className="crm-cc-hint">Chưa đọc được hội thoại Zalo{cc.zalo.reason ? `: ${cc.zalo.reason}` : ''}.</p> : null}
        <p className="crm-cc-hint">Hội thoại Email / Facebook đầy đủ nằm ở <a href="/all-platform/omnichannel-inbox">Omnichannel Inbox</a>.</p>
      </details>

      <details className="crm-cc-sec" data-testid="cc-sec-followup">
        <summary>Lịch follow-up</summary>
        <p className="crm-cc-note">{cc.nextCallAt ? <>Lịch hẹn gần nhất: <b>{fmtDateTime(cc.nextCallAt)}</b></> : 'Chưa có lịch hẹn gọi lại.'}</p>
        <p className="crm-cc-hint">Lịch gọi tự động theo luật 6 lần (nóng / ấm / lạnh) sẽ có ở giai đoạn sau.</p>
      </details>

      <details className="crm-cc-sec" data-testid="cc-sec-handover">
        <summary>Bàn giao Leader Sale ({(handoverHistory ?? []).length})</summary>
        {(handoverHistory ?? []).length ? (
          <ul className="crm-cc-list">
            {(handoverHistory ?? []).map(h => (
              <li key={h.id}><b>{h.from || '—'} → {h.to || '—'}</b> <span className="crm-cc-meta">{fmtDateTime(h.at)}{h.emailStatus ? ` · email: ${h.emailStatus}` : ''}</span></li>
            ))}
          </ul>
        ) : <p className="crm-cc-empty">Chưa bàn giao.</p>}
        {handoverBlocked && handoverReason ? <p className="crm-cc-lock"><Lock size={12} aria-hidden="true" /> {handoverReason}</p> : null}
      </details>
    </section>
  );
}
