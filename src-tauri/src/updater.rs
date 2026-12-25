use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::StreamExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use crate::error::{AppError, AppResult};
use crate::models::{UpdateCheckResult, UpdateDownloadProgress, UpdateDownloadResult};

/// GitHub 仓库归属与名称（用于检查 Latest Release 与校验下载源）
pub const GITHUB_OWNER: &str = "liu1185616638";
pub const GITHUB_REPO: &str = "orden-mail";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// GitHub Releases 页面默认地址（用于手动兜底下载）
pub fn github_releases_url() -> String {
    format!("https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/releases")
}

/// GitHub Releases API 返回的单个资产结构
#[derive(Debug, Clone, Deserialize)]
struct GithubAsset {
    name: String,
    size: u64,
    browser_download_url: String,
    /// GitHub API v2025+ 返回的完整性摘要，如 "sha256:0afefac..."
    #[serde(default)]
    digest: Option<String>,
}

/// GitHub Latest Release API 响应结构
#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    html_url: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

/// 构造带超时与规范 User-Agent 的 HTTP 客户端（使用操作系统原生证书链验证器，兼容企业内网代理根证书）
fn build_http_client(timeout_secs: u64) -> AppResult<reqwest::Client> {
    let user_agent = format!("OrdenMail/{CURRENT_VERSION} (+https://github.com/{GITHUB_OWNER}/{GITHUB_REPO})");
    let mut builder = reqwest::Client::builder()
        .user_agent(user_agent)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout_secs));
    if let Ok(tls_cfg) = crate::protocol::build_tls_client_config(true) {
        builder = builder.use_preconfigured_tls(tls_cfg);
    }
    builder
        .build()
        .map_err(|e| AppError::Update(format!("初始化更新 HTTP 客户端失败：{e}")))
}

/// 获取更新包专属本地临时目录（%TEMP%/OrdenMail-Update）
pub fn update_temp_dir() -> PathBuf {
    std::env::temp_dir().join("OrdenMail-Update")
}

/// 规范化版本号（去除首尾空白及前缀 v/V）
pub fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .to_string()
}

/// 解析语义化版本号为 ((major, minor, patch), 可选预发布后缀)
fn parse_semver(raw: &str) -> Option<((u64, u64, u64), Option<String>)> {
    let cleaned = normalize_version(raw);
    if cleaned.is_empty() {
        return None;
    }
    // 先剥离 +build 元数据，再拆分 -prerelease 后缀
    let without_build = cleaned.split('+').next().unwrap_or("");
    let mut parts = without_build.splitn(2, '-');
    let core = parts.next().unwrap_or("");
    let pre = parts
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut nums = core.split('.');
    let major = nums.next()?.parse::<u64>().ok()?;
    let minor = nums.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = nums.next().unwrap_or("0").parse::<u64>().ok()?;
    Some(((major, minor, patch), pre))
}

/// 判断 remote 版本是否严格高于 current 版本
pub fn is_newer_version(current: &str, remote: &str) -> bool {
    let (Some((cur_core, cur_pre)), Some((rem_core, rem_pre))) =
        (parse_semver(current), parse_semver(remote))
    else {
        return false;
    };
    if rem_core != cur_core {
        return rem_core > cur_core;
    }
    // 主次修订号相同时：正式版（None）高于预发布版（Some）
    match (cur_pre, rem_pre) {
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (None, None) => false,
        (Some(c), Some(r)) => r > c,
    }
}

/// 提取 GitHub asset digest 中的 SHA-256 十六进制小写摘要
fn extract_sha256(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex = raw
        .strip_prefix("sha256:")
        .or_else(|| raw.strip_prefix("SHA256:"))?;
    if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

/// 从 Release 资产列表中按优先级选择最适合 Windows 的安装包：NSIS (-setup.exe) > 其他 .exe > .msi
fn select_windows_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    let scored = |asset: &GithubAsset| -> Option<u8> {
        let lower = asset.name.to_ascii_lowercase();
        if lower.ends_with("-setup.exe") {
            Some(3)
        } else if lower.ends_with(".exe") {
            Some(2)
        } else if lower.ends_with(".msi") {
            Some(1)
        } else {
            None
        }
    };
    assets
        .iter()
        .filter_map(|a| scored(a).map(|score| (score, a)))
        .max_by_key(|(score, _)| *score)
        .map(|(_, a)| a)
}

