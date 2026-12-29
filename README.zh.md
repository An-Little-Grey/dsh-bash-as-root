# dsh-bash-as-root

[English](README.md) | 简体中文

[![Check](https://github.com/An-Little-Grey/dsh-bash-as-root/actions/workflows/check.yml/badge.svg)](https://github.com/An-Little-Grey/dsh-bash-as-root/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/An-Little-Grey/dsh-bash-as-root)](https://github.com/An-Little-Grey/dsh-bash-as-root/releases)
[![License](https://img.shields.io/github/license/An-Little-Grey/dsh-bash-as-root)](LICENSE)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的一个插件：新增工具 `bash_as_root`，只有在用户在 Web GUI 或 DSH 桌面端输入 sudo 密码并批准后，才以 root 身份执行一条 bash 命令。

每次调用都会在页面里弹出确认卡片，显示命令、模型说明的提权理由，以及一个密码输入框。密码先用 `sudo -S -p '' -v` 验证，且只用于这一次调用——不会写入会话记录、模型上下文或命令行。

## 功能

- **每次调用都要问。** 没有常驻授权，也没有自动通过路径：每个 `bash_as_root` 调用都会等待页面里的人工决定。
- **用 sudo 密码，而不是登录 root 的 shell。** 命令以 `sudo -S -p '' bash -c '<command>'` 执行，所以管道、重定向、多条语句都以 root 身份运行。命令里不要再写 `sudo` 前缀。
- **密码错了可重试。** 先用 `sudo -S -p '' -v` 验证密码；被拒绝就重新询问，最多 `maxPasswordAttempts` 次。
- **决定一被接受，卡片立即关闭**，长时间运行的命令不会让对话框停在屏幕上；输出在命令结束时回到会话。
- **受限文件策略会明确提示。** 在 `workspace-write` 或 `read-only` 模式下，卡片会显示一条点名该策略的警告；批准后该次命令以解除文件沙箱的方式执行（`danger-full-access`），只对这一次调用生效。
- **超时即拒绝。** 一次调用最多等 `approvalTimeoutMs`，超时后不运行任何东西。
- **HTTP 接口只在页面内可用。** 插件路由要求已认证的 DSH 页面会话（Web GUI 的 Cookie 或桌面端的私有凭据），并遵循 DSH 的 Host/Origin 请求信任策略；决定路由还要求 `application/json` 和每次请求独立的 nonce。

## 要求

- DSH `^0.4.0-rc.1`（见 `engines.dsh`）。
- Linux 或 macOS，`sudo` 需要输入密码。
- 调用时 DSH Web GUI 页面或桌面端窗口需处于打开状态——确认卡片是通过服务器发送事件（SSE）连接的页面浮层。

## 安装

从 GitHub 安装（纯 JavaScript、无依赖、无需构建）。`dsh web` 使用 `web` profile，DSH 桌面端使用 `desktop` profile：

```sh
dsh plugin --profile web add github:An-Little-Grey/dsh-bash-as-root
```

桌面端可把同一个组合包装进 `desktop` profile（`dsh plugin --profile desktop add github:An-Little-Grey/dsh-bash-as-root`），或在**插件**页添加本地目录。

用 `github:An-Little-Grey/dsh-bash-as-root#<commit-sha>` 可以锁定一个 commit。然后启动（或重启）该 profile 并打开 Web GUI：

```sh
dsh --profile web
```

从本地 checkout 安装：

```sh
dsh plugin --profile web add ./dsh-bash-as-root
```

装好后在**插件**页能看到名为 **Root bash** 的组合包及其详情页（`docs/DETAIL.md`）。如果页面或桌面端窗口之前就开着，刷新一次，让浮层的 SSE 重新连上。

卸载：

```sh
dsh plugin --profile web remove dsh-bash-as-root
```

在 profile 自己的 `cordis.patch.yml` 中覆盖配置（按 id 覆盖会替换整个 `config`）：

```yaml
- id: bash-as-root
  config:
    approvalTimeoutMs: 600000
    maxPasswordAttempts: 2
```

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `approvalTimeoutMs` | `600000` | 一次调用等待决定的最长时间，超时即拒绝 |
| `maxPasswordAttempts` | `2` | 一次调用允许的密码尝试次数 |

## 工作方式

1. 模型调用 `bash_as_root`，传 `command` 和 `description`（为什么需要 root，作为卡片标题），可选 `workdir`、`timeoutMs`。
2. Host 在它的 SSE 端点 `/plugin/bash-as-root/events` 上发出 `pending` 事件（Web GUI 下是同源请求，桌面端经应用已认证的代理转发）。
3. 页面浮层显示命令、理由、工作目录和密码输入框，以及**允许**、**不允许**。
4. 点**允许**后，Host 用 `sudo -S -p '' -v` 验证密码；不对就重新询问（默认共两次）。
5. 验证通过后，通过会话正常的 shell 执行器运行 `sudo -S -p '' bash -c '<command>'`，所以 cwd、超时、输出上限、spill 文件、取消都保持原有行为。
6. 点**不允许**、超时、取消或密码次数用尽时，命令不会运行，模型会收到可读的错误。

## 安全模型

这是请求用户确认的界面，不是安全边界。安装前请读完：

- 真正的权限来自 sudoers。一条 `NOPASSWD` 条目或有效的 sudo 时间戳缓存，可能让匹配的命令不经密码验证就通过；这里仍会要求输入并批准，但那种情况下密码不会被验证。
- 受限文件策略装不下 root 命令：沙箱的 `no_new_privs` 和 uid 映射会让 sudo 直接拒绝运行。所以受限模式下批准后的调用会被提到 `danger-full-access`——在问密码之前，卡片已经明说了。
- 密码只经本进程内的决定 POST 传递，在命令结束前留在内存里，绝不进入会话记录、模型上下文或命令行。
- 插件的 HTTP 路由要求已认证的 DSH 页面会话（浏览器 Cookie 或桌面端凭据），并经过 DSH 的 Host/Origin 请求信任策略；决定路由还要求 `application/json` 和每次请求独立的 nonce。
- 没有什么能阻止模型通过普通 `bash` 工具尝试 `sudo`。那种尝试拿不到密码，所以会失败——但它的非 sudo 部分可能已经执行了。

## 限制

- 命令的 stdin 被 sudo 占用，读 stdin 的命令看到的是空流。请改用 heredoc 或文件输入。
- 这是 sudo 启动的非登录 shell，不是登录 root 的 shell：不读 `/etc/profile`，`PATH` 只有 sudo 的 `secure_path`，stdin 为空。
- 调用需要已连接的 Web GUI 页面或桌面端窗口。5 秒内没有页面订阅时调用会失败，并提示用户打开或刷新。
- 需要 `sudo`；不支持 Windows。

## 开发

```
index.js            Host 半：工具注册、SSE/决定路由、sudo 执行
client.js           浏览器半：密码确认浮层
cordis.patch.yml    组合包层：插入 `bash-as-root` 行
locale/{en,zh}.json 插件管理器元数据
docs/DETAIL.md      插件管理器里显示的详情页
icon.svg            插件图标
scripts/check.mjs   语法 + manifest + 打包检查
```

运行检查：

```sh
npm run check
npm pack --dry-run
```

## 许可证

MIT © An-Little-Grey
