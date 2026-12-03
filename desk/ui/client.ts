import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { OpenAIExtensions } from "@openai/mcp-extensions/app";
import { conversationUrl } from "../../shared/thread-location";
const app = new App({ name: "Task Desk", version: "0.1.18" });
new OpenAIExtensions(app);
function theme() {
  const mode = app.getHostContext()?.theme;
  if (mode) {
    applyDocumentTheme(mode);
    document.documentElement.style.colorScheme = mode;
  }
}
app.addEventListener("hostcontextchanged", theme);
app.ontoolresult = () => {};
let ready: Promise<void> | undefined;
export async function call<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  try {
    await (ready ??= app.connect().then(theme));
  } catch (e) {
    ready = undefined;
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
export async function jump(id: string) {
  const result = await app.openLink({ url: conversationUrl(id) });
  if (result.isError) throw Error("Codex 无法打开这个会话");
}
