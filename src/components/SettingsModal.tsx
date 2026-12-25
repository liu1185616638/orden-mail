import React, { useEffect, useState } from "react";
import { ArrowUpCircle, Bell, ExternalLink, Filter, Layers, LayoutGrid, Palette, PenLine, RefreshCw, User, X } from "lucide-react";
import { api } from "../api";
import {
  PROVIDER_PRESETS,
  STYLES,
  type Account,
  type AccountInput,
  type AggregationField,
  type AggregationRule,
  type AppSettings,
  type EmailSignature,
  type MailRule,
  type SignatureScope,
  type UpdateCheckResult
} from "../types";
import { AGG_FIELD_LABELS } from "../utils/aggregation";

interface SettingsModalProps {
  open: boolean;
  initialTab: string;
  prefillRuleSender?: string;
  accounts: Account[];
  rules: MailRule[];
  settings: AppSettings;
  showGrid: boolean;
  winPlatform: "win11" | "win10" | "other";
  appVersion: string;
  checkingUpdate: boolean;
  updateInfo: UpdateCheckResult | null;
  lastCheckError: string | null;
  onClose: () => void;
  onRefreshAll: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onToggleGrid: () => void;
  onCheckUpdate: () => void;
  onOpenUpdateModal: () => void;
  onOpenReleasePage: (url?: string) => void;
  onToast: (msg: string) => void;
}

