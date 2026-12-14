import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { OpenAIExtensions } from "@openai/mcp-extensions/app";
import { conversationUrl } from "../../shared/thread-location";
declare global {
  interface Window {
    taskDeskConnection?: {
      app: App;
      ready?: Promise<void>;
      extensions?: OpenAIExtensions;
      lastRoute?: string;
    };
  }
}
function createConnection(): NonNullable<Window["taskDeskConnection"]> {
  const app = new App({ name: "Task Desk", version: "0.2.0" });
  const extensions = new OpenAIExtensions(app);
  app.addEventListener("hostcontextchanged", theme);
  app.ontoolresult = () => {};
  return { app, extensions };
}
const connection = (window.taskDeskConnection ??= createConnection());
const { app } = connection;
function theme() {
  const mode = app.getHostContext()?.theme;
  if (mode) {
    applyDocumentTheme(mode);
    document.documentElement.style.colorScheme = mode;
  }
}
export async function readView(hash: string) {
  const uri = "ui://task-desk/board-" + hash.slice(0, 16) + ".html";
  try {
    const result = await app.readServerResource({ uri });
    const file = result.contents[0];
    if (
      file?.uri === uri &&
      "text" in file &&
      typeof file.text === "string" &&
      file.text.includes(hash)
    )
      return file.text;
  } catch {
    // 部分宿主仅开放 app 可见工具。保持相同的完整内容校验。
  }
  return (await call<{ html: string }>("view", { hash })).html;
}
export async function call<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  try {
    await (connection.ready ??= app.connect().then(theme));
  } catch (e) {
    connection.ready = undefined;
    throw e;
  }
  const result = await app.callServerTool({
    name: "desk_" + name,
    arguments: args,
  });
  if (result.isError) {
    const message = result.content?.find((i) => i.type === "text");
    throw Error(message?.type === "text" ? message.text : "工作台调用失败");
  }
  return result.structuredContent as T;
}
export async function openTicket(url: string) {
  const result = await app.openLink({ url });
  if (result.isError) throw Error("无法打开工单，请复制链接后在浏览器中打开");
}
export async function jump(id: string, prompt = "") {
  const url = new URL(conversationUrl(id));
  if (prompt.trim()) url.searchParams.set("prompt", prompt.trim());
  const result = await app.openLink({ url: url.href });
  if (result.isError) throw Error("Codex 无法打开这个会话");
}

export function observeInbox(open: () => void) {
  function route() {
    const raw =
      connection.extensions?.deepLink.getCurrent()?.url ??
      app.getHostContext()?.["openai/deepLink"];
    const url =
      typeof raw === "string"
        ? raw
        : (raw as { url?: string } | undefined)?.url;
    if (!url || connection.lastRoute === url) return;
    connection.lastRoute = url;
    try {
      const parsed = new URL(url, "https://task-desk.invalid");
      if (
        parsed.pathname === "/inbox" ||
        parsed.pathname.endsWith("/desk_open/inbox")
      )
        open();
    } catch {}
  }
  app.addEventListener("hostcontextchanged", route);
  void (connection.ready ??= app.connect().then(theme))
    .then(route)
    .catch(() => {});
  return () => app.removeEventListener("hostcontextchanged", route);
}
