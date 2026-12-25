import type { AggregationField, AggregationRule, EmailRecord } from "../types";

export interface EmailGroup {
  key: string;
  /** 若由用户针对邮件设定的聚合规则归组，保留该规则便于右键编辑/取消与展示徽章 */
  matchedRule?: AggregationRule;
  primary: EmailRecord;
  thread: EmailRecord[];
}

export const AGG_FIELD_LABELS: Record<AggregationField, string> = {
  sender: "发件人",
  subject: "主题",
  body: "正文"
};

/** 剥离邮件主题前常见的中英文回复/转发前缀（保留原大小写用于规则预填） */
export function stripSubjectPrefix(subject: string): string {
  let s = subject.trim();
  const prefixes = ["re:", "re：", "fwd:", "fwd：", "fw:", "fw：", "回复:", "回复：", "转发:", "转发："];
  let changed = true;
  while (changed) {
    changed = false;
    const lower = s.toLowerCase();
    for (const p of prefixes) {
      if (lower.startsWith(p)) {
        s = s.slice(p.length).trim();
        changed = true;
        break;
      }
    }
  }
  return s;
}

/** 拆分逗号/中文逗号/竖线分隔的关键词列表 */
export function splitKeywords(raw: string): string[] {
  return raw
    .split(/[,，|]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** 判断单封邮件是否命中某条自定义聚合规则 */
export function matchesAggregationRule(email: EmailRecord, rule: Pick<AggregationRule, "matchField" | "keyword" | "matchMode">): boolean {
  const keywords = splitKeywords(rule.keyword);
  if (keywords.length === 0) return false;

  const haystack =
    rule.matchField === "sender"
      ? `${email.senderName} ${email.senderEmail}`.toLowerCase()
      : rule.matchField === "subject"
        ? stripSubjectPrefix(email.subject).toLowerCase()
        : `${email.bodyText || ""} ${email.snippet || ""}`.toLowerCase();

  return rule.matchMode === "all"
    ? keywords.every((kw) => haystack.includes(kw))
    : keywords.some((kw) => haystack.includes(kw));
}

/**
 * 规则优先的邮件聚合引擎：
 * 1. 每封邮件先按顺序匹配用户针对特定邮件设定的聚合规则（发件人 / 主题 / 正文）；
 *    命中的邮件自动归入该规则对应的聚合组，不影响收件箱中其他无关邮件。
 * 2. 未命中自定义聚合规则的邮件：
 *    - threadMode=true 时按原生回复链 (threadId) 归并；
 *    - threadMode=false 时单封独立展示。
 */
export function aggregateEmails(
  emails: EmailRecord[],
  threadMode: boolean,
  customRules: AggregationRule[]
): EmailGroup[] {
  const activeRules = customRules.filter((r) => r.enabled);
  const buckets = new Map<string, { rule?: AggregationRule; list: EmailRecord[] }>();

  for (const mail of emails) {
    const hitRule = activeRules.find((r) => matchesAggregationRule(mail, r));
    const key = hitRule
      ? `rule:${hitRule.id}`
      : threadMode
        ? `thread:${mail.threadId}`
        : `single:${mail.id}`;

    const existing = buckets.get(key);
    if (existing) {
      existing.list.push(mail);
    } else {
      buckets.set(key, { rule: hitRule, list: [mail] });
    }
  }

  return Array.from(buckets.entries())
    .map(([key, bucket]) => {
      // 组内按时间倒序排列：最新一封置顶 (thread[0]) 默认展开，更早邮件排在下方默认收起
      const sorted = [...bucket.list].sort((a, b) => b.dateTs - a.dateTs);
      const primary = sorted[0];
      return { key, matchedRule: bucket.rule, primary, thread: sorted };
    })
    .sort((a, b) => b.primary.dateTs - a.primary.dateTs);
}

/** 从邮件正文提取若干可读的短词建议，方便用户点击填入「按正文聚合」关键词 */
export function extractBodyKeywordSuggestions(email: EmailRecord): string[] {
  const text = (email.bodyText || email.snippet || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const tokens = text.match(/[\u4e00-\u9fa5]{2,6}|[A-Za-z0-9_.-]{3,16}/g) ?? [];
  const stop = new Set(["您好", "你好", "感谢", "请查收", "点击", "附件", "可以", "我们", "你的", "邮件", "这是"]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokens) {
    const k = t.toLowerCase();
    if (stop.has(t) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= 6) break;
  }
  return out;
}
