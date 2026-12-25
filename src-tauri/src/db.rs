use std::path::Path;
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{
    Account, AppSettings, AttachmentMeta, EmailQuery, EmailRecord, FolderCounts, MailRule,
    OutboxItem,
};

/// 线程安全的本地 SQLite 存储封装
pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    /// 打开或创建本地数据库文件，并执行 schema 初始化
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    /// 内存数据库（仅用于单元测试）
    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        // 开启 WAL 与外键级联删除，兼顾桌面读写并发与一致性
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                provider TEXT NOT NULL,
                incoming_protocol TEXT NOT NULL,
                incoming_host TEXT NOT NULL,
                incoming_port INTEGER NOT NULL,
                smtp_host TEXT NOT NULL,
                smtp_port INTEGER NOT NULL,
                smtp_starttls INTEGER NOT NULL DEFAULT 0,
                username TEXT NOT NULL,
                pop3_keep_on_server INTEGER NOT NULL DEFAULT 1,
                color TEXT NOT NULL,
                badge TEXT NOT NULL,
                last_sync_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS emails (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                remote_uid TEXT,
                thread_id TEXT NOT NULL,
                message_id TEXT,
                in_reply_to TEXT,
                references_header TEXT,
                folder TEXT NOT NULL,
                subject TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                sender_email TEXT NOT NULL,
                to_addr TEXT NOT NULL,
                cc_addr TEXT NOT NULL DEFAULT '',
                date_ts INTEGER NOT NULL,
                snippet TEXT NOT NULL,
                body_text TEXT NOT NULL,
                body_html TEXT,
                is_unread INTEGER NOT NULL DEFAULT 1,
                is_starred INTEGER NOT NULL DEFAULT 0,
                has_remote_images INTEGER NOT NULL DEFAULT 0,
                tags_json TEXT NOT NULL DEFAULT '[]',
                scheduled_at INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_emails_folder_date ON emails(folder, date_ts DESC);
            CREATE INDEX IF NOT EXISTS idx_emails_thread ON emails(thread_id);
            CREATE INDEX IF NOT EXISTS idx_emails_msgid ON emails(message_id);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_emails_account_uid
                ON emails(account_id, remote_uid) WHERE remote_uid IS NOT NULL;

            CREATE TABLE IF NOT EXISTS attachments (
                id TEXT PRIMARY KEY,
                email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                local_path TEXT
            );

            CREATE TABLE IF NOT EXISTS outbox (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
                status TEXT NOT NULL,
                scheduled_at INTEGER NOT NULL,
                retry_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            );

            CREATE TABLE IF NOT EXISTS rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                field TEXT NOT NULL,
                pattern TEXT NOT NULL,
                account_id TEXT,
                action TEXT NOT NULL,
                mute_notify INTEGER NOT NULL DEFAULT 0,
                stop_processing INTEGER NOT NULL DEFAULT 0,
                priority INTEGER NOT NULL DEFAULT 10
            );

            CREATE TABLE IF NOT EXISTS pop3_seen (
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                uidl TEXT NOT NULL,
                PRIMARY KEY(account_id, uidl)
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            -- FTS5 trigram 全文索引：原生支持 3 字及以上中文连续子串毫秒级检索
            CREATE VIRTUAL TABLE IF NOT EXISTS emails_fts USING fts5(
                email_id UNINDEXED,
                subject,
                sender_name,
                sender_email,
                body_text,
                tokenize='trigram'
            );
            ",
        )?;
        Ok(())
    }

    // ---------------- 账号 CRUD ----------------

    pub fn list_accounts(&self) -> AppResult<Vec<Account>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, email, provider, incoming_protocol, incoming_host, incoming_port,
                    smtp_host, smtp_port, smtp_starttls, username, pop3_keep_on_server,
                    color, badge, last_sync_at, created_at
             FROM accounts ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], map_account)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn get_account(&self, id: &str) -> AppResult<Account> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, name, email, provider, incoming_protocol, incoming_host, incoming_port,
                    smtp_host, smtp_port, smtp_starttls, username, pop3_keep_on_server,
                    color, badge, last_sync_at, created_at
             FROM accounts WHERE id = ?1",
            [id],
            map_account,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("账号 {id}")))
    }

    pub fn upsert_account(&self, a: &Account) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO accounts (
                id, name, email, provider, incoming_protocol, incoming_host, incoming_port,
                smtp_host, smtp_port, smtp_starttls, username, pop3_keep_on_server,
                color, badge, last_sync_at, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
            ON CONFLICT(id) DO UPDATE SET
                name=excluded.name, email=excluded.email, provider=excluded.provider,
                incoming_protocol=excluded.incoming_protocol,
                incoming_host=excluded.incoming_host, incoming_port=excluded.incoming_port,
                smtp_host=excluded.smtp_host, smtp_port=excluded.smtp_port,
                smtp_starttls=excluded.smtp_starttls, username=excluded.username,
                pop3_keep_on_server=excluded.pop3_keep_on_server,
                color=excluded.color, badge=excluded.badge",
            params![
                a.id,
                a.name,
                a.email,
                a.provider,
                a.incoming_protocol,
                a.incoming_host,
                a.incoming_port,
                a.smtp_host,
                a.smtp_port,
                a.smtp_starttls as i32,
                a.username,
                a.pop3_keep_on_server as i32,
                a.color,
                a.badge,
                a.last_sync_at,
                a.created_at
            ],
        )?;
        Ok(())
    }

    pub fn touch_account_sync(&self, id: &str, ts: i64) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE accounts SET last_sync_at = ?1 WHERE id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }

    pub fn delete_account(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM emails_fts WHERE email_id IN (SELECT id FROM emails WHERE account_id = ?1)",
            [id],
        )?;
        conn.execute("DELETE FROM accounts WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------------- POP3 UIDL 去重 ----------------

    pub fn is_pop3_seen(&self, account_id: &str, uidl: &str) -> AppResult<bool> {
        let conn = self.conn.lock().unwrap();
        let found: Option<i32> = conn
            .query_row(
                "SELECT 1 FROM pop3_seen WHERE account_id = ?1 AND uidl = ?2",
                params![account_id, uidl],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn mark_pop3_seen(&self, account_id: &str, uidl: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO pop3_seen (account_id, uidl) VALUES (?1, ?2)",
            params![account_id, uidl],
        )?;
        Ok(())
    }

    // ---------------- 邮件 CRUD 与全文检索 ----------------

    pub fn find_thread_by_msgid(&self, message_id: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        let pattern_angle = format!("<{message_id}>");
        conn.query_row(
            "SELECT thread_id FROM emails WHERE message_id = ?1 OR message_id = ?2 LIMIT 1",
            params![message_id, pattern_angle],
            |r| r.get(0),
        )
        .ok()
    }

    pub fn insert_email(&self, email: &EmailRecord, remote_uid: Option<&str>) -> AppResult<bool> {
        let conn = self.conn.lock().unwrap();
        let tags_json = serde_json::to_string(&email.tags)?;
        let affected = conn.execute(
            "INSERT OR IGNORE INTO emails (
                id, account_id, remote_uid, thread_id, message_id, in_reply_to, references_header,
                folder, subject, sender_name, sender_email, to_addr, cc_addr, date_ts,
                snippet, body_text, body_html, is_unread, is_starred, has_remote_images,
                tags_json, scheduled_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",
            params![
                email.id,
                email.account_id,
                remote_uid,
                email.thread_id,
                email.message_id,
                email.in_reply_to,
                email.references_header,
                email.folder,
                email.subject,
                email.sender_name,
                email.sender_email,
                email.to_addr,
                email.cc_addr,
                email.date_ts,
                email.snippet,
                email.body_text,
                email.body_html,
                email.is_unread as i32,
                email.is_starred as i32,
                email.has_remote_images as i32,
                tags_json,
                email.scheduled_at
            ],
        )?;

        if affected == 0 {
            return Ok(false);
        }

        // 同步写入附件元数据与 FTS5 索引
        for att in &email.attachments {
            conn.execute(
                "INSERT INTO attachments (id, email_id, filename, content_type, size_bytes, local_path)
                 VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    att.id,
                    email.id,
                    att.filename,
                    att.content_type,
                    att.size_bytes as i64,
                    att.local_path
                ],
            )?;
        }
        conn.execute(
            "INSERT INTO emails_fts (email_id, subject, sender_name, sender_email, body_text)
             VALUES (?1,?2,?3,?4,?5)",
            params![
                email.id,
                email.subject,
                email.sender_name,
                email.sender_email,
                email.body_text
            ],
        )?;
        Ok(true)
    }

    pub fn update_email_metadata(&self, email: &EmailRecord) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        let tags_json = serde_json::to_string(&email.tags)?;
        conn.execute(
            "UPDATE emails SET folder=?1, is_unread=?2, is_starred=?3, tags_json=?4, scheduled_at=?5 WHERE id=?6",
            params![
                email.folder,
                email.is_unread as i32,
                email.is_starred as i32,
                tags_json,
                email.scheduled_at,
                email.id
            ],
        )?;
        Ok(())
    }

    pub fn get_email(&self, id: &str) -> AppResult<EmailRecord> {
        let conn = self.conn.lock().unwrap();
        let mut email = conn
            .query_row(
                "SELECT id, account_id, thread_id, message_id, in_reply_to, references_header,
                        folder, subject, sender_name, sender_email, to_addr, cc_addr, date_ts,
                        snippet, body_text, body_html, is_unread, is_starred, has_remote_images,
                        tags_json, scheduled_at
                 FROM emails WHERE id = ?1",
                [id],
                map_email,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("邮件 {id}")))?;
        email.attachments = load_attachments(&conn, &email.id)?;
        // 兼容旧版已入库邮件：按需从本地附件缓存还原尚未内联的 cid: 图片
        if let Some(ref html) = email.body_html {
            if let Some(resolved) = crate::protocol::resolve_legacy_cid_images(html, &email.attachments) {
                email.body_html = Some(resolved);
            }
        }
        Ok(email)
    }

    pub fn delete_email(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM emails_fts WHERE email_id = ?1", [id])?;
        conn.execute("DELETE FROM emails WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn get_attachment(&self, id: &str) -> AppResult<AttachmentMeta> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, email_id, filename, content_type, size_bytes, local_path
             FROM attachments WHERE id = ?1",
            [id],
            |r| {
                Ok(AttachmentMeta {
                    id: r.get(0)?,
                    email_id: r.get(1)?,
                    filename: r.get(2)?,
                    content_type: r.get(3)?,
                    size_bytes: r.get::<_, i64>(4)? as u64,
                    local_path: r.get(5)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("附件 {id}")))
    }

    pub fn update_attachment_path(&self, id: &str, local_path: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE attachments SET local_path = ?1 WHERE id = ?2",
            params![local_path, id],
        )?;
        Ok(())
    }

    pub fn list_emails(&self, query: &EmailQuery) -> AppResult<Vec<EmailRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut clauses: Vec<String> = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(ref aid) = query.account_id {
            if !aid.is_empty() && aid != "all" {
                clauses.push(format!("e.account_id = ?{}", args.len() + 1));
                args.push(Box::new(aid.clone()));
            }
        }
        if let Some(ref folder) = query.folder {
            if folder == "starred" {
                clauses.push("e.is_starred = 1 AND e.folder != 'trash'".into());
            } else if !folder.is_empty() {
                clauses.push(format!("e.folder = ?{}", args.len() + 1));
                args.push(Box::new(folder.clone()));
            }
        }
        if let Some(ref tag) = query.tag {
            if !tag.is_empty() {
                clauses.push(format!("e.tags_json LIKE ?{}", args.len() + 1));
                args.push(Box::new(format!("%\"{}\"%", tag)));
            }
        }
        if let Some(ref filter) = query.filter {
            match filter.as_str() {
                "unread" => clauses.push("e.is_unread = 1".into()),
                "starred" => clauses.push("e.is_starred = 1".into()),
                "attachment" => {
                    clauses.push("EXISTS (SELECT 1 FROM attachments a WHERE a.email_id = e.id)".into())
                }
                _ => {}
            }
        }

        // 中文全文检索：>= 3 字符走 FTS5 trigram；短词走 LIKE 回退
        if let Some(ref raw) = query.search {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                if trimmed.chars().count() >= 3 {
                    let fts_query = format!("\"{}\"", trimmed.replace('"', "\"\""));
                    clauses.push(format!(
                        "e.id IN (SELECT email_id FROM emails_fts WHERE emails_fts MATCH ?{})",
                        args.len() + 1
                    ));
                    args.push(Box::new(fts_query));
                } else {
                    let like = format!("%{trimmed}%");
                    let p = args.len() + 1;
                    clauses.push(format!(
                        "(e.subject LIKE ?{p} OR e.sender_name LIKE ?{p} OR e.sender_email LIKE ?{p} OR e.body_text LIKE ?{p})"
                    ));
                    args.push(Box::new(like));
                }
            }
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let limit = query.limit.unwrap_or(500);
        let sql = format!(
            "SELECT e.id, e.account_id, e.thread_id, e.message_id, e.in_reply_to, e.references_header,
                    e.folder, e.subject, e.sender_name, e.sender_email, e.to_addr, e.cc_addr, e.date_ts,
                    e.snippet, e.body_text, e.body_html, e.is_unread, e.is_starred, e.has_remote_images,
                    e.tags_json, e.scheduled_at
             FROM emails e {where_sql} ORDER BY e.date_ts DESC LIMIT {limit}"
        );

        let mut stmt = conn.prepare(&sql)?;
        let param_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut emails = stmt
            .query_map(param_refs.as_slice(), map_email)?
            .collect::<Result<Vec<_>, _>>()?;

        for email in &mut emails {
            email.attachments = load_attachments(&conn, &email.id)?;
            // 兼容旧版已入库邮件：按需从本地附件缓存还原尚未内联的 cid: 图片
            if let Some(ref html) = email.body_html {
                if let Some(resolved) = crate::protocol::resolve_legacy_cid_images(html, &email.attachments) {
                    email.body_html = Some(resolved);
                }
            }
        }
        Ok(emails)
    }

    pub fn set_email_flag(&self, id: &str, field: &str, value: bool) -> AppResult<()> {
        let col = match field {
            "unread" => "is_unread",
            "starred" => "is_starred",
            _ => return Err(AppError::InvalidInput("未知标志字段".into())),
        };
        let conn = self.conn.lock().unwrap();
        let sql = format!("UPDATE emails SET {col} = ?1 WHERE id = ?2");
        conn.execute(&sql, params![value as i32, id])?;
        Ok(())
    }

    pub fn move_email(&self, id: &str, folder: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE emails SET folder = ?1 WHERE id = ?2",
            params![folder, id],
        )?;
        Ok(())
    }

    pub fn mark_all_read(&self, account_id: Option<&str>, folder: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        if let Some(aid) = account_id.filter(|s| !s.is_empty() && *s != "all") {
            conn.execute(
                "UPDATE emails SET is_unread = 0 WHERE account_id = ?1 AND folder = ?2",
                params![aid, folder],
            )?;
        } else {
            conn.execute(
                "UPDATE emails SET is_unread = 0 WHERE folder = ?1",
                [folder],
            )?;
        }
        Ok(())
    }

    pub fn folder_counts(&self, account_id: Option<&str>) -> AppResult<FolderCounts> {
        let conn = self.conn.lock().unwrap();
        let aid = account_id.filter(|s| !s.is_empty() && *s != "all");
        let count = |where_clause: &str| -> AppResult<usize> {
            let n: i64 = if let Some(a) = aid {
                conn.query_row(
                    &format!("SELECT COUNT(*) FROM emails WHERE account_id = ?1 AND {where_clause}"),
                    [a],
                    |r| r.get(0),
                )?
            } else {
                conn.query_row(
                    &format!("SELECT COUNT(*) FROM emails WHERE {where_clause}"),
                    [],
                    |r| r.get(0),
                )?
            };
            Ok(n as usize)
        };
        Ok(FolderCounts {
            inbox_unread: count("folder = 'inbox' AND is_unread = 1")?,
            starred: count("is_starred = 1 AND folder != 'trash'")?,
            scheduled: count("folder = 'scheduled'")?,
            drafts: count("folder = 'drafts'")?,
        })
    }

    // ---------------- Outbox 撤销 / 定时队列 ----------------

    pub fn enqueue_outbox(&self, item: &OutboxItem) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO outbox (id, account_id, email_id, status, scheduled_at, retry_count, last_error)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                item.id,
                item.account_id,
                item.email_id,
                item.status,
                item.scheduled_at,
                item.retry_count,
                item.last_error
            ],
        )?;
        Ok(())
    }

    pub fn list_due_outbox(&self, now_ts: i64) -> AppResult<Vec<OutboxItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, email_id, status, scheduled_at, retry_count, last_error
             FROM outbox
             WHERE status IN ('undo_window', 'scheduled') AND scheduled_at <= ?1
             ORDER BY scheduled_at ASC",
        )?;
        let rows = stmt.query_map([now_ts], |r| {
            Ok(OutboxItem {
                id: r.get(0)?,
                account_id: r.get(1)?,
                email_id: r.get(2)?,
                status: r.get(3)?,
                scheduled_at: r.get(4)?,
                retry_count: r.get(5)?,
                last_error: r.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn update_outbox_status(
        &self,
        id: &str,
        status: &str,
        last_error: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE outbox SET status = ?1, last_error = ?2 WHERE id = ?3",
            params![status, last_error, id],
        )?;
        Ok(())
    }

    pub fn cancel_outbox_by_email(&self, email_id: &str) -> AppResult<Option<EmailRecord>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let affected = tx.execute(
            "UPDATE outbox SET status = 'cancelled'
             WHERE email_id = ?1 AND status IN ('undo_window', 'scheduled')",
            [email_id],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        let email = tx
            .query_row(
                "SELECT id, account_id, thread_id, message_id, in_reply_to, references_header,
                        folder, subject, sender_name, sender_email, to_addr, cc_addr, date_ts,
                        snippet, body_text, body_html, is_unread, is_starred, has_remote_images,
                        tags_json, scheduled_at
                 FROM emails WHERE id = ?1",
                [email_id],
                map_email,
            )
            .optional()?;
        if email.is_some() {
            tx.execute("DELETE FROM emails_fts WHERE email_id = ?1", [email_id])?;
            tx.execute("DELETE FROM emails WHERE id = ?1", [email_id])?;
        }
        tx.commit()?;
        Ok(email)
    }

    pub fn expedite_outbox_by_email(&self, email_id: &str, now_ts: i64) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE outbox SET scheduled_at = ?1, status = 'scheduled'
             WHERE email_id = ?2 AND status IN ('undo_window', 'scheduled')",
            params![now_ts, email_id],
        )?;
        Ok(())
    }

    // ---------------- 本地过滤规则 CRUD ----------------

    pub fn list_rules(&self) -> AppResult<Vec<MailRule>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, enabled, field, pattern, account_id, action, mute_notify, stop_processing, priority
             FROM rules ORDER BY priority ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MailRule {
                id: r.get(0)?,
                name: r.get(1)?,
                enabled: r.get::<_, i32>(2)? != 0,
                field: r.get(3)?,
                pattern: r.get(4)?,
                account_id: r.get(5)?,
                action: r.get(6)?,
                mute_notify: r.get::<_, i32>(7)? != 0,
                stop_processing: r.get::<_, i32>(8)? != 0,
                priority: r.get(9)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn upsert_rule(&self, r: &MailRule) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO rules (id, name, enabled, field, pattern, account_id, action, mute_notify, stop_processing, priority)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(id) DO UPDATE SET
                name=excluded.name, enabled=excluded.enabled, field=excluded.field,
                pattern=excluded.pattern, account_id=excluded.account_id, action=excluded.action,
                mute_notify=excluded.mute_notify, stop_processing=excluded.stop_processing,
                priority=excluded.priority",
            params![
                r.id,
                r.name,
                r.enabled as i32,
                r.field,
                r.pattern,
                r.account_id,
                r.action,
                r.mute_notify as i32,
                r.stop_processing as i32,
                r.priority
            ],
        )?;
        Ok(())
    }

    pub fn delete_rule(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM rules WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------------- 应用设置 ----------------

    pub fn load_settings(&self) -> AppResult<AppSettings> {
        let conn = self.conn.lock().unwrap();
        let val: Option<String> = conn
            .query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| {
                r.get(0)
            })
            .optional()?;
        match val {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, s: &AppSettings) -> AppResult<()> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(s)?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('app', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [json],
        )?;
        Ok(())
    }

    // ---------------- 可选演示数据种子 ----------------

    pub fn seed_demo_data(&self) -> AppResult<()> {
        if !self.list_accounts()?.is_empty() {
            return Ok(());
        }
        let now = Utc::now().timestamp();
        let demo_accounts = [
            Account {
                id: "demo-qq".into(),
                name: "QQ 邮箱 (演示)".into(),
                email: "28419302@qq.com".into(),
                provider: "qq".into(),
                incoming_protocol: "imap".into(),
                incoming_host: "imap.qq.com".into(),
                incoming_port: 993,
                smtp_host: "smtp.qq.com".into(),
                smtp_port: 465,
                smtp_starttls: false,
                username: "28419302@qq.com".into(),
                pop3_keep_on_server: true,
                color: "#d97706".into(),
                badge: "Q".into(),
                last_sync_at: Some(now),
                created_at: now - 400,
            },
            Account {
                id: "demo-163".into(),
                name: "网易 163 (演示)".into(),
                email: "chen_dev@163.com".into(),
                provider: "163".into(),
                incoming_protocol: "imap".into(),
                incoming_host: "imap.163.com".into(),
                incoming_port: 993,
                smtp_host: "smtp.163.com".into(),
                smtp_port: 465,
                smtp_starttls: false,
                username: "chen_dev@163.com".into(),
                pop3_keep_on_server: true,
                color: "#c63a3a".into(),
                badge: "1".into(),
                last_sync_at: Some(now),
                created_at: now - 300,
            },
            Account {
                id: "demo-self".into(),
                name: "自建 POP3 (演示)".into(),
                email: "chen@mail.myhost.dev".into(),
                provider: "self".into(),
                incoming_protocol: "pop3".into(),
                incoming_host: "mail.myhost.dev".into(),
                incoming_port: 995,
                smtp_host: "mail.myhost.dev".into(),
                smtp_port: 465,
                smtp_starttls: false,
                username: "chen@mail.myhost.dev".into(),
                pop3_keep_on_server: true,
                color: "#1d6f5c".into(),
                badge: "自".into(),
                last_sync_at: Some(now),
                created_at: now - 200,
            },
        ];
        for a in &demo_accounts {
            self.upsert_account(a)?;
        }

        // 演示会话（含 3 封聚合线程、附件与远程图片提示）
        let t1 = "thr:welcome-v01";
        let m1 = EmailRecord {
            id: Uuid::new_v4().to_string(),
            account_id: "demo-qq".into(),
            thread_id: t1.into(),
            message_id: Some("<welcome-1@ordenmail.local>".into()),
            in_reply_to: None,
            references_header: None,
            folder: "inbox".into(),
            subject: "欢迎使用序邮 OrdenMail — Windows 轻量多风格邮箱客户端".into(),
            sender_name: "序邮团队".into(),
            sender_email: "hello@ordenmail.local".into(),
            to_addr: "28419302@qq.com".into(),
            cc_addr: String::new(),
            date_ts: now - 7200,
            snippet: "感谢体验序邮！这是演示会话的第一封往来邮件。".into(),
            body_text: "感谢体验序邮！这是演示会话的第一封往来邮件。你可以在设置中心删除演示账号并添加真实 QQ / 163 / Gmail / 自建邮箱。".into(),
            body_html: Some("<p>感谢体验<strong>序邮 OrdenMail</strong>！这是演示会话的第一封往来邮件。</p><p>你可以在「设置中心 → 账号与协议」删除演示账号，随时接入真实的 QQ / 163 / Gmail / 自建邮箱（支持 IMAP / SMTP / POP3）。</p>".into()),
            is_unread: false,
            is_starred: false,
            has_remote_images: false,
            tags: vec!["工作".into()],
            scheduled_at: None,
            attachments: vec![],
        };
        let m2 = EmailRecord {
            id: Uuid::new_v4().to_string(),
            account_id: "demo-qq".into(),
            thread_id: t1.into(),
            message_id: Some("<welcome-2@ordenmail.local>".into()),
            in_reply_to: Some("<welcome-1@ordenmail.local>".into()),
            references_header: Some("<welcome-1@ordenmail.local>".into()),
            folder: "inbox".into(),
            subject: "欢迎使用序邮 OrdenMail — Windows 轻量多风格邮箱客户端".into(),
            sender_name: "林知夏".into(),
            sender_email: "zhixia.lin@studio.design".into(),
            to_addr: "28419302@qq.com".into(),
            cc_addr: String::new(),
            date_ts: now - 1800,
            snippet: "试着切换列表右上角的「会话聚合」图标、底部 5 套风格与 24 栅格叠加尺。".into(),
            body_text: "试着切换列表右上角的会话聚合图标，查看这两封往来如何自动聚合与平铺；所有授权码均安全托管于 Windows 凭据管理器。".into(),
            body_html: Some("<p>试着体验这些首版核心功能：</p><ul><li><strong>多风格主题：</strong>瓷蓝 / 纸笺 / 松青 / 曜石 / 绯陶，均支持浅色与深色。</li><li><strong>会话聚合开关：</strong>点击中栏右上角按钮随时切换聚合 / 单封平铺。</li><li><strong>安全与隐私：</strong>授权码写入 Windows 凭据管理器；HTML 正文经 DOMPurify 与 sandbox iframe 隔离。</li></ul><blockquote>小提示：关闭窗口默认最小化到系统托盘，后台持续为你查收新邮件。</blockquote>".into()),
            is_unread: true,
            is_starred: true,
            has_remote_images: false,
            tags: vec!["工作".into()],
            scheduled_at: None,
            attachments: vec![AttachmentMeta {
                id: Uuid::new_v4().to_string(),
                email_id: String::new(),
                filename: "OrdenMail_QuickStart.pdf".into(),
                content_type: "application/pdf".into(),
                size_bytes: 1_240_000,
                local_path: None,
            }],
        };
        let m3 = EmailRecord {
            id: Uuid::new_v4().to_string(),
            account_id: "demo-163".into(),
            thread_id: "thr:invoice-demo".into(),
            message_id: Some("<inv-1@billing.cloud>".into()),
            in_reply_to: None,
            references_header: None,
            folder: "inbox".into(),
            subject: "【电子普通发票】云主机月度账单 ¥168.00".into(),
            sender_name: "电子发票平台".into(),
            sender_email: "invoice@billing.cloud".into(),
            to_addr: "chen_dev@163.com".into(),
            cc_addr: String::new(),
            date_ts: now - 86400,
            snippet: "可在「过滤规则」中点击试运行，体验自动归档并打上财务标签。".into(),
            body_text: "电子普通发票，金额 ¥168.00。可在本地过滤规则中试运行规则自动打标。".into(),
            body_html: Some("<p>您的 <strong>2026 年 12 月</strong>电子普通发票已开具，价税合计 <strong>¥168.00</strong>。</p><p>打开「设置中心 → 本地过滤规则」，点击「立即试运行」即可体验本地自动分类。</p>".into()),
            is_unread: true,
            is_starred: false,
            has_remote_images: false,
            tags: vec!["财务".into()],
            scheduled_at: None,
            attachments: vec![],
        };
        let m4 = EmailRecord {
            id: Uuid::new_v4().to_string(),
            account_id: "demo-self".into(),
            thread_id: "thr:digest-demo".into(),
            message_id: Some("<digest-1@weekly.dev>".into()),
            in_reply_to: None,
            references_header: None,
            folder: "inbox".into(),
            subject: "第 128 期：Windows 11 轻量化桌面与 HTML 邮件安全隔离".into(),
            sender_name: "Desktop Weekly".into(),
            sender_email: "digest@weekly.dev".into(),
            to_addr: "chen@mail.myhost.dev".into(),
            cc_addr: String::new(),
            date_ts: now - 10200,
            snippet: "本邮件包含远程图片占位，默认已为你拦截以防止追踪像素。".into(),
            body_text: "本邮件包含远程图片占位，默认已为你拦截以防止追踪像素。".into(),
            body_html: Some("<p>本邮件包含外部图片链接，默认已拦截以防止追踪像素回传 IP：</p><p><img src=\"https://example.com/tracker-pixel.png\" alt=\"远程横幅示例\" /></p><p>你可以点击上方横幅中的「加载外部图片」仅对本封放行。</p>".into()),
            is_unread: false,
            is_starred: false,
            has_remote_images: true,
            tags: vec!["订阅".into()],
            scheduled_at: None,
            attachments: vec![],
        };
        for mut m in [m1, m2, m3, m4] {
            for att in &mut m.attachments {
                att.email_id = m.id.clone();
            }
            self.insert_email(&m, None)?;
        }

        // 预置两条实用演示过滤规则
        self.upsert_rule(&MailRule {
            id: "rule-invoice".into(),
            name: "电子发票自动标记财务".into(),
            enabled: true,
            field: "sender".into(),
            pattern: "invoice@billing.cloud".into(),
            account_id: None,
            action: "tag:财务".into(),
            mute_notify: false,
            stop_processing: false,
            priority: 1,
        })?;
        self.upsert_rule(&MailRule {
            id: "rule-digest".into(),
            name: "订阅周刊归档且静音".into(),
            enabled: false,
            field: "sender".into(),
            pattern: "digest@weekly.dev".into(),
            account_id: None,
            action: "archive_mute".into(),
            mute_notify: true,
            stop_processing: true,
            priority: 2,
        })?;
        Ok(())
    }
}

