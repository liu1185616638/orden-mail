import type { EmailSignature } from "../types";

const FORWARD_MARKER = "\n\n--- 转发邮件 ---";

/** 将签名正文格式化为标准邮件落款块（采用 RFC 3676 惯例 `-- ` 分隔） */
export function formatSignatureBlock(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return "";
  return `\n\n-- \n${trimmed}`;
}

/**
 * 解析指定发件账号的默认个人签名：
 * 1. 优先返回已启用且显式绑定到该邮箱的专属签名（scope === "accounts"）
 * 2. 其次返回已启用的全邮箱通用签名（scope === "all"）
 */
export function resolveDefaultSignature(
  signatures: EmailSignature[],
  accountId: string
): EmailSignature | null {
  if (!signatures.length) return null;
  if (accountId) {
    const dedicated = signatures.find(
      (s) => s.enabled && s.scope === "accounts" && s.accountIds.includes(accountId)
    );
    if (dedicated) return dedicated;
  }
  return signatures.find((s) => s.enabled && s.scope === "all") ?? null;
}

/** 判断某套签名是否适用于指定发件账号 */
export function isSignatureApplicable(sig: EmailSignature, accountId: string): boolean {
  if (sig.scope === "all") return true;
  return Boolean(accountId) && sig.accountIds.includes(accountId);
}

/** 按优先级整理当前账号的签名列表：专属签名优先，其次全邮箱通用签名 */
export function getApplicableSignatures(
  signatures: EmailSignature[],
  accountId: string
): EmailSignature[] {
  const dedicated: EmailSignature[] = [];
  const global: EmailSignature[] = [];
  for (const s of signatures) {
    if (s.scope === "accounts" && accountId && s.accountIds.includes(accountId)) {
      dedicated.push(s);
    } else if (s.scope === "all") {
      global.push(s);
    }
  }
  return [...dedicated, ...global];
}

/**
 * 在邮件正文中安全插入或替换签名块：
 * - 若正文包含上一次自动插入的签名块，精准原地替换（切换发件人或切为“无签名”时绝不重复叠加）
 * - 若是转发邮件且首次插入签名，自动将签名插在「--- 转发邮件 ---」引文之前
 * - 其他情况追加到正文末尾，绝不破坏用户已手写的正文内容
 */
export function replaceSignatureInBody(
  body: string,
  prevBlock: string,
  nextBlock: string
): string {
  if (prevBlock && body.includes(prevBlock)) {
    const idx = body.lastIndexOf(prevBlock);
    return body.slice(0, idx) + nextBlock + body.slice(idx + prevBlock.length);
  }
  if (!nextBlock) return body;

  const fwdIdx = body.indexOf(FORWARD_MARKER);
  if (fwdIdx >= 0) {
    return body.slice(0, fwdIdx) + nextBlock + body.slice(fwdIdx);
  }
  return body + nextBlock;
}
