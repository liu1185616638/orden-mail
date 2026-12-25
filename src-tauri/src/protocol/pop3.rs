use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::error::{AppError, AppResult};
use crate::protocol::{connect_tcp, connect_tls, upgrade_tls, MaybeTlsStream};

/// 单封拉取的 POP3 原始邮件
pub struct Pop3Message {
    pub uidl: String,
    pub raw: Vec<u8>,
}

/// 建立 POP3 连接并消费欢迎行：
/// - 110 端口（implicit_tls = false）：明文建连读取 `+OK` 后，先按 RFC 2449 发 `CAPA` 探测是否支持 `STLS`；
///   支持则自动升级 TLS，不支持（或老邮局无 CAPA）则平滑保持明文连接。
/// - 其他端口（如 995，implicit_tls = true）：直接建立隐式 SSL/TLS 连接并读取 `+OK`。
async fn connect_pop3(host: &str, port: u16) -> AppResult<MaybeTlsStream> {
    connect_pop3_with_mode(host, port, port != 110).await
}

async fn connect_pop3_with_mode(
    host: &str,
    port: u16,
    implicit_tls: bool,
) -> AppResult<MaybeTlsStream> {
    if !implicit_tls {
        let tcp = connect_tcp(host, port).await?;
        let mut reader = BufReader::new(tcp);
        // 1. 读取明文欢迎行 (+OK ...)
        read_ok_line(&mut reader).await?;

        // 2. 通过 CAPA 查询服务器是否支持 STLS（避免向不支持的老旧邮局盲发 STLS 触发断连）
        let mut supports_stls = false;
        reader.get_mut().write_all(b"CAPA\r\n").await?;
        reader.get_mut().flush().await?;
        let capa_first = read_line_lossy(&mut reader).await?;
        if capa_first.starts_with("+OK") {
            loop {
                let cap_line = read_line_lossy(&mut reader).await?;
                let trimmed = cap_line.trim();
                if trimmed == "." {
                    break;
                }
                if trimmed.eq_ignore_ascii_case("STLS") {
                    supports_stls = true;
                }
            }
        }

        if supports_stls {
            reader.get_mut().write_all(b"STLS\r\n").await?;
            reader.get_mut().flush().await?;
            let stls_resp = read_line_lossy(&mut reader).await?;
            let tcp = reader.into_inner();
            if stls_resp.starts_with("+OK") {
                let tls = upgrade_tls(tcp, host, port).await?;
                return Ok(MaybeTlsStream::Tls(Box::new(tls)));
            }
            return Ok(MaybeTlsStream::Plain(tcp));
        }

        Ok(MaybeTlsStream::Plain(reader.into_inner()))
    } else {
        let tls = connect_tls(host, port).await?;
        let mut reader = BufReader::new(tls);
        read_ok_line(&mut reader).await?;
        Ok(MaybeTlsStream::Tls(Box::new(reader.into_inner())))
    }
}

/// 轻量异步 POP3 客户端（兼容 995 隐式 SSL 与 110 STLS/明文，支持非 UTF-8 原始字节邮件）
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
    let stream = connect_pop3(host, port).await?;
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);

    // 1. 登录认证（授权码或密码）
    send_cmd(&mut writer, &mut reader, &format!("USER {username}\r\n")).await?;
    send_cmd(&mut writer, &mut reader, &format!("PASS {secret}\r\n")).await?;

    // 2. 获取全部消息唯一标识 UIDL 列表
    let uidl_raw = send_multiline_bytes(&mut writer, &mut reader, "UIDL\r\n").await?;
    let uidl_text = String::from_utf8_lossy(&uidl_raw);
    let mut pending: Vec<(usize, String)> = Vec::new();
    for line in uidl_text.lines() {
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
        // 按原始字节读取 RETR 内容，兼容 GBK/GB18030 等非 UTF-8 编码邮件
        let raw = send_multiline_bytes(&mut writer, &mut reader, &format!("RETR {num}\r\n")).await?;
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
    let stream = connect_pop3(host, port).await?;
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);
    send_cmd(&mut writer, &mut reader, &format!("USER {username}\r\n")).await?;
    send_cmd(&mut writer, &mut reader, &format!("PASS {secret}\r\n")).await?;
    let _ = send_cmd(&mut writer, &mut reader, "QUIT\r\n").await;
    Ok(())
}

