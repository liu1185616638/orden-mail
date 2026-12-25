pub mod imap;
pub mod pop3;
pub mod smtp;

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use base64::Engine;
use chrono::Utc;
use mail_parser::{MessageParser, MimeHeaders};
use rustls_pki_types::ServerName;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::{rustls, TlsConnector};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{AttachmentMeta, EmailRecord};

/// 统一承载明文 TCP 与 TLS 加密流，供 POP3 / IMAP 复用（兼容 110/143 明文与 STARTTLS 升级）
#[derive(Debug)]
pub enum MaybeTlsStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for MaybeTlsStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match &mut *self {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(&mut **s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MaybeTlsStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match &mut *self {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(&mut **s).poll_write(cx, buf),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_flush(cx),
            MaybeTlsStream::Tls(s) => Pin::new(&mut **s).poll_flush(cx),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            MaybeTlsStream::Tls(s) => Pin::new(&mut **s).poll_shutdown(cx),
        }
    }
}

/// 建立带 15 秒超时的明文 TCP 连接
pub async fn connect_tcp(host: &str, port: u16) -> AppResult<TcpStream> {
    tokio::time::timeout(
        std::time::Duration::from_secs(15),
        TcpStream::connect((host, port)),
    )
    .await
    .map_err(|_| AppError::Protocol(format!("连接 {host}:{port} 超时")))?
    .map_err(|e| AppError::Protocol(format!("无法连接到 {host}:{port}：{e}")))
}

/// 构建基于操作系统原生证书链验证器（Windows CryptoAPI / macOS Security / Linux）的 Rustls 客户端配置：
/// - 完整信任 Windows 系统受信任根证书（含企业内网防火墙 / SSL 审计代理 CA 与国内 CA）；
/// - 自动补全缺失的中间证书链（系统 CA 库 + AIA 补全），彻底解决企业内网连接 163/QQ/自建邮箱报 UnknownIssuer；
/// - 仅在极罕见系统证书验证器初始化失败时降级回内置 webpki-roots。
pub fn build_tls_client_config(enable_http_alpn: bool) -> AppResult<rustls::ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::Protocol(format!("TLS 协议初始化失败：{e}")))?;

    let mut config = match rustls_platform_verifier::Verifier::new(provider) {
        Ok(verifier) => builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth(),
        Err(_) => {
            // 系统证书验证器不可用时回退至静态 Mozilla 根证书集
            let mut root_store = rustls::RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            builder
                .with_root_certificates(root_store)
                .with_no_client_auth()
        }
    };

    if enable_http_alpn {
        config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    }
    Ok(config)
}

/// 将已建立的 TCP 连接升级为 Rustls TLS 连接（走系统原生证书验证器，支持隐式 TLS 与 STARTTLS/STLS）
pub async fn upgrade_tls(tcp: TcpStream, host: &str, port: u16) -> AppResult<TlsStream<TcpStream>> {
    let config = build_tls_client_config(false)?;
    let connector = TlsConnector::from(Arc::new(config));
    let server_name = ServerName::try_from(host.to_string())
        .map_err(|_| AppError::Protocol(format!("无效的主机名：{host}")))?;

    connector
        .connect(server_name, tcp)
        .await
        .map_err(|e| AppError::Protocol(format!("TLS 握手失败（{host}:{port}）：{e}")))
}

/// 直接建立隐式 SSL/TLS 连接（适用于 993 / 995 等加密端口）
pub async fn connect_tls(host: &str, port: u16) -> AppResult<TlsStream<TcpStream>> {
    let tcp = connect_tcp(host, port).await?;
    upgrade_tls(tcp, host, port).await
}