/// 校验下载链接是否属于本仓库的合法 GitHub Release 域
fn validate_download_url(url: &str) -> AppResult<()> {
    let allowed = [
        format!("https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/releases/download/"),
        "https://objects.githubusercontent.com/".to_string(),
        "https://release-assets.githubusercontent.com/".to_string(),
    ];
    if allowed.iter().any(|prefix| url.starts_with(prefix)) {
        Ok(())
    } else {
        Err(AppError::InvalidInput(
            "更新包下载地址不在受信任的 GitHub 仓库白名单内".into(),
        ))
    }
}

/// 净化安装包文件名并限制仅允许 Windows 安装包后缀（.exe / .msi）
fn sanitize_installer_filename(filename: &str) -> AppResult<String> {
    let base = Path::new(filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base.contains("..") {
        return Err(AppError::InvalidInput("更新包文件名无效".into()));
    }
    let safe: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let lower = safe.to_ascii_lowercase();
    if !lower.ends_with(".exe") && !lower.ends_with(".msi") {
        return Err(AppError::InvalidInput(
            "仅支持下载 .exe 或 .msi 格式的 Windows 安装包".into(),
        ));
    }
    Ok(safe)
}

/// 向 GitHub Releases API 查询最新版本信息
pub async fn check_github_update() -> AppResult<UpdateCheckResult> {
    let api_url = format!("https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/releases/latest");
    let client = build_http_client(15)?;
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| AppError::Update(format!("连接 GitHub 检查更新失败：{e}")))?;

    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::NotFound("GitHub 仓库暂未发布正式版本".into()));
    }
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(AppError::Update(
            "GitHub API 请求频率受限，请稍后重试或直接前往 GitHub 页面查看".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Update(format!(
            "GitHub 返回异常状态码：HTTP {}",
            status.as_u16()
        )));
    }

    let release: GithubRelease = resp
        .json()
        .await
        .map_err(|e| AppError::Update(format!("解析 GitHub Release 响应失败：{e}")))?;

    let latest_version = normalize_version(&release.tag_name);
    let has_update = is_newer_version(CURRENT_VERSION, &latest_version);
    let best_asset = select_windows_asset(&release.assets);

    Ok(UpdateCheckResult {
        current_version: CURRENT_VERSION.to_string(),
        latest_version: latest_version.clone(),
        has_update,
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("v{latest_version}")),
        release_notes: release.body.unwrap_or_default(),
        published_at: release.published_at.unwrap_or_default(),
        html_url: release.html_url,
        asset_name: best_asset.map(|a| a.name.clone()),
        asset_url: best_asset.map(|a| a.browser_download_url.clone()),
        asset_size: best_asset.map(|a| a.size).unwrap_or(0),
        asset_sha256: best_asset.and_then(|a| extract_sha256(a.digest.as_deref())),
    })
}

/// 从 GitHub 流式下载安装包至本地临时目录，实时推送进度并校验 SHA-256
pub async fn download_update(
    app: &AppHandle,
    cancel_flag: Arc<AtomicBool>,
    url: String,
    filename: String,
    expected_sha256: Option<String>,
) -> AppResult<UpdateDownloadResult> {
    validate_download_url(&url)?;
    let safe_name = sanitize_installer_filename(&filename)?;

    // 开始新一轮下载前重置取消标志
    cancel_flag.store(false, Ordering::SeqCst);

    let dir = update_temp_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let final_path = dir.join(&safe_name);
    let part_path = dir.join(format!("{safe_name}.part"));

    // 清理上次未完成的分片残留
    let _ = tokio::fs::remove_file(&part_path).await;

    // 给予大文件下载充足的总超时（10 分钟）
    let client = build_http_client(600)?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| AppError::Update(format!("从 GitHub 下载安装包失败：{e}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Update(format!(
            "下载安装包返回 HTTP {}",
            resp.status().as_u16()
        )));
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&part_path).await?;
    let mut hasher = Sha256::new();
    let mut stream = resp.bytes_stream();

    let mut downloaded: u64 = 0;
    let started_at = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    while let Some(chunk_res) = stream.next().await {
        // 响应前端随时发出的取消指令，立即中止并清理半成品文件
        if cancel_flag.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(AppError::Update("已取消更新下载".into()));
        }

        let chunk = chunk_res.map_err(|e| {
            let _ = std::fs::remove_file(&part_path);
            AppError::Update(format!("下载数据流中断：{e}"))
        })?;

        file.write_all(&chunk).await?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        // 按 120ms 节流推送进度事件，兼顾丝滑动画与低 IPC 开销
        if last_emit.elapsed() >= Duration::from_millis(120) {
            let elapsed = started_at.elapsed().as_secs_f64().max(0.05);
            let speed = (downloaded as f64 / elapsed) as u64;
            let percent = if total_bytes > 0 {
                (downloaded as f64 / total_bytes as f64 * 100.0).min(99.9)
            } else {
                0.0
            };
            let _ = app.emit(
                "update:download-progress",
                UpdateDownloadProgress {
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent,
                    speed_bytes_per_sec: speed,
                    stage: "downloading".into(),
                },
            );
            last_emit = Instant::now();
        }
    }

    file.flush().await?;
    drop(file);

    // 推送校验阶段状态
    let _ = app.emit(
        "update:download-progress",
        UpdateDownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total_bytes.max(downloaded),
            percent: 100.0,
            speed_bytes_per_sec: 0,
            stage: "verifying".into(),
        },
    );

    // 若 GitHub 返回了 SHA-256 摘要，执行严格完整性比对
    let mut sha256_verified = false;
    if let Some(expected) = expected_sha256.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let actual_hex = bytes_to_lower_hex(&hasher.finalize());
        if !actual_hex.eq_ignore_ascii_case(expected) {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(AppError::Update(
                "安装包 SHA-256 校验未通过，文件可能已损坏，请重新下载".into(),
            ));
        }
        sha256_verified = true;
    }

    // 覆盖旧安装包并原子就位
    let _ = tokio::fs::remove_file(&final_path).await;
    tokio::fs::rename(&part_path, &final_path).await?;

    let _ = app.emit(
        "update:download-progress",
        UpdateDownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total_bytes.max(downloaded),
            percent: 100.0,
            speed_bytes_per_sec: 0,
            stage: "completed".into(),
        },
    );

    Ok(UpdateDownloadResult {
        file_path: final_path.to_string_lossy().to_string(),
        file_name: safe_name,
        size_bytes: downloaded,
        sha256_verified,
    })
}

