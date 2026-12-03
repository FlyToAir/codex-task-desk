# 任务工作台 · Task Desk

基于 MIT 授权的 jingchengyin/codex-kanban-plugin（9f46f1f）。本插件使用独立的本地市场 task-desk-local 和插件名 codex-task-desk。

在仓库根目录执行 npm ci 和 npm run desk:build，使用 codex plugin marketplace add "$PWD/releases/task-desk" 添加本地市场，再执行 codex plugin add codex-task-desk@task-desk-local。打开「任务工作台」，或在聊天里选中插件再输入“打开任务工作台”。开发测试运行 npm run desk:test。

首次安装以插件安装目录的创建时间为界，首次读取后固定该时间。打开时补录期间新建或再次发言的本地 Codex App 主会话，随后每 5 秒刷新。旧会话只读索引时间不会入板。排除附属侧边会话、CLI、自动化和子代理。需要带 attached_thread_parent_id 的本地 Codex 索引。任务保存在 CODEX_HOME/task-desk/desk.sqlite。重新发言会重新打开已关闭任务。归并会将会话移动到目标任务，源任务保留备注并关闭。

拖动任务或编辑列表可切换阶段。移入持续跟进后可填写日期与备注，待我处理视图展示到期提醒。单击关联会话查看最近一轮，箭头打开原会话。问答预览最多分别取 1800 和 2400 字符。运行态来自桌面同步，未同步时根据回合记录显示本轮状态。

整理默认手动。启用自动整理的任务在面板可见且所有会话本轮结束、输入稳定 30 秒后合并调用一次本地 codex exec。使用 CLI 登录和临时只读环境，忽略用户 CLI 配置。会将任务目标、备注、待办及处理记录、最近问答和上次会话摘要发送给选定模型，消耗 Codex 额度。模型列表来自本机 models_cache.json。人工别名优先。整理失败可手动重试。

整理时同时提取候选待办和完成依据。可逐条或全部采纳新增建议，忽略后按任务记忆。只有用户确认才会勾选完成，选择继续保留可消除该回合的提示。处理建议仅更新本地任务，下次整理再读取。
