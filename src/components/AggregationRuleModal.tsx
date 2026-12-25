import React, { useEffect, useMemo, useState } from "react";
import { Layers, Mail, Text, User, X } from "lucide-react";
import {
  AGG_FIELD_LABELS,
  extractBodyKeywordSuggestions,
  matchesAggregationRule,
  stripSubjectPrefix
} from "../utils/aggregation";
import type { AggregationField, AggregationRule, EmailRecord } from "../types";

interface AggregationRuleModalProps {
  open: boolean;
  /** 触发设定的参考邮件（新建规则时自动预填发件人/主题/正文） */
  sourceEmail: EmailRecord | null;
  /** 若传入则进入编辑模式 */
  editingRule: AggregationRule | null;
  /** 当前列表全部邮件，用于实时预览命中效果 */
  allEmails: EmailRecord[];
  onClose: () => void;
  onSave: (rule: AggregationRule) => void;
  onDelete?: (ruleId: string) => void;
}

const FIELDS: { id: AggregationField; label: string; desc: string; icon: React.FC<{ size?: number }> }[] = [
  { id: "sender", label: "按发件人", desc: "匹配此发件人或同域名", icon: User },
  { id: "subject", label: "按主题", desc: "匹配主题关键词", icon: Mail },
  { id: "body", label: "按邮件正文", desc: "匹配正文内容关键词", icon: Text }
];

function buildDefaultsForField(email: EmailRecord, field: AggregationField): { name: string; keyword: string } {
  if (field === "sender") {
    return { name: `来自 ${email.senderName}`, keyword: email.senderEmail };
  }
  if (field === "subject") {
    const clean = stripSubjectPrefix(email.subject);
    return { name: `主题：${clean.slice(0, 14)}`, keyword: clean };
  }
  const suggestions = extractBodyKeywordSuggestions(email);
  const first = suggestions[0] || stripSubjectPrefix(email.subject).slice(0, 8);
  return { name: first ? `正文含：${first}` : "正文自定义聚合", keyword: first };
}