/// 将哈希字节数组转换为小写十六进制字符串
fn bytes_to_lower_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// 剥离 Windows `std::fs::canonicalize` 附加的 `\\?\` 扩展路径前缀：
/// ShellExecuteW 无法识别 `\\?\C:\...` 前缀，直接传入会返回 SE_ERR_ACCESSDENIED (错误码 5)。
fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw.into_owned()
    }
}

/// 启动已下载的安装程序，并主动退出当前序邮进程以便顺利覆盖升级
pub fn launch_installer_and_exit(app: &AppHandle, installer_path: &str) -> AppResult<()> {
    let path = PathBuf::from(installer_path);
    if !path.exists() {
        return Err(AppError::NotFound("更新安装包已不存在，请重新下载".into()));
    }

    // 安全边界：先用 canonicalize 严格确认目标文件位于序邮更新临时目录内，防止路径穿越
    let canonical_dir = std::fs::canonicalize(update_temp_dir())
        .map_err(|_| AppError::InvalidInput("更新临时目录不可访问".into()))?;
    let canonical_file = std::fs::canonicalize(&path)?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err(AppError::InvalidInput("拒绝执行非更新目录中的文件".into()));
    }
    let lower = canonical_file
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !lower.ends_with(".exe") && !lower.ends_with(".msi") {
        return Err(AppError::InvalidInput("目标文件不是有效的 Windows 安装包".into()));
    }

    // 剥离 `\\?\` 前缀后再交由 ShellExecuteW 启动，避免 Windows Shell 返回错误码 5 (拒绝访问)
    let launch_path = strip_windows_verbatim_prefix(&canonical_file);
    let working_dir = strip_windows_verbatim_prefix(&canonical_dir);
    shell_open_target(&launch_path, Some(&working_dir))?;

    // 安装程序拉起后主动退出整个应用进程（包括系统托盘），避免覆盖安装时文件被占用
    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        app_handle.exit(0);
    });
    Ok(())
}

/// 在系统默认浏览器中打开受信任的 GitHub Release 网页
pub fn open_github_release_page(url: Option<String>) -> AppResult<()> {
    let target = url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(github_releases_url);

    let repo_prefix = format!("https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}");
    if !target.starts_with(&repo_prefix) {
        return Err(AppError::InvalidInput(
            "仅允许打开序邮官方 GitHub 仓库页面".into(),
        ));
    }
    shell_open_target(&target, None)
}