async fn read_line_lossy<R: AsyncBufReadExt + Unpin>(reader: &mut R) -> AppResult<String> {
    let mut buf = Vec::new();
    let n = reader.read_until(b'\n', &mut buf).await?;
    if n == 0 {
        return Err(AppError::Protocol("POP3 连接已意外关闭".into()));
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn read_ok_line<R: AsyncBufReadExt + Unpin>(reader: &mut R) -> AppResult<String> {
    let line = read_line_lossy(reader).await?;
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

/// 按原始字节流读取 POP3 多行响应，严格处理 RFC 1939 dot-stuffing 并保留非 UTF-8 原始字节
async fn send_multiline_bytes<W, R>(writer: &mut W, reader: &mut R, cmd: &str) -> AppResult<Vec<u8>>
where
    W: AsyncWriteExt + Unpin,
    R: AsyncBufReadExt + Unpin,
{
    writer.write_all(cmd.as_bytes()).await?;
    writer.flush().await?;
    read_ok_line(reader).await?;

    let mut out = Vec::new();
    let mut first = true;
    loop {
        let mut raw = Vec::new();
        let n = reader.read_until(b'\n', &mut raw).await?;
        if n == 0 {
            break;
        }
        // 单独的点号行标志着 POP3 多行响应结束
        if raw == b".\r\n" || raw == b".\n" || raw == b"." {
            break;
        }
        if !first {
            out.extend_from_slice(b"\r\n");
        }
        first = false;
        out.extend_from_slice(unescape_dot_stuffing_bytes(&raw));
    }
    Ok(out)
}

/// 按 RFC 1939 移除字节行中的 dot-stuffing 额外前导点号与行尾 CRLF
pub fn unescape_dot_stuffing_bytes(line: &[u8]) -> &[u8] {
    let mut trimmed = line;
    while let Some(&last) = trimmed.last() {
        if last == b'\r' || last == b'\n' {
            trimmed = &trimmed[..trimmed.len() - 1];
        } else {
            break;
        }
    }
    if trimmed.starts_with(b"..") {
        &trimmed[1..]
    } else {
        trimmed
    }
}

/// 字符串便捷封装（保留供已有单测与文本处理调用）
#[allow(dead_code)]
pub fn unescape_dot_stuffing(line: &str) -> String {
    String::from_utf8_lossy(unescape_dot_stuffing_bytes(line.as_bytes())).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unescapes_rfc1939_dot_stuffing() {
        assert_eq!(unescape_dot_stuffing("..leading\r\n"), ".leading");
        assert_eq!(unescape_dot_stuffing("...three\r\n"), "..three");
        assert_eq!(unescape_dot_stuffing("normal line\r\n"), "normal line");
        // 验证包含 GBK 非 UTF-8 原始字节时不会丢失或损坏数据
        let gbk_line = b"..\xb9\xfa\xcc\xa9\r\n";
        assert_eq!(unescape_dot_stuffing_bytes(gbk_line), b".\xb9\xfa\xcc\xa9");
    }

    #[tokio::test]
    async fn connects_plaintext_pop3_when_server_has_no_stls() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let (rh, mut wh) = tokio::io::split(socket);
            let mut reader = BufReader::new(rh);
            wh.write_all(b"+OK mock pop3 ready\r\n").await.unwrap();
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).await.unwrap() == 0 {
                    break;
                }
                let cmd = line.trim();
                if cmd.eq_ignore_ascii_case("CAPA") {
                    wh.write_all(b"-ERR not supported\r\n").await.unwrap();
                } else if cmd.starts_with("USER ") || cmd.starts_with("PASS ") {
                    wh.write_all(b"+OK\r\n").await.unwrap();
                } else if cmd.eq_ignore_ascii_case("QUIT") {
                    wh.write_all(b"+OK bye\r\n").await.unwrap();
                    break;
                }
            }
        });

        let stream = connect_pop3_with_mode("127.0.0.1", port, false)
            .await
            .expect("明文 POP3 110 模式应平滑回退明文连接成功");
        let (rh, mut wh) = tokio::io::split(stream);
        let mut reader = BufReader::new(rh);
        send_cmd(&mut wh, &mut reader, "USER alice\r\n").await.unwrap();
        send_cmd(&mut wh, &mut reader, "PASS secret\r\n").await.unwrap();
        send_cmd(&mut wh, &mut reader, "QUIT\r\n").await.unwrap();
        server.await.unwrap();
    }
}