const TABS = [
  { id: "accounts", label: "账号与协议", icon: User },
  { id: "signatures", label: "发信签名", icon: PenLine },
  { id: "appearance", label: "外观与多风格", icon: Palette },
  { id: "aggregation", label: "邮件聚合", icon: Layers },
  { id: "rules", label: "本地过滤规则", icon: Filter },
  { id: "tray", label: "托盘与通知", icon: Bell },
  { id: "tokens", label: "规范与快捷键", icon: LayoutGrid },
  { id: "about", label: "关于与更新", icon: ArrowUpCircle }
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab,
  prefillRuleSender,
  accounts,
  rules,
  settings,
  showGrid,
  winPlatform,
  appVersion,
  checkingUpdate,
  updateInfo,
  lastCheckError,
  onClose,
  onRefreshAll,
  onUpdateSettings,
  onToggleGrid,
  onCheckUpdate,
  onOpenUpdateModal,
  onOpenReleasePage,
  onToast
}) => {
  const [tab, setTab] = useState(initialTab || "accounts");
  const [presetId, setPresetId] = useState<"qq" | "163" | "gmail" | "self">("qq");
  const [proto, setProto] = useState<"imap" | "pop3">("imap");
  const [form, setForm] = useState<AccountInput>({
    name: "QQ 邮箱",
    email: "",
    provider: "qq",
    incomingProtocol: "imap",
    incomingHost: "imap.qq.com",
    incomingPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpStarttls: false,
    username: "",
    pop3KeepOnServer: true,
    color: "#d97706",
    secret: ""
  });
  const [testing, setTesting] = useState(false);

  const [ruleField, setRuleField] = useState<MailRule["field"]>("sender");
  const [rulePattern, setRulePattern] = useState("");
  const [ruleAction, setRuleAction] = useState("tag:财务");

  // 自定义聚合规则表单状态
  const [aggName, setAggName] = useState("");
  const [aggField, setAggField] = useState<AggregationField>("body");
  const [aggKeyword, setAggKeyword] = useState("");
  const [aggMatchMode, setAggMatchMode] = useState<"any" | "all">("any");

  // 多套发信人个人签名编辑表单状态
  const [editingSigId, setEditingSigId] = useState<string | null>(null);
  const [sigName, setSigName] = useState("");
  const [sigContent, setSigContent] = useState("");
  const [sigScope, setSigScope] = useState<SignatureScope>("all");
  const [sigAccountIds, setSigAccountIds] = useState<string[]>([]);
  const [sigEnabled, setSigEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab || "accounts");
    if (prefillRuleSender) {
      setRuleField("sender");
      setRulePattern(prefillRuleSender);
    }
  }, [open, initialTab, prefillRuleSender]);

  const applyPreset = (id: "qq" | "163" | "gmail" | "self", nextProto: "imap" | "pop3") => {
    const p = PROVIDER_PRESETS.find((x) => x.id === id)!;
    setPresetId(id);
    setProto(nextProto);
    setForm((prev) => ({
      ...prev,
      name: p.name,
      provider: p.id,
      incomingProtocol: nextProto,
      incomingHost: nextProto === "imap" ? p.imapHost : p.pop3Host,
      incomingPort: nextProto === "imap" ? p.imapPort : p.pop3Port,
      smtpHost: p.smtpHost,
      smtpPort: p.smtpPort,
      smtpStarttls: p.smtpStarttls,
      color: p.color
    }));
  };

  if (!open) return null;
  const activePreset = PROVIDER_PRESETS.find((x) => x.id === presetId)!;

  const handleTest = async () => {
    setTesting(true);
    try {
      const msg = await api.testAccountConnection(form);
      onToast(msg);
    } catch (e) {
      onToast(String(e));
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAccount = async () => {
    try {
      await api.saveAccount({ ...form, username: form.username || form.email });
      setForm((prev) => ({ ...prev, email: "", secret: "", username: "" }));
      onRefreshAll();
      onToast("已保存账号，授权码已托管至 Windows 凭据管理器");
    } catch (e) {
      onToast(String(e));
    }
  };

  const handleAddRule = async () => {
    if (!rulePattern.trim()) return onToast("请输入匹配关键词");
    try {
      await api.saveRule({
        id: "",
        name: `${ruleField === "sender" ? "发件人" : "主题"}包含 ${rulePattern}`,
        enabled: true,
        field: ruleField,
        pattern: rulePattern.trim(),
        accountId: null,
        action: ruleAction,
        muteNotify: ruleAction === "archive_mute" || ruleAction === "mute_notify",
        stopProcessing: false,
        priority: rules.length + 1
      });
      setRulePattern("");
      onRefreshAll();
      onToast("已添加本地过滤规则");
    } catch (e) {
      onToast(String(e));
    }
  };

  const handleAddAggregationRule = () => {
    if (!aggName.trim() || !aggKeyword.trim()) {
      return onToast("请填写聚合分组名称和匹配关键词");
    }
    const nextRule: AggregationRule = {
      id: `agg-${Date.now()}`,
      name: aggName.trim(),
      matchField: aggField,
      keyword: aggKeyword.trim(),
      matchMode: aggMatchMode,
      enabled: true
    };
    onUpdateSettings({
      ...settings,
      aggregationRules: [...settings.aggregationRules, nextRule]
    });
    setAggName("");
    setAggKeyword("");
    onToast(`已添加聚合规则「${nextRule.name}」`);
  };

  const resetSignatureForm = () => {
    setEditingSigId(null);
    setSigName("");
    setSigContent("");
    setSigScope("all");
    setSigAccountIds([]);
    setSigEnabled(true);
  };

  const startEditSignature = (sig: EmailSignature) => {
    setEditingSigId(sig.id);
    setSigName(sig.name);
    setSigContent(sig.content);
    setSigScope(sig.scope);
    setSigAccountIds(sig.accountIds);
    setSigEnabled(sig.enabled);
  };

  const toggleSigAccount = (id: string) => {
    setSigAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSaveSignature = () => {
    if (!sigName.trim()) return onToast("请填写签名名称");
    if (!sigContent.trim()) return onToast("请填写签名内容");
    if (sigScope === "accounts" && sigAccountIds.length === 0) {
      return onToast("请至少选择一个适用邮箱，或切换为「全邮箱通用」");
    }
    const currentList = settings.signatures ?? [];
    const nextItem: EmailSignature = {
      id: editingSigId ?? `sig-${Date.now()}`,
      name: sigName.trim(),
      content: sigContent.trimEnd(),
      scope: sigScope,
      accountIds: sigScope === "accounts" ? sigAccountIds : [],
      enabled: sigEnabled
    };
    const nextList = editingSigId
      ? currentList.map((s) => (s.id === editingSigId ? nextItem : s))
      : [...currentList, nextItem];
    onUpdateSettings({ ...settings, signatures: nextList });
    onToast(editingSigId ? `已更新签名「${nextItem.name}」` : `已新增签名「${nextItem.name}」`);
    resetSignatureForm();
  };

  const signatures = settings.signatures ?? [];

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "var(--scrim)", backdropFilter: "blur(4px)", zIndex: 80 }}
      onClick={onClose}
    >
      <div
        className="flyout flex overflow-hidden"
        style={{ width: "min(880px, 94vw)", height: "min(624px, 86vh)", borderRadius: "var(--radius-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex flex-col gap-1 p-4 shrink-0"
          style={{ width: 208, background: "var(--sidebar-bg)", borderRight: "1px solid var(--hairline)" }}
        >
          <h3 className="text-[16px] font-semibold px-2 pb-2">设置中心</h3>
          {TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} className={`nav-item ${tab === id ? "active" : ""}`} onClick={() => setTab(id)}>
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex-1 min-w-0 flex flex-col" style={{ background: "var(--reader-bg)" }}>
          <div className="flex items-center justify-between px-6 shrink-0" style={{ height: 52, borderBottom: "1px solid var(--hairline)" }}>
            <span className="text-[16px] font-semibold">{TABS.find((t) => t.id === tab)?.label}</span>
            <button className="icon-btn" onClick={onClose}><X size={16} /></button>
          </div>

          <div className="flex-1 min-h-0 scroll-area p-6 flex flex-col gap-4">
            {tab === "accounts" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[13px]">已接入账号（{accounts.length}）</span>
                    {accounts.length === 0 && (
                      <button
                        className="btn-secondary"
                        onClick={async () => {
                          await api.seedDemoData();
                          onRefreshAll();
                          onToast("已加载演示账号与邮件数据");
                        }}
                      >
                        加载演示数据
                      </button>
                    )}
                  </div>
                  {accounts.map((a) => (
                    <div key={a.id} className="flex items-center justify-between pt-3" style={{ borderTop: "1px solid var(--hairline)" }}>
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-md grid place-items-center text-white font-semibold shrink-0" style={{ background: a.color }}>
                          {a.badge}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold truncate">{a.name} · {a.email}</div>
                          <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                            {a.incomingProtocol.toUpperCase()} ({a.incomingHost}:{a.incomingPort}) / SMTP ({a.smtpHost}:{a.smtpPort})
                          </div>
                        </div>
                      </div>
                      <button
                        className="text-[12px] px-2 py-1 rounded"
                        style={{ color: "var(--danger)" }}
                        onClick={async () => {
                          await api.deleteAccount(a.id);
                          onRefreshAll();
                          onToast(`已移除账号 ${a.name}`);
                        }}
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>

                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="font-semibold text-[13px]">添加邮箱账号（24 栏 · 4 等分预设）</div>
                  <div className="grid-24 compact-gap">
                    {PROVIDER_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        className="col-6 p-3 rounded-lg text-left flex flex-col gap-0.5"
                        style={{
                          background: presetId === p.id ? "var(--card-bg)" : "var(--card-subtle)",
                          border: `1px solid ${presetId === p.id ? "var(--accent-btn)" : "var(--hairline)"}`
                        }}
                        onClick={() => applyPreset(p.id, proto)}
                      >
                        <strong className="text-[13px]">{p.name}</strong>
                        <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>{p.subtitle}</span>
                      </button>
                    ))}
                  </div>

                  <div className="grid-24 compact-gap">
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>显示名称</span>
                      <input className="field-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                    </div>
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>邮箱地址</span>
                      <input className="field-input" placeholder="you@example.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                    </div>
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>授权码 / 密码（仅存系统凭据库）</span>
                      <input className="field-input" type="password" placeholder="填写授权码或密码" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />
                    </div>
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>收信协议</span>
                      <div className="flex gap-1 p-0.5 rounded-full w-fit" style={{ background: "var(--hover-bg)" }}>
                        <button className={`chip ${proto === "imap" ? "active" : ""}`} onClick={() => applyPreset(presetId, "imap")}>IMAP</button>
                        <button className={`chip ${proto === "pop3" ? "active" : ""}`} onClick={() => applyPreset(presetId, "pop3")}>POP3 (UIDL)</button>
                      </div>
                    </div>
                    <div className="col-8 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>收信服务器</span>
                      <input className="field-input" value={form.incomingHost} onChange={(e) => setForm({ ...form, incomingHost: e.target.value })} />
                    </div>
                    <div className="col-4 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>端口</span>
                      <input className="field-input" type="number" value={form.incomingPort} onChange={(e) => setForm({ ...form, incomingPort: Number(e.target.value) })} />
                    </div>
                    <div className="col-8 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>SMTP 服务器</span>
                      <input className="field-input" value={form.smtpHost} onChange={(e) => setForm({ ...form, smtpHost: e.target.value })} />
                    </div>
                    <div className="col-4 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>端口</span>
                      <input className="field-input" type="number" value={form.smtpPort} onChange={(e) => setForm({ ...form, smtpPort: Number(e.target.value) })} />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                      {activePreset.tip}{proto === "pop3" ? " 默认保留服务器副本。" : ""}
                    </span>
                    <div className="flex gap-2 shrink-0">
                      <button className="btn-secondary" disabled={testing} onClick={handleTest}>{testing ? "测试中…" : "测试连接"}</button>
                      <button className="btn-primary" style={{ height: 32 }} onClick={handleSaveAccount}>保存账号</button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {tab === "signatures" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div>
                    <div className="font-semibold text-[13px]">个人签名库（{signatures.length} 套）</div>
                    <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                      可创建多套签名并设为「全邮箱通用」或「指定个别邮箱使用」；发信时优先自动带入该邮箱的专属签名，其次带入通用签名，也可在写信窗口随时切换。
                    </div>
                  </div>
                  {signatures.length === 0 && (
                    <div className="text-[12px] py-2" style={{ color: "var(--text-tertiary)" }}>
                      暂无个人签名，请在下方新建第一套签名。
                    </div>
                  )}
                  {signatures.map((sig) => {
                    const boundAccounts = accounts.filter((a) => sig.accountIds.includes(a.id));
                    return (
                      <div
                        key={sig.id}
                        className="flex items-start justify-between gap-3 pt-3"
                        style={{ borderTop: "1px solid var(--hairline)" }}
                      >
                        <div className="min-w-0 flex-1 flex flex-col gap-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[13px] font-semibold">{sig.name}</span>
                            {sig.scope === "all" ? (
                              <span
                                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                                style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
                              >
                                全邮箱通用
                              </span>
                            ) : boundAccounts.length > 0 ? (
                              boundAccounts.map((acc) => (
                                <span
                                  key={acc.id}
                                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full"
                                  style={{ background: "var(--hover-bg)", color: "var(--text-secondary)" }}
                                >
                                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: acc.color }} />
                                  {acc.name}
                                </span>
                              ))
                            ) : (
                              <span className="text-[11px]" style={{ color: "var(--warn)" }}>
                                未绑定有效邮箱
                              </span>
                            )}
                          </div>
                          <pre
                            className="text-[12px] leading-5 whitespace-pre-wrap break-words font-sans m-0 px-2.5 py-1.5 rounded-md"
                            style={{ background: "var(--card-subtle)", color: "var(--text-secondary)" }}
                          >
                            {sig.content}
                          </pre>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                          <button
                            className={`toggle ${sig.enabled ? "on" : ""}`}
                            title={sig.enabled ? "已开启自动附带" : "已停用自动附带（仍可写信时手动选用）"}
                            onClick={() =>
                              onUpdateSettings({
                                ...settings,
                                signatures: signatures.map((x) =>
                                  x.id === sig.id ? { ...x, enabled: !x.enabled } : x
                                )
                              })
                            }
                          />
                          <button
                            className="text-[12px] px-2 py-1 rounded"
                            style={{ color: "var(--accent-text)" }}
                            onClick={() => startEditSignature(sig)}
                          >
                            编辑
                          </button>
                          <button
                            className="text-[12px] px-2 py-1 rounded"
                            style={{ color: "var(--danger)" }}
                            onClick={() => {
                              if (editingSigId === sig.id) resetSignatureForm();
                              onUpdateSettings({
                                ...settings,
                                signatures: signatures.filter((x) => x.id !== sig.id)
                              });
                              onToast(`已删除签名「${sig.name}」`);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-[13px]">
                      {editingSigId ? "编辑个人签名" : "新建个人签名"}
                    </div>
                    {editingSigId && (
                      <button
                        className="text-[12px]"
                        style={{ color: "var(--text-tertiary)" }}
                        onClick={resetSignatureForm}
                      >
                        取消编辑
                      </button>
                    )}
                  </div>

                  <div className="grid-24 compact-gap">
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>签名名称</span>
                      <input
                        className="field-input"
                        placeholder="如：商务正式签名、个人简短落款"
                        value={sigName}
                        onChange={(e) => setSigName(e.target.value)}
                      />
                    </div>
                    <div className="col-12 flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>适用范围</span>
                      <div className="flex gap-1 p-0.5 rounded-full w-fit" style={{ background: "var(--hover-bg)" }}>
                        <button
                          className={`chip ${sigScope === "all" ? "active" : ""}`}
                          onClick={() => setSigScope("all")}
                        >
                          全邮箱通用
                        </button>
                        <button
                          className={`chip ${sigScope === "accounts" ? "active" : ""}`}
                          onClick={() => setSigScope("accounts")}
                        >
                          指定个别邮箱
                        </button>
                      </div>
                    </div>
                  </div>

                  {sigScope === "accounts" && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                        选择使用此签名的邮箱（可多选，优先级高于全邮箱通用签名）
                      </span>
                      {accounts.length === 0 ? (
                        <div className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                          尚未接入任何邮箱账号，请先在「账号与协议」中添加。
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {accounts.map((acc) => {
                            const checked = sigAccountIds.includes(acc.id);
                            return (
                              <button
                                key={acc.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px]"
                                style={{
                                  background: checked ? "var(--accent-soft)" : "var(--card-subtle)",
                                  color: checked ? "var(--accent-text)" : "var(--text-secondary)",
                                  border: `1px solid ${checked ? "var(--accent-btn)" : "var(--hairline-strong)"}`,
                                  fontWeight: checked ? 600 : 400
                                }}
                                onClick={() => toggleSigAccount(acc.id)}
                              >
                                <span className="w-2 h-2 rounded-full" style={{ background: acc.color }} />
                                <span>{acc.name}</span>
                                <span className="text-[11px] opacity-75">({acc.email})</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>签名正文（发信时自动以 -- 分隔附于文末）</span>
                    <textarea
                      className="w-full rounded-md p-2.5 text-[12px] leading-5 resize-y"
                      rows={4}
                      style={{
                        background: "var(--card-bg)",
                        border: "1px solid var(--hairline-strong)"
                      }}
                      placeholder={"张三 | 产品研发部\n电话：138-0000-0000\n某某科技有限公司"}
                      value={sigContent}
                      onChange={(e) => setSigContent(e.target.value)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 text-[12px] cursor-pointer select-none">
                      <button
                        type="button"
                        className={`toggle ${sigEnabled ? "on" : ""}`}
                        onClick={() => setSigEnabled(!sigEnabled)}
                      />
                      <span style={{ color: "var(--text-secondary)" }}>新建 / 回复邮件时自动默认带入</span>
                    </label>
                    <button className="btn-primary" style={{ height: 32 }} onClick={handleSaveSignature}>
                      {editingSigId ? "保存修改" : "添加签名"}
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === "appearance" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="font-semibold text-[13px]">设计风格（5 套高定主题 × 浅/深双色）</div>
                  <div className="grid-24 compact-gap">
                    {STYLES.map((s) => (
                      <button
                        key={s.id}
                        className="col-8 p-3 rounded-lg flex items-center gap-3 text-left"
                        style={{
                          background: settings.style === s.id ? "var(--accent-soft)" : "var(--card-subtle)",
                          border: `1px solid ${settings.style === s.id ? "var(--accent-btn)" : "var(--hairline)"}`
                        }}
                        onClick={() => onUpdateSettings({ ...settings, style: s.id })}
                      >
                        <span className="w-6 h-6 rounded-md shrink-0" style={{ background: s.swatch }} />
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold">{s.name}</div>
                          <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>{s.desc}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <RowSetting title="明暗模式" desc="联动 Windows 浅色 / 深色主题与 Mica 材质">
                    <div className="flex gap-1 p-0.5 rounded-full" style={{ background: "var(--hover-bg)" }}>
                      <button className={`chip ${settings.theme === "light" ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, theme: "light" })}>浅色</button>
                      <button className={`chip ${settings.theme === "dark" ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, theme: "dark" })}>深色</button>
                    </div>
                  </RowSetting>
                  <RowSetting
                    title="窗口背景材质"
                    desc={
                      winPlatform === "win10"
                        ? "当前为 Windows 10，为避免系统 Acrylic 导致窗口拖动卡顿，已自动启用流畅圆角实底渲染"
                        : "Mica 温润低耗、Acrylic 玻璃通透、纯色利落"
                    }
                    border
                  >
                    <div className="flex gap-1 p-0.5 rounded-full" style={{ background: "var(--hover-bg)" }}>
                      {(["mica", "acrylic", "solid"] as const).map((m) => (
                        <button key={m} className={`chip ${settings.material === m ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, material: m })}>
                          {m === "solid" ? "纯色" : m.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </RowSetting>
                  <RowSetting title="列表密度" desc="舒适 / 紧凑，仅切换间距令牌" border>
                    <div className="flex gap-1 p-0.5 rounded-full" style={{ background: "var(--hover-bg)" }}>
                      <button className={`chip ${settings.density === "comfortable" ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, density: "comfortable" })}>舒适</button>
                      <button className={`chip ${settings.density === "compact" ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, density: "compact" })}>紧凑</button>
                    </div>
                  </RowSetting>
                </div>
              </>
            )}

            {tab === "aggregation" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <RowSetting
                    title="未命中自定义规则时，默认按回复会话归并"
                    desc="基于 Message-ID / In-Reply-To / References 折叠往来回复；关闭则普通邮件逐封展示"
                  >
                    <button
                      className={`toggle ${settings.threadMode ? "on" : ""}`}
                      onClick={() => onUpdateSettings({ ...settings, threadMode: !settings.threadMode })}
                    />
                  </RowSetting>
                </div>

                <div className="sub-card p-4 flex flex-col gap-3">
                  <div>
                    <div className="font-semibold text-[13px]">已设定的邮件聚合规则（{settings.aggregationRules.length}）</div>
                    <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                      可在任意一封邮件上右键 →「设定聚合规则」，仅对命中的邮件聚合归组，不影响收件箱其他邮件
                    </div>
                  </div>
                  {settings.aggregationRules.length === 0 && (
                    <div className="text-[12px] py-2" style={{ color: "var(--text-tertiary)" }}>
                      暂无自定义聚合规则。右键任意邮件即可按其发件人、主题或正文快速设定。
                    </div>
                  )}
                  {settings.aggregationRules.map((r) => (
                    <div key={r.id} className="flex items-center justify-between pt-3 gap-3" style={{ borderTop: "1px solid var(--hairline)" }}>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold truncate">
                          分组「{r.name}」 · 按{AGG_FIELD_LABELS[r.matchField]}（{r.matchMode === "all" ? "含全部词" : "含任一词"}）
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>关键词：{r.keyword}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          className={`toggle ${r.enabled ? "on" : ""}`}
                          onClick={() =>
                            onUpdateSettings({
                              ...settings,
                              aggregationRules: settings.aggregationRules.map((x) =>
                                x.id === r.id ? { ...x, enabled: !x.enabled } : x
                              )
                            })
                          }
                        />
                        <button
                          className="text-[12px] px-2 py-1"
                          style={{ color: "var(--danger)" }}
                          onClick={() =>
                            onUpdateSettings({
                              ...settings,
                              aggregationRules: settings.aggregationRules.filter((x) => x.id !== r.id)
                            })
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="font-semibold text-[13px]">手动新增聚合规则</div>
                  <div className="grid-24 compact-gap">
                    <div className="col-6">
                      <input
                        className="field-input"
                        placeholder="分组名（如：财务票据）"
                        value={aggName}
                        onChange={(e) => setAggName(e.target.value)}
                      />
                    </div>
                    <div className="col-6">
                      <select
                        className="field-input"
                        value={aggField}
                        onChange={(e) => setAggField(e.target.value as AggregationField)}
                      >
                        <option value="sender">按发件人匹配</option>
                        <option value="subject">按主题匹配</option>
                        <option value="body">按邮件正文匹配</option>
                      </select>
                    </div>
                    <div className="col-8">
                      <input
                        className="field-input"
                        placeholder="关键词，多个用逗号分隔"
                        value={aggKeyword}
                        onChange={(e) => setAggKeyword(e.target.value)}
                      />
                    </div>
                    <div className="col-4">
                      <select
                        className="field-input"
                        value={aggMatchMode}
                        onChange={(e) => setAggMatchMode(e.target.value as "any" | "all")}
                      >
                        <option value="any">任一词</option>
                        <option value="all">全部词</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button className="btn-primary" style={{ height: 32 }} onClick={handleAddAggregationRule}>
                      添加聚合规则
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === "rules" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-[13px]">本地过滤规则（{rules.length}）</div>
                      <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>新邮件落库时本地按顺序匹配，零云端上传</div>
                    </div>
                    <button
                      className="btn-secondary"
                      onClick={async () => {
                        const n = await api.runRulesNow();
                        onRefreshAll();
                        onToast(n > 0 ? `已命中并处理 ${n} 封邮件` : "当前收件箱无新命中邮件");
                      }}
                    >
                      立即试运行
                    </button>
                  </div>
                  {rules.map((r) => (
                    <div key={r.id} className="flex items-center justify-between pt-3 gap-3" style={{ borderTop: "1px solid var(--hairline)" }}>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold truncate">当「{r.field}」包含 <code>{r.pattern}</code></div>
                        <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>→ 动作：{r.action}{r.muteNotify ? " · 静音通知" : ""}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button className={`toggle ${r.enabled ? "on" : ""}`} onClick={async () => { await api.saveRule({ ...r, enabled: !r.enabled }); onRefreshAll(); }} />
                        <button className="text-[12px] px-2 py-1" style={{ color: "var(--danger)" }} onClick={async () => { await api.deleteRule(r.id); onRefreshAll(); }}>删除</button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="font-semibold text-[13px]">新建过滤规则</div>
                  <div className="grid-24 compact-gap">
                    <div className="col-6">
                      <select className="field-input" value={ruleField} onChange={(e) => setRuleField(e.target.value as MailRule["field"])}>
                        <option value="sender">发件人包含</option>
                        <option value="subject">主题包含</option>
                        <option value="body">正文包含</option>
                      </select>
                    </div>
                    <div className="col-10">
                      <input className="field-input" placeholder="如：@company.com 或 发票" value={rulePattern} onChange={(e) => setRulePattern(e.target.value)} />
                    </div>
                    <div className="col-8">
                      <select className="field-input" value={ruleAction} onChange={(e) => setRuleAction(e.target.value)}>
                        <option value="tag:财务">打标签：财务</option>
                        <option value="tag:工作">打标签：工作</option>
                        <option value="star">自动标星</option>
                        <option value="mark_read">标记已读</option>
                        <option value="archive_mute">跳过收件箱归档且静音</option>
                        <option value="trash">移入废纸篓</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button className="btn-primary" style={{ height: 32 }} onClick={handleAddRule}>添加规则</button>
                  </div>
                </div>
              </>
            )}

            {tab === "tray" && (
              <div className="sub-card p-4 flex flex-col gap-3">
                <RowSetting title="关闭窗口时最小化到系统托盘" desc="后台继续轮询收信与执行定时发件">
                  <button className={`toggle ${settings.closeToTray ? "on" : ""}`} onClick={() => onUpdateSettings({ ...settings, closeToTray: !settings.closeToTray })} />
                </RowSetting>
                <RowSetting title="Windows 原生新邮件通知" desc="被规则归档/静音的邮件自动抑制提醒" border>
                  <button className={`toggle ${settings.nativeNotify ? "on" : ""}`} onClick={() => onUpdateSettings({ ...settings, nativeNotify: !settings.nativeNotify })} />
                </RowSetting>
                <RowSetting title="免打扰时段（22:00 – 08:00）" desc="夜间静默收信不弹 Toast 通知" border>
                  <button className={`toggle ${settings.quietHours ? "on" : ""}`} onClick={() => onUpdateSettings({ ...settings, quietHours: !settings.quietHours })} />
                </RowSetting>
                <RowSetting title="默认拦截外部远程图片" desc="防止追踪像素回传阅读状态与 IP" border>
                  <button className={`toggle ${settings.blockRemoteImages ? "on" : ""}`} onClick={() => onUpdateSettings({ ...settings, blockRemoteImages: !settings.blockRemoteImages })} />
                </RowSetting>
                <RowSetting title="撤销发送等待时长" desc="发送后暂存本地队列，倒计时内可撤回" border>
                  <div className="flex gap-1 p-0.5 rounded-full" style={{ background: "var(--hover-bg)" }}>
                    {[5, 10, 15, 30].map((s) => (
                      <button key={s} className={`chip ${settings.undoSeconds === s ? "active" : ""}`} onClick={() => onUpdateSettings({ ...settings, undoSeconds: s })}>
                        {s}s
                      </button>
                    ))}
                  </div>
                </RowSetting>
                <div className="pt-2">
                  <button className="btn-secondary" onClick={async () => { await api.previewNativeNotification(); onToast("已触发 Windows 原生通知测试"); }}>
                    发送测试原生通知
                  </button>
                </div>
              </div>
            )}

            {tab === "tokens" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <RowSetting title="显示 Ant Design 24 栏栅格叠加层" desc="实时透视 24 列与 Gutter 检验对齐">
                    <button className={`toggle ${showGrid ? "on" : ""}`} onClick={onToggleGrid} />
                  </RowSetting>
                </div>
                <div className="sub-card p-4 flex flex-col gap-2">
                  <div className="font-semibold text-[13px] mb-1">键盘快捷键</div>
                  <div className="grid-24 compact-gap text-[12px]">
                    {[["命令面板", "Ctrl+K"], ["撰写邮件", "C"], ["上 / 下一封", "K / J"], ["归档", "E"], ["标星", "S"], ["切换未读", "U"], ["快速筛选", "/"], ["关闭弹窗", "Esc"]].map(([k, v]) => (
                      <div key={k} className="col-12 flex items-center justify-between py-1.5" style={{ borderBottom: "1px dashed var(--hairline)" }}>
                        <span style={{ color: "var(--text-secondary)" }}>{k}</span>
                        <kbd>{v}</kbd>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {tab === "about" && (
              <>
                <div className="sub-card p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[15px] font-semibold">序邮 · OrdenMail</div>
                      <div className="text-[12px] mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                        当前版本 v{appVersion} · 更新源：GitHub Releases（liu1185616638/orden-mail）
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        className="btn-secondary"
                        onClick={() => onOpenReleasePage(updateInfo?.htmlUrl)}
                      >
                        <ExternalLink size={13} />
                        <span>GitHub</span>
                      </button>
                      <button
                        className="btn-primary"
                        style={{ height: 32 }}
                        disabled={checkingUpdate}
                        onClick={onCheckUpdate}
                      >
                        <RefreshCw size={13} className={checkingUpdate ? "animate-spin" : ""} />
                        <span>{checkingUpdate ? "检查中…" : "检查更新"}</span>
                      </button>
                    </div>
                  </div>

                  {/* 最新检查结果反馈卡片 */}
                  {updateInfo && (
                    <div
                      className="flex items-center justify-between gap-3 pt-3 text-[12px]"
                      style={{ borderTop: "1px solid var(--hairline)" }}
                    >
                      {updateInfo.hasUpdate ? (
                        <>
                          <div>
                            <div className="font-semibold" style={{ color: "var(--accent)" }}>
                              发现新版本 v{updateInfo.latestVersion}（{updateInfo.releaseName}）
                            </div>
                            <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                              可直接从 GitHub 下载安装包并在本地校验安装
                            </div>
                          </div>
                          <button className="btn-primary" style={{ height: 30 }} onClick={onOpenUpdateModal}>
                            查看并更新
                          </button>
                        </>
                      ) : (
                        <div style={{ color: "var(--ok)" }}>
                          当前已是最新版本（v{updateInfo.currentVersion}）
                        </div>
                      )}
                    </div>
                  )}

                  {lastCheckError && (
                    <div
                      className="pt-3 text-[12px]"
                      style={{ borderTop: "1px solid var(--hairline)", color: "var(--danger)" }}
                    >
                      上次检查失败：{lastCheckError}
                    </div>
                  )}
                </div>

                <div className="sub-card p-4 flex flex-col gap-3">
                  <RowSetting
                    title="每次打开程序时自动检查更新"
                    desc="启动后在后台静默向 GitHub Releases 查询新版，有更新时自动提醒"
                  >
                    <button
                      className={`toggle ${settings.autoCheckUpdate !== false ? "on" : ""}`}
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          autoCheckUpdate: settings.autoCheckUpdate === false
                        })
                      }
                    />
                  </RowSetting>
                  {settings.skippedUpdateVersion && (
                    <RowSetting
                      title={`已跳过自动提醒版本：v${settings.skippedUpdateVersion}`}
                      desc="启动时不再对该版本弹窗，点击右侧可恢复提醒"
                      border
                    >
                      <button
                        className="btn-secondary"
                        onClick={() => {
                          onUpdateSettings({ ...settings, skippedUpdateVersion: null });
                          onToast("已恢复该版本的启动更新提醒");
                        }}
                      >
                        恢复提醒
                      </button>
                    </RowSetting>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const RowSetting: React.FC<{ title: string; desc: string; border?: boolean; children: React.ReactNode }> = ({ title, desc, border, children }) => (
  <div className={`flex items-center justify-between gap-4 ${border ? "pt-3" : ""}`} style={border ? { borderTop: "1px solid var(--hairline)" } : undefined}>
    <div>
      <div className="text-[13px] font-semibold">{title}</div>
      <div className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>{desc}</div>
    </div>
    {children}
  </div>
);
