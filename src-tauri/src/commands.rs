use std::path::PathBuf;
use std::sync::atomic::Ordering;

use chrono::Utc;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::auth;
use crate::error::{AppError, AppResult};
use crate::models::{
    Account, AccountInput, AppSettings, AttachmentMeta, ComposeRequest, EmailQuery, EmailRecord,
    FolderCounts, MailRule, OutboxItem, SyncSummary, UpdateCheckResult, UpdateDownloadResult,
};
use crate::protocol::{imap, pop3};
use crate::rules;
use crate::scheduler::{refresh_tray_tooltip, send_native_notification, sync_all_accounts, AppState};
use crate::updater;

#[tauri::command]
pub fn list_accounts(state: State<'_, AppState>) -> AppResult<Vec<Account>> {
    state.db.list_accounts()
}

#[tauri::command]
pub fn save_account(state: State<'_, AppState>, input: AccountInput) -> AppResult<Account> {
    if input.email.trim().is_empty() {
        return Err(AppError::InvalidInput("邮箱地址不能为空".into()));
    }
    let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let existing = state.db.get_account(&id).ok();
    let badge: String = match input.provider.as_str() {
        "qq" => "Q".into(),
        "163" => "1".into(),
        "gmail" => "G".into(),
        _ => input
            .name
            .chars()
            .next()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "自".into()),
    };
    let account = Account {
        id: id.clone(),
        name: input.name.trim().to_string(),
        email: input.email.trim().to_string(),
        provider: input.provider,
        incoming_protocol: input.incoming_protocol,
        incoming_host: input.incoming_host.trim().to_string(),
        incoming_port: input.incoming_port,
        smtp_host: input.smtp_host.trim().to_string(),
        smtp_port: input.smtp_port,
        smtp_starttls: input.smtp_starttls,
        username: if input.username.trim().is_empty() {
            input.email.trim().to_string()
        } else {
            input.username.trim().to_string()
        },
        pop3_keep_on_server: input.pop3_keep_on_server,
        color: input.color,
        badge,
        last_sync_at: existing.as_ref().and_then(|e| e.last_sync_at),
        created_at: existing
            .map(|e| e.created_at)
            .unwrap_or_else(|| Utc::now().timestamp()),
    };

    state.db.upsert_account(&account)?;
    // 非演示账号将授权码/密码安全保存至 Windows 凭据管理器
    if !input.secret.trim().is_empty() && !id.starts_with("demo-") {
        auth::save_secret(&id, input.secret.trim())?;
    }
    Ok(account)
}

