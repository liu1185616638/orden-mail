import React from "react";
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  X
} from "lucide-react";
import type {
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateDownloadResult
} from "../types";

export type UpdateDownloadState = "idle" | "downloading" | "downloaded" | "error";

interface UpdateModalProps {
  open: boolean;
  updateInfo: UpdateCheckResult | null;
  downloadState: UpdateDownloadState;
  progress: UpdateDownloadProgress | null;
  downloadResult: UpdateDownloadResult | null;
  errorMsg: string | null;
  onClose: () => void;
  onStartDownload: () => void;
  onCancelDownload: () => void;
  onInstallNow: () => void;
  onSkipVersion: (version: string) => void;
  onOpenReleasePage: (url?: string) => void;
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "未知大小";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatPublishedDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 轻量渲染 GitHub Release Markdown 说明（仅处理标题与列表行，零额外依赖、无 XSS 风险） */
const ReleaseNotesView: React.FC<{ notes: string }> = ({ notes }) => {
  const lines = notes
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());

  if (lines.every((l) => !l.trim())) {
    return (
      <div className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
        本次发布未填写详细更新说明，可前往 GitHub Release 页面查看提交记录。
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 text-[12px] leading-5" style={{ color: "var(--text-secondary)" }}>
      {lines.map((raw, idx) => {
        const line = raw.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line.startsWith("### ")) {
          return (
            <div key={idx} className="text-[12px] font-semibold mt-1" style={{ color: "var(--text-primary)" }}>
              {line.slice(4)}
            </div>
          );
        }
        if (line.startsWith("## ")) {
          return (
            <div key={idx} className="text-[13px] font-semibold mt-1" style={{ color: "var(--text-primary)" }}>
              {line.slice(3)}
            </div>
          );
        }
        if (line.startsWith("- ") || line.startsWith("* ")) {
          return (
            <div key={idx} className="flex gap-2 pl-1">
              <span style={{ color: "var(--accent)" }}>•</span>
              <span className="flex-1 break-words">{line.slice(2).replace(/\*\*/g, "")}</span>
            </div>
          );
        }
        return (
          <p key={idx} className="break-words">
            {line.replace(/\*\*/g, "")}
          </p>
        );
      })}
    </div>
  );
};

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  updateInfo,
  downloadState,
  progress,
  downloadResult,
  errorMsg,
  onClose,
  onStartDownload,
  onCancelDownload,
  onInstallNow,
  onSkipVersion,
  onOpenReleasePage
}) => {
  if (!open || !updateInfo) return null;

  const hasAsset = Boolean(updateInfo.assetUrl && updateInfo.assetName);
  const percent = Math.max(0, Math.min(100, progress?.percent ?? 0));

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "var(--scrim)", backdropFilter: "blur(4px)", zIndex: 90 }}
      onClick={onClose}
    >
      <div
        className="flyout flex flex-col overflow-hidden"
        style={{
          width: "min(520px, 92vw)",
          maxHeight: "min(620px, 86vh)",
          borderRadius: "var(--radius-card)",
          background: "var(--reader-bg)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 弹窗顶栏 */}
        <div
          className="flex items-center justify-between px-5 shrink-0"
          style={{ height: 52, borderBottom: "1px solid var(--hairline)" }}
        >
          <div className="flex items-center gap-2.5">
            <span
              className="w-7 h-7 rounded-lg grid place-items-center text-white shrink-0"
              style={{ background: "var(--brand-grad)" }}
            >
              <ArrowUpCircle size={16} />
            </span>
            <div>
              <div className="text-[14px] font-semibold leading-tight">发现序邮新版本</div>
              <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                GitHub Releases 官方发布渠道
              </div>
            </div>
          </div>
          <button
            className="icon-btn"
            title={downloadState === "downloading" ? "隐藏窗口（后台继续下载）" : "关闭"}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        {/* 主体内容 */}
        <div className="flex-1 min-h-0 scroll-area p-5 flex flex-col gap-4">
          {/* 版本变更卡片 */}
          <div className="sub-card p-3.5 flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="text-[13px] font-semibold truncate">{updateInfo.releaseName}</div>
              <div className="flex items-center gap-2 text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                <span>当前 v{updateInfo.currentVersion}</span>
                <span>→</span>
                <span className="font-semibold" style={{ color: "var(--accent)" }}>
                  最新 v{updateInfo.latestVersion}
                </span>
                {updateInfo.publishedAt && <span>· {formatPublishedDate(updateInfo.publishedAt)}</span>}
              </div>
            </div>
            {hasAsset && (
              <div className="text-right shrink-0">
                <div className="text-[12px] font-semibold">{formatSize(updateInfo.assetSize)}</div>
                <div className="text-[11px] truncate max-w-[160px]" style={{ color: "var(--text-tertiary)" }}>
                  {updateInfo.assetName}
                </div>
              </div>
            )}
          </div>

          {/* 更新日志 */}
          <div className="flex flex-col gap-1.5">
            <div className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>
              更新内容
            </div>
            <div
              className="sub-card p-3.5 scroll-area"
              style={{ maxHeight: 200 }}
            >
              <ReleaseNotesView notes={updateInfo.releaseNotes} />
            </div>
          </div>

          {/* 下载进度状态条 */}
          {downloadState === "downloading" && (
            <div className="sub-card p-3.5 flex flex-col gap-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium flex items-center gap-1.5">
                  <RefreshCw size={13} className="animate-spin" style={{ color: "var(--accent)" }} />
                  {progress?.stage === "verifying"
                    ? "正在校验安装包 SHA-256 完整性…"
                    : "正在从 GitHub 下载更新包…"}
                </span>
                <span className="font-semibold" style={{ color: "var(--accent)" }}>
                  {percent.toFixed(1)}%
                </span>
              </div>
              <div
                className="w-full h-2 rounded-full overflow-hidden"
                style={{ background: "var(--hover-bg)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-150"
                  style={{ width: `${percent}%`, background: "var(--accent-btn)" }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                <span>
                  {formatSize(progress?.downloadedBytes ?? 0)} /{" "}
                  {formatSize(progress?.totalBytes || updateInfo.assetSize)}
                </span>
                <span>
                  {progress && progress.speedBytesPerSec > 0
                    ? `${formatSize(progress.speedBytesPerSec)}/s`
                    : "连接中…"}
                </span>
              </div>
            </div>
          )}

          {/* 下载完成就绪提示 */}
          {downloadState === "downloaded" && downloadResult && (
            <div
              className="sub-card p-3.5 flex flex-col gap-1.5"
              style={{ borderColor: "var(--ok)", background: "var(--ok-soft)" }}
            >
              <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: "var(--ok)" }}>
                <CheckCircle2 size={15} />
                <span>更新包已下载完成，准备就绪</span>
              </div>
              <div className="text-[11px] flex items-center gap-2 flex-wrap" style={{ color: "var(--text-secondary)" }}>
                <span>{downloadResult.fileName}（{formatSize(downloadResult.sizeBytes)}）</span>
                {downloadResult.sha256Verified && (
                  <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--ok)" }}>
                    <ShieldCheck size={12} />
                    SHA-256 校验通过
                  </span>
                )}
              </div>
              <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                点击「立即安装并重启」将启动安装向导并自动退出当前序邮窗口。
              </div>
            </div>
          )}

          {/* 下载或检查出错提示 */}
          {downloadState === "error" && errorMsg && (
            <div
              className="sub-card p-3.5 flex items-start gap-2.5 text-[12px]"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
            >
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <div className="flex-1 break-words">{errorMsg}</div>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div
          className="flex items-center justify-between gap-2 px-5 py-3 shrink-0"
          style={{ borderTop: "1px solid var(--hairline)", background: "var(--card-subtle)" }}
        >
          <div className="flex items-center gap-2">
            {downloadState === "idle" && (
              <button
                className="text-[12px] px-2 py-1 rounded hover:underline"
                style={{ color: "var(--text-tertiary)" }}
                onClick={() => onSkipVersion(updateInfo.latestVersion)}
              >
                跳过此版本
              </button>
            )}
            <button
              className="inline-flex items-center gap-1 text-[12px] px-2 py-1 rounded hover:underline"
              style={{ color: "var(--text-secondary)" }}
              onClick={() => onOpenReleasePage(updateInfo.htmlUrl)}
            >
              <ExternalLink size={12} />
              <span>GitHub 页面</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {downloadState === "downloading" ? (
              <>
                <button className="btn-secondary" onClick={onClose}>
                  后台下载
                </button>
                <button
                  className="btn-secondary"
                  style={{ color: "var(--danger)" }}
                  onClick={onCancelDownload}
                >
                  取消下载
                </button>
              </>
            ) : downloadState === "downloaded" ? (
              <>
                <button className="btn-secondary" onClick={onClose}>
                  稍后安装
                </button>
                <button className="btn-primary" style={{ height: 32 }} onClick={onInstallNow}>
                  立即安装并重启
                </button>
              </>
            ) : downloadState === "error" && downloadResult ? (
              <>
                <button className="btn-secondary" onClick={onStartDownload}>
                  重新下载
                </button>
                <button className="btn-primary" style={{ height: 32 }} onClick={onInstallNow}>
                  重试安装
                </button>
              </>
            ) : (
              <>
                <button className="btn-secondary" onClick={onClose}>
                  稍后提醒
                </button>
                {hasAsset ? (
                  <button className="btn-primary" style={{ height: 32 }} onClick={onStartDownload}>
                    <Download size={14} />
                    <span>{downloadState === "error" ? "重新下载" : "从 GitHub 下载"}</span>
                  </button>
                ) : (
                  <button
                    className="btn-primary"
                    style={{ height: 32 }}
                    onClick={() => onOpenReleasePage(updateInfo.htmlUrl)}
                  >
                    <ExternalLink size={14} />
                    <span>前往 GitHub 下载</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
