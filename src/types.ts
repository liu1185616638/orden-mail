export type StyleId = "fluent" | "paper" | "sage" | "graphite" | "rose";
export type ThemeMode = "light" | "dark";
export type MaterialMode = "mica" | "acrylic" | "solid";
export type DensityMode = "comfortable" | "compact";
export type SizeClass = "xl" | "l" | "e" | "m" | "c";
export type AggregationField = "sender" | "subject" | "body";

export interface AggregationRule {
  id: string;
  name: string;
  matchField: AggregationField;
  keyword: string;
  matchMode: "any" | "all";
  enabled: boolean;
}

export type SignatureScope = "all" | "accounts";

export interface EmailSignature {
  id: string;
  name: string;
  content: string;
  /** all: 全邮箱通用；accounts: 仅指定个别邮箱使用 */
  scope: SignatureScope;
  accountIds: string[];
  enabled: boolean;
}

export interface Account {
  id: string;
  name: string;
  email: string;
  provider: string;
  incomingProtocol: "imap" | "pop3";
  incomingHost: string;
  incomingPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  username: string;
  pop3KeepOnServer: boolean;
  color: string;
  badge: string;
  lastSyncAt: number | null;
  createdAt: number;
}

export interface AccountInput {
  id?: string;
  name: string;
  email: string;
  provider: string;
  incomingProtocol: "imap" | "pop3";
  incomingHost: string;
  incomingPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  username: string;
  pop3KeepOnServer: boolean;
  color: string;
  secret: string;
}

export interface AttachmentMeta {
  id: string;
  emailId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  localPath: string | null;
}

export interface EmailRecord {
  id: string;
  accountId: string;
  threadId: string;
  messageId: string | null;
  inReplyTo: string | null;
  referencesHeader: string | null;
  folder: string;
  subject: string;
  senderName: string;
  senderEmail: string;
  toAddr: string;
  ccAddr: string;
  dateTs: number;
  snippet: string;
  bodyText: string;
  bodyHtml: string | null;
  isUnread: boolean;
  isStarred: boolean;
  hasRemoteImages: boolean;
  tags: string[];
  scheduledAt: number | null;
  attachments: AttachmentMeta[];
}

export interface EmailQuery {
  accountId?: string;
  folder?: string;
  tag?: string;
  filter?: "all" | "unread" | "starred" | "attachment";
  search?: string;
  limit?: number;
}

export interface ComposeRequest {
  accountId: string;
  toAddr: string;
  ccAddr?: string;
  subject: string;
  bodyText: string;
  inReplyTo?: string;
  referencesHeader?: string;
  attachmentPaths: string[];
  scheduledAt?: number;
}

export interface MailRule {
  id: string;
  name: string;
  enabled: boolean;
  field: "sender" | "subject" | "body" | "account" | "has_attachment";
  pattern: string;
  accountId: string | null;
  action: string;
  muteNotify: boolean;
  stopProcessing: boolean;
  priority: number;
}

export interface AppSettings {
  style: StyleId;
  theme: ThemeMode;
  material: MaterialMode;
  density: DensityMode;
  threadMode: boolean;
  aggregationMode?: string;
  aggregationRules: AggregationRule[];
  undoSeconds: number;
  closeToTray: boolean;
  nativeNotify: boolean;
  quietHours: boolean;
  blockRemoteImages: boolean;
  pollIntervalMinutes: number;
  autoCheckUpdate?: boolean;
  skippedUpdateVersion?: string | null;
  signatures?: EmailSignature[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  htmlUrl: string;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number;
  assetSha256: string | null;
}

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  stage: "downloading" | "verifying" | "completed";
}

export interface UpdateDownloadResult {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  sha256Verified: boolean;
}

export interface SyncSummary {
  accountsSynced: number;
  newMessages: number;
  notifiedMessages: number;
  errors: string[];
}

export interface FolderCounts {
  inboxUnread: number;
  starred: number;
  scheduled: number;
  drafts: number;
}

export const STYLES: { id: StyleId; name: string; desc: string; swatch: string }[] = [
  { id: "fluent", name: "瓷蓝", desc: "Windows 11 原生温润", swatch: "#2558d9" },
  { id: "paper", name: "纸笺", desc: "暖米纸与陶土阅读感", swatch: "#a3521f" },
  { id: "sage", name: "松青", desc: "北欧鼠尾草沉静护眼", swatch: "#1d6f5c" },
  { id: "graphite", name: "曜石", desc: "锐利中性石墨极简风", swatch: "#27272a" },
  { id: "rose", name: "绯陶", desc: "典雅豆沙绯红杂志风", swatch: "#9e3750" }
];

export interface ProviderPreset {
  id: "qq" | "163" | "gmail" | "self";
  name: string;
  subtitle: string;
  imapHost: string;
  imapPort: number;
  pop3Host: string;
  pop3Port: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  color: string;
  tip: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "qq",
    name: "QQ 邮箱",
    subtitle: "IMAP / POP3 · 授权码",
    imapHost: "imap.qq.com",
    imapPort: 993,
    pop3Host: "pop.qq.com",
    pop3Port: 995,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpStarttls: false,
    color: "#d97706",
    tip: "请在 QQ 邮箱网页版开启 IMAP/POP3 服务，并填写 16 位授权码（非 QQ 登录密码）。"
  },
  {
    id: "163",
    name: "网易 163",
    subtitle: "IMAP(ID) / POP3 · 授权码",
    imapHost: "imap.163.com",
    imapPort: 993,
    pop3Host: "pop.163.com",
    pop3Port: 995,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpStarttls: false,
    color: "#c63a3a",
    tip: "序邮已在登录后自动发送 IMAP ID 命令避免 Unsafe Login；请填写客户端授权码。"
  },
  {
    id: "gmail",
    name: "Gmail",
    subtitle: "IMAP / POP3 · 应用密码",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    pop3Host: "pop.gmail.com",
    pop3Port: 995,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpStarttls: false,
    color: "#2558d9",
    tip: "首版支持使用 Google 账号两步验证后的「应用专用密码」通过 TLS 直连。"
  },
  {
    id: "self",
    name: "自建邮箱",
    subtitle: "IMAP / SMTP / POP3",
    imapHost: "mail.example.com",
    imapPort: 993,
    pop3Host: "mail.example.com",
    pop3Port: 995,
    smtpHost: "mail.example.com",
    smtpPort: 465,
    smtpStarttls: false,
    color: "#1d6f5c",
    tip: "支持企业自建邮局（Dovecot/Postfix/Coremail 等），自动兼容 993/995/465 SSL 与 110/143/25/587 STARTTLS/明文端口。"
  }
];