/** 针对单封邮件设定聚合规则的轻量弹窗：支持发件人 / 主题 / 正文三维度与实时命中预览 */
export const AggregationRuleModal: React.FC<AggregationRuleModalProps> = ({
  open,
  sourceEmail,
  editingRule,
  allEmails,
  onClose,
  onSave,
  onDelete
}) => {
  const [field, setField] = useState<AggregationField>("sender");
  const [name, setName] = useState("");
  const [keyword, setKeyword] = useState("");
  const [matchMode, setMatchMode] = useState<"any" | "all">("any");
  const [nameTouched, setNameTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingRule) {
      setField(editingRule.matchField);
      setName(editingRule.name);
      setKeyword(editingRule.keyword);
      setMatchMode(editingRule.matchMode || "any");
      setNameTouched(true);
    } else if (sourceEmail) {
      const def = buildDefaultsForField(sourceEmail, "sender");
      setField("sender");
      setName(def.name);
      setKeyword(def.keyword);
      setMatchMode("any");
      setNameTouched(false);
    }
  }, [open, sourceEmail, editingRule]);

  const bodySuggestions = useMemo(
    () => (sourceEmail ? extractBodyKeywordSuggestions(sourceEmail) : []),
    [sourceEmail]
  );

  // 实时计算当前配置下将聚合哪些邮件
  const previewMatches = useMemo(() => {
    if (!keyword.trim()) return [];
    return allEmails.filter((m) =>
      matchesAggregationRule(m, { matchField: field, keyword, matchMode })
    );
  }, [allEmails, field, keyword, matchMode]);

  if (!open) return null;

  const switchField = (next: AggregationField) => {
    setField(next);
    if (!editingRule && sourceEmail) {
      const def = buildDefaultsForField(sourceEmail, next);
      setKeyword(def.keyword);
      if (!nameTouched) setName(def.name);
    }
  };

  const appendKeywordToken = (token: string) => {
    const existing = keyword
      .split(/[,，|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.some((x) => x.toLowerCase() === token.toLowerCase())) return;
    const nextKw = existing.length ? `${existing.join(", ")}, ${token}` : token;
    setKeyword(nextKw);
    if (!nameTouched) setName(`正文含：${token}`);
  };

  const handleSubmit = () => {
    if (!keyword.trim()) return;
    const finalName =
      name.trim() || `${AGG_FIELD_LABELS[field]}：${keyword.trim().slice(0, 14)}`;
    onSave({
      id: editingRule?.id || `agg-${Date.now()}`,
      name: finalName,
      matchField: field,
      keyword: keyword.trim(),
      matchMode,
      enabled: true
    });
  };

  const senderDomain = sourceEmail?.senderEmail.includes("@")
    ? `@${sourceEmail.senderEmail.split("@")[1]}`
    : "";

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "var(--scrim)", backdropFilter: "blur(4px)", zIndex: 95 }}
      onClick={onClose}
    >
      <div
        className="flyout flex flex-col overflow-hidden"
        style={{ width: "min(560px, 94vw)", maxHeight: "86vh", borderRadius: "var(--radius-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 shrink-0" style={{ height: 48, borderBottom: "1px solid var(--hairline)" }}>
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <Layers size={16} style={{ color: "var(--accent)" }} />
            <span>{editingRule ? "编辑邮件聚合规则" : "针对此邮件设定聚合规则"}</span>
          </div>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="scroll-area p-5 flex flex-col gap-4">
          {sourceEmail && (
            <div className="px-3 py-2 rounded-lg text-[12px] flex flex-col gap-0.5" style={{ background: "var(--card-subtle)", border: "1px solid var(--hairline)" }}>
              <div className="font-semibold truncate">{sourceEmail.subject}</div>
              <div className="truncate" style={{ color: "var(--text-tertiary)" }}>
                {sourceEmail.senderName} &lt;{sourceEmail.senderEmail}&gt;
              </div>
            </div>
          )}

          {/* 1. 选择聚合维度 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-semibold">聚合依据</span>
            <div className="grid-24 compact-gap">
              {FIELDS.map(({ id, label, desc, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  className="col-8 p-2.5 rounded-lg text-left flex flex-col gap-1"
                  style={{
                    background: field === id ? "var(--accent-soft)" : "var(--card-subtle)",
                    border: `1px solid ${field === id ? "var(--accent-btn)" : "var(--hairline)"}`
                  }}
                  onClick={() => switchField(id)}
                >
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: field === id ? "var(--accent-text)" : "var(--text-primary)" }}>
                    <Icon size={13} />
                    <span>{label}</span>
                  </div>
                  <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>{desc}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 2. 关键词与快捷填入 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold">
                {AGG_FIELD_LABELS[field]}匹配关键词
              </span>
              <div className="flex gap-1 p-0.5 rounded-full" style={{ background: "var(--hover-bg)" }}>
                <button type="button" className={`chip ${matchMode === "any" ? "active" : ""}`} onClick={() => setMatchMode("any")}>
                  包含任一词
                </button>
                <button type="button" className={`chip ${matchMode === "all" ? "active" : ""}`} onClick={() => setMatchMode("all")}>
                  同时包含全部
                </button>
              </div>
            </div>
            <input
              className="field-input"
              placeholder={
                field === "sender"
                  ? "输入发件人邮箱或域名（多个用逗号分隔）"
                  : field === "subject"
                    ? "输入主题关键词（多个用逗号分隔）"
                    : "输入邮件正文关键词（多个用逗号分隔，如：发票, 账单）"
              }
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />

            {field === "sender" && sourceEmail && (
              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <span style={{ color: "var(--text-tertiary)" }}>快捷填入：</span>
                <button type="button" className="chip" onClick={() => { setKeyword(sourceEmail.senderEmail); if (!nameTouched) setName(`来自 ${sourceEmail.senderName}`); }}>
                  精确邮箱 ({sourceEmail.senderEmail})
                </button>
                {senderDomain && (
                  <button type="button" className="chip" onClick={() => { setKeyword(senderDomain); if (!nameTouched) setName(`域名 ${senderDomain}`); }}>
                    整个域名 ({senderDomain})
                  </button>
                )}
              </div>
            )}

            {field === "body" && sourceEmail && (
              <div className="flex flex-col gap-1.5">
                {bodySuggestions.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                    <span style={{ color: "var(--text-tertiary)" }}>正文候选词：</span>
                    {bodySuggestions.map((tok) => (
                      <button key={tok} type="button" className="chip" onClick={() => appendKeywordToken(tok)}>
                        + {tok}
                      </button>
                    ))}
                  </div>
                )}
                <div
                  className="px-2.5 py-2 rounded-md text-[11px] leading-4 select-text"
                  style={{ background: "var(--card-subtle)", color: "var(--text-secondary)", maxHeight: 68, overflowY: "auto" }}
                >
                  {(sourceEmail.bodyText || sourceEmail.snippet || "（该邮件无纯文本正文）").slice(0, 220)}
                </div>
              </div>
            )}
          </div>

          {/* 3. 分组显示名称 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-semibold">聚合分组名称</span>
            <input
              className="field-input"
              placeholder="展示在邮件列表上的分组徽章名"
              value={name}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
            />
          </div>

          {/* 4. 实时命中预览 */}
          <div className="p-3 rounded-lg flex flex-col gap-1.5" style={{ background: "var(--card-subtle)", border: "1px solid var(--hairline)" }}>
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold">实时聚合预览</span>
              <span style={{ color: previewMatches.length > 0 ? "var(--accent-text)" : "var(--text-tertiary)" }}>
                当前列表命中 <strong>{previewMatches.length}</strong> 封邮件
              </span>
            </div>
            {previewMatches.length === 0 ? (
              <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>当前关键词暂未匹配到邮件，请调整关键词。</div>
            ) : (
              <div className="flex flex-col gap-1">
                {previewMatches.slice(0, 4).map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-medium">{m.subject}</span>
                    <span className="shrink-0" style={{ color: "var(--text-tertiary)" }}>{m.senderName}</span>
                  </div>
                ))}
                {previewMatches.length > 4 && (
                  <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>…以及另外 {previewMatches.length - 4} 封邮件</div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between px-5 py-3 shrink-0" style={{ borderTop: "1px solid var(--hairline)" }}>
          <div>
            {editingRule && onDelete && (
              <button
                type="button"
                className="text-[12px] px-2.5 py-1.5 rounded-md"
                style={{ color: "var(--danger)" }}
                onClick={() => onDelete(editingRule.id)}
              >
                删除此聚合规则
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>取消</button>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 32, opacity: keyword.trim() ? 1 : 0.5 }}
              disabled={!keyword.trim()}
              onClick={handleSubmit}
            >
              保存并应用聚合
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