fn map_account(r: &rusqlite::Row<'_>) -> rusqlite::Result<Account> {
    Ok(Account {
        id: r.get(0)?,
        name: r.get(1)?,
        email: r.get(2)?,
        provider: r.get(3)?,
        incoming_protocol: r.get(4)?,
        incoming_host: r.get(5)?,
        incoming_port: r.get::<_, u16>(6)?,
        smtp_host: r.get(7)?,
        smtp_port: r.get::<_, u16>(8)?,
        smtp_starttls: r.get::<_, i32>(9)? != 0,
        username: r.get(10)?,
        pop3_keep_on_server: r.get::<_, i32>(11)? != 0,
        color: r.get(12)?,
        badge: r.get(13)?,
        last_sync_at: r.get(14)?,
        created_at: r.get(15)?,
    })
}

fn map_email(r: &rusqlite::Row<'_>) -> rusqlite::Result<EmailRecord> {
    let tags_json: String = r.get(19)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    Ok(EmailRecord {
        id: r.get(0)?,
        account_id: r.get(1)?,
        thread_id: r.get(2)?,
        message_id: r.get(3)?,
        in_reply_to: r.get(4)?,
        references_header: r.get(5)?,
        folder: r.get(6)?,
        subject: r.get(7)?,
        sender_name: r.get(8)?,
        sender_email: r.get(9)?,
        to_addr: r.get(10)?,
        cc_addr: r.get(11)?,
        date_ts: r.get(12)?,
        snippet: r.get(13)?,
        body_text: r.get(14)?,
        body_html: r.get(15)?,
        is_unread: r.get::<_, i32>(16)? != 0,
        is_starred: r.get::<_, i32>(17)? != 0,
        has_remote_images: r.get::<_, i32>(18)? != 0,
        tags,
        scheduled_at: r.get(20)?,
        attachments: vec![],
    })
}

