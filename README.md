# 米游社自托管签到面板

[![Release](https://img.shields.io/github/v/release/IKUNHEIHIE/miyoushe-checkin)](https://github.com/IKUNHEIHIE/miyoushe-checkin/releases)
[![License](https://img.shields.io/github/license/IKUNHEIHIE/miyoushe-checkin)](LICENSE)
[![Build](https://img.shields.io/github/actions/workflow/status/IKUNHEIHIE/miyoushe-checkin/release.yml?label=build)](https://github.com/IKUNHEIHIE/miyoushe-checkin/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D24.12-339933)](https://nodejs.org/)

开源、自托管的米游社多账号管理面板：在你自己的服务器上管理多个已授权账号，完成社区签到（米游币）与游戏签到福利，并查看运行记录与奖励。

每个部署者运行自己的实例，不提供公共注册、账号托管或代挂服务。当前版本 **v0.3.0**（契约 `0.2.0`）。

> [!WARNING]
> 本项目调用米哈游的**非官方接口**，接口可能随时变动，使用自动化签到存在触发风控或违反用户协议的风险。请只使用你本人有权操作的账号，并自行评估后果。项目不保证签到成功、不保证账号安全、不提供任何形式的担保。

> [!NOTE]
> 该项目与米哈游（miHoYo）无关联，未获其授权或背书；米游社等名称与商标归权利人所有。

## 功能

- **多账号管理**：每个账号拥有独立的设备上下文、Cookie 容器与加密凭据，账号之间不共享登录态。
- **App 扫码登录**：用米游社 App 扫码并确认，绑定账号的游戏签到福利。网页凭据到期后重新扫码。
- **短信登录**：一次短信验证开通米游币打卡和游戏签到福利。新账号默认加入北京时间 06:00 开始的服务器每日计划，可在面板调整或暂停。
- **社区签到**：查询米游币任务、执行签到、核对到账与重复签到。
- **游戏签到福利**：按绑定角色逐个签到，展示游戏奖励与签到天数。
- **TapTap 原神签到（实验性）**：独立扫码登录，自动查找本期活动，核对签到天数、领取可领签到礼包并加密保存 CDK。同步时也会从原神游戏页读取已领取的版本礼包，每版本一次，支持复制、手动收录和标记已使用。
- **每日调度**：每账号独立时间、固定 Asia/Shanghai 时区、0–10 分钟错峰、全局暂停。
- **安全设计**：AES-256-GCM 加密凭据、Argon2id 管理员密码、CSRF 与 Origin 校验、持久化限流、手机号脱敏。
- **可观测**：运行记录、步骤明细、脱敏日志、SMTP 通知与 SQLite 一致性备份。

## TapTap 原神签到

此功能使用服务器上的 Chromium，需以普通用户运行后端，保持浏览器沙箱可用。Debian 可安装 `chromium`，其他路径可通过后端环境变量 `TAPTAP_CHROMIUM_PATH` 指定。未使用 TapTap 时不会启动浏览器。旧版 v0.3.0 预编译包不含此功能。

在「签到首页 → 我的账号」或「账号管理」切换到 TapTap，用本人的 TapTap App 扫码确认。首页可复制兑换码，账号管理可暂停计划或退出账号。每个面板同时连接一个 TapTap 账号。连接后默认立即执行一次，之后每天北京时间 06:00 执行，遵循系统的全局暂停。服务器从[原神游戏页](https://www.taptap.cn/app/168332)识别活动，仅领取签到礼包。集卡兑换、填写实物地址和在游戏内核销需本人操作。

在「签到记录」中切换到 TapTap，可查看自动签到、扫码连接、手动签到和礼包同步的结果。旧版只保存最近一次状态，升级时将它标为历史快照。新记录按系统设置的日志保留天数清理，兑换码单独保存。

TapTap 可能要求在客户端内签到或进行验证。请按提示在 App 完成，再点「同步礼包」读取本期记录。「同步礼包」不会提交签到或领取请求。历史兑换码不会因退出 TapTap 而删除，换绑后同一管理员仍可见。未使用标记由管理员维护。平台页面和活动规则可能变更，自动签到和 CDK 发放以平台确认为准。

## 快速开始

### 方式一：Linux 预编译安装（推荐）

[GitHub Releases](https://github.com/IKUNHEIHIE/miyoushe-checkin/releases) 提供 Linux x64 和 ARM64 安装包，内含已构建的前后端、运行依赖和 Node.js。适用于使用 systemd 和 glibc 2.28 或更新版本的 Linux。目标服务器需有 `curl`、`tar`、`sha256sum` 和 `ss`，安装时使用 `sudo`。

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/IKUNHEIHIE/miyoushe-checkin/main/deploy/install.sh && sudo bash install.sh
```

脚本会选择对应架构的最新安装包，校验 SHA-256，安装到 `/opt/miyoushe-checkin`，并启动后端（`127.0.0.1:3000`）和网页网关（`127.0.0.1:8080`）。指定版本时可运行 `sudo env MIYOUSHE_VERSION=v0.3.0 bash install.sh`。脚本适用于全新安装，检测到已有部署时会停止。

服务默认只监听服务器本机，从自己的电脑建立 SSH 隧道后访问：

```bash
ssh -L 8080:127.0.0.1:8080 用户名@服务器
```

然后打开 `http://127.0.0.1:8080`。首次访问时，在网页中设置管理员账号和密码。请安全备份 .env 和数据库。默认 HTTP 配置仅适用于本机或 SSH 隧道；公网访问必须另行配置 HTTPS、Secure Cookie（`COOKIE_SECURE=true`）和允许的 Origin。

首次设置完成前，任何能访问面板的人都可以创建管理员。请完成初始化后再向公众开放。

### 方式二：Docker

仅后端提供镜像，前端需自行构建静态文件并反向代理到同一站点（见 [前端说明](frontend/README.md)）。

```bash
cd backend
# 在 backend/.env 中设置 DATA_ENCRYPTION_KEY、ALLOWED_ORIGINS
docker compose up -d --build
```

Compose 将端口暴露到 `127.0.0.1:3000`，数据保存在命名卷。容器内使用 Secure Cookie，不能直接用 HTTP 公网地址登录，详见 [后端部署说明](backend/README.md)。

### 方式三：源码本地开发

需要 Node.js 24.12 或更新的 24.x。

```bash
cd backend
npm ci
cp .env.example .env
# 生成数据加密密钥并写入 backend/.env
node -e "const c=require('node:crypto'); console.log('DATA_ENCRYPTION_KEY='+c.randomBytes(32).toString('base64'))"
npm run dev
```

`.env.example` 已包含本地开发所需的 `ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173`，只需填入生成的数据加密密钥。

另开终端启动前端：

```bash
cd frontend
npm ci
npm run dev
```

打开 `http://127.0.0.1:5173`，首次访问时在网页中设置管理员账号和密码。前端通过 Vite 代理把 `/api` 转发到 `http://127.0.0.1:3000`。

## 已实现与验证范围

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 短信登录、工作 Cookie 换取 | ✅ 已实测 | 全新设备、单账号 |
| 登录人机验证（极验 v4） | ✅ 已实测 | 用户手动完成，接口兼容 v3 结果 |
| 原神社区签到与到账复核 | ✅ 已实测 | 含重复签到结果核对 |
| 原神、星穹铁道、绝区零游戏签到 | ✅ 已实测 | 单账号、逐角色、官方状态复核 |
| 崩坏3、崩坏学园2、未定事件簿 | 🟡 已配置未实测 | 适配器存在，缺少真实角色验证 |
| 其他社区与任务（浏览/点赞/分享/独立领奖） | ❌ 未开放 | 验证前不对外宣称可用 |
| 根凭据长期自动续期 | ❌ 不承诺 | 失效后需重新登录 |
| 真实多账号隔离 | 🟡 仅虚构测试 | 缺真实第二账号验收 |
| 服务器长期每日运行 | 🟡 未验证 | 本地通过不等于服务器通过 |

完整的验收条件与未完成项见 [验收清单](docs/acceptance.md)。

## 隐私与安全

- 账号凭据只保存在你自己的实例中，不经过任何第三方服务器；项目无遥测、无公共注册。
- 凭据使用 AES-256-GCM 加密，附加数据绑定实例、账号与用途，防止跨账号误用；`DATA_ENCRYPTION_KEY` 不写入数据库，也**不包含在备份文件里**，必须单独保存。
- 真实手机号加密存储，界面只显示脱敏号码；短信验证码与人工验证结果不落库、不写日志。
- 面板会话只保存 Cookie 令牌的哈希，CSRF token 由会话派生，Cookie 为 HttpOnly。
- 写请求结果无法确认时不会自动重放，会标记为「结果待核对」，避免重复签到。

## 已知限制

- 依赖非官方接口，接口签名、参数与风控策略可能变化；`-5300` 等错误不视为普通网络故障重试。
- 单进程、单 SQLite 文件部署，不支持多个实例共用同一数据库；数据库不要放在 NFS/SMB。
- Cookie 保存期限只是接收时的 `Max-Age`，不等于官方服务器的实际有效期。
- 公网部署需要自行准备 HTTPS、反向代理、Secure Cookie 与允许的 Origin 列表。

## 升级、备份与卸载

- **备份**：构建后在 `backend/` 执行 `npm run backup -- ./backups/backup-日期.sqlite`，以只读连接调用 SQLite 在线备份 API，可在服务运行时执行。
- **升级**：`install.sh` 检测到安装目录已存在时会停止，不支持原地覆盖。请先停止服务并备份 `data/` 与 `.env`，移走旧目录后重新安装，再放回旧数据库与**与之匹配的** `.env`；密钥不匹配会拒绝启动，不会清空数据。
- **卸载**：停止并禁用 `miyoushe-backend.service`、`miyoushe-web.service`，删除 `/etc/systemd/system/` 中对应 unit 后执行 `systemctl daemon-reload`，确认已备份再删除 `/opt/miyoushe-checkin`。

## 文档

| 文档 | 用途 |
| --- | --- |
| [接口验证记录](接口验证记录.md) | 官方接口的实测证据与限制 |
| [后端设计](docs/backend-design.md) | 架构、数据模型、账号隔离、凭据管理、调度与部署 |
| [OpenAPI 契约](docs/openapi.json) | 本项目 `/api/v1` 接口、字段、状态与错误的唯一机器可读来源 |
| [前端交接](docs/frontend-handoff.md) | 页面、交互流程、请求示例、人工验证及联调约定 |
| [签到福利接入说明](docs/game-checkin.md) | 游戏角色选择、每日签到、奖励展示与实测范围 |
| [测试场景](docs/mock-scenarios.json) | 自动化测试使用的虚构数据，不进入面板运行流程 |
| [验收清单](docs/acceptance.md) | 实施顺序、必须通过的验证及尚未满足的条件 |
| [后端启动与部署](backend/README.md) | 本地启动、配置、Docker 与数据库备份 |
| [后端联调答复](backend/INTEGRATION.md) | 对前端接口问题的答复与实际行为 |

## 开发与贡献

- **契约优先**：`docs/openapi.json` 是接口唯一来源。后端路由、请求校验与响应 schema 均从契约生成，类型通过 `npm run types:generate` 生成。修改接口时必须同步契约与上述文档。
- **测试**：后端 `npm test`，前端 `npm test -- --testTimeout=15000`。自动化测试使用虚构账号与模拟上游，不会发送真实短信、签到或邮件。
- **提交问题**：欢迎通过 GitHub Issues 反馈，但请勿粘贴手机号、验证码、Cookie、令牌或数据库文件。安全漏洞请使用仓库 Security 页面的私密漏洞报告，不要公开提交。
- 账号凭据、验证码与真实手机号不得出现在 issue、日志、示例或 Git 历史中。

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 发布。你可以自由使用、修改与分发，但需保留许可证与版权声明；本项目按「现状」提供，不附带任何明示或暗示的担保。

Copyright © 2026 IKUNHEIHIE.
