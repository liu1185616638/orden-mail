import React, { useCallback, useEffect, useRef, useState } from "react";
import { buildSandboxedEmailSrcdoc } from "../utils/sanitize";

interface EmailHtmlFrameProps {
  id: string;
  bodyHtml: string | null;
  bodyText: string;
  blockRemoteImages: boolean;
  dark: boolean;
}

/**
 * 安全自适应高度与宽度的邮件正文沙箱组件：
 * - 严格禁用 allow-scripts 并配合内联 CSP (script-src 'none') 杜绝脚本执行
 * - 允许同源仅用于父页读取 scrollHeight / scrollWidth，动态撑开完整高度与等比缩放宽版表格
 */
export const EmailHtmlFrame: React.FC<EmailHtmlFrameProps> = ({
  id,
  bodyHtml,
  bodyText,
  blockRemoteImages,
  dark
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);

  const srcDoc = buildSandboxedEmailSrcdoc(bodyHtml, bodyText, {
    blockRemoteImages,
    dark,
    textColor: dark ? "#eef1f7" : "#181c24",
    mutedColor: dark ? "#8c96ab" : "#64748b",
    accentColor: dark ? "#8ab0ff" : "#2558d9"
  });

  const syncDimensions = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc || !doc.body) return;
    const root = doc.getElementById("orden-mail-root") || doc.body;

    // 1. 先还原 zoom 测量原始自然宽度；超宽表格邮件按比例缩放至容器内，消除横向裁切与滚动条
    doc.body.style.zoom = "1";
    const availW = iframe.clientWidth;
    const contentW = Math.max(root.scrollWidth, doc.body.scrollWidth);
    let ratio = 1;
    if (availW > 120 && contentW > availW + 4) {
      ratio = Math.max(0.5, availW / contentW);
      doc.body.style.zoom = String(ratio);
    }

    // 2. 用独立 BFC 容器的实际渲染边界高度精确撑开 iframe，确保长邮件 100% 完整展示且不留多余空白
    const rectH = root.getBoundingClientRect().height;
    const scaledScrollH = root.scrollHeight * ratio;
    const contentH = Math.max(rectH, scaledScrollH);
    if (contentH > 0) {
      setHeight(Math.ceil(contentH) + 16);
    }
  }, []);

  const handleLoad = useCallback(() => {
    syncDimensions();
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    // 远程图片或内联 data: 图片异步加载/解码完成后重新校准完整高度
    doc.querySelectorAll("img").forEach((img) => {
      if (!img.complete) {
        img.addEventListener("load", syncDimensions, { once: true });
        img.addEventListener("error", syncDimensions, { once: true });
      }
      if (typeof img.decode === "function") {
        img.decode().then(syncDimensions).catch(() => {});
      }
    });
    // 兜底延迟二次测量，适配内联大图解码、字体与表格回流
    window.setTimeout(syncDimensions, 120);
    window.setTimeout(syncDimensions, 380);
  }, [syncDimensions]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const ro = new ResizeObserver(() => syncDimensions());
    ro.observe(iframe);
    return () => ro.disconnect();
  }, [syncDimensions]);

  return (
    <iframe
      ref={iframeRef}
      title={`mail-${id}`}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      scrolling="no"
      srcDoc={srcDoc}
      onLoad={handleLoad}
      style={{
        width: "100%",
        height,
        border: 0,
        display: "block",
        overflow: "hidden",
        background: "transparent"
      }}
    />
  );
};
