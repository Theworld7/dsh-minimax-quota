# dsh-minimax-quota

[English](README.md) | 中文

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Desktop 插件：把 MiniMax 编码套餐额度留在界面上——滚动 5 小时窗口与周窗口的已用百分比，显示为输入框下方的胶囊。

```
MiniMax 5h 41% · 周 25%
```

## 功能

- 输入框下方（`conversation.composer.dock`）的胶囊同时带两个窗口；仅当会话使用的模型是 MiniMax 模型时出现。
- 点击胶囊展开浮层：每个窗口一条进度条、「已用 xx% · xx 后重置」同一行、最后更新时间、**刷新**按钮。
- 进度条填充分三档：低于 20% 绿色，达到 20% 黄色，达到 50% 红色，取两个窗口里更差的那个；文字保持中性色。
- 每 5 分钟自动刷新；手动刷新跳过 Host 缓存。
- MiniMax API key 不进入浏览器：Host 半调用额度接口，页面只取回数字。

## 环境要求

- DeepSeek Harness `>=0.2.2-rc.5`（声明在 `engines.dsh`）。
- MiniMax API key：`MINIMAX_CN_API_KEY`（中国区）或 `MINIMAX_API_KEY`（国际区），在 **Settings → Models** 或环境变量里配置。

## 安装

### 从插件市场索引安装

本仓库自带一份索引，任何 DSH 用户都可以添加：

```
https://raw.githubusercontent.com/Theworld7/dsh-minimax-quota/main/market/index.json
```

在 DSH 里打开 **Plugins → Discover → Add index source**，粘贴该 URL，然后在列表里安装 **MiniMax 额度**。

### 从 Git 安装

**Plugins → Add plugin**，填其中一种：

```
github:Theworld7/dsh-minimax-quota
https://github.com/Theworld7/dsh-minimax-quota
```

Git 安装直接读源码；本包没有构建步骤，无需额外准备。

### 从本地目录安装

**Plugins → Add plugin** 选择本仓库的克隆目录，或：

```sh
dsh plugin add /path/to/dsh-minimax-quota
```

## 使用

| 操作 | 结果 |
| --- | --- |
| 点击胶囊 | 打开/关闭浮层 |
| 浮层里的 **刷新** | 跳过 Host 缓存重新查询 |
| 空闲 | 每 5 分钟自动刷新 |
| `Esc`、点击外部、激活其他控件 | 关闭浮层 |

首次读取时胶囊显示 `MiniMax …`；读不到额度时显示 `MiniMax n/a`，浮层里给出原因（例如未配置 API key）。

## 工作方式

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 半：凭证查找、`GET {base}/v1/token_plan/remains`、5 分钟缓存、`POST /plugins/dsh-minimax-quota/quota`（先过 `connection.requestRejection()` 信任栅栏） |
| `client.js` | Client 半：胶囊与浮层、locale 字典、样式、槽位注册 |
| `cordis.patch.yml` | 插入 `dsh-minimax-quota` 插件行 |
| `locale/*.json` | 插件管理器里显示的标题与描述 |
| `icon.svg` | 插件图标 |
| `market/index.json` | 本仓库的插件市场索引 |

凭证按顺序尝试：环境变量 → `ctx.credentials.resolve('MINIMAX_CN_API_KEY' | 'MINIMAX_API_KEY')`（Models 设置里配置的引用）→ 已存的 `llm-pi-ai/<provider>` 记录。被拒绝的 key 会落到下一个候选，轮换过 key 后旧记录不会挡住新的。`minimax-cn` 的凭证发往 `api.minimaxi.com`，`minimax` 的发往 `api.minimax.io`。

接口返回的是**剩余**百分比，插件按控制台的口径显示 `100 - remaining`。

## 发布说明

DSH 没有官方索引，也不会扫描 GitHub；插件只有在被某份索引列举时才可被发现。本仓库的布局让参考生成器与手写索引都能收录它：

- `package.json` 声明了 `dsh.bundle.patch`、`dsh.client`、`engines.dsh`、`exports`（`./client`、`./locale/*.json`、`./icon`）与 `files`，且**不设** `"private": true`——参考生成器会跳过 private 包。
- 版本以 `vX.Y.Z` 打 tag；`market/index.json` 按索引格式要求把每个版本钉到一个 commit SHA。
- 要在你自己的索引里收录本插件，加一条 `"source": { "type": "git", "url": "https://github.com/Theworld7/dsh-minimax-quota", "commit": "<40 位十六进制 sha>" }`。
