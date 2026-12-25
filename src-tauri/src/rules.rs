use crate::models::{EmailRecord, MailRule};

/// 规则执行结果：描述对单封邮件做出的改动与是否需要抑制系统通知
#[derive(Debug, Default)]
pub struct RuleOutcome {
    pub matched_count: usize,
    pub suppress_notification: bool,
    pub changed: bool,
}

/// 按规则优先级顺序对邮件执行本地过滤（零云端上传）
pub fn apply_rules(email: &mut EmailRecord, rules: &[MailRule]) -> RuleOutcome {
    let mut outcome = RuleOutcome::default();
    let mut sorted: Vec<&MailRule> = rules.iter().filter(|r| r.enabled).collect();
    sorted.sort_by_key(|r| r.priority);

    for rule in sorted {
        // 若规则限定了所属账号，则跳过其他账号的邮件
        if let Some(ref aid) = rule.account_id {
            if !aid.is_empty() && aid != &email.account_id {
                continue;
            }
        }
        if !matches_rule(email, rule) {
            continue;
        }

        outcome.matched_count += 1;
        outcome.changed = true;
        if rule.mute_notify {
            outcome.suppress_notification = true;
        }

        execute_action(email, &rule.action, &mut outcome);
        if rule.stop_processing {
            break;
        }
    }

    outcome
}

fn matches_rule(email: &EmailRecord, rule: &MailRule) -> bool {
    let needle = rule.pattern.trim().to_lowercase();
    match rule.field.as_str() {
        "sender" => {
            !needle.is_empty()
                && (email.sender_email.to_lowercase().contains(&needle)
                    || email.sender_name.to_lowercase().contains(&needle))
        }
        "subject" => !needle.is_empty() && email.subject.to_lowercase().contains(&needle),
        "body" => !needle.is_empty() && email.body_text.to_lowercase().contains(&needle),
        "account" => email.account_id == rule.pattern.trim(),
        "has_attachment" => !email.attachments.is_empty(),
        _ => false,
    }
}

fn execute_action(email: &mut EmailRecord, action: &str, outcome: &mut RuleOutcome) {
    if let Some(folder) = action.strip_prefix("move:") {
        email.folder = folder.to_string();
    } else if let Some(tag) = action.strip_prefix("tag:") {
        if !email.tags.iter().any(|t| t == tag) {
            email.tags.push(tag.to_string());
        }
    } else {
        match action {
            "star" => email.is_starred = true,
            "mark_read" => email.is_unread = false,
            "archive" => {
                email.folder = "archive".into();
                outcome.suppress_notification = true;
            }
            "trash" => {
                email.folder = "trash".into();
                outcome.suppress_notification = true;
            }
            "mute_notify" => outcome.suppress_notification = true,
            // 兼容复合预设：跳过收件箱归档并静音
            "archive_mute" => {
                email.folder = "archive".into();
                outcome.suppress_notification = true;
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_email() -> EmailRecord {
        EmailRecord {
            id: "e1".into(),
            account_id: "qq".into(),
            thread_id: "thr:1".into(),
            message_id: None,
            in_reply_to: None,
            references_header: None,
            folder: "inbox".into(),
            subject: "电子发票月度账单".into(),
            sender_name: "发票平台".into(),
            sender_email: "invoice@billing.cloud".into(),
            to_addr: "me@qq.com".into(),
            cc_addr: String::new(),
            date_ts: 0,
            snippet: "本月账单".into(),
            body_text: "金额 168 元".into(),
            body_html: None,
            is_unread: true,
            is_starred: false,
            has_remote_images: false,
            tags: vec![],
            scheduled_at: None,
            attachments: vec![],
        }
    }

    #[test]
    fn applies_move_tag_and_mute_rules() {
        let mut mail = sample_email();
        let rules = vec![
            MailRule {
                id: "r1".into(),
                name: "发票打标".into(),
                enabled: true,
                field: "sender".into(),
                pattern: "invoice@billing.cloud".into(),
                account_id: None,
                action: "tag:财务".into(),
                mute_notify: false,
                stop_processing: false,
                priority: 1,
            },
            MailRule {
                id: "r2".into(),
                name: "归档静音".into(),
                enabled: true,
                field: "subject".into(),
                pattern: "发票".into(),
                account_id: None,
                action: "archive_mute".into(),
                mute_notify: true,
                stop_processing: true,
                priority: 2,
            },
        ];

        let outcome = apply_rules(&mut mail, &rules);
        assert_eq!(outcome.matched_count, 2);
        assert!(outcome.suppress_notification);
        assert_eq!(mail.folder, "archive");
        assert_eq!(mail.tags, vec!["财务"]);
    }
}
