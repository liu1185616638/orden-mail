use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use chrono::{Local, Timelike, Utc};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::auth;
use crate::db::Database;
use crate::models::{AppSettings, SyncSummary};
use crate::protocol::{imap, parse_raw_email, pop3, smtp};
use crate::rules;

/// 应用全局共享状态（由 Tauri manage 托管）
pub struct AppState {
    pub db: Arc<Database>,
    pub attachments_dir: PathBuf,
    /// 控制正在进行的更新下载任务是否中止
    pub update_cancel: Arc<AtomicBool>,
}

/// 判断当前本地时间是否处于夜间免打扰时段（22:00–08:00）
fn is_in_quiet_hours() -> bool {
    let hour = Local::now().hour();
    hour >= 22 || hour < 8
}

/// 发送 Windows 原生新邮件 Toast 通知
pub fn send_native_notification(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// 更新系统托盘悬停提示中的未读邮件总数
pub fn refresh_tray_tooltip(app: &AppHandle, db: &Database) {
    if let Ok(counts) = db.folder_counts(None) {
        if let Some(tray) = app.tray_by_id("main-tray") {
            let text = if counts.inbox_unread > 0 {
                format!("序邮 · {} 封未读邮件", counts.inbox_unread)
            } else {
                "序邮 · 暂无未读邮件".to_string()
            };
            let _ = tray.set_tooltip(Some(text));
        }
    }
}

/// 同步全部非演示邮箱账号（按协议分发至 IMAP 或 POP3），并执行本地过滤规则与原生通知
pub async fn sync_all_accounts(app: &AppHandle, state: &AppState) -> SyncSummary {
    let mut summary = SyncSummary {
        accounts_synced: 0,
        new_messages: 0,
        notified_messages: 0,
        errors: vec![],
    };
    let accounts = match state.db.list_accounts() {
        Ok(list) => list,
        Err(e) => {
            summary.errors.push(e.to_string());
            return summary;
        }
    };
    let active_rules = state.db.list_rules().unwrap_or_default();
    let settings = state.db.load_settings().unwrap_or_default();
    let allow_notify =
        settings.native_notify && !(settings.quiet_hours && is_in_quiet_hours());

    for account in accounts {
        // 演示账号不发起真实网络请求
        if account.id.starts_with("demo-") {
            continue;
        }
        let secret = match auth::load_secret(&account.id) {
            Ok(s) => s,
            Err(e) => {
                summary.errors.push(format!("{}：{}", account.name, e));
                continue;
            }
        };

        let mut synced_ok = true;
        if account.incoming_protocol == "pop3" {
            let db_ref = state.db.clone();
            let aid = account.id.clone();
            match pop3::fetch_new_messages(
                &account.incoming_host,
                account.incoming_port,
                &account.username,
                &secret,
                account.pop3_keep_on_server,
                30,
                |uidl| db_ref.is_pop3_seen(&aid, uidl).unwrap_or(false),
            )
            .await
            {
                Ok(raw_msgs) => {
                    for msg in raw_msgs {
                        let _ = state.db.mark_pop3_seen(&account.id, &msg.uidl);
                        ingest_raw(
                            app,
                            state,
                            &account.id,
                            &account.name,
                            &msg.raw,
                            Some(&msg.uidl),
                            true,
                            false,
                            &active_rules,
                            allow_notify,
                            &mut summary,
                        );
                    }
                }
                Err(e) => {
                    synced_ok = false;
                    summary.errors.push(format!("{} (POP3)：{}", account.name, e));
                }
            }
        } else {
            match imap::fetch_inbox_recent(
                &account.incoming_host,
                account.incoming_port,
                &account.username,
                &secret,
                30,
            )
            .await
            {
                Ok(raw_msgs) => {
                    for msg in raw_msgs {
                        ingest_raw(
                            app,
                            state,
                            &account.id,
                            &account.name,
                            &msg.raw,
                            Some(&msg.uid),
                            msg.is_unread,
                            msg.is_starred,
                            &active_rules,
                            allow_notify,
                            &mut summary,
                        );
                    }
                }
                Err(e) => {
                    synced_ok = false;
                    summary.errors.push(format!("{} (IMAP)：{}", account.name, e));
                }
            }
        }

        if synced_ok {
            summary.accounts_synced += 1;
            let _ = state.db.touch_account_sync(&account.id, Utc::now().timestamp());
        }
    }

    refresh_tray_tooltip(app, &state.db);
    let _ = app.emit("mail:updated", ());
    summary
}

#[allow(clippy::too_many_arguments)]
fn ingest_raw(
    app: &AppHandle,
    state: &AppState,
    account_id: &str,
    account_name: &str,
    raw: &[u8],
    remote_uid: Option<&str>,
    is_unread: bool,
    is_starred: bool,
    active_rules: &[crate::models::MailRule],
    allow_notify: bool,
    summary: &mut SyncSummary,
) {
    let db_ref = state.db.clone();
    let Ok(mut record) = parse_raw_email(raw, account_id, "inbox", &state.attachments_dir, |mid| {
        db_ref.find_thread_by_msgid(mid)
    }) else {
        return;
    };
    record.is_unread = is_unread;
    record.is_starred = is_starred;

    // 落库前先按优先级运行本地过滤规则
    let outcome = rules::apply_rules(&mut record, active_rules);
    match state.db.insert_email(&record, remote_uid) {
        Ok(true) => {
            summary.new_messages += 1;
            if allow_notify && record.is_unread && !outcome.suppress_notification {
                let title = format!("{} · {}", record.sender_name, account_name);
                send_native_notification(app, &title, &record.subject);
                summary.notified_messages += 1;
            }
        }
        Ok(false) => {}
        Err(e) => summary.errors.push(e.to_string()),
    }
}

/// 扫描并发送已到期的 Outbox 邮件（统一处理撤销窗口到期与定时发送）
async fn flush_due_outbox(app: &AppHandle, state: &AppState) {
    let now = Utc::now().timestamp();
    let Ok(due_items) = state.db.list_due_outbox(now) else {
        return;
    };
    if due_items.is_empty() {
        return;
    }

    for item in due_items {
        let _ = state.db.update_outbox_status(&item.id, "sending", None);
        let Ok(mut email) = state.db.get_email(&item.email_id) else {
            let _ = state
                .db
                .update_outbox_status(&item.id, "failed", Some("邮件正文已不存在"));
            continue;
        };
        let Ok(account) = state.db.get_account(&item.account_id) else {
            let _ = state
                .db
                .update_outbox_status(&item.id, "failed", Some("发件账号已删除"));
            continue;
        };

        // 演示账号模拟投递成功，便于离线完整体验撤销与定时发送流程
        let send_res = if account.id.starts_with("demo-") {
            Ok(())
        } else {
            match auth::load_secret(&account.id) {
                Ok(secret) => smtp::send_email(&account, &secret, &email).await,
                Err(e) => Err(e),
            }
        };

        match send_res {
            Ok(()) => {
                email.folder = "sent".into();
                email.scheduled_at = None;
                email.date_ts = Utc::now().timestamp();
                let _ = state.db.update_email_metadata(&email);
                let _ = state.db.update_outbox_status(&item.id, "sent", None);
                let _ = app.emit("mail:updated", ());
            }
            Err(e) => {
                let _ = state
                    .db
                    .update_outbox_status(&item.id, "failed", Some(&e.to_string()));
                let _ = app.emit("mail:send-error", e.to_string());
            }
        }
    }
}

/// 启动后台常驻任务：每秒驱动发件队列，按设置周期轮询查收新邮件
pub fn start_background_workers(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            tick += 1;

            let Some(state) = app.try_state::<AppState>() else {
                continue;
            };
            flush_due_outbox(&app, &state).await;

            let settings: AppSettings = state.db.load_settings().unwrap_or_default();
            let interval_secs = (settings.poll_interval_minutes.max(1) as u64) * 60;
            if tick % interval_secs == 0 {
                let _ = sync_all_accounts(&app, &state).await;
            }
        }
    });
}
