# 序邮 (OrdenMail) — 产品设计与架构方案（v0.3）

> 状态：已定稿待开工（正式名称：**序邮 / OrdenMail**，首版纯净无 AI、多风格主题、IMAP/SMTP/POP3、多账号与完整效率闭环）  
> 目标平台：Windows 11（兼容 Windows 10 回退与半屏 Snap Layouts 分屏）  
> 技术路线：Rust + Tauri v2 + React + TypeScript + Vite + Tailwind CSS  
> 品牌图标：[assets/logo.svg](../assets/logo.svg)（512×512 彩色叠笺主标）/ [assets/logo-mark.svg](../assets/logo-mark.svg)（线性单色符号标）

---

## 1. 已确认的首版（MVP）需求范围

1. **多账号统一显示**：支持“全部账号”聚合收件箱视图与单账号独立切换，以账号色点标识归属。
2. **协议与服务商优先级**：
   - 优先级：**QQ 邮箱 → 网易 163 邮箱 → Gmail → 自建邮箱**
   - 协议：**IMAP、SMTP、POP3**（均强制优先 SSL/TLS，支持 STARTTLS 自定义端口）
3. **纯净邮箱体验**：**首版暂不接入 AI**（零 AI 依赖、零冗余 UI 入口；架构层预留插件扩展点，留待后续版本按需引入）。
4. **多风格视觉系统**：保留 **浅色 / 深色** 与 **Mica / Acrylic / 纯色** 组合，内置 **5 套设计风格**（瓷蓝、纸笺、松青、曜石、绯陶），全面遵循六大设计规范的间距与栅格标准。
5. **前端技术栈**：默认 **React + TypeScript + Vite + Tailwind CSS**。
6. **首版必做效率与桌面能力**：
   - **聚合邮件（会话聚合）**：按 `Message-ID` / `In-Reply-To` / `References` 归并线程，提供「会话聚合 / 单封平铺」切换开关。
   - **系统托盘常驻**：关闭主窗口最小化到托盘，左键唤起/隐藏，右键菜单含“显示主窗 / 立即查收 / 撰写邮件 / 彻底退出”，支持托盘未读数提示。
   - **Windows 原生新邮件通知**：基于 `tauri-plugin-notification` 发送原生通知，支持免打扰时段与点击通知定位到对应邮件。
   - **撤销发送**：本地发件队列默认延迟 **5 秒**（可配置 5 / 10 / 15 / 30 秒），期间一键撤销并恢复编辑。
   - **定时发送**：撰写窗口支持快捷预设（今天 18:00、明天 09:00、下周一 09:00）与自定义时间，独立「待发送」队列管理（取消 / 改期 / 立即发送）。
   - **本地过滤规则**：可视化条件 → 动作规则引擎（收信落库时执行），支持发件人 / 主题 / 正文 / 账号 / 含附件匹配，执行移动文件夹 / 打标签 / 标星 / 标记已读 / 忽略通知 / 移入废纸篓。

---

## 2. 六大设计规范融合体系

| 参考规范 | 在本客户端中的工程落地 |
| --- | --- |
| **① Apple HIG — Layout** | 安全区留白、左→中→右阅读动线、正文对齐发件人左轴（60px）、历史会话默认折叠（渐进披露）、以明度差代替硬边框 |
| **② Google Material Design 3** | 五级自适应断点：`XL (≥1600)` 四栏含辅助栏、`L (1200–1599)` 三栏、`E (840–1199)` **64px 窄轨**半屏、`M (600–839)` 窄轨 + 单栏切换、`C (<600)` 抽屉 + 单栏 |
| **③ Microsoft Fluent 2** | **4px 基础网格**（仅 2 / 6 / 10px 作图标例外）、Mica / Mica Alt / Acrylic 材质、标题栏 40px / 工具栏 48px |
| **④ IBM Carbon** | 2px 迷你单位与 8px 基数的阶梯令牌（`--space-025` → `--space-800`） |
| **⑤ Atlassian Design** | 全量 `--space-*` 语义令牌，严禁魔数；父容器 `gap` 管理间距，子组件零外边距 |
| **⑥ Ant Design** | 8px 基数 + **24 栏栅格**（设置表单、账号预设、快捷键、附件网格；支持「24 栅格叠加层」实时验收） |

