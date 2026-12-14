import { readView } from "./client";

type Mount = (node: HTMLElement) => () => void;
type Shell = {
  current: string;
  unmount: () => void;
  receive?: (mount: Mount) => void;
};
declare global {
  interface Window {
    taskDeskShell?: Shell;
  }
}
const marker = document.querySelector<HTMLMetaElement>(
  'meta[name="task-desk-view"]',
)!;

export function registerView(mount: Mount) {
  const shell = window.taskDeskShell;
  if (shell) {
    shell.receive?.(mount);
    return;
  }
  const node = document.getElementById("root")!;
  const style =
    document.querySelector<HTMLStyleElement>("style[data-task-desk-style]") ??
    document.querySelector("style");
  if (style) style.dataset.taskDeskStyle = "true";
  window.taskDeskShell = { current: marker.content, unmount: mount(node) };
}

function waitForView(shell: Shell, source: string) {
  return new Promise<Mount>((resolve, reject) => {
    const script = document.createElement("script");
    const done = () => {
      clearTimeout(timeout);
      script.remove();
      delete shell.receive;
    };
    const fail = () => {
      done();
      reject(Error("当前宿主无法热加载界面"));
    };
    const timeout = setTimeout(fail, 6000);
    shell.receive = (mount) => {
      done();
      resolve(mount);
    };
    script.type = "module";
    script.onerror = fail;
    script.textContent = source;
    document.head.appendChild(script);
  });
}

let loading = false;
let rejected = "";
export function retryViewUpdate() {
  rejected = "";
}

export async function updateView(hash: string, canSwitch: () => boolean) {
  const shell = window.taskDeskShell;
  if (
    !shell ||
    loading ||
    hash === shell.current ||
    hash === rejected ||
    !canSwitch()
  )
    return;
  loading = true;
  try {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error("无效界面版本");
    const html = await readView(hash);
    const bytes = new TextEncoder().encode(
      html.replace(hash, "__TASK_DESK_UI__"),
    );
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== actual) throw Error("工作台界面校验失败");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const source = doc.querySelector('script[type="module"]')?.textContent;
    const css = doc.querySelector("style")?.textContent;
    const style = document.querySelector<HTMLStyleElement>(
      "style[data-task-desk-style]",
    );
    if (!source || !css || !style) throw Error("页面格式不兼容");
    if (!canSwitch()) return;
    const mount = await waitForView(shell, source);
    // 下载期间可能又打开了编辑器。只有空闲且仍是同一版时才切换。
    if (!canSwitch()) return;
    const old = document.getElementById("root")!;
    const next = document.createElement("div");
    const scroll = window.scrollY;
    const dispose = mount(next);
    if (!next.querySelector("main header")) {
      dispose();
      throw Error("新版界面启动失败");
    }
    shell.unmount();
    next.id = "root";
    style.textContent = css;
    old.replaceWith(next);
    shell.unmount = dispose;
    shell.current = hash;
    marker.content = hash;
    window.scrollTo(0, scroll);
  } catch {
    rejected = hash;
    throw Error("界面更新暂缓，当前页面仍可使用。重新打开任务工作台即可重试。");
  } finally {
    loading = false;
  }
}
