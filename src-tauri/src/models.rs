use serde::{Deserialize, Serialize};

/// 邮箱账户信息（绝不包含密码/授权码，凭据单独托管于 Windows 凭据管理器）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    pub email: String,
    /// 服务商类型：qq | 163 | gmail | self
    pub provider: String,
    /// 收信协议：imap | pop3
    pub incoming_protocol: String,
    pub incoming_host: String,
    pub incoming_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    /// SMTP 是否使用 STARTTLS（false 表示隐式 SSL/TLS，常见于 465）
    pub smtp_starttls: bool,
    pub username: String,
    /// POP3 拉取后是否在服务器保留邮件副本（默认 true，防止误删云端）
    pub pop3_keep_on_server: bool,
    pub color: String,
    pub badge: String,
    pub last_sync_at: Option<i64>,
    pub created_at: i64,
}

/// 添加或编辑账户的请求载荷（含一次性传入的授权码/密码）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub id: Option<String>,
    pub name: String,
    pub email: String,
    pub provider: String,
    pub incoming_protocol: String,
    pub incoming_host: String,
    pub incoming_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_starttls: bool,
    pub username: String,
    pub pop3_keep_on_server: bool,
    pub color: String,
    /// 授权码或密码；编辑已有账号时若为空则保留系统凭据库中的旧值
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: String,
    pub email_id: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: u64,
    pub local_path: Option<String>,
}

/// 邮件记录（供列表与阅读区共用）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailRecord {
    pub id: String,
    pub account_id: String,
    pub thread_id: String,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references_header: Option<String>,
    /// 逻辑文件夹：inbox | sent | drafts | scheduled | archive | trash | 或自定义文件夹 id
    pub folder: String,
    pub subject: String,
    pub sender_name: String,
    pub sender_email: String,
    pub to_addr: String,
    pub cc_addr: String,
    pub date_ts: i64,
    pub snippet: String,
    pub body_text: String,
    pub body_html: Option<String>,
    pub is_unread: bool,
    pub is_starred: bool,
    pub has_remote_images: bool,
    pub tags: Vec<String>,
    pub scheduled_at: Option<i64>,
    pub attachments: Vec<AttachmentMeta>,
}

/// 列表查询过滤条件
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailQuery {
    pub account_id: Option<String>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub filter: Option<String>, // all | unread | starred | attachment
    pub search: Option<String>,
    pub limit: Option<usize>,
}

/// 发件请求（同时支持立即撤销队列发送、定时发送、保存草稿）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeRequest {
    pub account_id: String,
    pub to_addr: String,
    pub cc_addr: Option<String>,
    pub subject: String,
    pub body_text: String,
    pub in_reply_to: Option<String>,
    pub references_header: Option<String>,
    /// 附件本地文件路径列表（仅在 Tauri 桌面端生效）
    pub attachment_paths: Vec<String>,
    /// 若为空则走撤销延迟队列发送；若指定 Unix 秒时间戳则进入定时「待发送」队列
    pub scheduled_at: Option<i64>,
}

/// 本地发件队列条目（统一承载撤销发送与定时发送）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: String,
    pub email_id: String,
    /// undo_window | scheduled | sending | sent | failed | cancelled
    pub status: String,
    pub scheduled_at: i64,
    pub retry_count: u32,
    pub last_error: Option<String>,
}

/// 本地过滤规则
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// sender | subject | body | account | has_attachment
    pub field: String,
    pub pattern: String,
    /// 可选仅对指定账号生效
    pub account_id: Option<String>,
    /// move:<folder> | tag:<label> | star | mark_read | archive | trash | mute_notify
    pub action: String,
    pub mute_notify: bool,
    pub stop_processing: bool,
    pub priority: i32,
}

fn default_match_mode() -> String {
    "any".into()
}

