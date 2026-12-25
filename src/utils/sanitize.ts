import DOMPurify from "dompurify";

/**
 * 安全渲染 HTML 邮件正文：
 * 1. DOMPurify 严格去除脚本、事件处理器、form 与 embed 等危险节点
 * 2. 当开启隐私拦截且未放行时，将外链 http(s) 图片替换为安全占位提示
 * 3. 输出供 sandbox iframe（禁用 allow-scripts）使用的独立 srcdoc HTML
 */
export function buildSandboxedEmailSrcdoc(
  rawHtml: string | null,
  plainText: string,
  opts: { blockRemoteImages: boolean; dark: boolean; textColor: string; mutedColor: string; accentColor: string }
): string {
  const baseBody = rawHtml
    ? DOMPurify.sanitize(rawHtml, {
        // 运行在禁用脚本的独立 sandbox iframe 中，保留邮件自身的 <style> 以便准确还原账单/表格排版，绝不污染主界面
        ADD_TAGS: ["style"],
        FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "button", "link", "meta"],
        FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "srcset", "action"]
      })
    : `<p style="white-space:pre-wrap;margin:0;">${escapeHtml(plainText)}</p>`;

  // 隐私保护：默认拦截远程 http(s) 图片，防止追踪像素回传阅读状态与 IP
  const safeContent = opts.blockRemoteImages
    ? baseBody.replace(
        /<img\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>/gi,
        `<span style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:6px;border:1px dashed ${opts.mutedColor};color:${opts.mutedColor};font-size:12px;margin:4px 0;">已拦截外部图片（防追踪像素）</span>`
      )
    : baseBody;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src data: cid: ${opts.blockRemoteImages ? "" : "https: http:"}; style-src 'unsafe-inline'; font-src data:;" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: transparent;
    color: ${opts.textColor};
    font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
    font-size: 14px;
    line-height: 24px;
    word-break: break-word;
    color-scheme: ${opts.dark ? "dark" : "light"};
  }
  p, ul, ol, blockquote { margin: 0 0 12px; }
  ul, ol { padding-left: 20px; }
  a { color: ${opts.accentColor}; text-decoration: none; border-bottom: 1px solid ${opts.accentColor}55; }
  img { max-width: 100%; height: auto; border-radius: 6px; }
  blockquote {
    padding: 8px 12px;
    border-left: 3px solid ${opts.accentColor};
    background: ${opts.dark ? "rgba(255,255,255,0.05)" : "rgba(15,23,42,0.04)"};
    border-radius: 0 6px 6px 0;
    color: ${opts.mutedColor};
  }
  table { border-collapse: collapse; font-size: 13px; }
</style>
</head>
<body><div id="orden-mail-root" style="display:flow-root;">${safeContent}</div></body>
</html>`;
}

/** 清理邮件列表摘要中偶发残留的 CSS / HTML 源码（兼容已入库的旧纯 HTML 邮件） */
export function cleanSnippet(snippet: string, bodyText: string, bodyHtml: string | null): string {
  const looksLikeCssOrHtml = (s: string) =>
    /[{][^}]*:[^}]*[}]|<[a-z!\/]/i.test(s) || /^\s*[.#@][\w-]+\s*[,{.]/.test(s);
  if (snippet && !looksLikeCssOrHtml(snippet)) return snippet;
  if (bodyText && !looksLikeCssOrHtml(bodyText)) {
    return bodyText.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  if (bodyHtml) {
    const stripped = bodyHtml
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped) return stripped.slice(0, 120);
  }
  return snippet;
}

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}
