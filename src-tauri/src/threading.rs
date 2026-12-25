/// 清洗主题前缀（Re:/Fwd:/回复:/转发:），用于缺少引用头时的兜底会话归并
pub fn normalize_subject(subject: &str) -> String {
    let mut s = subject.trim().to_string();
    loop {
        let lower = s.to_lowercase();
        let prefixes = [
            "re:", "re：", "fwd:", "fwd：", "fw:", "fw：", "回复:", "回复：", "转发:", "转发：",
        ];
        if let Some(p) = prefixes.iter().find(|p| lower.starts_with(*p)) {
            s = s[p.len()..].trim().to_string();
        } else {
            break;
        }
    }
    s
}

/// 从 References 头或 In-Reply-To 中提取首个根 Message-ID 作为线程归并键
pub fn resolve_thread_id<F>(
    message_id: Option<&str>,
    in_reply_to: Option<&str>,
    references: Option<&str>,
    subject: &str,
    lookup_by_msgid: F,
) -> String
where
    F: Fn(&str) -> Option<String>,
{
    // 1. 优先查 References（通常第一个是根邮件 Message-ID，最后一个是直接父邮件）
    if let Some(refs) = references {
        for token in refs.split_whitespace().rev() {
            let cleaned = strip_angle_brackets(token);
            if let Some(tid) = lookup_by_msgid(cleaned) {
                return tid;
            }
        }
        if let Some(first) = refs.split_whitespace().next() {
            return format!("thr:{}", strip_angle_brackets(first));
        }
    }

    // 2. 其次查 In-Reply-To 是否命中本地已有邮件
    if let Some(reply) = in_reply_to {
        let cleaned = strip_angle_brackets(reply);
        if let Some(tid) = lookup_by_msgid(cleaned) {
            return tid;
        }
        if !cleaned.is_empty() {
            return format!("thr:{cleaned}");
        }
    }

    // 3. 若自身带有 Message-ID，则以之开启新会话（后续回复可直接挂靠）
    if let Some(mid) = message_id {
        let cleaned = strip_angle_brackets(mid);
        if !cleaned.is_empty() {
            return format!("thr:{cleaned}");
        }
    }

    // 4. 兜底使用归一化主题哈希键
    let norm = normalize_subject(subject);
    if norm.is_empty() {
        format!("thr:anon-{}", uuid::Uuid::new_v4())
    } else {
        format!("thr:subj:{norm}")
    }
}

fn strip_angle_brackets(s: &str) -> &str {
    s.trim().trim_start_matches('<').trim_end_matches('>').trim()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_reply_and_forward_prefixes() {
        assert_eq!(normalize_subject("Re: 回复：Fwd: 项目评审"), "项目评审");
        assert_eq!(normalize_subject("  RE:  Hello  "), "Hello");
    }

    #[test]
    fn resolves_thread_via_references_lookup() {
        let tid = resolve_thread_id(
            Some("<m3@ex.com>"),
            Some("<m2@ex.com>"),
            Some("<m1@ex.com> <m2@ex.com>"),
            "Re: Hi",
            |mid| (mid == "m2@ex.com").then(|| "thr:m1@ex.com".to_string()),
        );
        assert_eq!(tid, "thr:m1@ex.com");
    }

    #[test]
    fn falls_back_to_message_id_then_subject() {
        let t1 = resolve_thread_id(Some("<root@ex.com>"), None, None, "Hi", |_| None);
        assert_eq!(t1, "thr:root@ex.com");

        let t2 = resolve_thread_id(None, None, None, "回复：账单确认", |_| None);
        assert_eq!(t2, "thr:subj:账单确认");
    }
}