/// 解析原始 RFC 5322 / MIME 字节流为本地 EmailRecord，并将附件落盘至指定目录
pub fn parse_raw_email<F>(
    raw: &[u8],
    account_id: &str,
    folder: &str,
    attachment_dir: &Path,
    lookup_thread: F,
) -> AppResult<EmailRecord>
where
    F: Fn(&str) -> Option<String>,
{
    let msg = MessageParser::default()
        .parse(raw)
        .ok_or_else(|| AppError::Protocol("MIME 邮件解析失败".into()))?;

    let id = Uuid::new_v4().to_string();
    let subject = msg.subject().unwrap_or("（无主题）").to_string();
    let message_id = msg.message_id().map(|s| s.to_string());
    let in_reply_to = msg
        .in_reply_to()
        .as_text()
        .map(|s| s.to_string());
    let references_header = msg.references().as_text_list().map(|list| list.join(" "));

    let (sender_name, sender_email) = msg
        .from()
        .and_then(|a| a.first())
        .map(|addr| {
            let email = addr.address().unwrap_or("unknown@local").to_string();
            let name = addr
                .name()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or(&email)
                .to_string();
            (name, email)
        })
        .unwrap_or_else(|| ("未知发件人".into(), "unknown@local".into()));

    let to_addr = msg
        .to()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.address())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let cc_addr = msg
        .cc()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.address())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();

    let date_ts = msg
        .date()
        .map(|d| d.to_timestamp())
        .unwrap_or_else(|| Utc::now().timestamp());

    let body_text = msg
        .body_text(0)
        .map(|c| c.into_owned())
        .unwrap_or_default();
    let raw_body_html = msg.body_html(0).map(|c| c.into_owned());

    // 1. 收集整封邮件中所有内联图片（遍历全量 MIME parts，兼容 Outlook/Foxmail/Coremail/企微等 cid: 与 Content-Location）
    let mut cid_map: HashMap<String, String> = HashMap::new();
    let mut location_map: HashMap<String, String> = HashMap::new();
    let mut name_map: HashMap<String, String> = HashMap::new();
    for part in &msg.parts {
        let bytes = part.contents();
        if bytes.is_empty() || bytes.len() > 12 * 1024 * 1024 {
            continue;
        }
        let declared_mime = part.content_type().map(|c| match c.subtype() {
            Some(sub) => format!("{}/{}", c.ctype(), sub),
            None => c.ctype().to_string(),
        });
        let fname = part.attachment_name();
        let Some(img_mime) = detect_image_mime(declared_mime.as_deref(), fname, bytes) else {
            continue;
        };

        let cid_opt = part.content_id().map(normalize_cid_key).filter(|s| !s.is_empty());
        let loc_opt = part
            .content_location()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let name_opt = fname
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        if cid_opt.is_none() && loc_opt.is_none() && name_opt.is_none() {
            continue;
        }
        let data_uri = format!(
            "data:{img_mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        );
        if let Some(cid) = cid_opt {
            if let Some((prefix, _)) = cid.split_once('@') {
                if !prefix.is_empty() {
                    name_map.entry(prefix.to_string()).or_insert_with(|| data_uri.clone());
                }
            }
            cid_map.insert(cid, data_uri.clone());
        }
        if let Some(loc) = loc_opt {
            location_map.insert(loc, data_uri.clone());
        }
        if let Some(name) = name_opt {
            name_map.entry(name).or_insert(data_uri);
        }
    }

    // 2. 将 HTML 正文中的 cid: 与 Content-Location 图片替换为安全 data: URI，并记录已内联消耗的 CID
    let mut used_cids: HashSet<String> = HashSet::new();
    let body_html = raw_body_html.map(|html| {
        inline_html_images(&html, &cid_map, &location_map, &name_map, &mut used_cids)
    });

    let snippet_clean = if !body_text.trim().is_empty() {
        body_text.clone()
    } else {
        strip_html_for_snippet(body_html.as_deref().unwrap_or(""))
    };
    let snippet: String = snippet_clean
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();

    // 检测是否包含外链 http(s) 或协议相对 (//) 图片，供前端隐私拦截提示使用（已内联的 data: 图片不触发外链拦截）
    let has_remote_images = body_html
        .as_deref()
        .map(|h| {
            let lower = h.to_lowercase();
            lower.contains("src=\"http")
                || lower.contains("src='http")
                || lower.contains("src=\"//")
                || lower.contains("src='//")
                || lower.contains("url(http")
                || lower.contains("url(\"http")
                || lower.contains("url('http")
        })
        .unwrap_or(false);

    // 3. 落盘真实附件至用户数据目录（跳过已被 HTML 正文内联渲染的纯 inline 装饰图片）
    let mut attachments = Vec::new();
    for att in msg.attachments() {
        let att_cid = att.content_id().map(normalize_cid_key).unwrap_or_default();
        let explicitly_attachment = att
            .content_disposition()
            .map(|cd| cd.is_attachment())
            .unwrap_or(false);
        if !att_cid.is_empty() && used_cids.contains(&att_cid) && !explicitly_attachment {
            continue;
        }

        let filename = att
            .attachment_name()
            .unwrap_or("attachment.bin")
            .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
        let att_id = Uuid::new_v4().to_string();
        let target_dir = attachment_dir.join(&id);
        let _ = std::fs::create_dir_all(&target_dir);
        let target_path = target_dir.join(format!("{att_id}_{filename}"));
        let bytes = att.contents();
        let local_path = if std::fs::write(&target_path, bytes).is_ok() {
            Some(target_path.to_string_lossy().to_string())
        } else {
            None
        };
        let content_type = att
            .content_type()
            .map(|c| match c.subtype() {
                Some(sub) => format!("{}/{}", c.ctype(), sub),
                None => c.ctype().to_string(),
            })
            .unwrap_or_else(|| "application/octet-stream".into());

        attachments.push(AttachmentMeta {
            id: att_id,
            email_id: id.clone(),
            filename,
            content_type,
            size_bytes: bytes.len() as u64,
            local_path,
        });
    }

    let thread_id = crate::threading::resolve_thread_id(
        message_id.as_deref(),
        in_reply_to.as_deref(),
        references_header.as_deref(),
        &subject,
        lookup_thread,
    );

    Ok(EmailRecord {
        id,
        account_id: account_id.to_string(),
        thread_id,
        message_id,
        in_reply_to,
        references_header,
        folder: folder.to_string(),
        subject,
        sender_name,
        sender_email,
        to_addr,
        cc_addr,
        date_ts,
        snippet,
        body_text,
        body_html,
        is_unread: true,
        is_starred: false,
        has_remote_images,
        tags: vec![],
        scheduled_at: None,
        attachments,
    })
}