---

## 3. 多风格视觉预设（5 套气质 × 浅/深双色 × 3 种材质）

| 风格代号 | 风格名称 | 气质定位 | 浅色主强调色 | 深色主按钮色 | 特色底材倾向 |
| --- | --- | --- | --- | --- | --- |
| `fluent` | **瓷蓝** | Windows 11 原生温润 | `#2558d9` | `#3b6cf5` | 清晨淡雾蓝 Mica |
| `paper` | **纸笺** | Notion 暖纸阅读感 | `#a3521f` | `#c46c32` | 暖米纸 / 暖炭灰 |
| `sage` | **松青** | 北欧鼠尾草沉静护眼 | `#1d6f5c` | `#24856e` | 晨雾松青 / 墨绿岩 |
| `graphite` | **曜石** | 锐利中性石墨极简 | `#27272a` | `#52525b` | 极淡冷灰 / 曜石黑 |
| `rose` | **绯陶** | 典雅豆沙绯杂志风 | `#9e3750` | `#be4461` | 浅陶粉雾 / 深梅灰 |

---

## 4. 技术架构与核心模块（Rust + Tauri v2）

```text
┌────────────────────────────────────────────────────────────────┐
│  Frontend: React + TypeScript + Vite + Tailwind CSS            │
│  - 六大规范 CSS Token（5 风格 × 浅/深 × 3 材质 × 2 密度）       │
│  - M3 五级自适应容器 + Ant 24 栏栅格 + 虚拟列表                 │
│  - HTML 邮件安全渲染：DOMPurify + sandbox iframe + CSP         │
└──────────────────────────────┬─────────────────────────────────┘
                               │ Tauri v2 IPC (Commands / Events)
┌──────────────────────────────▼─────────────────────────────────┐
│  Rust Core (tokio 异步运行时)                                   │
│  ├── window        : window-vibrancy + Snap Layouts 兼容       │
│  ├── tray & notify : TrayIconBuilder + CloseToTray             │
│  │                   + tauri-plugin-notification (WinRT Toast) │
│  ├── auth          : keyring (Windows 凭据管理器) + oauth2      │
│  ├── imap_client   : async-imap + rustls (IDLE + 163 ID)       │
│  │                   + utf7-imap (中文文件夹编解码)             │
│  ├── pop3_client   : tokio-rustls 轻量异步 POP3 (USER/PASS/    │
│  │                   UIDL/RETR/DELE/QUIT + dot-stuffing 解码)  │
│  ├── smtp_client   : lettre (SSL 465 / STARTTLS 587)           │
│  ├── parser        : mail-parser (RFC 5322 / MIME / GB18030)   │
│  ├── scheduler     : 撤销发送延迟队列 + 定时发送持久化调度器    │
│  ├── rules_engine  : 本地过滤规则引擎（收信时顺序匹配并执行）   │
│  ├── threading     : Message-ID / In-Reply-To / References     │
│  └── storage       : rusqlite (bundled) + FTS5 (trigram)       │
└────────────────────────────────────────────────────────────────┘
```

### 关键工程设计说明

1. **POP3 与 IMAP 共存模型**：
   - IMAP 账号支持双向文件夹同步、状态同步（已读/星标）与 `IDLE` 推送；
   - POP3 账号通过 `UIDL` 去重实现增量拉取，提供「在服务器保留副本（默认开启）」选项；本地文件夹分类与状态存于 SQLite，避免误删云端邮件。
   - **自实现异步 POP3 协议层**（基于 `tokio-rustls` + `BufReader`，仅 ~200 行核心代码），严格处理 RFC 1939 多行响应终止符与 `..` dot-stuffing 反转义，完全掌控超时与 TLS 证书校验。