/// 针对特定邮件设定的自定义聚合规则（支持按发件人、主题或邮件正文匹配）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregationRule {
    pub id: String,
    pub name: String,
    /// sender | subject | body
    pub match_field: String,
    /// 支持逗号或竖线分隔多个关键词
    pub keyword: String,
    /// any（任一关键词命中） | all（全部关键词同时命中）
    #[serde(default = "default_match_mode")]
    pub match_mode: String,
    pub enabled: bool,
}

fn default_aggregation_mode() -> String {
    "thread".into()
}

fn default_aggregation_rules() -> Vec<AggregationRule> {
    vec![]
}

fn default_signature_scope() -> String {
    "all".into()
}

fn default_signatures() -> Vec<EmailSignature> {
    vec![]
}

/// 发信人个人签名配置（支持多套，可设为全邮箱通用或指定个别邮箱使用）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailSignature {
    pub id: String,
    pub name: String,
    pub content: String,
    /// all（全邮箱通用） | accounts（仅指定个别邮箱使用）
    #[serde(default = "default_signature_scope")]
    pub scope: String,
    /// scope 为 accounts 时绑定的邮箱账号 ID 列表
    #[serde(default)]
    pub account_ids: Vec<String>,
    /// 是否作为匹配邮箱的默认自动附带签名
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// 全局应用设置（持久化至 SQLite settings 表；新增字段使用 serde(default) 兼容旧库）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub style: String,           // fluent | paper | sage | graphite | rose
    pub theme: String,           // light | dark
    pub material: String,        // mica | acrylic | solid
    pub density: String,         // comfortable | compact
    pub thread_mode: bool,       // 兼容保留字段（与 aggregation_mode != "none" 同步）
    #[serde(default = "default_aggregation_mode")]
    pub aggregation_mode: String, // thread | subject | sender | custom | none
    #[serde(default = "default_aggregation_rules")]
    pub aggregation_rules: Vec<AggregationRule>,
    pub undo_seconds: u32,       // 5 | 10 | 15 | 30
    pub close_to_tray: bool,     // 关闭窗口最小化至系统托盘
    pub native_notify: bool,     // Windows 原生新邮件通知
    pub quiet_hours: bool,       // 夜间免打扰（22:00–08:00）
    pub block_remote_images: bool,
    pub poll_interval_minutes: u32,
    /// 启动程序时自动从 GitHub 检查更新（默认开启）
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
    /// 用户主动选择跳过的版本号（仅影响启动自动弹窗，不影响手动检查）
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    /// 多套发信人个人签名（支持全邮箱通用或绑定至指定个别邮箱）
    #[serde(default = "default_signatures")]
    pub signatures: Vec<EmailSignature>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            style: "fluent".into(),
            theme: "light".into(),
            material: "mica".into(),
            density: "comfortable".into(),
            thread_mode: true,
            aggregation_mode: default_aggregation_mode(),
            aggregation_rules: default_aggregation_rules(),
            undo_seconds: 5,
            close_to_tray: true,
            native_notify: true,
            quiet_hours: false,
            block_remote_images: true,
            poll_interval_minutes: 5,
            auto_check_update: true,
            skipped_update_version: None,
            signatures: default_signatures(),
        }
    }
}

/// GitHub Release 更新检查结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub published_at: String,
    pub html_url: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    /// GitHub 返回的预期 SHA-256 十六进制摘要（小写，若无则为 None）
    pub asset_sha256: Option<String>,
}

/// 更新包下载实时进度事件载荷（通过 Tauri event `update:download-progress` 推送）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub speed_bytes_per_sec: u64,
    /// downloading | verifying | completed
    pub stage: String,
}

/// 更新包下载完成结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadResult {
    pub file_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub sha256_verified: bool,
}

/// 同步结果摘要
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub accounts_synced: usize,
    pub new_messages: usize,
    pub notified_messages: usize,
    pub errors: Vec<String>,
}

/// 文件夹与未读统计
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCounts {
    pub inbox_unread: usize,
    pub starred: usize,
    pub scheduled: usize,
    pub drafts: usize,
}
