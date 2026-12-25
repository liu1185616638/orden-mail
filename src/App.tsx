import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  ArrowUpCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Folder,
  FolderOpen,
  Forward,
  Inbox,
  Layers,
  Mail,
  MailOpen,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  PenLine,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings,
  Square,
  Star,
  Sun,
  Trash2,
  X
} from "lucide-react";
import { api, isTauri } from "./api";
import { AggregationRuleModal } from "./components/AggregationRuleModal";
import { AllInboxIcon, OrdenLogoMark } from "./components/BrandIcons";
import { CommandPalette } from "./components/CommandPalette";
import { Composer } from "./components/Composer";
import { ContextMenu, type ContextMenuEntry, type ContextMenuState } from "./components/ContextMenu";
import { EmailHtmlFrame } from "./components/EmailHtmlFrame";
import { SettingsModal } from "./components/SettingsModal";
import { UpdateModal, type UpdateDownloadState } from "./components/UpdateModal";
import { AGG_FIELD_LABELS, aggregateEmails } from "./utils/aggregation";
import { cleanSnippet } from "./utils/sanitize";
import { formatSignatureBlock, replaceSignatureInBody, resolveDefaultSignature } from "./utils/signature";
import {
  STYLES,
  type Account,
  type AggregationRule,
  type AppSettings,
  type AttachmentMeta,
  type ComposeRequest,
  type EmailRecord,
  type FolderCounts,
  type MailRule,
  type SizeClass,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
  type UpdateDownloadResult
} from "./types";

const FOLDERS = [
  { id: "inbox", label: "收件箱", icon: Inbox },
  { id: "starred", label: "星标邮件", icon: Star },
  { id: "scheduled", label: "待发送", icon: Clock },
  { id: "sent", label: "已发送", icon: Send },
  { id: "drafts", label: "草稿箱", icon: FileText },
  { id: "archive", label: "归档", icon: Archive },
  { id: "trash", label: "废纸篓", icon: Trash2 }
];

const TAGS = [
  { id: "工作", color: "#2558d9" },
  { id: "财务", color: "#198754" },
  { id: "订阅", color: "#d97706" }
];

const DEFAULT_SETTINGS: AppSettings = {
  style: "fluent",
  theme: "light",
  material: "mica",
  density: "comfortable",
  threadMode: true,
  aggregationRules: [],
  undoSeconds: 5,
  closeToTray: true,
  nativeNotify: true,
  quietHours: false,
  blockRemoteImages: true,
  pollIntervalMinutes: 5,
  autoCheckUpdate: true,
  skippedUpdateVersion: null,
  signatures: []
};

/** 为不同聚合组与发件人生成稳定协调的圆形头像底色（提升列表扫读辨识度） */
const AVATAR_PALETTE = [
  "#7b2d4e",
  "#8bbd36",
  "#6e2c52",
  "#e2b11a",
  "#6c63d9",
  "#2f7d6d",
  "#d46a3e",
  "#3b6fd8"
];