/// 规范化 Content-ID（去除首尾空白及尖括号，解码常见百分号转义，并转为小写）
fn normalize_cid_key(raw: &str) -> String {
    let decoded = percent_decode_basic(raw.trim());
    decoded
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim()
        .to_ascii_lowercase()
}

/// 解码 CID 中偶尔出现的 URL 百分号转义（如 `%40` -> `@`、`%20` -> ` `）
fn percent_decode_basic(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 通过文件魔数、声明的 Content-Type 与扩展名识别并规范化合法图片 MIME 类型
fn detect_image_mime(
    declared_mime: Option<&str>,
    filename: Option<&str>,
    bytes: &[u8],
) -> Option<String> {
    // 1. 优先通过文件魔数判断（精准兼容企业邮箱以 application/octet-stream 发送的内联图片）
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png".into());
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg".into());
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif".into());
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp".into());
    }
    if bytes.len() > 14 && bytes.starts_with(b"BM") {
        return Some("image/bmp".into());
    }
    let head = std::str::from_utf8(&bytes[..bytes.len().min(256)])
        .unwrap_or("")
        .trim_start()
        .to_ascii_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) {
        return Some("image/svg+xml".into());
    }

    // 2. 次选 MIME 声明（规范化非标准 image/jpg 等）
    if let Some(mime) = declared_mime {
        let lower = mime.trim().to_ascii_lowercase();
        if lower == "image/jpg" || lower == "image/pjpeg" {
            return Some("image/jpeg".into());
        }
        if lower == "image/x-png" {
            return Some("image/png".into());
        }
        if lower.starts_with("image/") {
            return Some(lower);
        }
    }

    // 3. 最后按文件名后缀兜底
    if let Some(name) = filename {
        let lower = name.trim().to_ascii_lowercase();
        if lower.ends_with(".png") {
            return Some("image/png".into());
        }
        if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            return Some("image/jpeg".into());
        }
        if lower.ends_with(".gif") {
            return Some("image/gif".into());
        }
        if lower.ends_with(".webp") {
            return Some("image/webp".into());
        }
        if lower.ends_with(".bmp") {
            return Some("image/bmp".into());
        }
        if lower.ends_with(".svg") {
            return Some("image/svg+xml".into());
        }
    }
    None
}