#[tauri::command]
pub fn delete_account(state: State<'_, AppState>, app: AppHandle, id: String) -> AppResult<()> {
    state.db.delete_account(&id)?;
    if !id.starts_with("demo-") {
        let _ = auth::delete_secret(&id);
    }
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

#[tauri::command]
pub async fn test_account_connection(input: AccountInput) -> AppResult<String> {
    if input.secret.trim().is_empty() {
        return Err(AppError::InvalidInput("请填写授权码或密码后再测试连接".into()));
    }
    let user = if input.username.trim().is_empty() {
        input.email.trim()
    } else {
        input.username.trim()
    };
    if input.incoming_protocol == "pop3" {
        pop3::test_connection(&input.incoming_host, input.incoming_port, user, input.secret.trim())
            .await?;
        Ok("POP3 TLS 连接与认证成功".into())
    } else {
        let folders = imap::test_connection(
            &input.incoming_host,
            input.incoming_port,
            user,
            input.secret.trim(),
        )
        .await?;
        Ok(format!(
            "IMAP 连接成功，识别到 {} 个文件夹（已支持中文 UTF-7 解码）",
            folders.len()
        ))
    }
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, state: State<'_, AppState>) -> AppResult<SyncSummary> {
    Ok(sync_all_accounts(&app, &state).await)
}

#[tauri::command]
pub fn list_emails(state: State<'_, AppState>, query: EmailQuery) -> AppResult<Vec<EmailRecord>> {
    state.db.list_emails(&query)
}

#[tauri::command]
pub fn folder_counts(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> AppResult<FolderCounts> {
    state.db.folder_counts(account_id.as_deref())
}

#[tauri::command]
pub fn set_email_flag(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    field: String,
    value: bool,
) -> AppResult<()> {
    state.db.set_email_flag(&id, &field, value)?;
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

#[tauri::command]
pub fn move_email(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    folder: String,
) -> AppResult<()> {
    state.db.move_email(&id, &folder)?;
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

#[tauri::command]
pub fn delete_email_permanent(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<()> {
    state.db.delete_email(&id)?;
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

#[tauri::command]
pub fn mark_all_read(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder: String,
) -> AppResult<()> {
    state.db.mark_all_read(account_id.as_deref(), &folder)?;
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

/// 发送或定时发送邮件：写入本地 Outbox 队列（撤销延迟或定时投递）
#[tauri::command]
pub fn submit_email(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ComposeRequest,
) -> AppResult<EmailRecord> {
    let account = state.db.get_account(&req.account_id)?;
    let settings = state.db.load_settings().unwrap_or_default();
    let now = Utc::now().timestamp();
    let is_scheduled = req.scheduled_at.is_some();
    let execute_at = req
        .scheduled_at
        .unwrap_or_else(|| now + settings.undo_seconds as i64);

    let email_id = Uuid::new_v4().to_string();
    let msg_id = format!("<{}@ordenmail.local>", Uuid::new_v4());
    let thread_id = crate::threading::resolve_thread_id(
        Some(&msg_id),
        req.in_reply_to.as_deref(),
        req.references_header.as_deref(),
        &req.subject,
        |mid| state.db.find_thread_by_msgid(mid),
    );

    let attachments = req
        .attachment_paths
        .into_iter()
        .filter_map(|p| {
            let path = std::path::Path::new(&p);
            let meta = std::fs::metadata(path).ok()?;
            let filename = path.file_name()?.to_string_lossy().to_string();
            Some(AttachmentMeta {
                id: Uuid::new_v4().to_string(),
                email_id: email_id.clone(),
                filename,
                content_type: "application/octet-stream".into(),
                size_bytes: meta.len(),
                local_path: Some(p),
            })
        })
        .collect();

    let snippet: String = req.body_text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect();
    let record = EmailRecord {
        id: email_id.clone(),
        account_id: account.id.clone(),
        thread_id,
        message_id: Some(msg_id),
        in_reply_to: req.in_reply_to,
        references_header: req.references_header,
        folder: if is_scheduled { "scheduled" } else { "sent" }.into(),
        subject: if req.subject.trim().is_empty() {
            "（无主题）".into()
        } else {
            req.subject.trim().to_string()
        },
        sender_name: account.name.clone(),
        sender_email: account.email.clone(),
        to_addr: req.to_addr.trim().to_string(),
        cc_addr: req.cc_addr.unwrap_or_default().trim().to_string(),
        date_ts: now,
        snippet,
        body_text: req.body_text,
        body_html: None,
        is_unread: false,
        is_starred: false,
        has_remote_images: false,
        tags: vec![],
        scheduled_at: req.scheduled_at,
        attachments,
    };

    state.db.insert_email(&record, None)?;
    state.db.enqueue_outbox(&OutboxItem {
        id: Uuid::new_v4().to_string(),
        account_id: account.id,
        email_id,
        status: if is_scheduled {
            "scheduled"
        } else {
            "undo_window"
        }
        .into(),
        scheduled_at: execute_at,
        retry_count: 0,
        last_error: None,
    })?;
    let _ = app.emit("mail:updated", ());
    Ok(record)
}

#[tauri::command]
pub fn save_draft(state: State<'_, AppState>, req: ComposeRequest) -> AppResult<EmailRecord> {
    let account = state.db.get_account(&req.account_id)?;
    let now = Utc::now().timestamp();
    let id = Uuid::new_v4().to_string();
    let snippet: String = req.body_text.chars().take(120).collect();
    let record = EmailRecord {
        id: id.clone(),
        account_id: account.id,
        thread_id: format!("thr:draft-{id}"),
        message_id: None,
        in_reply_to: req.in_reply_to,
        references_header: req.references_header,
        folder: "drafts".into(),
        subject: if req.subject.trim().is_empty() {
            "（无主题草稿）".into()
        } else {
            req.subject.trim().to_string()
        },
        sender_name: account.name,
        sender_email: account.email,
        to_addr: req.to_addr,
        cc_addr: req.cc_addr.unwrap_or_default(),
        date_ts: now,
        snippet,
        body_text: req.body_text,
        body_html: None,
        is_unread: false,
        is_starred: false,
        has_remote_images: false,
        tags: vec![],
        scheduled_at: None,
        attachments: vec![],
    };
    state.db.insert_email(&record, None)?;
    Ok(record)
}

#[tauri::command]
pub fn cancel_outbox_email(
    state: State<'_, AppState>,
    email_id: String,
) -> AppResult<Option<EmailRecord>> {
    state.db.cancel_outbox_by_email(&email_id)
}

#[tauri::command]
pub fn send_scheduled_now(state: State<'_, AppState>, email_id: String) -> AppResult<()> {
    state
        .db
        .expedite_outbox_by_email(&email_id, Utc::now().timestamp())
}

// ---------------- 本地过滤规则 ----------------

#[tauri::command]
pub fn list_rules(state: State<'_, AppState>) -> AppResult<Vec<MailRule>> {
    state.db.list_rules()
}

#[tauri::command]
pub fn save_rule(state: State<'_, AppState>, mut rule: MailRule) -> AppResult<MailRule> {
    if rule.id.trim().is_empty() {
        rule.id = Uuid::new_v4().to_string();
    }
    state.db.upsert_rule(&rule)?;
    Ok(rule)
}

#[tauri::command]
pub fn delete_rule(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_rule(&id)
}

#[tauri::command]
pub fn run_rules_now(state: State<'_, AppState>) -> AppResult<usize> {
    let active_rules = state.db.list_rules()?;
    let inbox = state.db.list_emails(&EmailQuery {
        folder: Some("inbox".into()),
        ..Default::default()
    })?;
    let mut changed_count = 0;
    for mut email in inbox {
        let outcome = rules::apply_rules(&mut email, &active_rules);
        if outcome.changed {
            state.db.update_email_metadata(&email)?;
            changed_count += 1;
        }
    }
    Ok(changed_count)
}

// ---------------- 设置、窗口材质、通知与演示数据 ----------------

#[tauri::command]
pub fn load_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.db.load_settings()
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> AppResult<()> {
    state.db.save_settings(&settings)?;
    apply_window_material(&app, &settings.material, &settings.theme);
    Ok(())
}

#[tauri::command]
pub fn preview_native_notification(app: AppHandle) -> AppResult<()> {
    send_native_notification(&app, "序邮 · 新邮件提醒", "Windows 原生通知通道工作正常");
    Ok(())
}

#[tauri::command]
pub fn seed_demo_data(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    state.db.seed_demo_data()?;
    refresh_tray_tooltip(&app, &state.db);
    Ok(())
}

/// 确保附件在本地磁盘存在；演示账号的示例附件按需生成一份真实可读文件
fn ensure_attachment_file(state: &AppState, attachment_id: &str) -> AppResult<PathBuf> {
    let att = state.db.get_attachment(attachment_id)?;
    if let Some(ref p) = att.local_path {
        let path = PathBuf::from(p);
        if path.exists() {
            return Ok(path);
        }
    }

    // 若属于演示账号的示例附件，在本地附件目录生成真实文件便于直接点击预览
    let email = state.db.get_email(&att.email_id)?;
    if email.account_id.starts_with("demo-") {
        let demo_dir = state.attachments_dir.join("demo");
        std::fs::create_dir_all(&demo_dir)?;
        let safe_name = att
            .filename
            .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
        let path = demo_dir.join(&safe_name);
        if !path.exists() {
            if safe_name.to_lowercase().ends_with(".pdf") {
                std::fs::write(&path, build_demo_pdf_bytes(&att.filename))?;
            } else {
                let text = format!(
                    "序邮 (OrdenMail) 示例附件：{}\n所属邮件：{}\n\n接入真实邮箱账号后，此处将直接打开接收到的原始附件文件。",
                    att.filename, email.subject
                );
                std::fs::write(&path, text)?;
            }
        }
        let path_str = path.to_string_lossy().to_string();
        let _ = state.db.update_attachment_path(&att.id, &path_str);
        return Ok(path);
    }

    Err(AppError::NotFound(format!(
        "附件「{}」的本地缓存文件不存在，请尝试重新同步该邮件",
        att.filename
    )))
}

/// 生成一份偏移量严格正确的极简标准 PDF 1.4 字节流（Edge / Acrobat 均可直接打开）
fn build_demo_pdf_bytes(filename: &str) -> Vec<u8> {
    let safe_ascii: String = filename
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || "._- ".contains(c) { c } else { '_' })
        .collect();
    let stream_body = format!(
        "BT\n/F1 20 Tf\n72 740 Td\n(OrdenMail QuickStart Attachment) Tj\n0 -32 Td\n/F1 12 Tf\n(File: {safe_ascii}) Tj\n0 -22 Td\n(This is a demo PDF generated locally by OrdenMail.) Tj\n0 -22 Td\n(Real IMAP/POP3 attachments open directly from your local cache.) Tj\nET\n"
    );
    let objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_string(),
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_string(),
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n".to_string(),
        "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n".to_string(),
        format!(
            "5 0 obj\n<< /Length {} >>\nstream\n{}endstream\nendobj\n",
            stream_body.len(),
            stream_body
        ),
    ];

    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = Vec::with_capacity(objects.len());
    for obj in &objects {
        offsets.push(out.len());
        out.extend_from_slice(obj.as_bytes());
    }
    let xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for off in offsets {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    out
}

/// 使用系统默认关联程序直接打开本地附件
#[tauri::command]
pub fn open_attachment(state: State<'_, AppState>, attachment_id: String) -> AppResult<()> {
    let path = ensure_attachment_file(&state, &attachment_id)?;
    open_path_in_os(&path)
}

/// 在 Windows 资源管理器中打开并高亮选中该附件
#[tauri::command]
pub fn reveal_attachment(state: State<'_, AppState>, attachment_id: String) -> AppResult<()> {
    let path = ensure_attachment_file(&state, &attachment_id)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn()?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

/// 将附件另存为至用户指定目标路径
#[tauri::command]
pub fn save_attachment_as(
    state: State<'_, AppState>,
    attachment_id: String,
    dest_path: String,
) -> AppResult<()> {
    let src = ensure_attachment_file(&state, &attachment_id)?;
    std::fs::copy(&src, &dest_path)?;
    Ok(())
}

/// 返回当前安装包语义化版本号（读取自 Cargo.toml）
#[tauri::command]
pub fn get_app_version() -> String {
    updater::CURRENT_VERSION.to_string()
}

/// 返回窗口渲染平台标识（win11 | win10 | other），供前端适配圆角与阴影策略
#[tauri::command]
pub fn get_window_platform() -> String {
    #[cfg(target_os = "windows")]
    {
        if is_windows_11() {
            "win11".into()
        } else {
            "win10".into()
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        "other".into()
    }
}

/// 发起原生窗口拖动（Windows 下直走主线程 ReleaseCapture + WM_SYSCOMMAND SC_MOVE|2，
/// 规避 tao 在 Win10 下 guard.dragging 锁死与错误 lParam 导致拖拽/缩放彻底失效的问题）
#[tauri::command]
pub fn start_window_drag(window: tauri::WebviewWindow) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{POINT, RECT};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetWindowRect, IsZoomed, PostMessageW, SetForegroundWindow, SetWindowPos,
            ShowWindow, SWP_NOSIZE, SWP_NOZORDER, SW_RESTORE, WM_SYSCOMMAND,
        };
        // SC_MOVE (0xF010) | HTCAPTION (0x0002) = 0xF012，兼容 Win10/Win11 无边框与 Aero Snap
        const SC_MOVE_CAPTION: usize = 0xF012;
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::Protocol(format!("获取窗口句柄失败：{e}")))?
            .0 as isize;
        let _ = window.run_on_main_thread(move || unsafe {
            let h = hwnd as *mut std::ffi::c_void;
            // 若调用到达主线程时鼠标主键已松开（如快速单击/双击），则不发 SC_MOVE 防止进入键盘移动模式
            let primary_down = ((GetAsyncKeyState(VK_LBUTTON as i32)
                | GetAsyncKeyState(VK_RBUTTON as i32)) as u16
                & 0x8000)
                != 0;
            if !primary_down {
                return;
            }
            let mut pt = POINT { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pt);
            // 若窗口当前处于最大化态，先还原并按横向比例将标题栏贴齐至鼠标下方，再无缝转入拖动
            if IsZoomed(h) != 0 {
                let mut max_rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                let _ = GetWindowRect(h, &mut max_rect);
                let max_w = (max_rect.right - max_rect.left).max(1);
                let ratio = ((pt.x - max_rect.left) as f64 / max_w as f64).clamp(0.15, 0.85);
                let _ = ShowWindow(h, SW_RESTORE);
                let mut rest_rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                let _ = GetWindowRect(h, &mut rest_rect);
                let rest_w = rest_rect.right - rest_rect.left;
                // Win10 非最大化态顶部含 14px 透明阴影画布，标题栏中心约在 34px 处；Win11 约在 20px 处
                let title_offset = if is_windows_11() { 20 } else { 34 };
                let new_x = pt.x - (rest_w as f64 * ratio) as i32;
                let new_y = (pt.y - title_offset).max(max_rect.top);
                let _ = SetWindowPos(
                    h,
                    std::ptr::null_mut(),
                    new_x,
                    new_y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER,
                );
            }
            let _ = SetForegroundWindow(h);
            let _ = ReleaseCapture();
            // 打包标准 MAKELPARAM(x, y) 真实屏幕坐标（支持多屏负坐标），彻底规避 tao 栈指针错误
            let lparam =
                ((pt.x as i16 as u16 as usize) | ((pt.y as i16 as u16 as usize) << 16)) as isize;
            let _ = PostMessageW(h, WM_SYSCOMMAND, SC_MOVE_CAPTION, lparam);
        });
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        window
            .start_dragging()
            .map_err(|e| AppError::Protocol(format!("启动窗口拖动失败：{e}")))
    }
}

/// 发起原生 8 方向边缘/四角缩放（Windows 下直走 WM_SYSCOMMAND SC_SIZE | WMSZ_*）
#[tauri::command]
pub fn start_window_resize(window: tauri::WebviewWindow, direction: String) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, IsZoomed, PostMessageW, SetForegroundWindow, WM_SYSCOMMAND,
        };
        // SC_SIZE (0xF000) | WMSZ_* (1..=8)
        let sc_size: usize = match direction.as_str() {
            "West" => 0xF001,
            "East" => 0xF002,
            "North" => 0xF003,
            "NorthWest" => 0xF004,
            "NorthEast" => 0xF005,
            "South" => 0xF006,
            "SouthWest" => 0xF007,
            "SouthEast" => 0xF008,
            _ => return Err(AppError::InvalidInput(format!("无效的缩放方向：{direction}"))),
        };
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::Protocol(format!("获取窗口句柄失败：{e}")))?
            .0 as isize;
        let _ = window.run_on_main_thread(move || unsafe {
            let h = hwnd as *mut std::ffi::c_void;
            // 最大化态或鼠标已松开时不触发边框缩放
            if IsZoomed(h) != 0 {
                return;
            }
            let primary_down = ((GetAsyncKeyState(VK_LBUTTON as i32)
                | GetAsyncKeyState(VK_RBUTTON as i32)) as u16
                & 0x8000)
                != 0;
            if !primary_down {
                return;
            }
            let mut pt = POINT { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pt);
            let _ = SetForegroundWindow(h);
            let _ = ReleaseCapture();
            let lparam =
                ((pt.x as i16 as u16 as usize) | ((pt.y as i16 as u16 as usize) << 16)) as isize;
            let _ = PostMessageW(h, WM_SYSCOMMAND, sc_size, lparam);
        });
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, direction);
        Ok(())
    }
}

