use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::error::{AppError, AppResult};
use crate::models::{Account, EmailRecord};

/// 通过 SMTP（隐式 SSL 或 STARTTLS）发送邮件，保留回复引用头与本地附件
pub async fn send_email(
    account: &Account,
    secret: &str,
    email: &EmailRecord,
) -> AppResult<()> {
    let from_mbox: Mailbox = format!("{} <{}>", account.name, account.email)
        .parse()
        .map_err(|e| AppError::InvalidInput(format!("发件人地址无效：{e}")))?;

    let mut builder = Message::builder()
        .from(from_mbox)
        .subject(&email.subject);

    for addr in email.to_addr.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        let mbox: Mailbox = addr
            .parse()
            .map_err(|e| AppError::InvalidInput(format!("收件人地址无效（{addr}）：{e}")))?;
        builder = builder.to(mbox);
    }
    for addr in email.cc_addr.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        let mbox: Mailbox = addr
            .parse()
            .map_err(|e| AppError::InvalidInput(format!("抄送地址无效（{addr}）：{e}")))?;
        builder = builder.cc(mbox);
    }
    if let Some(ref mid) = email.message_id {
        builder = builder.message_id(Some(mid.clone()));
    }
    if let Some(ref reply_to) = email.in_reply_to {
        builder = builder.in_reply_to(reply_to.clone());
    }
    if let Some(ref refs) = email.references_header {
        builder = builder.references(refs.clone());
    }

    let message = if email.attachments.is_empty() {
        builder
            .header(ContentType::TEXT_PLAIN)
            .body(email.body_text.clone())
            .map_err(|e| AppError::Protocol(format!("构建邮件失败：{e}")))?
    } else {
        let mut mixed = MultiPart::mixed().singlepart(SinglePart::plain(email.body_text.clone()));
        for att in &email.attachments {
            if let Some(ref path) = att.local_path {
                let data = std::fs::read(path)?;
                let ctype = att
                    .content_type
                    .parse::<ContentType>()
                    .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
                mixed = mixed.singlepart(Attachment::new(att.filename.clone()).body(data, ctype));
            }
        }
        builder
            .multipart(mixed)
            .map_err(|e| AppError::Protocol(format!("构建带附件邮件失败：{e}")))?
    };

    let creds = Credentials::new(account.username.clone(), secret.to_string());
    // 根据端口与设置智能选择 SMTP 传输安全模式：25 走机会型 STARTTLS（兼容明文），587 走 STARTTLS，465 走隐式 SSL
    let transport = if account.smtp_port == 25 && !account.smtp_starttls {
        let tls_params = TlsParameters::new(account.smtp_host.clone())
            .map_err(|e| AppError::Protocol(format!("SMTP TLS 参数初始化失败：{e}")))?;
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&account.smtp_host)
            .port(account.smtp_port)
            .tls(Tls::Opportunistic(tls_params))
            .credentials(creds)
            .build()
    } else if account.smtp_starttls || account.smtp_port == 587 {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&account.smtp_host)
            .map_err(|e| AppError::Protocol(format!("SMTP STARTTLS 配置错误：{e}")))?
            .port(account.smtp_port)
            .credentials(creds)
            .build()
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&account.smtp_host)
            .map_err(|e| AppError::Protocol(format!("SMTP SSL 配置错误：{e}")))?
            .port(account.smtp_port)
            .credentials(creds)
            .build()
    };

    transport
        .send(message)
        .await
        .map_err(|e| AppError::Protocol(format!("SMTP 发送失败：{e}")))?;
    Ok(())
}
