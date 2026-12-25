import React, { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Maximize2, Minimize2, Paperclip, X } from "lucide-react";
import { isTauri } from "../api";
import type { Account, ComposeRequest } from "../types";

interface ComposerProps {
  open: boolean;
  accounts: Account[];
  undoSeconds: number;
  initial?: Partial<ComposeRequest> | null;
  onClose: () => void;
  onSend: (req: ComposeRequest) => void;
  onSaveDraft: (req: ComposeRequest) => void;
}

/** 撰写邮件浮窗：支持最小化 / 最大化、原生附件选择、分体式「发送 | 定时发送」 */
export const Composer: React.FC<ComposerProps> = ({
  open,
  accounts,
  undoSeconds,
  initial,
  onClose,
  onSend,
  onSaveDraft
}) => {
  const [accountId, setAccountId] = useState("");
  const [toInput, setToInput] = useState("");
  const [cc, setCc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [schedOpen, setSchedOpen] = useState(false);
  const [customTime, setCustomTime] = useState("");

  useEffect(() => {
    if (!open) return;
    setAccountId(initial?.accountId || accounts[0]?.id || "");
    setToInput(initial?.toAddr || "");
    setCc(initial?.ccAddr || "");
    setSubject(initial?.subject || "");
    setBody(initial?.bodyText || "");
    setAttachments(initial?.attachmentPaths || []);
    setMinimized(false);
    setSchedOpen(false);
  }, [open, initial, accounts]);

  if (!open) return null;

  const buildReq = (scheduledAt?: number): ComposeRequest => ({
    accountId: accountId || accounts[0]?.id || "",
    toAddr: toInput.trim(),
    ccAddr: cc.trim() || undefined,
    subject: subject.trim(),
    bodyText: body,
    inReplyTo: initial?.inReplyTo,
    referencesHeader: initial?.referencesHeader,
    attachmentPaths: attachments,
    scheduledAt
  });

  const pickAttachment = async () => {
    if (!isTauri) return;
    const selected = await openDialog({ multiple: true });
    if (Array.isArray(selected)) {
      setAttachments((prev) => [...prev, ...selected.map((s) => String(s))]);
    } else if (selected) {
      setAttachments((prev) => [...prev, String(selected)]);
    }
  };

  const schedulePreset = (offsetHours: number, targetHour?: number) => {
    const dt = new Date();
    dt.setSeconds(0, 0);
    if (typeof targetHour === "number") {
      dt.setHours(targetHour, 0, 0, 0);
      if (dt.getTime() <= Date.now()) dt.setDate(dt.getDate() + 1);
    } else {
      dt.setHours(dt.getHours() + offsetHours);
    }
    setSchedOpen(false);
    onSend(buildReq(Math.floor(dt.getTime() / 1000)));
  };

  const scheduleCustom = () => {
    if (!customTime) return;
    const ts = Math.floor(new Date(customTime).getTime() / 1000);
    if (Number.isFinite(ts) && ts > Math.floor(Date.now() / 1000)) {
      setSchedOpen(false);
      onSend(buildReq(ts));
    }
  };

  return (
    <div
      className="flyout flex flex-col overflow-hidden"
      style={{
        position: "fixed",
        right: maximized ? "50%" : 24,
        bottom: maximized ? "50%" : 20,
        transform: maximized ? "translate(50%, 50%)" : "none",
        width: minimized ? 300 : maximized ? "min(860px, 90vw)" : 560,
        height: minimized ? 40 : maximized ? "min(660px, 84vh)" : 480,
        borderRadius: "var(--radius-card)",
        zIndex: 60
      }}
    >
      <div
        className="flex items-center justify-between px-3 cursor-pointer shrink-0"
        style={{ height: 40, background: "var(--hover-bg)", borderBottom: "1px solid var(--hairline)" }}
        onClick={() => minimized && setMinimized(false)}
      >
        <span className="font-semibold text-[13px] truncate">{subject || "新邮件"}</span>
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" title="最小化" onClick={() => { setMaximized(false); setMinimized(!minimized); }}>
            <Minimize2 size={14} />
          </button>
          <button className="icon-btn" title="放大 / 还原" onClick={() => { setMinimized(false); setMaximized(!maximized); }}>
            <Maximize2 size={14} />
          </button>
          <button className="icon-btn danger" title="关闭" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      {!minimized && (
        <>
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2 text-[12px]" style={{ borderBottom: "1px solid var(--hairline)" }}>
              <label className="w-12 shrink-0" style={{ color: "var(--text-tertiary)" }}>发件人</label>
              <select className="flex-1 bg-transparent text-[13px]" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} &lt;{a.email}&gt;</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 px-4 py-2 text-[12px]" style={{ borderBottom: "1px solid var(--hairline)" }}>
              <label className="w-12 shrink-0" style={{ color: "var(--text-tertiary)" }}>收件人</label>
              <input
                className="flex-1 bg-transparent text-[13px]"
                placeholder="多个邮箱用逗号分隔"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
              />
              <button className="text-[12px]" style={{ color: "var(--text-tertiary)" }} onClick={() => setShowCc(!showCc)}>
                抄送
              </button>
            </div>
            {showCc && (
              <div className="flex items-center gap-2 px-4 py-2 text-[12px]" style={{ borderBottom: "1px solid var(--hairline)" }}>
                <label className="w-12 shrink-0" style={{ color: "var(--text-tertiary)" }}>抄送</label>
                <input className="flex-1 bg-transparent text-[13px]" value={cc} onChange={(e) => setCc(e.target.value)} />
              </div>
            )}
            <div className="flex items-center gap-2 px-4 py-2 text-[12px]" style={{ borderBottom: "1px solid var(--hairline)" }}>
              <label className="w-12 shrink-0" style={{ color: "var(--text-tertiary)" }}>主题</label>
              <input className="flex-1 bg-transparent text-[13px]" placeholder="填写邮件主题" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </div>
            <textarea
              className="flex-1 min-h-0 bg-transparent p-4 text-[14px] leading-6 resize-none scroll-area"
              placeholder={`写下内容…（发送后 ${undoSeconds} 秒内可撤销）`}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 px-4 pb-2">
                {attachments.map((p, idx) => (
                  <span
                    key={`${p}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px]"
                    style={{ background: "var(--hover-bg)", border: "1px solid var(--hairline)" }}
                  >
                    {p.split(/[\\/]/).pop()}
                    <button onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}>×</button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between px-3 py-2 shrink-0" style={{ borderTop: "1px solid var(--hairline)" }}>
            <button className="icon-btn" title="添加附件" onClick={pickAttachment}>
              <Paperclip size={16} />
            </button>
            <div className="flex items-center gap-2">
              <button className="btn-secondary" onClick={() => onSaveDraft(buildReq())}>存草稿</button>
              <div className="relative inline-flex">
                <button
                  className="btn-primary"
                  style={{ borderRadius: "var(--radius-item) 0 0 var(--radius-item)" }}
                  onClick={() => onSend(buildReq())}
                >
                  发送
                </button>
                <button
                  className="btn-primary"
                  style={{
                    borderRadius: "0 var(--radius-item) var(--radius-item) 0",
                    padding: "0 8px",
                    borderLeft: "1px solid rgba(255,255,255,0.25)"
                  }}
                  title="定时发送"
                  onClick={() => setSchedOpen(!schedOpen)}
                >
                  <ChevronDown size={14} />
                </button>
                {schedOpen && (
                  <div
                    className="flyout flex flex-col gap-1 p-1.5"
                    style={{ position: "absolute", bottom: "calc(100% + 6px)", right: 0, width: 224, borderRadius: "var(--radius-item)", zIndex: 70 }}
                  >
                    <button className="nav-item" style={{ height: 32 }} onClick={() => schedulePreset(0, 18)}>今天傍晚 18:00</button>
                    <button className="nav-item" style={{ height: 32 }} onClick={() => schedulePreset(0, 9)}>明天早上 09:00</button>
                    <button className="nav-item" style={{ height: 32 }} onClick={() => schedulePreset(2)}>2 小时后发送</button>
                    <div style={{ height: 1, background: "var(--hairline)", margin: "4px 6px" }} />
                    <input type="datetime-local" className="field-input" value={customTime} onChange={(e) => setCustomTime(e.target.value)} />
                    <button className="btn-primary w-full justify-center" style={{ height: 28, fontSize: 12 }} onClick={scheduleCustom}>
                      定时加入待发送
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
