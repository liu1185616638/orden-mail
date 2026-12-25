mod auth;
mod commands;
mod db;
mod error;
mod models;
mod protocol;
mod rules;
mod scheduler;
mod threading;
mod updater;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

use crate::commands::apply_window_material;
use crate::db::Database;
use crate::scheduler::{refresh_tray_tooltip, start_background_workers, sync_all_accounts, AppState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 初始化应用本地数据目录与 SQLite 数据库
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| dirs::data_local_dir().unwrap_or_default().join("OrdenMail"));
            let db_path = data_dir.join("ordenmail.db");
            let attachments_dir = data_dir.join("attachments");
            let db = Arc::new(Database::open(&db_path)?);
            let settings = db.load_settings().unwrap_or_default();

            app.manage(AppState {
                db: db.clone(),
                attachments_dir,
                update_cancel: Arc::new(AtomicBool::new(false)),
            });

            // 应用 Windows 11 原生背景材质（Mica / Acrylic）
            apply_window_material(app.handle(), &settings.material, &settings.theme);

            // 创建系统托盘菜单：显示主窗 / 立即查收 / 撰写邮件 / 退出
            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let sync_item = MenuItem::with_id(app, "sync", "立即查收邮件", true, None::<&str>)?;
            let compose_item = MenuItem::with_id(app, "compose", "撰写新邮件", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "彻底退出序邮", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &sync_item, &compose_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .tooltip("序邮 · OrdenMail");
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "compose" => {
                        show_main_window(app);
                        let _ = app.emit("ui:open-composer", ());
                    }
                    "sync" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(state) = handle.try_state::<AppState>() {
                                let _ = sync_all_accounts(&handle, &state).await;
                            }
                        });
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    // 仅响应左键抬起（MouseButtonState::Up），避免 Down 显示 + Up 隐藏造成反复闪烁；
                    // 点击托盘图标直接唤起并置顶主窗口（隐藏/最小化/被遮挡均可一次唤醒）
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            refresh_tray_tooltip(app.handle(), &db);
            // 启动后台发件调度与定时轮询任务
            start_background_workers(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭主窗口时依据设置最小化到系统托盘，确保后台持续收信与执行定时发件
            if let WindowEvent::CloseRequested { api, .. } = event {
                let close_to_tray = window
                    .app_handle()
                    .try_state::<AppState>()
                    .and_then(|s| s.db.load_settings().ok())
                    .map(|st| st.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_accounts,
            commands::save_account,
            commands::delete_account,
            commands::test_account_connection,
            commands::sync_now,
            commands::list_emails,
            commands::folder_counts,
            commands::set_email_flag,
            commands::move_email,
            commands::delete_email_permanent,
            commands::mark_all_read,
            commands::submit_email,
            commands::save_draft,
            commands::cancel_outbox_email,
            commands::send_scheduled_now,
            commands::list_rules,
            commands::save_rule,
            commands::delete_rule,
            commands::run_rules_now,
            commands::load_settings,
            commands::save_settings,
            commands::preview_native_notification,
            commands::seed_demo_data,
            commands::open_attachment,
            commands::reveal_attachment,
            commands::save_attachment_as,
            commands::get_app_version,
            commands::get_window_platform,
            commands::start_window_drag,
            commands::start_window_resize,
            commands::is_window_maximized,
            commands::toggle_window_maximize,
            commands::minimize_window,
            commands::close_window,
            commands::check_for_updates,
            commands::download_update,
            commands::cancel_update_download,
            commands::install_update,
            commands::open_release_page,
        ])
        .run(tauri::generate_context!())
        .expect("启动序邮桌面客户端失败");
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
