import React from "react";

/** 序邮（OrdenMail）主品牌矢量图标：三层有序叠笺 + V 形折痕信封，与 assets/logo.svg 同源 */
export const OrdenLogoMark: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="6.5" y="3.5" width="11" height="6" rx="1.6" fill="currentColor" fillOpacity="0.45" />
    <rect x="4.5" y="6.3" width="15" height="7" rx="1.8" fill="currentColor" fillOpacity="0.72" />
    <rect x="2.5" y="9.2" width="19" height="11.3" rx="2.4" fill="currentColor" />
    <path
      d="M4.2 11.1L11.1 15.6C11.65 15.96 12.35 15.96 12.9 15.6L19.8 11.1"
      stroke="var(--accent-btn)"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeOpacity="0.7"
    />
  </svg>
);

/** 「全部收件箱」叠层聚合线性图标：与 assets/logo-mark.svg 同源 */
export const AllInboxIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M7.5 4.5h9" />
    <path d="M5.5 7.5h13" />
    <rect x="3" y="10.5" width="18" height="10" rx="2.2" />
    <path d="M3.6 11.4L11.2 16a1.6 1.6 0 0 0 1.6 0l7.6-4.6" />
  </svg>
);
