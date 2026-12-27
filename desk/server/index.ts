import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  McpServer,
  ResourceTemplate,
  ResourceNotFoundError,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { OpenAIExtensions } from "@openai/mcp-extensions/server";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { inputs, type Method } from "./api.js";
import { Supervisor } from "./supervisor.js";
const root = fileURLToPath(new URL("../../", import.meta.url));
const host = new Supervisor(
  root,
  process.env.CODEX_HOME || join(homedir(), ".codex"),
);
// 宿主升级时会删除旧版缓存目录。Worker 初始化需要一个始终存在的 cwd。
process.chdir(homedir());
const version = JSON.parse(
  readFileSync(join(root, ".codex-plugin/plugin.json"), "utf8"),
).version;
const icon = readFileSync(
  new URL("../../assets/task-desk-mono.svg", import.meta.url),
);
const icons = [
  {
    src: "data:image/svg+xml;base64," + icon.toString("base64"),
    mimeType: "image/svg+xml",
  },
];
const html = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
const uri =
  "ui://task-desk/board-" +
  createHash("sha256").update(html).digest("hex").slice(0, 16) +
  ".html";
const meta = { ui: { resourceUri: uri, visibility: ["app" as const] } };
const output = (data: object) => ({
  content: [{ type: "text" as const, text: "任务工作台" }],
  structuredContent: data,
});
const handle = serveStdio(
  () => {
    const server = new McpServer({
      name: "codex-task-desk",
      version,
      icons,
    });
    new OpenAIExtensions(server);
    const readBoard = async (url: URL) => {
      const current = await host.current();
      return {
        contents: [
          {
            uri: url.href,
            mimeType: "text/html;profile=mcp-app",
            text: current.html.replace("__TASK_DESK_UI__", current.release.ui),
            _meta: {
              ui: {
                prefersBorder: false,
                csp: { connectDomains: [], resourceDomains: [] },
              },
              "openai/ui": {
                preferredDisplayMode: "fullscreen",
                availableDisplayModes: ["fullscreen", "inline"],
              },
            },
          },
        ],
      };
    };
    const resourceInfo = { mimeType: "text/html;profile=mcp-app" };
    server.registerResource("任务工作台", uri, resourceInfo, readBoard);
    // 已打开的工作台和桌面工具列表可能保留跨版本的资源地址。
    server.registerResource(
      "任务工作台版本兼容入口",
      new ResourceTemplate("ui://task-desk/board-{hash}.html", {
        list: undefined,
      }),
      resourceInfo,
      (url, { hash }) => {
        if (typeof hash !== "string" || !/^[a-f0-9]{16}$/.test(hash))
          throw new ResourceNotFoundError(url.href);
        return readBoard(url);
      },
    );
    for (const entry of ["global", "thread"]) {
      server.registerTool(
        entry === "global" ? "desk_open" : "desk_panel",
        {
          title: "任务工作台",
          icons,
          description: "打开个人任务看板，管理关联会话、验收和持续跟进。",
          inputSchema: z.object({}),
          _meta: {
            ui: {
              resourceUri: uri,
              ...(entry === "thread" ? { visibility: ["app"] } : {}),
            },
            "openai/ui": { entrypoints: [{ type: entry }] },
          },
        },
        async () => output({ opened: true }),
      );
    }
    server.registerTool(
      "desk_view",
      {
        title: "读取本机已校验的工作台页面",
        _meta: meta,
        inputSchema: z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }),
      },
      async ({ hash }) => {
        const current = await host.current();
        if (current.release.ui !== hash) throw Error("工作台版本已变化");
        return output({ html: current.html });
      },
    );
    const labels: Record<Method, string> = {
      desk_handoff: "生成交接摘要或打开摘要续聊草稿",
      desk_history: "预览与导入历史主会话",
      desk_fork: "创建并关联原生聊天分支",
      desk_chat: "选择工作目录或打开任务会话草稿",
      desk_usage: "AI 用量",
      desk_recap: "工作回顾与按需总结",
      desk_snapshot: "读取工作台",
      desk_preview: "读取关联会话本轮公开进展",
      desk_session: "设置或清除本轮会话状态标记",
      desk_search: "查找可关联主会话",
      desk_close: "快速关闭任务",
      desk_save: "保存任务",
      desk_merge: "归并关联会话",
      desk_kind: "管理任务类型",
      desk_settings: "保存工作台设置",
      desk_summarize: "整理任务",
    };
    for (const name of Object.keys(inputs) as Method[]) {
      server.registerTool(
        name,
        {
          title: labels[name],
          inputSchema: inputs[name],
          _meta: meta,
          ...(name === "desk_usage" || name === "desk_preview"
            ? {
                annotations: {
                  readOnlyHint: true,
                  destructiveHint: false,
                  openWorldHint: false,
                },
              }
            : {}),
        },
        async (args: object) => output(await host.call(name, args)),
      );
    }
    return server;
  },
  { onerror: () => console.error("Task Desk transport error") },
);
function stop() {
  host.stop();
  void handle.close();
}
process.stdin.once("end", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