/// 查询主窗口真实最大化状态（Windows 下直读 Win32 IsZoomed，避免 tao 内部状态滞后）
#[tauri::command]
pub fn is_window_maximized(window: tauri::WebviewWindow) -> AppResult<bool> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::IsZoomed;
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::Protocol(format!("获取窗口句柄失败：{e}")))?
            .0 as *mut std::ffi::c_void;
        return Ok(unsafe { IsZoomed(hwnd) != 0 });
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(window.is_maximized().unwrap_or(false))
    }
}

/// 切换主窗口最大化 / 还原状态，并返回切换后的最新最大化状态
#[tauri::command]
pub fn toggle_window_maximize(window: tauri::WebviewWindow) -> AppResult<bool> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            IsZoomed, ShowWindow, SW_MAXIMIZE, SW_RESTORE,
        };
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::Protocol(format!("获取窗口句柄失败：{e}")))?
            .0 as isize;
        let was_max = unsafe { IsZoomed(hwnd as *mut std::ffi::c_void) != 0 };
        let next_max = !was_max;
        let _ = window.run_on_main_thread(move || unsafe {
            let h = hwnd as *mut std::ffi::c_void;
            // 直接触发 Win32 ShowWindow，自动联动 WM_NCCALCSIZE（不遮挡任务栏）与 WM_SIZE 同步
            let _ = ShowWindow(h, if next_max { SW_MAXIMIZE } else { SW_RESTORE });
        });
        return Ok(next_max);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let was_max = window.is_maximized().unwrap_or(false);
        if was_max {
            window
                .unmaximize()
                .map_err(|e| AppError::Protocol(format!("还原窗口失败：{e}")))?;
            Ok(false)
        } else {
            window
                .maximize()
                .map_err(|e| AppError::Protocol(format!("最大化窗口失败：{e}")))?;
            Ok(true)
        }
    }
}

