# 序邮 (OrdenMail)

面向 **Windows 11** 的轻量、优雅、本地优先（Local-First）桌面邮箱客户端，基于 **Rust + Tauri v2 + React + TypeScript + Vite + Tailwind CSS** 构建。

> **当前状态**：已完成首版工程代码、专属应用图标、Rust 单元测试（8/8 通过）、前端构建（`pnpm build`）与 Windows 可执行文件链接验证（`src-tauri/target/debug/orden-mail.exe`）。

## 运行与构建

```powershell
# 安装前端依赖
pnpm install

# 启动桌面开发模式（自动拉起 Vite 与 Tauri 窗口）
pnpm tauri dev

# 运行 Rust 后端单元测试
cd src-tauri
cargo test --lib

# 构建前端静态资源
pnpm build

# 打包 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

## 目录结构

```text
ai-email-client/
├── assets/                # 序邮矢量主标 (logo.svg) 与线性标志 (logo-mark.svg)
├── docs/design.md         # 六大设计规范、令牌矩阵、架构与功能说明
├── prototype/index.html   # 可交互高保真 HTML 原型图
├── src/                   # React + TypeScript + Tailwind 前端（5 风格、M3 五级自适应、24 栅格、DOMPurify 沙箱）
└── src-tauri/             # Rust + Tauri v2 后端（SQLite FTS5、keyring、IMAP/POP3/SMTP、托盘与通知、规则与队列）
```
