use futures::TryStreamExt;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use utf7_imap::decode_utf7_imap;

use crate::error::{AppError, AppResult};
use crate::protocol::{connect_tcp, connect_tls, upgrade_tls, MaybeTlsStream};

/// 拉取的单封 IMAP 原始邮件
pub struct ImapFetchedMessage {
    pub uid: String,
    pub raw: Vec<u8>,
    pub is_unread: bool,
    pub is_starred: bool,
}

/// 连接到 IMAP 服务器并登录：
/// - 143 端口：明文建连后优先尝试 STARTTLS 加密升级，若服务器不支持则平滑回退明文；
/// - 其他端口（如 993）：直接建立隐式 SSL/TLS 连接；
/// - 针对网易 163/126/yeah.net 自动发送 ID 命令避免 Unsafe Login。
async fn login_session(
    host: &str,
    port: u16,
    username: &str,
    secret: &str,
) -> AppResult<async_imap::Session<MaybeTlsStream>> {
    let stream = if port == 143 {
        let tcp = connect_tcp(host, port).await?;
        let mut reader = BufReader::new(tcp);
        // 1. 消费服务端欢迎行 (* OK ...)
        let mut greeting = Vec::new();
        reader.read_until(b'\n', &mut greeting).await?;
        // 2. 尝试机会型 STARTTLS 升级，跳过可能伴随的 untagged 行直到收到 A000 标记行
        reader.get_mut().write_all(b"A000 STARTTLS\r\n").await?;
        reader.get_mut().flush().await?;
        let mut starttls_ok = false;
        for _ in 0..20 {
            let mut resp = Vec::new();
            let n = reader.read_until(b'\n', &mut resp).await?;
            if n == 0 {
                break;
            }
            let resp_str = String::from_utf8_lossy(&resp).to_ascii_uppercase();
            if resp_str.starts_with("A000 OK") {
                starttls_ok = true;
                break;
            }
            if resp_str.starts_with("A000 ") {
                break;
            }
        }
        let tcp = reader.into_inner();
        if starttls_ok {
            let tls = upgrade_tls(tcp, host, port).await?;
            MaybeTlsStream::Tls(Box::new(tls))
        } else {
            MaybeTlsStream::Plain(tcp)
        }
    } else {
        let tls = connect_tls(host, port).await?;
        MaybeTlsStream::Tls(Box::new(tls))
    };

    // async-imap 开启 runtime-tokio 后直接使用原生 tokio AsyncRead/AsyncWrite
    let client = async_imap::Client::new(stream);
    let mut session = client
        .login(username, secret)
        .await
        .map_err(|(e, _)| AppError::Protocol(format!("IMAP 登录失败（请检查邮箱与授权码）：{e}")))?;

    // 网易系邮箱强制要求客户端在 SELECT 前声明身份信息
    let lower_host = host.to_lowercase();
    if lower_host.contains("163.com")
        || lower_host.contains("126.com")
        || lower_host.contains("yeah.net")
    {
        let _ = session
            .run_command_and_check_ok(
                "ID (\"name\" \"OrdenMail\" \"version\" \"0.1.0\" \"vendor\" \"OrdenMail\")",
            )
            .await;
    }

    Ok(session)
}

/// 测试 IMAP 连接与认证，顺便返回解码后的文件夹名称（验证 Modified UTF-7 中文解码）
pub async fn test_connection(
    host: &str,
    port: u16,
    username: &str,
    secret: &str,
) -> AppResult<Vec<String>> {
    let mut session = login_session(host, port, username, secret).await?;
    let list_stream = session
        .list(None, Some("*"))
        .await
        .map_err(|e| AppError::Protocol(format!("获取 IMAP 文件夹失败：{e}")))?;
    let boxes: Vec<_> = list_stream
        .try_collect()
        .await
        .map_err(|e| AppError::Protocol(format!("读取 IMAP 文件夹列表失败：{e}")))?;
    let names = boxes
        .into_iter()
        .map(|b| decode_utf7_imap(b.name().to_string()))
        .collect();
    let _ = session.logout().await;
    Ok(names)
}

/// 从 INBOX 拉取最新 max_fetch 封邮件（按 UID 去重入库）
pub async fn fetch_inbox_recent(
    host: &str,
    port: u16,
    username: &str,
    secret: &str,
    max_fetch: usize,
) -> AppResult<Vec<ImapFetchedMessage>> {
    let mut session = login_session(host, port, username, secret).await?;
    let mailbox = session
        .select("INBOX")
        .await
        .map_err(|e| AppError::Protocol(format!("选择 INBOX 失败：{e}")))?;

    let total = mailbox.exists;
    if total == 0 {
        let _ = session.logout().await;
        return Ok(vec![]);
    }

    let start = total.saturating_sub(max_fetch as u32).max(1);
    let seq_range = format!("{start}:{total}");
    let fetches_stream = session
        .fetch(seq_range, "(UID FLAGS RFC822)")
        .await
        .map_err(|e| AppError::Protocol(format!("拉取邮件失败：{e}")))?;
    let fetches: Vec<_> = fetches_stream
        .try_collect()
        .await
        .map_err(|e| AppError::Protocol(format!("读取邮件响应失败：{e}")))?;

    let mut result = Vec::new();
    for item in fetches {
        let Some(body) = item.body() else { continue };
        let uid = item
            .uid
            .map(|u| u.to_string())
            .unwrap_or_else(|| item.message.to_string());
        let mut is_unread = true;
        let mut is_starred = false;
        for flag in item.flags() {
            match flag {
                async_imap::types::Flag::Seen => is_unread = false,
                async_imap::types::Flag::Flagged => is_starred = true,
                _ => {}
            }
        }
        result.push(ImapFetchedMessage {
            uid,
            raw: body.to_vec(),
            is_unread,
            is_starred,
        });
    }

    let _ = session.logout().await;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_imap_modified_utf7_folder_names() {
        // 标准 Modified UTF-7：已发送邮件 -> &XfJSIJZk-
        assert_eq!(decode_utf7_imap("INBOX".to_string()), "INBOX");
        assert!(!decode_utf7_imap("&XfJSIJZk-".to_string()).contains('&'));
    }
}