/// 最小化主窗口至任务栏
#[tauri::command]
pub fn minimize_window(window: tauri::WebviewWindow) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_MINIMIZE};
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::Protocol(format!("获取窗口句柄失败：{e}")))?
            .0 as isize;
        let _ = window.run_on_main_thread(move || unsafe {
            let _ = ShowWindow(hwnd as *mut std::ffi::c_void, SW_MINIMIZE);
        });
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        window
            .minimize()
            .map_err(|e| AppError::Protocol(format!("最小化窗口失败：{e}")))
    }
}

/// 触发主窗口关闭请求（受设置中「关闭最小化到托盘」策略控制）
#[tauri::command]
pub fn close_window(window: tauri::WebviewWindow) -> AppResult<()> {
    window
        .close()
        .map_err(|e| AppError::Protocol(format!("关闭窗口失败：{e}")))
}

/// 从 GitHub Releases 检查是否存在更新版本
#[tauri::command]
pub async fn check_for_updates() -> AppResult<UpdateCheckResult> {
    updater::check_github_update().await
}

/// 从 GitHub 流式下载安装包，下载期间通过 `update:download-progress` 推送进度
#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    filename: String,
    expected_sha256: Option<String>,
) -> AppResult<UpdateDownloadResult> {
    updater::download_update(
        &app,
        state.update_cancel.clone(),
        url,
        filename,
        expected_sha256,
    )
    .await
}