/// 将 HTML 正文中的 `cid:` 与 `Content-Location` 相对路径图片替换为内联 `data:` URI
fn inline_html_images(
    html: &str,
    cid_map: &HashMap<String, String>,
    location_map: &HashMap<String, String>,
    name_map: &HashMap<String, String>,
    used_cids: &mut HashSet<String>,
) -> String {
    let mut out = if cid_map.is_empty() && name_map.is_empty() {
        html.to_string()
    } else {
        replace_cid_references(html, |raw_token| {
            let key = normalize_cid_key(raw_token);
            if let Some(uri) = cid_map.get(&key) {
                used_cids.insert(key);
                return Some(uri.clone());
            }
            if let Some(uri) = name_map.get(&key) {
                return Some(uri.clone());
            }
            if let Some((prefix, _)) = key.split_once('@') {
                if let Some(uri) = name_map.get(prefix) {
                    return Some(uri.clone());
                }
            }
            // 模糊匹配：部分客户端引用 CID 时省略或附带了 @domain 后缀
            for (k, uri) in cid_map {
                if k.starts_with(&key) || key.starts_with(k) {
                    used_cids.insert(k.clone());
                    return Some(uri.clone());
                }
            }
            None
        })
    };

    // 补充替换 Content-Location 相对路径引用（常见于 Word/Outlook MHTML 邮件）
    for (loc, uri) in location_map {
        for quote in ['"', '\''] {
            let needle_lower = format!("src={quote}{loc}{quote}");
            out = replace_ascii_case_insensitive(&out, &needle_lower, &format!("src={quote}{uri}{quote}"));
        }
    }
    out
}

/// 扫描 HTML 中全部不区分大小写的 `cid:` 引用并交由回调函数解析替换
fn replace_cid_references<F>(html: &str, mut resolver: F) -> String
where
    F: FnMut(&str) -> Option<String>,
{
    let bytes = html.as_bytes();
    let mut result = String::with_capacity(html.len());
    let mut cursor = 0;
    let mut i = 0;

    while i + 4 <= bytes.len() {
        let is_cid = (bytes[i] == b'c' || bytes[i] == b'C')
            && (bytes[i + 1] == b'i' || bytes[i + 1] == b'I')
            && (bytes[i + 2] == b'd' || bytes[i + 2] == b'D')
            && bytes[i + 3] == b':';

        if is_cid {
            // 确认前一个字符不是字母数字（避免误命中单词如 `acid:`）
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok {
                let start_token = i + 4;
                let mut end_token = start_token;
                while end_token < bytes.len() {
                    let b = bytes[end_token];
                    if matches!(b, b'"' | b'\'' | b')' | b'>' | b' ' | b'\t' | b'\r' | b'\n') {
                        break;
                    }
                    // 兼容 HTML 实体引号（如 &quot;）
                    if b == b'&' && html[end_token..].starts_with("&quot;") {
                        break;
                    }
                    end_token += 1;
                }
                let raw_token = &html[start_token..end_token];
                if !raw_token.is_empty() {
                    if let Some(replacement) = resolver(raw_token) {
                        result.push_str(&html[cursor..i]);
                        result.push_str(&replacement);
                        cursor = end_token;
                        i = end_token;
                        continue;
                    }
                }
            }
        }
        i += 1;
    }

    if cursor == 0 {
        return html.to_string();
    }
    result.push_str(&html[cursor..]);
    result
}

