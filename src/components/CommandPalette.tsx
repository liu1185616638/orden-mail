import React, { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { STYLES, type EmailRecord, type StyleId } from "../types";

interface PaletteItem {
  group: string;
  title: string;
  sub: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  emails: EmailRecord[];
  threadMode: boolean;
  onClose: () => void;
  onCompose: () => void;
  onToggleThread: () => void;
  onToggleGrid: () => void;
  onSwitchStyle: (style: StyleId) => void;
  onNavigateFolder: (folder: string) => void;
  onSelectEmail: (email: EmailRecord) => void;
  onOpenSettings: (tab: string) => void;
}

/** Ctrl+K 全局命令面板：全键盘上下键导航与模糊匹配 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  emails,
  threadMode,
  onClose,
  onCompose,
  onToggleThread,
  onToggleGrid,
  onSwitchStyle,
  onNavigateFolder,
  onSelectEmail,
  onOpenSettings
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { group: "快捷操作", title: "撰写新邮件", sub: "C", run: onCompose },
      { group: "快捷操作", title: `切换默认会话归并（当前：${threadMode ? "开启" : "关闭"}）`, sub: "视图", run: onToggleThread },
      { group: "快捷操作", title: "管理邮件聚合规则（发件人 / 主题 / 正文）", sub: "聚合", run: () => onOpenSettings("aggregation") },
      { group: "快捷操作", title: "开启 / 关闭 24 栏栅格叠加层", sub: "Ant Design", run: onToggleGrid },
      { group: "快捷操作", title: "打开本地过滤规则", sub: "设置", run: () => onOpenSettings("rules") },
      { group: "快捷操作", title: "添加邮箱账号 (QQ / 163 / Gmail / 自建)", sub: "设置", run: () => onOpenSettings("accounts") },
      ...STYLES.map((s) => ({
        group: "切换风格主题",
        title: `切换为「${s.name}」风格`,
        sub: s.desc,
        run: () => onSwitchStyle(s.id)
      })),
      ...["inbox:收件箱", "starred:星标邮件", "scheduled:待发送", "sent:已发送", "drafts:草稿箱", "archive:归档", "trash:废纸篓"].map((pair) => {
        const [id, label] = pair.split(":");
        return { group: "跳转文件夹", title: `前往「${label}」`, sub: "文件夹", run: () => onNavigateFolder(id) };
      }),
      ...emails.slice(0, 20).map((m) => ({
        group: "邮件",
        title: m.subject,
        sub: m.senderName,
        run: () => onSelectEmail(m)
      }))
    ];
    const q = query.trim().toLowerCase();
    return q ? base.filter((it) => (it.title + it.sub + it.group).toLowerCase().includes(q)) : base.slice(0, 12);
  }, [query, emails, threadMode, onCompose, onToggleThread, onToggleGrid, onSwitchStyle, onNavigateFolder, onSelectEmail, onOpenSettings]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % Math.max(1, items.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + Math.max(1, items.length)) % Math.max(1, items.length));
    } else if (e.key === "Enter" && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].run();
      onClose();
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  let lastGroup = "";
  return (
    <div
      className="fixed inset-0 flex items-start justify-center"
      style={{ paddingTop: "11vh", background: "var(--scrim)", backdropFilter: "blur(4px)", zIndex: 80 }}
      onClick={onClose}
    >
      <div
        className="flyout overflow-hidden"
        style={{ width: "min(576px, 92vw)", borderRadius: "var(--radius-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--hairline)" }}>
          <Search size={16} style={{ color: "var(--accent)" }} />
          <input
            autoFocus
            className="flex-1 bg-transparent text-[14px]"
            placeholder="搜索邮件、发件人，或输入指令（如“纸笺”“松青”“栅格”）…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIdx(0); }}
            onKeyDown={handleKeyDown}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="scroll-area p-2 flex flex-col gap-0.5" style={{ maxHeight: 360 }}>
          {items.map((item, idx) => {
            const showHeader = item.group !== lastGroup;
            lastGroup = item.group;
            return (
              <React.Fragment key={`${item.group}-${item.title}-${idx}`}>
                {showHeader && (
                  <div className="px-2 pt-2 pb-1 text-[11px] font-semibold" style={{ color: "var(--text-tertiary)" }}>
                    {item.group}
                  </div>
                )}
                <button
                  className="w-full h-9 px-3 rounded-lg flex items-center gap-2 text-left text-[13px]"
                  style={{
                    background: idx === activeIdx ? "var(--accent-soft)" : "transparent",
                    color: idx === activeIdx ? "var(--text-primary)" : "var(--text-secondary)"
                  }}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => { item.run(); onClose(); }}
                >
                  <span className="flex-1 truncate">{item.title}</span>
                  <span className="text-[11px] truncate max-w-[160px]" style={{ color: "var(--text-tertiary)" }}>{item.sub}</span>
                </button>
              </React.Fragment>
            );
          })}
          {items.length === 0 && (
            <div className="py-6 text-center text-[13px]" style={{ color: "var(--text-tertiary)" }}>无匹配结果</div>
          )}
        </div>
      </div>
    </div>
  );
};