/// 通过 Windows 原生 ShellExecuteW 启动安装包或打开 HTTPS 链接（支持 UAC 提权且无控制台闪烁）
fn shell_open_target(target: &str, working_dir: Option<&str>) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let wide_op: Vec<u16> = std::ffi::OsStr::new("open")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let wide_target: Vec<u16> = std::ffi::OsStr::new(target)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let wide_dir: Option<Vec<u16>> = working_dir.map(|d| {
            std::ffi::OsStr::new(d)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        });
        // ShellExecuteW 返回值 > 32 表示成功
        let ret = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide_op.as_ptr(),
                wide_target.as_ptr(),
                std::ptr::null(),
                wide_dir.as_ref().map_or(std::ptr::null(), |v| v.as_ptr()),
                SW_SHOWNORMAL,
            )
        };
        let code = ret as isize;
        if code <= 32 {
            let reason = match code {
                2 | 3 => "找不到目标安装包文件或路径",
                5 => "系统拒绝访问（可能被安全软件拦截或取消了权限确认）",
                31 => "系统未找到可打开该安装包的关联程序",
                _ => "系统未能启动安装程序",
            };
            return Err(AppError::Update(format!(
                "启动安装程序失败：{reason}（错误码 {code}）"
            )));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (target, working_dir);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer_version("0.1.0", "v0.1.1"));
        assert!(is_newer_version("0.1.0", "0.2.0"));
        assert!(is_newer_version("0.1.0", "1.0.0"));
        assert!(is_newer_version("0.1.0-beta.1", "0.1.0"));
        assert!(is_newer_version("0.1.0-alpha.1", "0.1.0-beta.1"));

        assert!(!is_newer_version("0.1.0", "v0.1.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));
        assert!(!is_newer_version("0.1.0", "0.1.0-rc.1"));
        assert!(!is_newer_version("0.1.0", "invalid"));
    }

    #[test]
    fn test_select_windows_asset_prefers_nsis() {
        let assets = vec![
            GithubAsset {
                name: "OrdenMail_0.2.0_x64_zh-CN.msi".into(),
                size: 7_400_000,
                browser_download_url: "https://github.com/liu1185616638/orden-mail/releases/download/v0.2.0/OrdenMail_0.2.0_x64_zh-CN.msi".into(),
                digest: None,
            },
            GithubAsset {
                name: "latest.json".into(),
                size: 512,
                browser_download_url: "https://github.com/liu1185616638/orden-mail/releases/download/v0.2.0/latest.json".into(),
                digest: None,
            },
            GithubAsset {
                name: "OrdenMail_0.2.0_x64-setup.exe".into(),
                size: 5_100_000,
                browser_download_url: "https://github.com/liu1185616638/orden-mail/releases/download/v0.2.0/OrdenMail_0.2.0_x64-setup.exe".into(),
                digest: Some("sha256:0afefac03cf2c3134d7d7165ca70c924d4bba65931d576fd26e11dac22a2c68c".into()),
            },
        ];

        let picked = select_windows_asset(&assets).expect("应选中 NSIS 安装包");
        assert_eq!(picked.name, "OrdenMail_0.2.0_x64-setup.exe");
        assert_eq!(
            extract_sha256(picked.digest.as_deref()).as_deref(),
            Some("0afefac03cf2c3134d7d7165ca70c924d4bba65931d576fd26e11dac22a2c68c")
        );
    }

    #[test]
    fn test_select_windows_asset_falls_back_to_msi() {
        let assets = vec![GithubAsset {
            name: "OrdenMail_0.2.0_x64_zh-CN.msi".into(),
            size: 7_400_000,
            browser_download_url: "https://github.com/liu1185616638/orden-mail/releases/download/v0.2.0/OrdenMail_0.2.0_x64_zh-CN.msi".into(),
            digest: None,
        }];
        let picked = select_windows_asset(&assets).expect("无 exe 时应回退到 msi");
        assert_eq!(picked.name, "OrdenMail_0.2.0_x64_zh-CN.msi");
    }

    #[test]
    fn test_sanitize_and_validate_security() {
        assert_eq!(
            sanitize_installer_filename("../evil/OrdenMail_0.2.0_x64-setup.exe").unwrap(),
            "OrdenMail_0.2.0_x64-setup.exe"
        );
        assert!(sanitize_installer_filename("script.bat").is_err());
        assert!(validate_download_url(
            "https://github.com/liu1185616638/orden-mail/releases/download/v0.1.0/OrdenMail_0.1.0_x64-setup.exe"
        )
        .is_ok());
        assert!(validate_download_url("https://evil.example.com/setup.exe").is_err());
    }

    #[test]
    fn test_strip_windows_verbatim_prefix() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Temp\OrdenMail_0.1.2_x64-setup.exe")),
            r"C:\Temp\OrdenMail_0.1.2_x64-setup.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\setup.exe")),
            r"\\server\share\setup.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"C:\Temp\setup.exe")),
            r"C:\Temp\setup.exe"
        );
    }
}
