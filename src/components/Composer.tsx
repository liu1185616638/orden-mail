import React, { useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Maximize2, Minimize2, Paperclip, PenLine, X } from "lucide-react";
import { isTauri } from "../api";
import type { Account, ComposeRequest, EmailSignature } from "../types";
import {
  formatSignatureBlock,
  getApplicableSignatures,
  isSignatureApplicable,
  replaceSignatureInBody,
  resolveDefaultSignature
} from "../utils/signature";

interface ComposerProps {
  open: boolean;
  accounts: Account[];
  signatures: EmailSignature[];
  undoSeconds: number;
  initial?: Partial<ComposeRequest> | null;
  onClose: () => void;
  onSend: (req: ComposeRequest) => void;
  onSaveDraft: (req: ComposeRequest) => void;
  onManageSignatures: () => void;
}

/** 撰写邮件浮窗：默认居中显示在程序正中央，支持最小化至右下角、放大、多套个人签名切换与定时发送 */
export const Composer: React.FC<ComposerProps> = ({
  open,
  accounts,
  signatures,
  undoSeconds,
  initial,
  onClose,
  onSend,
  onSaveDraft,
  onManageSignatures
}) => {
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // 记录当前正文中由签名选择器自动插入的精确文本块，以便切换发件人或签名时原地替换不重复叠加
  const appliedSigBlockRef = useRef("");

  const [accountId, setAccountId] = useState("");
  const [toInput, setToInput] = useState("");
  const [cc, setCc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [selectedSigId, setSelectedSigId] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [schedOpen, setSchedOpen] = useState(false);
  const [customTime, setCustomTime] = useState("");

  // 仅在打开新写信会话（open 变为 true 或 initial 变更）时初始化表单与默认签名，避免编辑中外部状态刷新重置输入
  useEffect(() => {
    if (!open) return;
    const initAccountId = initial?.accountId || accounts[0]?.id || "";
    const initBody = initial?.bodyText || "";
    const isForward = initBody.startsWith("\n\n--- 转发邮件 ---");
    const isFreshCompose = initBody.length === 0 || isForward;

    let finalBody = initBody;
    let initSigId = "";
    let appliedBlock = "";

    if (isFreshCompose) {
      const defaultSig = resolveDefaultSignature(signatures, initAccountId);
      if (defaultSig) {
        appliedBlock = formatSignatureBlock(defaultSig.content);
        finalBody = replaceSignatureInBody(initBody, "", appliedBlock);
        initSigId = defaultSig.id;
      }
    } else {
      // 恢复草稿或取消定时邮件时保留原正文，仅识别正文末尾是否已附带某套签名用于回显
      const matched = signatures.find((s) => {
        const blk = formatSignatureBlock(s.content);
        return blk && initBody.includes(blk);
      });
      if (matched) {
        initSigId = matched.id;
        appliedBlock = formatSignatureBlock(matched.content);
      }
    }

    appliedSigBlockRef.current = appliedBlock;
    setAccountId(initAccountId);
    setToInput(initial?.toAddr || "");
    setCc(initial?.ccAddr || "");
    setShowCc(Boolean(initial?.ccAddr));
    setSubject(initial?.subject || "");
    setBody(finalBody);
    setSelectedSigId(initSigId);
    setAttachments(initial?.attachmentPaths || []);
    setMinimized(false);
    setMaximized(false);
    setSchedOpen(false);

    // 若自动带入了签名且为新邮件/回复，将光标定位到正文开头方便直接输入
    if (isFreshCompose && appliedBlock) {
      window.setTimeout(() => {
        if (bodyRef.current) {
          bodyRef.current.focus();
          bodyRef.current.setSelectionRange(0, 0);
        }
      }, 30);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  // 将所有签名按当前发件账号区分为「当前邮箱适用（专属优先 + 通用）」与「其他签名」
  const { applicableSignatures, otherSignatures } = useMemo(() => {
    const applicable = getApplicableSignatures(signatures, accountId);
    const others = signatures.filter((s) => !isSignatureApplicable(s, accountId));
    return { applicableSignatures: applicable, otherSignatures: others };
  }, [signatures, accountId]);

  if (!open) return null;

  /** 切换发件账号时，自动同步切换为该账号的默认专属/通用签名 */
  const handleAccountChange = (nextAccountId: string) => {
    setAccountId(nextAccountId);
    const nextDefault = resolveDefaultSignature(signatures, nextAccountId);
    const nextBlock = nextDefault ? formatSignatureBlock(nextDefault.content) : "";
    setBody((cur) => replaceSignatureInBody(cur, appliedSigBlockRef.current, nextBlock));
    appliedSigBlockRef.current = nextBlock;
    setSelectedSigId(nextDefault?.id ?? "");
  };

  /** 手动选择指定签名或切为「不使用签名」 */
  const handleSignatureChange = (nextSigId: string) => {
    setSelectedSigId(nextSigId);
    const target = signatures.find((s) => s.id === nextSigId);
    const nextBlock = target ? formatSignatureBlock(target.content) : "";
    setBody((cur) => replaceSignatureInBody(cur, appliedSigBlockRef.current, nextBlock));
    appliedSigBlockRef.current = nextBlock;
  };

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

  const windowContent = (
    <div
      className="modal-surface flex flex-col overflow-hidden"
      style={
        minimized
          ? {
              position: "fixed",
              right: 24,
              bottom: 20,
              width: 320,
              height: 40,
              borderRadius: "var(--radius-card)",
              background: "var(--modal-bg)",
              zIndex: 60
            }
          : {
              width: maximized ? "min(980px, 94vw)" : "min(720px, 88vw)",
              height: maximized ? "min(740px, 88vh)" : "min(560px, 80vh)",
              borderRadius: "var(--radius-card)",
              background: "var(--modal-bg)"
            }
      }
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="flex items-center justify-between px-4 cursor-pointer shrink-0"
        style={{ height: 42, background: "var(--modal-subtle-bg)", borderBottom: "1px solid var(--hairline)" }}
        onClick={() => minimized && setMinimized(false)}
      >
        <span className="font-semibold text-[13px] truncate">{subject || "撰写新邮件"}</span>
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            className="icon-btn"
            title={minimized ? "恢复居中显示" : "最小化至右下角"}
            onClick={() => {
              setMaximized(false);
              setMinimized(!minimized);
            }}
          >
            <Minimize2 size={14} />
          </button>
          <button
            className="icon-btn"
            title={maximized ? "还原默认大小" : "放大窗口"}
            onClick={() => {
              setMinimized(false);
              setMaximized(!maximized);
            }}
          >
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
              <select
                className="flex-1 bg-transparent text-[13px]"
                value={accountId}
                onChange={(e) => handleAccountChange(e.target.value)}
              >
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
              ref={bodyRef}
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

          <div
            className="flex items-center justify-between gap-2 px-3 py-2 shrink-0"
            style={{ borderTop: "1px solid var(--hairline)", background: "var(--modal-subtle-bg)" }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <button className="icon-btn" title="添加附件" onClick={pickAttachment}>
                <Paperclip size={16} />
              </button>

              {/* 个人签名快捷切换与管理入口 */}
              <div
                className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[12px] max-w-[240px]"
                style={{ background: "var(--modal-bg)", border: "1px solid var(--hairline-strong)" }}
              >
                <PenLine size={12} style={{ color: "var(--text-tertiary)" }} className="shrink-0" />
                <select
                  className="bg-transparent text-[12px] min-w-0 truncate"
                  title="切换发信个人签名"
                  value={selectedSigId}
                  onChange={(e) => handleSignatureChange(e.target.value)}
                >
                  <option value="">不使用签名</option>
                  {applicableSignatures.length > 0 && (
                    <optgroup label="当前邮箱适用">
                      {applicableSignatures.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}（{s.scope === "accounts" ? "专属" : "通用"}）
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {otherSignatures.length > 0 && (
                    <optgroup label="其他签名">
                      {otherSignatures.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <button
                className="text-[11px] px-1.5 py-1 rounded hover:underline shrink-0"
                style={{ color: "var(--text-tertiary)" }}
                title="前往设置中心新增或编辑个人签名"
                onClick={() => {
                  setMinimized(true);
                  onManageSignatures();
                }}
              >
                管理签名
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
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
                    className="modal-surface flex flex-col gap-1 p-1.5"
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

  // 最小化时悬浮于右下角无遮罩；常态直接居中显示在程序窗口正中间
  if (minimized) return windowContent;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "var(--scrim)", zIndex: 60 }}
    >
      {windowContent}
    </div>
  );
};