/// ASCII 大小写不敏感子串替换（用于替换 Content-Location 的 src 属性）
fn replace_ascii_case_insensitive(haystack: &str, needle_lower: &str, replacement: &str) -> String {
    if needle_lower.is_empty() || haystack.len() < needle_lower.len() {
        return haystack.to_string();
    }
    let h_bytes = haystack.as_bytes();
    let n_bytes = needle_lower.as_bytes();
    let mut out = String::with_capacity(haystack.len());
    let mut cursor = 0;
    let mut i = 0;
    while i + n_bytes.len() <= h_bytes.len() {
        if h_bytes[i..i + n_bytes.len()]
            .iter()
            .zip(n_bytes.iter())
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            out.push_str(&haystack[cursor..i]);
            out.push_str(replacement);
            i += n_bytes.len();
            cursor = i;
        } else {
            i += 1;
        }
    }
    if cursor == 0 {
        return haystack.to_string();
    }
    out.push_str(&haystack[cursor..]);
    out
}

/// 为旧版本已同步入库的邮件按需从本地附件缓存还原 `cid:` 内联图片（无需重新拉取邮件）
pub fn resolve_legacy_cid_images(html: &str, attachments: &[AttachmentMeta]) -> Option<String> {
    if attachments.is_empty() || !html.to_ascii_lowercase().contains("cid:") {
        return None;
    }

    // 预读本封邮件已落盘的本地图片附件
    struct LocalImg {
        filename_lower: String,
        stem_lower: String,
        data_uri: String,
        used: bool,
    }
    let mut imgs: Vec<LocalImg> = Vec::new();
    for att in attachments {
        let Some(ref p) = att.local_path else { continue };
        let Ok(bytes) = std::fs::read(p) else { continue };
        if bytes.is_empty() || bytes.len() > 12 * 1024 * 1024 {
            continue;
        }
        let Some(mime) = detect_image_mime(Some(&att.content_type), Some(&att.filename), &bytes) else {
            continue;
        };
        let filename_lower = att.filename.trim().to_ascii_lowercase();
        let stem_lower = Path::new(&filename_lower)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&filename_lower)
            .to_string();
        let data_uri = format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        imgs.push(LocalImg {
            filename_lower,
            stem_lower,
            data_uri,
            used: false,
        });
    }
    if imgs.is_empty() {
        return None;
    }

    // 同一 cid 在邮件中可能重复出现，缓存映射保持一致
    let mut resolved_cache: HashMap<String, String> = HashMap::new();
    let mut changed = false;
    let updated = replace_cid_references(html, |raw_token| {
        let key = normalize_cid_key(raw_token);
        if let Some(cached) = resolved_cache.get(&key) {
            changed = true;
            return Some(cached.clone());
        }
        let prefix = key.split_once('@').map(|(p, _)| p).unwrap_or(&key);
        let prefix_stem = Path::new(prefix)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(prefix);

        // 1. 优先精确匹配文件名或去后缀基名（如 cid:image001.png@01DB... -> image001.png）
        let picked_idx = imgs
            .iter()
            .position(|img| {
                img.filename_lower == key
                    || img.filename_lower == prefix
                    || (!img.stem_lower.is_empty()
                        && img.stem_lower != "attachment"
                        && (img.stem_lower == prefix_stem
                            || key.contains(&img.filename_lower)
                            || img.filename_lower.contains(prefix)))
            })
            // 2. 次选按顺序配对尚未使用的本地图片附件（兼容随机 CID 企业邮局）
            .or_else(|| imgs.iter().position(|img| !img.used));

        if let Some(idx) = picked_idx {
            imgs[idx].used = true;
            let uri = imgs[idx].data_uri.clone();
            resolved_cache.insert(key, uri.clone());
            changed = true;
            Some(uri)
        } else {
            None
        }
    });

    if changed {
        Some(updated)
    } else {
        None
    }
}

