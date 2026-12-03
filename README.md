# Task Desk · 任务工作台

在 Codex 桌面端用一张任务卡管理多条会话。看板按创建顺序展示，支持拖拽、持续跟进、快捷改名、任务进展、备注、待办和人工验收。

![任务看板分为推进中、待验收和持续跟进三列，第一张任务卡关联了三个运行状态不同的会话](docs/images/board.png)

*本文截图来自 Task Desk v0.1.18，任务、对话和用量均为模拟数据。*

## 从 GitHub 安装

在 Codex 插件市场中添加本仓库，Git 引用选择 `main`，然后安装 **任务工作台 · Task Desk**。也可以使用 Codex CLI，执行以下两条安装命令，第三条用于检查是否启用。

```sh
codex plugin marketplace add FlyToAir/codex-task-desk --ref main
codex plugin add codex-task-desk@codex-task-desk
codex plugin list -m codex-task-desk --json
```

在插件列表选择「任务工作台」或在聊天中选中插件后输入「打开任务工作台」。另可下载 Release 中的安装包，解压后将解压目录作为本地市场添加。离线包使用市场名 `task-desk-local`。

## 使用

- 新建或继续一条本地主会话，工作台会自动建立或更新任务。历史会话可按需搜索关联。侧边会话、自动化和子代理不参与自动建卡。
- 同一任务下的会话独立展示执行状态和阅读状态。
- 拖动任务切换推进中、待验收、持续跟进。点击标题、类型或进展可以直接修改。看板支持查看到期、受阻和需要答复的事项。
- 「更多」中的 AI 整理可汇总进展、建议新增待办、引用可能已完成的依据。采纳与完成由用户确认。

### 在看板上查看最近一轮对话

将鼠标停在「搜索接口联调」上，就能看到最近的提问、回复和进展。点击会话可在卡片内展开，点击右侧箭头可回到原对话。

![浅色主题下的会话预览，展示分页重复问题的提问、定位结果和回归建议](docs/images/conversation.png)

### 查看 AI 整理用量

点击右上角「AI 用量」，按时间或触发方式筛选。点击任务名可查看每条关联会话分摊的 Token。一次调用涉及多条会话时，工作台按各会话提交内容的字节数估算占比。

![AI 整理用量报表，展示自动与手动调用次数、输入输出 Token 和各任务占比](docs/images/usage.png)

## 兼容性与隐私

目标环境为 macOS、支持本地 MCP App 的 Codex 桌面端和 Node.js 22.13 以上。启动脚本优先使用本机 Node，缺失时从 nodejs.org 下载固定版本并验证 SHA-256。插件依赖桌面端的本地索引与运行状态接口，客户端版本差异可能影响同步。

工作台在本机读取 Codex 主会话索引、关联会话的最近问答、阅读回执、项目目录和 Git 元数据。任务、备注、待办、整理结果和用量记录保存在本地 `CODEX_HOME/task-desk/desk.sqlite`。使用共享电脑时请留意本地数据的可见范围。

AI 整理默认手动触发，也可按任务开启自动整理。整理会通过已登录的 `codex exec` 将任务名称、目标、备注、待办及处理记录、关联会话最近问答和已有摘要发送给所选模型，消耗 Codex 额度。仅在有权使用相关内容时启用此功能。具体用法见[使用说明](desk/README.md)。

## 从源码构建

```sh
npm ci
npm run build
npm test
```

本地市场生成在 `releases/task-desk`。执行 `npm run release` 会同时刷新供 GitHub 市场安装的 `plugins/codex-task-desk` 预构建目录。构建需要系统提供 zip。

## 许可

基于 [jingchengyin/codex-kanban-plugin](https://github.com/jingchengyin/codex-kanban-plugin/tree/9f46f1f437494674ad9fbb5806b48cbfa35ed353) 的 MIT 授权代码开发，保留[原始版权及许可证](LICENSE)。打包依赖的许可文本见 [licenses](licenses)。