fn load_attachments(conn: &Connection, email_id: &str) -> AppResult<Vec<AttachmentMeta>> {
    let mut stmt = conn.prepare(
        "SELECT id, email_id, filename, content_type, size_bytes, local_path
         FROM attachments WHERE email_id = ?1",
    )?;
    let rows = stmt.query_map([email_id], |r| {
        Ok(AttachmentMeta {
            id: r.get(0)?,
            email_id: r.get(1)?,
            filename: r.get(2)?,
            content_type: r.get(3)?,
            size_bytes: r.get::<_, i64>(4)? as u64,
            local_path: r.get(5)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fts5_trigram_finds_chinese_substrings() {
        let db = Database::open_in_memory().unwrap();
        db.seed_demo_data().unwrap();

        // 3 字以上走 FTS5 trigram
        let hits = db
            .list_emails(&EmailQuery {
                search: Some("电子普通发票".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].subject.contains("发票"));

        // 2 字短词走 LIKE 回退
        let short_hits = db
            .list_emails(&EmailQuery {
                search: Some("序邮".into()),
                ..Default::default()
            })
            .unwrap();
        assert!(!short_hits.is_empty());
    }

    #[test]
    fn outbox_cancel_restores_email_and_removes_from_scheduled() {
        let db = Database::open_in_memory().unwrap();
        db.seed_demo_data().unwrap();
        let now = Utc::now().timestamp();
        let email = EmailRecord {
            id: "sched-1".into(),
            account_id: "demo-qq".into(),
            thread_id: "thr:sched-1".into(),
            message_id: None,
            in_reply_to: None,
            references_header: None,
            folder: "scheduled".into(),
            subject: "定时测试".into(),
            sender_name: "我".into(),
            sender_email: "28419302@qq.com".into(),
            to_addr: "a@b.com".into(),
            cc_addr: String::new(),
            date_ts: now,
            snippet: "你好".into(),
            body_text: "你好".into(),
            body_html: None,
            is_unread: false,
            is_starred: false,
            has_remote_images: false,
            tags: vec![],
            scheduled_at: Some(now + 60),
            attachments: vec![],
        };
        db.insert_email(&email, None).unwrap();
        db.enqueue_outbox(&OutboxItem {
            id: "ob-1".into(),
            account_id: "demo-qq".into(),
            email_id: "sched-1".into(),
            status: "scheduled".into(),
            scheduled_at: now + 60,
            retry_count: 0,
            last_error: None,
        })
        .unwrap();

        let restored = db.cancel_outbox_by_email("sched-1").unwrap();
        assert!(restored.is_some());
        assert_eq!(db.folder_counts(None).unwrap().scheduled, 0);
    }
}