function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function formatRelTime(ts: number): string {
  const d = new Date(ts * 1000);
  const now = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) {
    return hhmm;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return `昨天 ${hhmm}`;
  }
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  if (d.getFullYear() === now.getFullYear()) {
    return `${mm}/${dd} ${hhmm}`;
  }
  return `${d.getFullYear()}/${mm}/${dd}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface ToastState {
  id: number;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

export const App: React.FC = () => {
  const shellRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [emails, setEmails] = useState<EmailRecord[]>([]);
  const [rules, setRules] = useState<MailRule[]>([]);
  const [counts, setCounts] = useState<FolderCounts>({ inboxUnread: 0, starred: 0, scheduled: 0, drafts: 0 });
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  const [selectedAccount, setSelectedAccount] = useState<string>("all");
  const [folder, setFolder] = useState<string>("inbox");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [filterChip, setFilterChip] = useState<"all" | "unread" | "starred" | "attachment">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [allowedRemoteIds, setAllowedRemoteIds] = useState<Set<string>>(new Set());
  // 记录在当前聚合组中用户手动反转过展开/收起状态的邮件 ID（默认第一封展开、其余收起）
  const [toggledThreadMsgIds, setToggledThreadMsgIds] = useState<Set<string>>(new Set());

  const [sizeClass, setSizeClass] = useState<SizeClass>("l");
  const [winPlatform, setWinPlatform] = useState<"win11" | "win10" | "other">("other");
  const [isMaximized, setIsMaximized] = useState(false);
  const [mobileView, setMobileView] = useState<"list" | "detail">("list");
  const [sidebarRail, setSidebarRail] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [listWidth, setListWidth] = useState(360);
  const [accMenuOpen, setAccMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [aggModalState, setAggModalState] = useState<{
    open: boolean;
    sourceEmail: EmailRecord | null;
    editingRule: AggregationRule | null;
  }>({ open: false, sourceEmail: null, editingRule: null });
  const [syncing, setSyncing] = useState(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("accounts");
  const [prefillRuleSender, setPrefillRuleSender] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerInit, setComposerInit] = useState<Partial<ComposeRequest> | null>(null);
  const [quickReply, setQuickReply] = useState("");
  const [toast, setToast] = useState<ToastState | null>(null);

  // ---------------- GitHub 自动检查更新与下载状态 ----------------
  const autoUpdateTriggeredRef = useRef(false);
  const [appVersion, setAppVersion] = useState("0.1.10");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [lastCheckError, setLastCheckError] = useState<string | null>(null);
  const [updateDownloadState, setUpdateDownloadState] = useState<UpdateDownloadState>("idle");
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updateDownloadResult, setUpdateDownloadResult] = useState<UpdateDownloadResult | null>(null);
  const [updateDownloadError, setUpdateDownloadError] = useState<string | null>(null);

  const showToast = useCallback((text: string, actionLabel?: string, onAction?: () => void, ms = 2800) => {
    const id = Date.now();
    setToast({ id, text, actionLabel, onAction });
    window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, ms);
  }, []);

  // 将多风格 / 深浅 / 材质 / 密度 / 自适应尺寸 / Win10 平台与最大化态同步到根元素 data-* 属性
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.style = settings.style;
    root.dataset.theme = settings.theme;
    root.dataset.material = settings.material;
    root.dataset.density = settings.density;
    root.dataset.size = sizeClass;
    root.dataset.mobileView = mobileView;
    root.dataset.winPlatform = winPlatform;
    root.dataset.maximized = isMaximized ? "true" : "false";
  }, [settings, sizeClass, mobileView, winPlatform, isMaximized]);

  // 识别 Windows 10 / 11 平台并实时监听窗口最大化状态（用于 Win10 外围圆角与阴影切换）
  useEffect(() => {
    if (!isTauri) return;
    api.getWindowPlatform().then(setWinPlatform).catch(() => {});
    const win = getCurrentWindow();
    const syncMaximized = () => {
      // 直读操作系统真实 IsZoomed 状态，确保 Win10/Win11 圆角与缩放热区状态零漂移
      api.isWindowMaximized().then(setIsMaximized).catch(() => {});
    };
    syncMaximized();
    let unlisten: (() => void) | undefined;
    win.onResized(syncMaximized).then((u) => {
      unlisten = u;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // 监听窗口容器尺寸变化，自动执行 M3 五级自适应断点切换
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      const next: SizeClass = w >= 1600 ? "xl" : w >= 1200 ? "l" : w >= 840 ? "e" : w >= 600 ? "m" : "c";
      setSizeClass(next);
      if (next !== "c") setDrawerOpen(false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const [accs, rs, cnt, list] = await Promise.all([
        api.listAccounts(),
        api.listRules(),
        api.folderCounts(selectedAccount === "all" ? undefined : selectedAccount),
        api.listEmails({
          accountId: selectedAccount === "all" ? undefined : selectedAccount,
          folder: activeTag ? undefined : folder,
          tag: activeTag ?? undefined,
          filter: filterChip,
          search: searchQuery || undefined
        })
      ]);
      setAccounts(accs);
      setRules(rs);
      setCounts(cnt);
      setEmails(list);
      setSelectedEmailId((prev) => (prev && list.some((m) => m.id === prev) ? prev : list[0]?.id ?? null));
    } catch (e) {
      showToast(String(e));
    }
  }, [selectedAccount, folder, activeTag, filterChip, searchQuery, showToast]);

  // 检查 GitHub Releases 更新；silent=true 用于启动自动检查（无新版或失败不打扰用户）
  const runUpdateCheck = useCallback(
    async (silent: boolean, skippedVersion?: string | null) => {
      if (!isTauri) {
        if (!silent) showToast("请在桌面客户端中检查更新");
        return;
      }
      setCheckingUpdate(true);
      setLastCheckError(null);
      try {
        const res = await api.checkForUpdates();
        setAppVersion(res.currentVersion);
        setUpdateInfo(res);
        if (res.hasUpdate) {
          // 切换到新版本检查结果时若尚未下载完成，则重置下载态
          setUpdateDownloadState((prev) => (prev === "downloading" ? prev : "idle"));
          const shouldPopup = !silent || res.latestVersion !== (skippedVersion ?? null);
          if (shouldPopup) {
            setUpdateModalOpen(true);
          }
        } else if (!silent) {
          showToast(`当前已是最新版本 v${res.currentVersion}`);
        }
      } catch (e) {
        const msg = String(e);
        setLastCheckError(msg);
        if (!silent) {
          showToast(`检查更新失败：${msg}`);
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [showToast]
  );

  // 启动加载当前版本号、持久化设置，并按设置执行一次启动自动检查更新
  useEffect(() => {
    api.getAppVersion().then(setAppVersion).catch(() => {});
    let autoTimer: number | undefined;
    api
      .loadSettings()
      .then((loaded) => {
        const normalizedRules: AggregationRule[] = (loaded.aggregationRules ?? [])
          .filter((r) => ["sender", "subject", "body"].includes(r.matchField))
          .map((r) => ({ ...r, matchMode: r.matchMode === "all" ? "all" : "any" }));
        const merged: AppSettings = {
          ...DEFAULT_SETTINGS,
          ...loaded,
          aggregationRules: normalizedRules,
          signatures: Array.isArray(loaded.signatures) ? loaded.signatures : []
        };
        setSettings(merged);
        // 每次启动仅自动向 GitHub 检查一次更新（延迟 1.5s 避免阻塞首屏绘制）
        if (isTauri && !autoUpdateTriggeredRef.current && merged.autoCheckUpdate !== false) {
          autoUpdateTriggeredRef.current = true;
          autoTimer = window.setTimeout(() => {
            void runUpdateCheck(true, merged.skippedUpdateVersion);
          }, 1500);
        }
      })
      .catch(() => {});
    return () => {
      if (autoTimer !== undefined) window.clearTimeout(autoTimer);
    };
  }, [runUpdateCheck]);

  // 订阅 Tauri 后台事件（邮件同步、托盘撰写、发件失败、更新包下载实时进度）
  useEffect(() => {
    if (!isTauri) return;
    const unsubs: Array<() => void> = [];
    listen("mail:updated", () => { refreshData(); }).then((u) => unsubs.push(u));
    listen("ui:open-composer", () => { setComposerInit(null); setComposerOpen(true); }).then((u) => unsubs.push(u));
    listen<string>("mail:send-error", (ev) => showToast(`发送失败：${ev.payload}`)).then((u) => unsubs.push(u));
    listen<UpdateDownloadProgress>("update:download-progress", (ev) => {
      setUpdateProgress(ev.payload);
    }).then((u) => unsubs.push(u));
    return () => unsubs.forEach((u) => u());
  }, [refreshData, showToast]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const updateSettings = useCallback(async (next: AppSettings) => {
    setSettings(next);
    try {
      await api.saveSettings(next);
    } catch (e) {
      showToast(String(e));
    }
  }, [showToast]);

  // ---------------- 更新下载、取消、安装与跳过操作 ----------------
  const handleStartUpdateDownload = async () => {
    if (!updateInfo?.assetUrl || !updateInfo.assetName) {
      showToast("未找到适配的 Windows 安装包，请前往 GitHub 手动下载");
      return;
    }
    setUpdateDownloadState("downloading");
    setUpdateDownloadError(null);
    setUpdateDownloadResult(null);
    setUpdateProgress({
      downloadedBytes: 0,
      totalBytes: updateInfo.assetSize,
      percent: 0,
      speedBytesPerSec: 0,
      stage: "downloading"
    });
    try {
      const result = await api.downloadUpdate(
        updateInfo.assetUrl,
        updateInfo.assetName,
        updateInfo.assetSha256
      );
      setUpdateDownloadResult(result);
      setUpdateDownloadState("downloaded");
      setUpdateModalOpen(true);
      showToast(`序邮 v${updateInfo.latestVersion} 已下载完成，点击即可安装升级`);
    } catch (e) {
      const msg = String(e);
      if (msg.includes("已取消")) {
        setUpdateDownloadState("idle");
        setUpdateProgress(null);
        showToast("已取消更新下载");
      } else {
        setUpdateDownloadState("error");
        setUpdateDownloadError(msg);
      }
    }
  };

  const handleCancelUpdateDownload = async () => {
    try {
      await api.cancelUpdateDownload();
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateDownloadResult?.filePath) return;
    try {
      await api.installUpdate(updateDownloadResult.filePath);
    } catch (e) {
      setUpdateDownloadState("error");
      setUpdateDownloadError(String(e));
      showToast(String(e));
    }
  };

  const handleSkipUpdateVersion = (version: string) => {
    updateSettings({ ...settings, skippedUpdateVersion: version });
    setUpdateModalOpen(false);
    showToast(`已跳过 v${version} 的启动提醒，可随时在「设置 → 关于与更新」重新检查`);
  };

  const handleOpenReleasePage = async (url?: string) => {
    try {
      await api.openReleasePage(url);
    } catch (e) {
      showToast(String(e));
    }
  };

  // 规则优先的邮件聚合：命中某封邮件设定的自定义规则则归组，其余按默认会话开关展示
  const displayItems = useMemo(
    () => aggregateEmails(emails, settings.threadMode, settings.aggregationRules),
    [emails, settings.threadMode, settings.aggregationRules]
  );

  const openAggregationModal = (sourceEmail: EmailRecord, editingRule: AggregationRule | null = null) => {
    setAggModalState({ open: true, sourceEmail, editingRule });
  };

  const handleSaveAggregationRule = (rule: AggregationRule) => {
    const exists = settings.aggregationRules.some((r) => r.id === rule.id);
    const nextRules = exists
      ? settings.aggregationRules.map((r) => (r.id === rule.id ? rule : r))
      : [rule, ...settings.aggregationRules];
    updateSettings({ ...settings, aggregationRules: nextRules });
    setAggModalState({ open: false, sourceEmail: null, editingRule: null });
    showToast(exists ? `已更新聚合规则「${rule.name}」` : `已为匹配邮件应用聚合「${rule.name}」`);
  };

  const handleDeleteAggregationRule = (ruleId: string) => {
    const target = settings.aggregationRules.find((r) => r.id === ruleId);
    updateSettings({
      ...settings,
      aggregationRules: settings.aggregationRules.filter((r) => r.id !== ruleId)
    });
    setAggModalState({ open: false, sourceEmail: null, editingRule: null });
    if (target) showToast(`已移除聚合规则「${target.name}」`);
  };

  // ---------------- 附件交互：打开 / 在文件夹中显示 / 另存为 ----------------
  const handleOpenAttachment = async (att: AttachmentMeta) => {
    try {
      await api.openAttachment(att.id);
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleRevealAttachment = async (att: AttachmentMeta) => {
    try {
      await api.revealAttachment(att.id);
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleSaveAttachmentAs = async (att: AttachmentMeta) => {
    try {
      if (!isTauri) return showToast("仅在桌面端支持系统另存为对话框");
      const dest = await saveDialog({ defaultPath: att.filename });
      if (!dest) return;
      await api.saveAttachmentAs(att.id, dest);
      showToast(`已保存附件至：${dest}`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).then(() => showToast(`已复制${label}`)).catch(() => {});
  };

  // ---------------- 右键上下文菜单生成器 ----------------
  const openEmailContextMenu = (e: React.MouseEvent, mail: EmailRecord, matchedRule?: AggregationRule) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedEmailId(mail.id);

    const aggItems: ContextMenuEntry[] = matchedRule
      ? [
          {
            label: `编辑聚合规则「${matchedRule.name}」…`,
            icon: <Layers size={14} />,
            onClick: () => openAggregationModal(mail, matchedRule)
          },
          {
            label: `取消此聚合规则（${matchedRule.name}）`,
            icon: <X size={14} />,
            onClick: () => handleDeleteAggregationRule(matchedRule.id)
          },
          {
            label: "基于此邮件新建聚合规则…",
            icon: <Layers size={14} />,
            onClick: () => openAggregationModal(mail, null)
          }
        ]
      : [
          {
            label: "设定聚合规则（发件人 / 主题 / 正文）…",
            icon: <Layers size={14} />,
            onClick: () => openAggregationModal(mail, null)
          }
        ];

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "回复",
          icon: <Reply size={14} />,
          onClick: () => {
            setComposerInit({
              accountId: mail.accountId,
              toAddr: mail.senderEmail,
              subject: mail.subject.startsWith("Re:") ? mail.subject : `Re: ${mail.subject}`,
              inReplyTo: mail.messageId ?? undefined,
              referencesHeader: mail.referencesHeader ?? mail.messageId ?? undefined
            });
            setComposerOpen(true);
          }
        },
        {
          label: "转发",
          icon: <Forward size={14} />,
          onClick: () => {
            setComposerInit({
              accountId: mail.accountId,
              toAddr: "",
              subject: mail.subject.startsWith("Fwd:") ? mail.subject : `Fwd: ${mail.subject}`,
              bodyText: `\n\n--- 转发邮件 ---\n发件人：${mail.senderName} <${mail.senderEmail}>\n主题：${mail.subject}\n\n${mail.bodyText}`
            });
            setComposerOpen(true);
          }
        },
        { type: "divider" },
        {
          label: mail.isUnread ? "标记为已读" : "标记为未读",
          icon: mail.isUnread ? <MailOpen size={14} /> : <Mail size={14} />,
          shortcut: "U",
          onClick: () => handleFlag(mail, "unread", !mail.isUnread)
        },
        {
          label: mail.isStarred ? "取消星标" : "添加星标",
          icon: <Star size={14} fill={mail.isStarred ? "var(--star)" : "none"} color={mail.isStarred ? "var(--star)" : "currentColor"} />,
          shortcut: "S",
          onClick: () => handleFlag(mail, "starred", !mail.isStarred)
        },
        {
          label: mail.folder === "archive" ? "移回收件箱" : "归档邮件",
          icon: <Archive size={14} />,
          shortcut: "E",
          onClick: () => handleMove(mail, mail.folder === "archive" ? "inbox" : "archive", mail.folder === "archive" ? "移回收件箱" : "归档")
        },
        { type: "divider" },
        ...aggItems,
        {
          label: "按发件人建过滤规则",
          icon: <Filter size={14} />,
          onClick: () => {
            setPrefillRuleSender(mail.senderEmail);
            setSettingsTab("rules");
            setSettingsOpen(true);
          }
        },
        {
          label: "复制发件人邮箱",
          icon: <Copy size={14} />,
          onClick: () => copyText(mail.senderEmail, "发件人邮箱")
        },
        {
          label: "复制邮件主题",
          icon: <Copy size={14} />,
          onClick: () => copyText(mail.subject, "邮件主题")
        },
        { type: "divider" },
        mail.folder === "trash"
          ? {
              label: "彻底删除（不可恢复）",
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: async () => {
                await api.deleteEmailPermanent(mail.id);
                await refreshData();
                showToast("已彻底删除邮件");
              }
            }
          : {
              label: "移入废纸篓",
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: () => handleMove(mail, "trash", "移入废纸篓")
            }
      ]
    });
  };

  const openAttachmentContextMenu = (e: React.MouseEvent, att: AttachmentMeta) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "打开附件", icon: <ExternalLink size={14} />, onClick: () => handleOpenAttachment(att) },
        { label: "另存为…", icon: <Download size={14} />, onClick: () => handleSaveAttachmentAs(att) },
        { label: "在文件夹中显示", icon: <FolderOpen size={14} />, onClick: () => handleRevealAttachment(att) },
        { type: "divider" },
        { label: "复制文件名", icon: <Copy size={14} />, onClick: () => copyText(att.filename, "文件名") }
      ]
    });
  };

  const openFolderContextMenu = (e: React.MouseEvent, folderId: string, label: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: `将「${label}」全部标为已读`,
          icon: <MailOpen size={14} />,
          onClick: async () => {
            await api.markAllRead(selectedAccount === "all" ? undefined : selectedAccount, folderId);
            await refreshData();
            showToast(`已将「${label}」全部标为已读`);
          }
        },
        { label: "立即同步邮箱", icon: <RefreshCw size={14} />, onClick: handleSync }
      ]
    });
  };

  const activeThread = useMemo(() => {
    if (!selectedEmailId) return null;
    return displayItems.find((item) => item.thread.some((m) => m.id === selectedEmailId)) ?? displayItems[0] ?? null;
  }, [displayItems, selectedEmailId]);

  // 切换选中的聚合组时重置折叠记忆，确保始终按倒序默认第一封展开、其余收起
  useEffect(() => {
    setToggledThreadMsgIds(new Set());
  }, [activeThread?.key]);

  const toggleThreadMessage = (msgId: string) => {
    setToggledThreadMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const summary = await api.syncNow();
      await refreshData();
      if (summary.errors.length > 0) showToast(`同步完成但有 ${summary.errors.length} 个错误：${summary.errors[0]}`);
      else showToast(`已同步 ${summary.accountsSynced} 个账号，收到 ${summary.newMessages} 封新邮件`);
    } catch (e) {
      showToast(String(e));
    } finally {
      setSyncing(false);
    }
  };

  const handleSend = async (req: ComposeRequest) => {
    if (!req.accountId) return showToast("请先在设置中心添加邮箱账号");
    if (!req.toAddr) return showToast("请填写收件人地址");
    try {
      const created = await api.submitEmail(req);
      setComposerOpen(false);
      await refreshData();
      if (req.scheduledAt) {
        showToast("已加入「待发送」定时队列");
      } else {
        showToast(
          `正在发送…（${settings.undoSeconds} 秒内可撤销）`,
          "撤销发送",
          async () => {
            const restored = await api.cancelOutboxEmail(created.id);
            await refreshData();
            if (restored) {
              setComposerInit({
                accountId: restored.accountId,
                toAddr: restored.toAddr,
                ccAddr: restored.ccAddr,
                subject: restored.subject,
                bodyText: restored.bodyText
              });
              setComposerOpen(true);
              showToast("已撤销发送并恢复编辑");
            }
          },
          settings.undoSeconds * 1000
        );
      }
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleSaveDraft = async (req: ComposeRequest) => {
    if (!req.accountId) return showToast("请先添加邮箱账号");
    try {
      await api.saveDraft(req);
      setComposerOpen(false);
      await refreshData();
      showToast("已保存至本地草稿箱");
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleQuickReply = async () => {
    if (!activeThread || !quickReply.trim()) return;
    const latest = activeThread.primary;
    // 快速回复同步自动附带当前发件账号的默认个人签名（专属优先、其次全邮箱通用）
    const defaultSig = resolveDefaultSignature(settings.signatures ?? [], latest.accountId);
    const body = defaultSig
      ? replaceSignatureInBody(quickReply.trim(), "", formatSignatureBlock(defaultSig.content))
      : quickReply.trim();
    setQuickReply("");
    await handleSend({
      accountId: latest.accountId,
      toAddr: latest.senderEmail,
      subject: latest.subject.startsWith("Re:") ? latest.subject : `Re: ${latest.subject}`,
      bodyText: body,
      inReplyTo: latest.messageId ?? undefined,
      referencesHeader: latest.referencesHeader ?? latest.messageId ?? undefined,
      attachmentPaths: []
    });
  };

  const handleFlag = async (mail: EmailRecord, field: "unread" | "starred", value: boolean) => {
    await api.setEmailFlag(mail.id, field, value);
    await refreshData();
  };

  const handleMove = async (mail: EmailRecord, target: string, label: string) => {
    const prev = mail.folder;
    await api.moveEmail(mail.id, target);
    await refreshData();
    showToast(`已${label}`, "撤销", async () => {
      await api.moveEmail(mail.id, prev);
      await refreshData();
    });
  };

  // 全局键盘快捷键（仅无修饰键且无弹窗/非输入状态下触发单键，绝不抢占 Ctrl+C 等系统常用快捷键）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        setPaletteOpen(false);
        setSettingsOpen(false);
        setUpdateModalOpen(false);
        return;
      }
      // 携带 Ctrl / Meta / Alt 修饰键时一律放行给系统（保障 Ctrl+C / Ctrl+V / Ctrl+A / Ctrl+F 等原生行为）
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // 有弹窗打开时不触发背后主界面的单字母快捷键
      if (composerOpen || settingsOpen || paletteOpen || updateModalOpen || aggModalState.open) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const tag = (activeEl?.tagName || "").toLowerCase();
      if (["input", "textarea", "select"].includes(tag) || activeEl?.isContentEditable) return;

      const k = e.key.toLowerCase();
      if (k === "c") {
        setComposerInit(selectedAccount !== "all" ? { accountId: selectedAccount } : null);
        setComposerOpen(true);
      } else if (k === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (k === "j" && displayItems.length) {
        const idx = displayItems.findIndex((x) => x.primary.id === activeThread?.primary.id);
        const next = displayItems[Math.min(displayItems.length - 1, idx + 1)].primary;
        setSelectedEmailId(next.id);
        if (next.isUnread) handleFlag(next, "unread", false);
      } else if (k === "k" && displayItems.length) {
        const idx = displayItems.findIndex((x) => x.primary.id === activeThread?.primary.id);
        const prev = displayItems[Math.max(0, idx - 1)].primary;
        setSelectedEmailId(prev.id);
        if (prev.isUnread) handleFlag(prev, "unread", false);
      } else if (k === "s" && activeThread) {
        handleFlag(activeThread.primary, "starred", !activeThread.primary.isStarred);
      } else if (k === "e" && activeThread) {
        handleMove(activeThread.primary, "archive", "归档");
      } else if (k === "u" && activeThread) {
        handleFlag(activeThread.primary, "unread", !activeThread.primary.isUnread);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [displayItems, activeThread, composerOpen, settingsOpen, paletteOpen, updateModalOpen, aggModalState.open, selectedAccount]);

  // 拖拽调整中栏列表宽度（严格对齐 4px 网格；拖拽期间禁用阅读区 iframe 事件防止拖过边界失效）
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = listWidth;
    document.documentElement.dataset.resizing = "true";
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(520, Math.max(280, Math.round((startW + (ev.clientX - startX)) / 4) * 4));
      setListWidth(next);
    };
    const onUp = () => {
      delete document.documentElement.dataset.resizing;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  };

  // 标题栏鼠标按下：非交互区单击启动原生 Win32 拖拽（最大化态拖动超过阈值自动还原），双击切换最大化/还原
  const handleTitlebarMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!isTauri || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, a, [role='button'], [data-no-drag]")) {
      return;
    }
    e.preventDefault();
    if (e.detail === 2) {
      api.toggleWindowMaximize().then(setIsMaximized).catch(() => {});
      return;
    }
    if (!isMaximized) {
      api.startWindowDrag().catch(() => {});
      return;
    }
    // 最大化状态下等待超过 5px 位移后再还原并跟手拖动，避免影响双击标题栏还原
    const startX = e.clientX;
    const startY = e.clientY;
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
    };
    const onMove = (ev: MouseEvent) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 5) {
        cleanup();
        api.startWindowDrag().catch(() => {});
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  };

  // Win10 非最大化模式下从可见圆角边框发起原生 Win32 8 方向缩放
  const beginWin10Resize =
    (dir: "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest") =>
    (e: React.MouseEvent) => {
      if (!isTauri || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      api.startWindowResize(dir).catch(() => {});
    };

  const activeAccountObj = selectedAccount === "all" ? null : accounts.find((a) => a.id === selectedAccount) ?? null;
  const folderTitle = activeTag
    ? `标签：${activeTag}`
    : FOLDERS.find((f) => f.id === folder)?.label ?? "收件箱";
  const enabledAggRuleCount = settings.aggregationRules.filter((r) => r.enabled).length;
  const showSupportPane = sizeClass === "xl" || supportOpen;

  return (
    <>
    <div
      ref={shellRef}
      className="app-shell"
      onClick={() => {
        setAccMenuOpen(false);
      }}
      onContextMenu={(e) => {
        // 仅在输入框/文本域保留系统复制粘贴菜单，其余界面屏蔽生硬的浏览器默认右键菜单
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
        }
      }}
    >
      {showGrid && (
        <div className="grid-overlay" aria-hidden="true">
          {Array.from({ length: 24 }, (_, i) => (
            <div key={i} className="grid-col-guide" data-col={i + 1} />
          ))}
        </div>
      )}

      {/* ==================== 40px 融合式无边框标题栏 ==================== */}
      {/* 移除 data-tauri-drag-region 避免触发 tao 内部拖拽锁死，改由原生 Win32 WM_SYSCOMMAND 统一接管 */}
      <header className="titlebar" onMouseDown={handleTitlebarMouseDown}>
        <div className="flex items-center gap-2 min-w-0">
          <button
            className="icon-btn"
            title="切换侧栏 / 64px 窄轨"
            onClick={() => (sizeClass === "c" ? setDrawerOpen((v) => !v) : setSidebarRail((v) => !v))}
          >
            <PanelLeft size={16} />
          </button>
          <div className="flex items-center gap-2 font-semibold text-[13px] whitespace-nowrap">
            <span className="brand-mark pointer-events-none">
              <OrdenLogoMark className="w-4 h-4" />
            </span>
            <span className="pointer-events-none">序邮</span>
            <span className="text-[11px] font-normal hidden sm:inline pointer-events-none" style={{ color: "var(--text-tertiary)" }}>OrdenMail</span>
          </div>
        </div>

        <div className="flex justify-center min-w-0 px-2">
          <button
            className="flex items-center gap-2 px-2.5 rounded-md w-full max-w-[440px] text-[12px]"
            style={{ height: 28, background: "var(--input-bg)", border: "1px solid var(--hairline)", color: "var(--text-tertiary)" }}
            onClick={() => setPaletteOpen(true)}
          >
            <Search size={14} />
            <span className="flex-1 text-left truncate">搜索邮件、发件人，或输入指令…</span>
            <kbd>Ctrl+K</kbd>
          </button>
        </div>

        <div className="flex items-center h-full gap-1">
          <div className="flex items-center gap-1 pr-1">
            {updateInfo?.hasUpdate && (
              <button
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[12px] font-medium"
                style={{
                  background: updateDownloadState === "downloaded" ? "var(--ok-soft)" : "var(--accent-soft)",
                  color: updateDownloadState === "downloaded" ? "var(--ok)" : "var(--accent)"
                }}
                title={`发现新版本 v${updateInfo.latestVersion}，点击查看更新详情`}
                onClick={() => setUpdateModalOpen(true)}
              >
                <ArrowUpCircle size={13} />
                <span className="hidden md:inline">
                  {updateDownloadState === "downloading"
                    ? `下载中 ${Math.round(updateProgress?.percent ?? 0)}%`
                    : updateDownloadState === "downloaded"
                      ? `安装 v${updateInfo.latestVersion}`
                      : `新版本 v${updateInfo.latestVersion}`}
                </span>
              </button>
            )}
            <button
              className="inline-flex items-center gap-1.5 h-7 px-2 rounded-full text-[12px]"
              style={{ color: "var(--text-secondary)" }}
              title="立即查收全部邮箱"
              onClick={handleSync}
            >
              {syncing ? (
                <RefreshCw size={13} className="animate-spin" style={{ color: "var(--accent)" }} />
              ) : (
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--ok)", boxShadow: "0 0 0 3px var(--ok-soft)" }} />
              )}
              <span className="hidden md:inline">{syncing ? "查收中…" : "刚刚同步"}</span>
            </button>
            <button
              className={`icon-btn ${supportOpen ? "active" : ""}`}
              title="展开 / 收起辅助栏"
              onClick={() => setSupportOpen((v) => !v)}
            >
              <PanelRight size={16} />
            </button>
            <button
              className="icon-btn"
              title="切换浅色 / 深色"
              onClick={() => updateSettings({ ...settings, theme: settings.theme === "dark" ? "light" : "dark" })}
            >
              {settings.theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button className="icon-btn" title="设置中心" onClick={() => { setSettingsTab("accounts"); setSettingsOpen(true); }}>
              <Settings size={16} />
            </button>
          </div>
          <div className="flex h-full">
            <button className="win-btn" title="最小化" onClick={() => void api.minimizeWindow()}>
              <Minus size={13} />
            </button>
            <button
              className="win-btn"
              title={isMaximized ? "向下还原" : "最大化"}
              onClick={() => void api.toggleWindowMaximize().then(setIsMaximized)}
            >
              <Square size={11} />
            </button>
            <button className="win-btn close" title="关闭（依据设置最小化到托盘）" onClick={() => void api.closeWindow()}>
              <X size={13} />
            </button>
          </div>
        </div>
      </header>

      {/* ==================== 多栏自适应工作区 ==================== */}
      <div className="flex flex-1 min-h-0 relative">
        <aside className={`sidebar ${sidebarRail ? "rail" : ""} ${drawerOpen ? "drawer-open" : ""}`}>
          {/* 「全部收件箱」账号聚合切换器（显示叠层图标） */}
          <div className="relative w-full flex justify-center">
            <button
              className="account-trigger w-full flex items-center gap-2 p-1.5 rounded-lg text-left"
              style={{ background: "var(--hover-bg)" }}
              onClick={(e) => { e.stopPropagation(); setAccMenuOpen((v) => !v); }}
              title="全部收件箱 / 切换账号"
            >
              <div
                className="w-7 h-7 rounded-md grid place-items-center text-white font-semibold shrink-0"
                style={{ background: activeAccountObj ? activeAccountObj.color : "var(--brand-grad)" }}
              >
                {activeAccountObj ? activeAccountObj.badge : <AllInboxIcon className="w-4 h-4" />}
              </div>
              <div className="hide-rail flex-1 min-w-0">
                <div className="text-[12px] font-semibold truncate">{activeAccountObj ? activeAccountObj.name : "全部收件箱"}</div>
                <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>
                  {activeAccountObj ? activeAccountObj.email : `已聚合 ${accounts.length} 个邮箱`}
                </div>
              </div>
              <ChevronDown size={14} className="hide-rail shrink-0" style={{ color: "var(--text-tertiary)" }} />
            </button>
            {accMenuOpen && (
              <div
                className="flyout flex flex-col gap-0.5 p-1"
                style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, minWidth: 224, borderRadius: "var(--radius-card)", zIndex: 40 }}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  className={`nav-item ${selectedAccount === "all" ? "active" : ""}`}
                  onClick={() => { setSelectedAccount("all"); setAccMenuOpen(false); }}
                >
                  <AllInboxIcon className="w-4 h-4" />
                  <span className="flex-1">全部收件箱（统一视图）</span>
                </button>
                <div style={{ height: 1, background: "var(--hairline)", margin: "4px 6px" }} />
                {accounts.map((a) => (
                  <button
                    key={a.id}
                    className={`nav-item ${selectedAccount === a.id ? "active" : ""}`}
                    onClick={() => { setSelectedAccount(a.id); setAccMenuOpen(false); }}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: a.color }} />
                    <span className="flex-1 truncate">{a.name}</span>
                  </button>
                ))}
                <div style={{ height: 1, background: "var(--hairline)", margin: "4px 6px" }} />
                <button className="nav-item" onClick={() => { setAccMenuOpen(false); setSettingsTab("accounts"); setSettingsOpen(true); }}>
                  + 添加 QQ / 163 / Gmail / 自建…
                </button>
              </div>
            )}
          </div>

          <button
            className="compose-btn btn-primary w-full"
            onClick={() => {
              setComposerInit(selectedAccount !== "all" ? { accountId: selectedAccount } : null);
              setComposerOpen(true);
            }}
          >
            <PenLine size={16} />
            <span className="hide-rail flex-1 text-left">撰写邮件</span>
            <kbd className="hide-rail" style={{ background: "rgba(255,255,255,0.2)", color: "#fff", borderColor: "rgba(255,255,255,0.25)" }}>C</kbd>
          </button>

          <nav className="nav-scroll flex-1 min-h-0 scroll-area w-full flex flex-col gap-0.5">
            {FOLDERS.map(({ id, label, icon: Icon }) => {
              const badge = id === "inbox" ? counts.inboxUnread : id === "starred" ? counts.starred : id === "scheduled" ? counts.scheduled : id === "drafts" ? counts.drafts : 0;
              return (
                <button
                  key={id}
                  className={`nav-item ${!activeTag && folder === id ? "active" : ""}`}
                  title={label}
                  onClick={() => { setFolder(id); setActiveTag(null); setDrawerOpen(false); setMobileView("list"); }}
                  onContextMenu={(e) => openFolderContextMenu(e, id, label)}
                >
                  <Icon size={16} />
                  <span className="hide-rail flex-1 truncate">{label}</span>
                  {badge > 0 && (
                    <span className={`nav-count ${id === "inbox" ? "primary" : id === "scheduled" ? "sched" : ""}`}>{badge}</span>
                  )}
                </button>
              );
            })}
            <div className="hide-rail px-2.5 pt-3 pb-1 text-[11px] font-semibold" style={{ color: "var(--text-tertiary)" }}>标签</div>
            {TAGS.map((t) => (
              <button
                key={t.id}
                className={`nav-item ${activeTag === t.id ? "active" : ""}`}
                title={t.id}
                onClick={() => { setActiveTag(t.id); setDrawerOpen(false); setMobileView("list"); }}
              >
                <span className="w-2 h-2 rounded-sm mx-1 shrink-0" style={{ background: t.color }} />
                <span className="hide-rail flex-1 truncate">{t.id}</span>
              </button>
            ))}
          </nav>

          <div className="w-full pt-2 flex flex-col gap-1" style={{ borderTop: "1px solid var(--hairline)" }}>
            <button className="nav-item" title="本地过滤规则" onClick={() => { setSettingsTab("rules"); setSettingsOpen(true); }}>
              <Filter size={16} />
              <span className="hide-rail flex-1 truncate">过滤规则</span>
            </button>
            <button className="nav-item" title="设置中心" onClick={() => { setSettingsTab("accounts"); setSettingsOpen(true); }}>
              <Settings size={16} />
              <span className="hide-rail flex-1 truncate">设置中心</span>
            </button>
          </div>
        </aside>

        {/* 中栏：邮件列表 */}
        <section className="list-pane" style={{ width: sizeClass === "e" ? 320 : listWidth }}>
          <div className="p-3 pb-2.5 flex flex-col gap-2 shrink-0" style={{ borderBottom: "1px solid var(--hairline)" }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="text-[18px] leading-6 font-semibold truncate">{folderTitle}</span>
                <span className="text-[11px] shrink-0 truncate" style={{ color: "var(--text-tertiary)" }}>
                  {enabledAggRuleCount > 0 ? `${enabledAggRuleCount} 条聚合规则` : settings.threadMode ? "会话视图" : "平铺视图"}
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                <button
                  className={`icon-btn ${enabledAggRuleCount > 0 ? "active" : ""}`}
                  title="管理邮件聚合规则（也可直接在某封邮件上右键设定）"
                  onClick={() => {
                    setSettingsTab("aggregation");
                    setSettingsOpen(true);
                  }}
                >
                  <Layers size={15} />
                </button>
                <button
                  className="icon-btn"
                  title="全部标为已读"
                  onClick={async () => {
                    await api.markAllRead(selectedAccount === "all" ? undefined : selectedAccount, folder);
                    await refreshData();
                    showToast("已全部标记为已读");
                  }}
                >
                  <Mail size={15} />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 h-8 px-2.5 rounded-md" style={{ background: "var(--input-bg)", border: "1px solid var(--hairline)" }}>
              <Search size={14} style={{ color: "var(--text-tertiary)" }} />
              <input
                ref={searchInputRef}
                className="flex-1 bg-transparent text-[12px] min-w-0"
                placeholder="全文检索（FTS5 支持中文子串）…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && <button onClick={() => setSearchQuery("")}><X size={13} /></button>}
            </div>

            <div className="flex gap-1.5 overflow-x-auto">
              {(["all:全部", "unread:未读", "starred:重要", "attachment:含附件"] as const).map((pair) => {
                const [val, label] = pair.split(":") as [typeof filterChip, string];
                return (
                  <button key={val} className={`chip ${filterChip === val ? "active" : ""}`} onClick={() => setFilterChip(val)}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 min-h-0 scroll-area px-1.5 py-1 flex flex-col">
            {accounts.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
                <div className="w-12 h-12 rounded-xl grid place-items-center" style={{ background: "var(--brand-grad)", color: "#fff" }}>
                  <AllInboxIcon className="w-6 h-6" />
                </div>
                <div className="font-semibold text-[14px]">欢迎使用序邮 OrdenMail</div>
                <div className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>添加 QQ / 163 / Gmail / 自建邮箱，或一键加载演示数据体验全部功能</div>
                <div className="flex gap-2 pt-1">
                  <button className="btn-primary" style={{ height: 32 }} onClick={() => { setSettingsTab("accounts"); setSettingsOpen(true); }}>添加账号</button>
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      await api.seedDemoData();
                      await refreshData();
                      showToast("已加载演示数据");
                    }}
                  >
                    体验演示数据
                  </button>
                </div>
              </div>
            ) : displayItems.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[13px]" style={{ color: "var(--text-tertiary)" }}>
                <Folder size={28} />
                <span>当前视图暂无邮件</span>
              </div>
            ) : (
              displayItems.map(({ key, matchedRule, primary, thread }) => {
                const isSel = activeThread?.key === key;
                const anyUnread = thread.some((t) => t.isUnread);
                const hasAttachment = thread.some((t) => t.attachments.length > 0);
                const isGrouped = Boolean(matchedRule) || thread.length > 1;
                // 聚合邮件将聚合名称作为第 1 行主标题；第 2 行按聚合维度补充发件人或最新主题
                const line1Title = matchedRule ? matchedRule.name : primary.senderName;
                const line2Subtitle = matchedRule
                  ? matchedRule.matchField === "sender"
                    ? primary.subject
                    : primary.senderName && primary.senderName !== matchedRule.name
                      ? primary.senderName
                      : primary.subject
                  : primary.subject;
                const snippetText = cleanSnippet(primary.snippet, primary.bodyText, primary.bodyHtml);
                const line3Preview = primary.scheduledAt
                  ? `[定时] ${snippetText || primary.subject}`
                  : snippetText || primary.subject;
                const countLabel = thread.length > 99 ? "99+" : String(thread.length);
                const avatarText = (line1Title.trim().charAt(0) || primary.senderName.trim().charAt(0) || "邮").toUpperCase();
                const avatarBg = pickAvatarColor(line1Title || primary.senderEmail);

                return (
                  <article
                    key={key}
                    className={`mail-item ${isSel ? "selected" : ""}`}
                    onClick={() => {
                      setSelectedEmailId(primary.id);
                      if (primary.isUnread) handleFlag(primary, "unread", false);
                      if (sizeClass === "m" || sizeClass === "c") setMobileView("detail");
                    }}
                    onContextMenu={(e) => openEmailContextMenu(e, primary, matchedRule)}
                  >
                    {/* 左侧圆形头像（聚合邮件底部呈现叠层圆弧，保持简洁无角标小点） */}
                    <div
                      className={`mail-avatar ${isGrouped ? "stacked" : ""}`}
                      style={{ background: avatarBg }}
                      title={matchedRule ? `按${AGG_FIELD_LABELS[matchedRule.matchField]}聚合：${matchedRule.name}` : primary.senderName}
                    >
                      {avatarText}
                    </div>

                    {/* 右侧严格三行紧凑信息：第 1 行(未读圆点+主标题) / 第 2 行(副标题+计数+附件) / 第 3 行(单行摘要+时间) */}
                    <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
                      <div className="flex items-center gap-1.5 min-w-0 h-[19px]">
                        {anyUnread && (
                          <span
                            className="shrink-0 rounded-full"
                            style={{ width: 7, height: 7, background: "#ef4444" }}
                            title="未读邮件"
                          />
                        )}
                        <span
                          className={`flex-1 truncate text-[13px] leading-[19px] ${anyUnread ? "font-bold" : "font-medium"}`}
                          style={{ color: "var(--text-primary)" }}
                        >
                          {line1Title}
                        </span>
                        {primary.isStarred && (
                          <Star size={12} fill="var(--star)" color="var(--star)" className="shrink-0" />
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 min-w-0 h-[19px]">
                        <span
                          className={`flex-1 truncate text-[12px] leading-[19px] ${anyUnread ? "font-semibold" : "font-normal"}`}
                          style={{ color: anyUnread ? "var(--text-primary)" : "var(--text-secondary)" }}
                        >
                          {line2Subtitle}
                        </span>
                        {thread.length > 1 && (
                          <span className="mail-count-badge" title={`共聚合 ${thread.length} 封邮件`}>
                            {countLabel}
                          </span>
                        )}
                        {hasAttachment && (
                          <Paperclip size={12} style={{ color: "#e68a3e" }} className="shrink-0" />
                        )}
                      </div>

                      <div className="flex items-center gap-2 min-w-0 h-[18px]">
                        <span
                          className="flex-1 truncate text-[12px] leading-[18px]"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {line3Preview}
                        </span>
                        <span
                          className="mail-time text-[11px] leading-[18px] shrink-0"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {formatRelTime(primary.dateTs)}
                        </span>
                      </div>
                    </div>

                    <div className="hover-actions" onClick={(e) => e.stopPropagation()}>
                      <button className="icon-btn" style={{ width: 24, height: 24 }} title="归档 (E)" onClick={() => handleMove(primary, "archive", "归档")}><Archive size={13} /></button>
                      <button className="icon-btn" style={{ width: 24, height: 24 }} title="标星 (S)" onClick={() => handleFlag(primary, "starred", !primary.isStarred)}><Star size={13} fill={primary.isStarred ? "var(--star)" : "none"} color={primary.isStarred ? "var(--star)" : "currentColor"} /></button>
                      <button className="icon-btn danger" style={{ width: 24, height: 24 }} title="删除" onClick={() => handleMove(primary, "trash", "移入废纸篓")}><Trash2 size={13} /></button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>

        {sizeClass !== "m" && sizeClass !== "c" && (
          <div
            style={{ width: 6, margin: "0 -3px", cursor: "col-resize", zIndex: 12, position: "relative" }}
            title="左右拖拽调整邮件列表宽度"
            onMouseDown={startResize}
          >
            <div style={{ position: "absolute", top: 0, bottom: 0, left: 2, width: 1, background: "var(--hairline)" }} />
          </div>
        )}

        {/* 右栏：安全沙箱阅读区 */}
        <main className="reader-pane flex-1 min-w-0 min-h-0 p-3 flex flex-col">
          <div className="card-surface flex-1 min-h-0 flex flex-col overflow-hidden">
            {!activeThread ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-[13px]" style={{ color: "var(--text-tertiary)" }}>
                <AllInboxIcon className="w-8 h-8 opacity-40" />
                <span>选择左侧邮件开始阅读，或按 <kbd>C</kbd> 撰写新邮件</span>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between px-4 shrink-0" style={{ height: 48, borderBottom: "1px solid var(--hairline)" }}>
                  <div className="flex items-center gap-1">
                    {(sizeClass === "m" || sizeClass === "c") && (
                      <button className="btn-secondary" style={{ height: 28, padding: "0 8px" }} onClick={() => setMobileView("list")}>
                        <ChevronLeft size={14} />返回
                      </button>
                    )}
                    <button className="btn-secondary" style={{ height: 28, padding: "0 10px", border: 0 }} onClick={() => handleMove(activeThread.primary, "archive", "归档")}>
                      <Archive size={14} />归档
                    </button>
                    <button className="btn-secondary" style={{ height: 28, padding: "0 10px", border: 0 }} onClick={() => handleMove(activeThread.primary, "trash", "移入废纸篓")}>
                      <Trash2 size={14} />删除
                    </button>
                    <button className="icon-btn" title="切换已读/未读 (U)" onClick={() => handleFlag(activeThread.primary, "unread", !activeThread.primary.isUnread)}>
                      <Mail size={14} />
                    </button>
                    <button className="icon-btn" title="标星 (S)" onClick={() => handleFlag(activeThread.primary, "starred", !activeThread.primary.isStarred)}>
                      <Star size={14} fill={activeThread.primary.isStarred ? "var(--star)" : "none"} color={activeThread.primary.isStarred ? "var(--star)" : "currentColor"} />
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      className="btn-secondary"
                      style={{ height: 28, padding: "0 10px" }}
                      title="针对当前邮件按发件人、主题或正文设定聚合规则"
                      onClick={() => openAggregationModal(activeThread.primary, activeThread.matchedRule ?? null)}
                    >
                      <Layers size={14} />
                      <span>{activeThread.matchedRule ? "编辑聚合" : "设定聚合"}</span>
                    </button>
                    <button
                      className="btn-secondary"
                      style={{ height: 28, background: "var(--accent-soft)", color: "var(--accent-text)", border: 0, fontWeight: 600 }}
                      onClick={() => {
                        const m = activeThread.primary;
                        setComposerInit({
                          accountId: m.accountId,
                          toAddr: m.senderEmail,
                          subject: m.subject.startsWith("Re:") ? m.subject : `Re: ${m.subject}`,
                          inReplyTo: m.messageId ?? undefined,
                          referencesHeader: m.referencesHeader ?? m.messageId ?? undefined
                        });
                        setComposerOpen(true);
                      }}
                    >
                      <Reply size={14} />回复
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 scroll-area p-5">
                  <div className="max-w-[920px] mx-auto flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                      <h1 className="text-[20px] leading-7 font-semibold">
                        {activeThread.matchedRule ? activeThread.matchedRule.name : activeThread.primary.subject}
                      </h1>
                      <div className="flex items-center gap-2 flex-wrap">
                        {activeThread.matchedRule && (
                          <button
                            type="button"
                            className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                            style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
                            title="点击编辑此邮件聚合规则"
                            onClick={() => openAggregationModal(activeThread.primary, activeThread.matchedRule!)}
                          >
                            按{AGG_FIELD_LABELS[activeThread.matchedRule.matchField]}聚合 · 最新：{activeThread.primary.subject}
                          </button>
                        )}
                        {activeThread.thread.length > 1 && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: "var(--hover-bg)", border: "1px solid var(--hairline)" }}>
                            已聚合 {activeThread.thread.length} 封往来
                          </span>
                        )}
                        {activeThread.primary.tags.map((t) => (
                          <span key={t} className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: "var(--hover-bg)", border: "1px solid var(--hairline)" }}>{t}</span>
                        ))}
                      </div>
                    </div>

                    {activeThread.primary.scheduledAt && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[12px]" style={{ background: "var(--warn-soft)", border: "1px solid var(--warn-border)", color: "var(--warn)" }}>
                        <span>定时发送：{new Date(activeThread.primary.scheduledAt * 1000).toLocaleString()}</span>
                        <div className="flex gap-2">
                          <button
                            className="btn-secondary"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={async () => {
                              const restored = await api.cancelOutboxEmail(activeThread.primary.id);
                              await refreshData();
                              if (restored) {
                                setComposerInit({ accountId: restored.accountId, toAddr: restored.toAddr, subject: restored.subject, bodyText: restored.bodyText });
                                setComposerOpen(true);
                              }
                            }}
                          >
                            取消定时
                          </button>
                          <button
                            className="btn-secondary"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={async () => {
                              await api.sendScheduledNow(activeThread.primary.id);
                              showToast("已触发立即发送");
                              await refreshData();
                            }}
                          >
                            立即发送
                          </button>
                        </div>
                      </div>
                    )}

                    {settings.blockRemoteImages &&
                      activeThread.thread.some((m) => m.hasRemoteImages && !allowedRemoteIds.has(m.id)) && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[12px]" style={{ background: "var(--warn-soft)", border: "1px solid var(--warn-border)", color: "var(--warn)" }}>
                        <span>已拦截外部远程图片，防止发件方追踪你的阅读状态与 IP。</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            className="btn-secondary"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() =>
                              setAllowedRemoteIds((prev) => {
                                const next = new Set(prev);
                                activeThread.thread.forEach((m) => next.add(m.id));
                                return next;
                              })
                            }
                          >
                            仅加载本次
                          </button>
                          <button
                            className="btn-secondary"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() => {
                              updateSettings({ ...settings, blockRemoteImages: false });
                              showToast("已设为始终显示外部图片（可在设置中心随时恢复拦截）");
                            }}
                          >
                            始终显示
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-col gap-3">
                      {activeThread.thread.map((msg, idx) => {
                        // 聚合组已按时间倒序排列：默认第一封 (idx === 0) 展开，其余历史邮件收起；任意一封点击头部均可反复展开/收起
                        const defaultExpanded = idx === 0;
                        const expanded = toggledThreadMsgIds.has(msg.id) ? !defaultExpanded : defaultExpanded;
                        const canToggle = activeThread.thread.length > 1;
                        const acc = accounts.find((a) => a.id === msg.accountId);
                        const previewLine = cleanSnippet(msg.snippet, msg.bodyText, msg.bodyHtml);

                        if (!expanded) {
                          return (
                            <button
                              key={msg.id}
                              type="button"
                              title="点击展开此封邮件"
                              className="sub-card px-4 py-2.5 flex items-center gap-3 text-left transition-colors"
                              style={{ background: "var(--card-subtle)" }}
                              onClick={() => toggleThreadMessage(msg.id)}
                            >
                              <ChevronRight size={14} style={{ color: "var(--text-tertiary)" }} className="shrink-0" />
                              <div className="w-6 h-6 rounded-md grid place-items-center text-white text-[11px] font-semibold shrink-0" style={{ background: acc?.color || "#2558d9" }}>
                                {msg.senderName.charAt(0).toUpperCase()}
                              </div>
                              <span className="font-semibold text-[13px] shrink-0">{msg.senderName}</span>
                              <span className="flex-1 truncate text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                                {msg.subject !== activeThread.primary.subject ? `${msg.subject} — ${previewLine}` : previewLine}
                              </span>
                              <span className="text-[11px] shrink-0" style={{ color: "var(--text-tertiary)" }}>{formatRelTime(msg.dateTs)}</span>
                            </button>
                          );
                        }
                        const blockImg = settings.blockRemoteImages && !allowedRemoteIds.has(msg.id);
                        return (
                          <div key={msg.id} className="sub-card overflow-hidden">
                            <div
                              className={`px-4 py-3 flex items-center gap-3 ${canToggle ? "cursor-pointer select-none" : ""}`}
                              style={canToggle ? { borderBottom: "1px solid var(--hairline)" } : undefined}
                              title={canToggle ? "点击收起此封邮件" : undefined}
                              onClick={() => canToggle && toggleThreadMessage(msg.id)}
                            >
                              {canToggle && <ChevronDown size={14} style={{ color: "var(--text-tertiary)" }} className="shrink-0" />}
                              <div className="w-8 h-8 rounded-lg grid place-items-center text-white text-[12px] font-semibold shrink-0" style={{ background: acc?.color || "#2558d9" }}>
                                {msg.senderName.charAt(0).toUpperCase()}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-baseline gap-2 min-w-0">
                                  <span className="font-semibold text-[13px] shrink-0">{msg.senderName}</span>
                                  <span className="text-[12px] truncate" style={{ color: "var(--text-tertiary)" }}>&lt;{msg.senderEmail}&gt;</span>
                                </div>
                                <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>
                                  {msg.subject !== activeThread.primary.subject ? `${msg.subject} · ` : ""}发送至 {msg.toAddr || acc?.email}
                                </div>
                              </div>
                              <span className="text-[11px] shrink-0" style={{ color: "var(--text-tertiary)" }}>{formatRelTime(msg.dateTs)}</span>
                            </div>
                            <div className="px-5 py-4">
                              <EmailHtmlFrame
                                id={msg.id}
                                bodyHtml={msg.bodyHtml}
                                bodyText={msg.bodyText}
                                blockRemoteImages={blockImg}
                                dark={settings.theme === "dark"}
                              />
                              <div className="text-[11px] mt-2 inline-block px-2 py-0.5 rounded" style={{ background: "var(--hover-bg)", color: "var(--text-tertiary)" }}>
                                已在安全沙箱中渲染 · 脚本已禁用
                              </div>
                            </div>
                            {msg.attachments.length > 0 && (
                              <div className="px-5 pb-4 grid-24 compact-gap">
                                {msg.attachments.map((att) => (
                                  <button
                                    key={att.id}
                                    type="button"
                                    title="左键打开附件，右键另存为或在文件夹中显示"
                                    className="col-12 flex items-center gap-2.5 p-2 rounded-lg text-left transition-colors"
                                    style={{ background: "var(--card-subtle)", border: "1px solid var(--hairline)" }}
                                    onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--selected-ring)"; e.currentTarget.style.background = "var(--card-bg)"; }}
                                    onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--hairline)"; e.currentTarget.style.background = "var(--card-subtle)"; }}
                                    onClick={() => handleOpenAttachment(att)}
                                    onContextMenu={(e) => openAttachmentContextMenu(e, att)}
                                  >
                                    <div className="w-8 h-8 rounded-md grid place-items-center text-[10px] font-bold text-white shrink-0" style={{ background: "var(--accent-btn)" }}>
                                      {(att.filename.split(".").pop() || "FILE").slice(0, 3).toUpperCase()}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div className="text-[12px] font-semibold truncate">{att.filename}</div>
                                      <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>{formatBytes(att.sizeBytes)} · 点击打开</div>
                                    </div>
                                    <ExternalLink size={13} style={{ color: "var(--text-tertiary)" }} className="shrink-0" />
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 px-4 py-3 shrink-0" style={{ background: "var(--card-subtle)", borderTop: "1px solid var(--hairline)" }}>
                  <input
                    className="flex-1 h-9 px-3 rounded-lg text-[13px]"
                    style={{ background: "var(--card-bg)", border: "1px solid var(--hairline-strong)" }}
                    placeholder={`快速回复 ${activeThread.primary.senderName}…（回车发送，${settings.undoSeconds}s 内可撤销）`}
                    value={quickReply}
                    onChange={(e) => setQuickReply(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleQuickReply()}
                  />
                  <button className="btn-primary" onClick={handleQuickReply}>发送</button>
                </div>
              </>
            )}
          </div>
        </main>

        {/* 上下文辅助栏（发件人 + 快捷规则 + 风格与规范） */}
        {showSupportPane && activeThread && (
          <aside className={`support-pane ${sizeClass !== "xl" ? "drawer" : ""}`}>
            <div className="card-surface p-4 flex flex-col gap-3">
              <div className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>发件人</div>
              <div className="text-[13px] font-semibold">{activeThread.primary.senderName}</div>
              <div className="text-[12px] break-all" style={{ color: "var(--text-tertiary)" }}>{activeThread.primary.senderEmail}</div>
              <button
                className="btn-secondary justify-center"
                onClick={() => openAggregationModal(activeThread.primary, activeThread.matchedRule ?? null)}
              >
                {activeThread.matchedRule ? "编辑当前聚合规则" : "针对此邮件设定聚合"}
              </button>
              <button
                className="btn-secondary justify-center"
                onClick={() => {
                  setPrefillRuleSender(activeThread.primary.senderEmail);
                  setSettingsTab("rules");
                  setSettingsOpen(true);
                }}
              >
                按发件人建过滤规则
              </button>
            </div>
            <div className="card-surface p-4 flex flex-col gap-2 text-[12px]" style={{ color: "var(--text-secondary)" }}>
              <div className="font-semibold mb-1">布局与状态</div>
              <div className="flex justify-between"><span>当前风格</span><strong style={{ color: "var(--text-primary)" }}>{STYLES.find((s) => s.id === settings.style)?.name}</strong></div>
              <div className="flex justify-between"><span>M3 尺寸分级</span><strong style={{ color: "var(--text-primary)" }}>{sizeClass.toUpperCase()}</strong></div>
              <div className="flex justify-between"><span>聚合规则数</span><strong style={{ color: "var(--text-primary)" }}>{enabledAggRuleCount} 条生效</strong></div>
              <div className="flex justify-between"><span>撤销发送</span><strong style={{ color: "var(--text-primary)" }}>{settings.undoSeconds}s</strong></div>
            </div>
          </aside>
        )}
      </div>

      {/* 浮层组件 */}
      <Composer
        open={composerOpen}
        accounts={accounts}
        signatures={settings.signatures ?? []}
        undoSeconds={settings.undoSeconds}
        initial={composerInit}
        onClose={() => setComposerOpen(false)}
        onSend={handleSend}
        onSaveDraft={handleSaveDraft}
        onManageSignatures={() => {
          setSettingsTab("signatures");
          setSettingsOpen(true);
        }}
      />

      <CommandPalette
        open={paletteOpen}
        emails={emails}
        threadMode={settings.threadMode}
        onClose={() => setPaletteOpen(false)}
        onCompose={() => { setComposerInit(null); setComposerOpen(true); }}
        onToggleThread={() => updateSettings({ ...settings, threadMode: !settings.threadMode })}
        onToggleGrid={() => setShowGrid((v) => !v)}
        onSwitchStyle={(style) => updateSettings({ ...settings, style })}
        onNavigateFolder={(f) => { setFolder(f); setActiveTag(null); }}
        onSelectEmail={(m) => { setSelectedEmailId(m.id); setFolder(m.folder); }}
        onOpenSettings={(tab) => { setSettingsTab(tab); setSettingsOpen(true); }}
      />

      <AggregationRuleModal
        open={aggModalState.open}
        sourceEmail={aggModalState.sourceEmail}
        editingRule={aggModalState.editingRule}
        allEmails={emails}
        onClose={() => setAggModalState({ open: false, sourceEmail: null, editingRule: null })}
        onSave={handleSaveAggregationRule}
        onDelete={handleDeleteAggregationRule}
      />

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <UpdateModal
        open={updateModalOpen}
        updateInfo={updateInfo}
        downloadState={updateDownloadState}
        progress={updateProgress}
        downloadResult={updateDownloadResult}
        errorMsg={updateDownloadError}
        onClose={() => setUpdateModalOpen(false)}
        onStartDownload={handleStartUpdateDownload}
        onCancelDownload={handleCancelUpdateDownload}
        onInstallNow={handleInstallUpdate}
        onSkipVersion={handleSkipUpdateVersion}
        onOpenReleasePage={handleOpenReleasePage}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        prefillRuleSender={prefillRuleSender}
        accounts={accounts}
        rules={rules}
        settings={settings}
        showGrid={showGrid}
        winPlatform={winPlatform}
        appVersion={appVersion}
        checkingUpdate={checkingUpdate}
        updateInfo={updateInfo}
        lastCheckError={lastCheckError}
        onClose={() => { setSettingsOpen(false); setPrefillRuleSender(""); }}
        onRefreshAll={refreshData}
        onUpdateSettings={updateSettings}
        onToggleGrid={() => setShowGrid((v) => !v)}
        onCheckUpdate={() => void runUpdateCheck(false, settings.skippedUpdateVersion)}
        onOpenUpdateModal={() => {
          setSettingsOpen(false);
          setUpdateModalOpen(true);
        }}
        onOpenReleasePage={handleOpenReleasePage}
        onToast={(msg) => showToast(msg)}
      />

      {toast && (
        <div
          className="fixed left-1/2 -translate-x-1/2 bottom-5 flex items-center gap-3 px-4 py-2 rounded-lg text-[12px]"
          style={{
            background: settings.theme === "dark" ? "#eef1f7" : "#1f2430",
            color: settings.theme === "dark" ? "#161a24" : "#f3f5fa",
            boxShadow: "var(--shadow-lg)",
            zIndex: 100
          }}
        >
          <span>{toast.text}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              className="font-semibold px-1.5 py-0.5 rounded"
              style={{ color: settings.theme === "dark" ? "#2558d9" : "#8ab0ff" }}
              onClick={() => {
                const fn = toast.onAction;
                setToast(null);
                fn?.();
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>

    {/* Win10 非最大化模式下跨骑在 14px 处可见圆角边框线上的 8 方向缩放热区；
        使用极微非零透明度 rgba(0,0,0,0.002) 防止 Win10 透明 WebView2 鼠标穿透 */}
    {isTauri && winPlatform === "win10" && !isMaximized && (
      <>
        <div style={{ position: "absolute", top: 9, left: 22, right: 22, height: 8, background: "rgba(0,0,0,0.002)", cursor: "ns-resize", zIndex: 95 }} onMouseDown={beginWin10Resize("North")} />
        <div style={{ position: "absolute", bottom: 8, left: 22, right: 22, height: 10, background: "rgba(0,0,0,0.002)", cursor: "ns-resize", zIndex: 95 }} onMouseDown={beginWin10Resize("South")} />
        <div style={{ position: "absolute", left: 8, top: 22, bottom: 22, width: 10, background: "rgba(0,0,0,0.002)", cursor: "ew-resize", zIndex: 95 }} onMouseDown={beginWin10Resize("West")} />
        <div style={{ position: "absolute", right: 8, top: 22, bottom: 22, width: 10, background: "rgba(0,0,0,0.002)", cursor: "ew-resize", zIndex: 95 }} onMouseDown={beginWin10Resize("East")} />
        <div style={{ position: "absolute", top: 8, left: 8, width: 14, height: 14, background: "rgba(0,0,0,0.002)", cursor: "nwse-resize", zIndex: 96 }} onMouseDown={beginWin10Resize("NorthWest")} />
        <div style={{ position: "absolute", top: 8, right: 8, width: 14, height: 14, background: "rgba(0,0,0,0.002)", cursor: "nesw-resize", zIndex: 96 }} onMouseDown={beginWin10Resize("NorthEast")} />
        <div style={{ position: "absolute", bottom: 8, left: 8, width: 14, height: 14, background: "rgba(0,0,0,0.002)", cursor: "nesw-resize", zIndex: 96 }} onMouseDown={beginWin10Resize("SouthWest")} />
        <div style={{ position: "absolute", bottom: 8, right: 8, width: 14, height: 14, background: "rgba(0,0,0,0.002)", cursor: "nwse-resize", zIndex: 96 }} onMouseDown={beginWin10Resize("SouthEast")} />
      </>
    )}
    </>
  );
};