/// 剥离纯 HTML 邮件中的 <style> / <script> 块与 HTML 标签，避免 CSS 源码泄漏至列表摘要
pub fn strip_html_for_snippet(html: &str) -> String {
    let mut cleaned = strip_tag_block(html, "style");
    cleaned = strip_tag_block(&cleaned, "script");
    let mut out = String::with_capacity(cleaned.len().min(512));
    let mut in_tag = false;
    for ch in cleaned.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let lower = input.to_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut result = String::with_capacity(input.len());
    let mut cursor = 0;
    while let Some(rel_start) = lower[cursor..].find(&open_pat) {
        let start = cursor + rel_start;
        result.push_str(&input[cursor..start]);
        if let Some(rel_end) = lower[start..].find(&close_pat) {
            cursor = start + rel_end + close_pat.len();
        } else {
            return result;
        }
    }
    result.push_str(&input[cursor..]);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_style_blocks_and_tags_for_clean_snippet() {
        let html = "<html><head><style>.ntes-edm-lock { display: block !important; }</style></head><body><p>招商银行&nbsp;信用卡账单</p></body></html>";
        let text = strip_html_for_snippet(html)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(text, "招商银行 信用卡账单");
    }

    #[test]
    fn inlines_cid_and_octet_stream_png_in_parsed_email() {
        // 构造含 multipart/related + application/octet-stream 伪装 PNG 内联图片的真实企业邮件样例
        let png_1x1 = base64::engine::general_purpose::STANDARD.encode([
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        ]);
        let raw_eml = format!(
            "From: HR <hr@corp.cn>\r\n\
             To: Alice <alice@corp.cn>\r\n\
             Subject: Inline Image Test\r\n\
             MIME-Version: 1.0\r\n\
             Content-Type: multipart/related; boundary=\"BOUND123\"\r\n\r\n\
             --BOUND123\r\n\
             Content-Type: text/html; charset=utf-8\r\n\r\n\
             <html><body><p>Hello</p><img src=\"cid:image001.png%4001DB.ABCD\" /></body></html>\r\n\
             --BOUND123\r\n\
             Content-Type: application/octet-stream; name=\"image001.png\"\r\n\
             Content-Disposition: inline; filename=\"image001.png\"\r\n\
             Content-ID: <image001.png@01DB.ABCD>\r\n\
             Content-Transfer-Encoding: base64\r\n\r\n\
             {png_1x1}\r\n\
             --BOUND123--\r\n"
        );

        let tmp = std::env::temp_dir().join("ordenmail_test_cid_parse");
        let rec = parse_raw_email(raw_eml.as_bytes(), "acc-1", "inbox", &tmp, |_| None).unwrap();
        let html = rec.body_html.expect("应包含 HTML 正文");
        assert!(
            html.contains(&format!("src=\"data:image/png;base64,{png_1x1}\"")),
            "cid 内联图片应被替换为合法 data:image/png URI，实际：{html}"
        );
        assert!(
            rec.attachments.is_empty(),
            "已内联展示的纯 inline 图片不应重复污染附件列表"
        );
    }

    #[test]
    fn resolves_legacy_cid_from_cached_attachment_file() {
        let dir = std::env::temp_dir().join("ordenmail_test_legacy_cid");
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("clip_test.png");
        let png_bytes = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        std::fs::write(&file, png_bytes).unwrap();

        let att = AttachmentMeta {
            id: "att-1".into(),
            email_id: "mail-1".into(),
            filename: "image001.png".into(),
            content_type: "application/octet-stream".into(),
            size_bytes: png_bytes.len() as u64,
            local_path: Some(file.to_string_lossy().to_string()),
        };
        let html = "<p>通知</p><img src=\"cid:image001.png@01DB9999\">";
        let resolved = resolve_legacy_cid_images(html, &[att]).expect("应自动还原旧邮件 cid 图片");
        assert!(resolved.contains("data:image/png;base64,"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn builds_platform_verified_tls_config() {
        let mail_cfg = build_tls_client_config(false).expect("邮件 TLS 配置应初始化成功");
        assert!(mail_cfg.alpn_protocols.is_empty());

        let http_cfg = build_tls_client_config(true).expect("更新 HTTP TLS 配置应初始化成功");
        assert_eq!(http_cfg.alpn_protocols, vec![b"h2".to_vec(), b"http/1.1".to_vec()]);
    }
}