2. **QQ / 163 / Gmail / 自建兼容性**：
   - **QQ 邮箱**：IMAP `imap.qq.com:993` / POP3 `pop.qq.com:995` / SMTP `smtp.qq.com:465`，引导使用授权码；
   - **网易 163**：登录后自动发送 IMAP `ID` 命令避免 `Unsafe Login`；POP3 `pop.163.com:995` / SMTP `smtp.163.com:465`，内置频控退避；
   - **Gmail**：优先 OAuth2 Authorization Code Flow（本地 loopback 回调）+ 兼容应用专用密码；
   - **自建邮箱**：支持自定义主机、端口、SSL/TLS 或 STARTTLS、用户名与服务器证书策略提示。
3. **撤销发送与定时发送（统一 Outbox 调度表）**：
   - 点击发送后先写入 SQLite `outbox` 表，状态为 `undo_window`（`scheduled_at = now + undo_seconds`）；定时发送状态为 `scheduled`（`scheduled_at = 用户指定时间`）；
   - 后台 `tokio` 定时器每 1 秒扫描到期任务，经 `lettre` 投递后转入「已发送」；离线或失败时自动退避重试；撤销或取消仅需原子更新状态并将草稿回填编辑器。
4. **本地过滤规则引擎**：
   - 规则以 JSON 条件树存 SQLite，按优先级排序；
   - 支持单条“命中后停止匹配”与多条叠加执行；
   - 若命中「忽略通知」或「移入废纸篓 / 归档」，则自动抑制对应的 Windows 原生通知弹窗。
5. **中文检索与凭据安全**：
   - SQLite FTS5 开启 `trigram` tokenizer（3 字及以上中文词组毫秒级检索，短词辅以 `LIKE` 回退）；
   - 所有授权码、密码与 OAuth2 Token 仅存 Windows 凭据管理器（`keyring`）。
6. **HTML 邮件安全隔离**：
   - `DOMPurify` 清洗 → 注入禁用 `allow-scripts` 的 `sandbox` iframe → 严格 CSP `script-src 'none'` → 默认拦截外链追踪像素。

---

## 5. 开发里程碑（确认名称后启动）

1. **Phase 1：工程骨架与多风格外壳** — Tauri v2 + React/TS/Vite/Tailwind + 5 套风格 × 浅深 × Mica/Acrylic + Snap Layouts + 系统托盘常驻与通知通道
2. **Phase 2：存储层、凭据与协议收发闭环** — SQLite + FTS5 + `keyring` + QQ/163/Gmail/自建预设 + IMAP（含 163 ID & UTF-7）+ POP3（`UIDL/RETR`）+ SMTP
3. **Phase 3：阅读、撰写与队列调度** — 会话聚合开关 + 安全 HTML 沙箱 + 附件读写 + 撤销发送 + 定时发送「待发送」队列
4. **Phase 4：规则引擎、效率与桌面打磨** — 本地过滤规则引擎 + `Ctrl+K` 命令面板 + 快捷键体系 + 免打扰通知 + Windows 安装包构建

---

## 6. 品牌图标规范

- **设计意象**：以「**序**（三层错落叠笺，呼应秩序、会话归并与多账号聚合）」结合「**邮**（立体 V 形折面主信封）」作为核心符号。
- **资产文件**：
  - 主应用图标：[assets/logo.svg](../assets/logo.svg)（圆角 22%、安全边距留白、瓷蓝至深靛渐变底板；后续构建 Tauri 时导出 `256/128/64/48/32/16px` 及 `.ico`）。
  - 线性界面标：[assets/logo-mark.svg](../assets/logo-mark.svg)（用于系统托盘小标、通知角标与界面徽标）。
- **首页应用位**：
  - 标题栏左上角 `.brand-mark` 使用「序邮」三层叠笺主图标。
  - 侧栏「全部账号 / 全部收件箱」按钮使用叠层聚合收件箱图标（替换原文字“全”）。

## 7. 开工状态

已确认正式名称为 **序邮 (OrdenMail)**。待你确认图标与 v0.3 原型满意后，立即按 Phase 1 初始化 Rust + Tauri v2 + React/TS/Vite/Tailwind 工程。
