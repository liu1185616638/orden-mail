import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export type ContextMenuEntry =
  | { type: "divider" }
  | {
      type?: "item";
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuEntry[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

/** Fluent 2 风格毛玻璃右键上下文菜单（自动执行视口边缘碰撞防溢出） */
export const ContextMenu: React.FC<ContextMenuProps> = ({ menu, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = ref.current;
    const w = el?.offsetWidth ?? 208;
    const h = el?.offsetHeight ?? 260;
    const pad = 8;
    const left = Math.min(menu.x, window.innerWidth - w - pad);
    const top = Math.min(menu.y, window.innerHeight - h - pad);
    setPos({ left: Math.max(pad, left), top: Math.max(pad, top) });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  return (
    <div
      ref={ref}
      className="flyout flex flex-col gap-0.5 p-1"
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        minWidth: 196,
        borderRadius: "var(--radius-item)",
        zIndex: 120
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((entry, idx) => {
        if (entry.type === "divider") {
          return <div key={`div-${idx}`} style={{ height: 1, background: "var(--hairline)", margin: "4px 6px" }} />;
        }
        return (
          <button
            key={`${entry.label}-${idx}`}
            disabled={entry.disabled}
            className="w-full h-8 px-2.5 rounded-md flex items-center gap-2 text-left text-[12px] transition-colors"
            style={{
              color: entry.danger ? "var(--danger)" : "var(--text-primary)",
              opacity: entry.disabled ? 0.45 : 1
            }}
            onMouseEnter={(e) => {
              if (!entry.disabled) {
                e.currentTarget.style.background = entry.danger ? "var(--danger-soft)" : "var(--hover-bg)";
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
            }}
            onClick={() => {
              onClose();
              entry.onClick();
            }}
          >
            <span className="w-4 flex items-center justify-center shrink-0" style={{ color: entry.danger ? "var(--danger)" : "var(--text-secondary)" }}>
              {entry.icon}
            </span>
            <span className="flex-1 truncate">{entry.label}</span>
            {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
          </button>
        );
      })}
    </div>
  );
};