/// 取消正在进行的更新下载任务
#[tauri::command]
pub fn cancel_update_download(state: State<'_, AppState>) -> AppResult<()> {
    state.update_cancel.store(true, Ordering::SeqCst);
    Ok(())
}

/// 启动已下载的 Windows 安装程序并退出当前序邮主进程以完成升级
#[tauri::command]
pub fn install_update(app: AppHandle, installer_path: String) -> AppResult<()> {
    updater::launch_installer_and_exit(&app, &installer_path)
}

/// 在系统默认浏览器中打开序邮 GitHub Release 页面
#[tauri::command]
pub fn open_release_page(url: Option<String>) -> AppResult<()> {
    updater::open_github_release_page(url)
}

/// Windows 原生 ShellExecuteW 打开文件（不闪控制台窗口、支持中文与空格路径）
fn open_path_in_os(path: &std::path::Path) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = "open\0".encode_utf16().collect();
        let file: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            ) as isize
        };
        if code <= 32 {
            return Err(AppError::Io(std::io::Error::other(format!(
                "无法调用系统关联程序打开附件（错误码：{code}）"
            ))));
        }
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

/// 通过 ntdll!RtlGetVersion 获取真实 Windows Build 版本号（不受兼容性 manifest 伪装）
#[cfg(target_os = "windows")]
pub fn windows_build_number() -> u32 {
    #[repr(C)]
    struct RtlOsVersionInfoW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(lp_version_information: *mut RtlOsVersionInfoW) -> i32;
    }

    unsafe {
        let mut info = RtlOsVersionInfoW {
            dw_os_version_info_size: std::mem::size_of::<RtlOsVersionInfoW>() as u32,
            dw_major_version: 0,
            dw_minor_version: 0,
            dw_build_number: 0,
            dw_platform_id: 0,
            sz_csd_version: [0; 128],
        };
        if RtlGetVersion(&mut info) == 0 {
            return info.dw_build_number;
        }
    }
    0
}

