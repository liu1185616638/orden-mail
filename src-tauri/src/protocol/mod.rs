pub mod imap;
pub mod pop3;
pub mod smtp;

use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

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

/// 将已建立的 TCP 连接升级为 Rustls TLS 连接（内置 webpki 根证书，支持隐式 TLS 与 STARTTLS/STLS）
pub async fn upgrade_tls(tcp: TcpStream, host: &str, port: u16) -> AppResult<TlsStream<TcpStream>> {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|e| AppError::Protocol(format!("TLS 协议初始化失败：{e}")))?
    .with_root_certificates(root_store)
    .with_no_client_auth();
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
    let body_html = msg.body_html(0).map(|c| c.into_owned());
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

    // 检测是否包含外链 http(s) 图片，供前端隐私拦截提示使用
    let has_remote_images = body_html
        .as_deref()
        .map(|h| {
            let lower = h.to_lowercase();
            lower.contains("src=\"http") || lower.contains("src='http") || lower.contains("url(http")
        })
        .unwrap_or(false);

    // 落盘附件至用户数据目录
    let mut attachments = Vec::new();
    for att in msg.attachments() {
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
}
