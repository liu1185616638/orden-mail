import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  AccountInput,
  AppSettings,
  ComposeRequest,
  EmailQuery,
  EmailRecord,
  FolderCounts,
  MailRule,
  SyncSummary,
  UpdateCheckResult,
  UpdateDownloadResult
} from "./types";

/** 判断当前是否运行于 Tauri v2 桌面容器（浏览器纯前端调试时优雅降级） */
export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const defaultSettings: AppSettings = {
  style: "fluent",
  theme: "light",
  material: "mica",
  density: "comfortable",
  threadMode: true,
  aggregationMode: "thread",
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

async function call<T>(cmd: string, args?: Record<string, unknown>, fallback?: () => T): Promise<T> {
  if (isTauri) {
    return invoke<T>(cmd, args);
  }
  if (fallback) return fallback();
  throw new Error(`浏览器预览模式不支持命令：${cmd}`);
}

export const api = {
  listAccounts: () => call<Account[]>("list_accounts", undefined, () => []),
  saveAccount: (input: AccountInput) => call<Account>("save_account", { input }),
  deleteAccount: (id: string) => call<void>("delete_account", { id }),
  testAccountConnection: (input: AccountInput) => call<string>("test_account_connection", { input }),
  syncNow: () =>
    call<SyncSummary>("sync_now", undefined, () => ({
      accountsSynced: 0,
      newMessages: 0,
      notifiedMessages: 0,
      errors: []
    })),

  listEmails: (query: EmailQuery) => call<EmailRecord[]>("list_emails", { query }, () => []),
  folderCounts: (accountId?: string) =>
    call<FolderCounts>("folder_counts", { accountId }, () => ({
      inboxUnread: 0,
      starred: 0,
      scheduled: 0,
      drafts: 0
    })),
  setEmailFlag: (id: string, field: "unread" | "starred", value: boolean) =>
    call<void>("set_email_flag", { id, field, value }),
  moveEmail: (id: string, folder: string) => call<void>("move_email", { id, folder }),
  deleteEmailPermanent: (id: string) => call<void>("delete_email_permanent", { id }),
  markAllRead: (accountId: string | undefined, folder: string) =>
    call<void>("mark_all_read", { accountId, folder }),

  submitEmail: (req: ComposeRequest) => call<EmailRecord>("submit_email", { req }),
  saveDraft: (req: ComposeRequest) => call<EmailRecord>("save_draft", { req }),
  cancelOutboxEmail: (emailId: string) => call<EmailRecord | null>("cancel_outbox_email", { emailId }),
  sendScheduledNow: (emailId: string) => call<void>("send_scheduled_now", { emailId }),

  listRules: () => call<MailRule[]>("list_rules", undefined, () => []),
  saveRule: (rule: MailRule) => call<MailRule>("save_rule", { rule }),
  deleteRule: (id: string) => call<void>("delete_rule", { id }),
  runRulesNow: () => call<number>("run_rules_now", undefined, () => 0),

  loadSettings: () => call<AppSettings>("load_settings", undefined, () => defaultSettings),
  saveSettings: (settings: AppSettings) => call<void>("save_settings", { settings }, () => undefined),
  previewNativeNotification: () => call<void>("preview_native_notification", undefined, () => undefined),
  seedDemoData: () => call<void>("seed_demo_data", undefined, () => undefined),

  openAttachment: (attachmentId: string) => call<void>("open_attachment", { attachmentId }),
  revealAttachment: (attachmentId: string) => call<void>("reveal_attachment", { attachmentId }),
  saveAttachmentAs: (attachmentId: string, destPath: string) =>
    call<void>("save_attachment_as", { attachmentId, destPath }),

  getAppVersion: () => call<string>("get_app_version", undefined, () => "0.1.10"),
  getWindowPlatform: () => call<"win11" | "win10" | "other">("get_window_platform", undefined, () => "other"),
  startWindowDrag: () => call<void>("start_window_drag", undefined, () => undefined),
  startWindowResize: (
    direction: "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest"
  ) => call<void>("start_window_resize", { direction }, () => undefined),
  isWindowMaximized: () => call<boolean>("is_window_maximized", undefined, () => false),
  toggleWindowMaximize: () => call<boolean>("toggle_window_maximize", undefined, () => false),
  minimizeWindow: () => call<void>("minimize_window", undefined, () => undefined),
  closeWindow: () => call<void>("close_window", undefined, () => undefined),
  checkForUpdates: () => call<UpdateCheckResult>("check_for_updates"),
  downloadUpdate: (url: string, filename: string, expectedSha256?: string | null) =>
    call<UpdateDownloadResult>("download_update", {
      url,
      filename,
      expectedSha256: expectedSha256 ?? null
    }),
  cancelUpdateDownload: () => call<void>("cancel_update_download"),
  installUpdate: (installerPath: string) => call<void>("install_update", { installerPath }),
  openReleasePage: (url?: string) => call<void>("open_release_page", { url: url ?? null })
};