/// 判断当前是否为 Windows 11（内核 Build >= 22000）
#[cfg(target_os = "windows")]
pub fn is_windows_11() -> bool {
    windows_build_number() >= 22000
}

/// 按 Windows 11 / Windows 10 分别应用最佳窗口圆角、阴影与背景材质：
/// - Windows 11：使用 DWM 原生 DWMWCP_ROUND 圆角、原生阴影与 Mica / Acrylic 材质；
/// - Windows 10：禁用会导致拖动严重掉帧的 ACCENT_ENABLE_ACRYLICBLURBEHIND，关闭冲突的原生直角阴影，
///   保留透明 WebView2 表面由前端绘制丝滑无延迟的圆角边框与柔和四周阴影。
pub fn apply_window_material(app: &AppHandle, material: &str, theme: &str) {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWCP_ROUND, DWMWA_WINDOW_CORNER_PREFERENCE,
        };

        if let Some(window) = app.get_webview_window("main") {
            let dark = theme == "dark";
            if !is_windows_11() {
                // Windows 10 专用高性能路径：绝不触碰 SetWindowCompositionAttribute / Acrylic（根治拖动高延迟），
                // 关闭冲突的原生直角阴影，由前端在透明表面上渲染流畅的圆角边框与柔和四周阴影。
                let _ = window.set_shadow(false);
                let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                return;
            }

            // Windows 11 原生路径：先清除旧材质，再启用 DWM 原生圆角裁剪与系统阴影
            let _ = window_vibrancy::clear_mica(&window);
            let _ = window_vibrancy::clear_acrylic(&window);
            let _ = window.set_shadow(true);
            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    let pref = DWMWCP_ROUND;
                    let _ = DwmSetWindowAttribute(
                        hwnd.0 as _,
                        DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                        &pref as *const _ as *const _,
                        std::mem::size_of_val(&pref) as u32,
                    );
                }
            }

            match material {
                "mica" => {
                    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                    if window_vibrancy::apply_mica(&window, Some(dark)).is_err() {
                        let bg = if dark {
                            tauri::window::Color(23, 26, 33, 255)
                        } else {
                            tauri::window::Color(238, 241, 246, 255)
                        };
                        let _ = window.set_background_color(Some(bg));
                    }
                }
                "acrylic" => {
                    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                    let color = if dark { (22, 26, 35, 160) } else { (242, 246, 252, 160) };
                    let _ = window_vibrancy::apply_acrylic(&window, Some(color));
                }
                _ => {
                    let bg = if dark {
                        tauri::window::Color(23, 26, 33, 255)
                    } else {
                        tauri::window::Color(238, 241, 246, 255)
                    };
                    let _ = window.set_background_color(Some(bg));
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, material, theme);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_minimal_pdf_structure() {
        let bytes = build_demo_pdf_bytes("OrdenMail_QuickStart.pdf");
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.starts_with("%PDF-1.4\n"));
        assert!(text.contains("xref\n0 6\n"));
        assert!(text.ends_with("%%EOF\n"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn detects_real_windows_build_number() {
        let build = windows_build_number();
        assert!(build >= 10240, "Windows 10/11 Build 号应不低于 10240，实际为 {build}");
    }

    #[test]
    fn packs_negative_multi_monitor_lparam_coords() {
        let pack = |x: i32, y: i32| -> isize {
            ((x as i16 as u16 as usize) | ((y as i16 as u16 as usize) << 16)) as isize
        };
        let lp = pack(-320, 480);
        let unpacked_x = (lp as usize & 0xFFFF) as u16 as i16;
        let unpacked_y = ((lp as usize >> 16) & 0xFFFF) as u16 as i16;
        assert_eq!((unpacked_x, unpacked_y), (-320, 480));
    }
}
