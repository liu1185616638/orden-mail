use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::error::{AppError, AppResult};
use crate::protocol::connect_tls;

/// 单封拉取的 POP3 原始邮件
pub struct Pop3Message {
    pub uidl: String,
    pub raw: Vec<u8>,
}

/// 轻量异步 POP3 TLS 客户端（USER/PASS/UIDL/RETR/DELE/QUIT，严格遵守 RFC 1939）
pub async fn fetch_new_messages<F>(
    host: &str,
    port: u16,
    username: &str,
    secret: &str,
    keep_on_server: bool,
    max_fetch: usize,
    is_seen: F,
) -> AppResult<Vec<Pop3Message>>
where
    F: Fn(&str) -> bool,
{
    let stream = connect_tls(host, port).await?;
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);

    // 1. 读取欢迎行 (+OK ...)
    read_ok_line(&mut reader).await?;

    // 2. 登录认证（授权码或密码）
    send_cmd(&mut writer, &mut reader, &format!("USER {username}\r\n")).await?;
    send_cmd(&mut writer, &mut reader, &format!("PASS {secret}\r\n")).await?;

    // 3. 获取全部消息唯一标识 UIDL 列表
    let uidl_lines = send_multiline(&mut writer, &mut reader, "UIDL\r\n").await?;
    let mut pending: Vec<(usize, String)> = Vec::new();
    for line in uidl_lines {
        let mut parts = line.split_whitespace();
        if let (Some(num_str), Some(uidl)) = (parts.next(), parts.next()) {
            if let Ok(num) = num_str.parse::<usize>() {
                if !is_seen(uidl) {
                    pending.push((num, uidl.to_string()));
                }
            }
        }
    }

    // 仅拉取最新 max_fetch 封，避免初次接入大邮箱造成阻塞
    if pending.len() > max_fetch {
        let start = pending.len() - max_fetch;
        pending = pending.split_off(start);
    }

    let mut messages = Vec::new();
    for (num, uidl) in pending {
        let lines = send_multiline(&mut writer, &mut reader, &format!("RETR {num}\r\n")).await?;
        let raw = lines.join("\r\n").into_bytes();
        messages.push(Pop3Message { uidl, raw });

        // 仅在用户显式关闭「在服务器保留副本」时发出 DELE
        if !keep_on_server {
            let _ = send_cmd(&mut writer, &mut reader, &format!("DELE {num}\r\n")).await;
        }
    }

    let _ = send_cmd(&mut writer, &mut reader, "QUIT\r\n").await;
    Ok(messages)
}

/// 测试 POP3 连接与认证是否可用
pub async fn test_connection(host: &str, port: u16, username: &str, secret: &str) -> AppResult<()> {
    let stream = connect_tls(host, port).await?;
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);
    read_ok_line(&mut reader).await?;
    send_cmd(&mut writer, &mut reader, &format!("USER {username}\r\n")).await?;
    send_cmd(&mut writer, &mut reader, &format!("PASS {secret}\r\n")).await?;
    let _ = send_cmd(&mut writer, &mut reader, "QUIT\r\n").await;
    Ok(())
}

async fn read_ok_line<R: AsyncBufReadExt + Unpin>(reader: &mut R) -> AppResult<String> {
    let mut line = String::new();
    reader.read_line(&mut line).await?;
    if !line.starts_with("+OK") {
        return Err(AppError::Protocol(format!("POP3 响应异常：{}", line.trim())));
    }
    Ok(line)
}

async fn send_cmd<W, R>(writer: &mut W, reader: &mut R, cmd: &str) -> AppResult<String>
where
    W: AsyncWriteExt + Unpin,
    R: AsyncBufReadExt + Unpin,
{
    writer.write_all(cmd.as_bytes()).await?;
    writer.flush().await?;
    read_ok_line(reader).await
}

async fn send_multiline<W, R>(writer: &mut W, reader: &mut R, cmd: &str) -> AppResult<Vec<String>>
where
    W: AsyncWriteExt + Unpin,
    R: AsyncBufReadExt + Unpin,
{
    writer.write_all(cmd.as_bytes()).await?;
    writer.flush().await?;
    read_ok_line(reader).await?;

    let mut lines = Vec::new();
    loop {
        let mut raw = String::new();
        let n = reader.read_line(&mut raw).await?;
        if n == 0 {
            break;
        }
        // 单独的点号行标志着 POP3 多行响应结束
        if raw == ".\r\n" || raw == ".\n" {
            break;
        }
        lines.push(unescape_dot_stuffing(&raw));
    }
    Ok(lines)
}

/// 按 RFC 1939 移除多行响应中的 dot-stuffing 额外前导点号与行尾 CRLF
pub fn unescape_dot_stuffing(line: &str) -> String {
    let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
    if let Some(rest) = trimmed.strip_prefix("..") {
        format!(".{rest}")
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unescapes_rfc1939_dot_stuffing() {
        assert_eq!(unescape_dot_stuffing("..leading\r\n"), ".leading");
        assert_eq!(unescape_dot_stuffing("...three\r\n"), "..three");
        assert_eq!(unescape_dot_stuffing("normal line\r\n"), "normal line");
    }
}
