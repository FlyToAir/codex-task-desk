import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { promisify } from "node:util";
import type { Store } from "./store.js";
import type { Workspaces } from "../workspaces.js";

export function available(path: string) {
  try {
    return isAbsolute(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function paths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter(
          (p): p is string =>
            typeof p === "string" && p.trim() === p && available(p),
        )
        .map((p) => normalize(p).replace(/\/$/, "") || "/"),
    ),
  ];
}

function codexRoots(home: string) {
  let state: Record<string, unknown> & {
    "app-server-project-id-by-legacy-project-id-by-host"?: Record<
      string,
      Record<string, string>
    >;
  };
  try {
    state =
      JSON.parse(
        readFileSync(join(home, ".codex-global-state.json"), "utf8"),
      ) ?? {};
  } catch {
    state = {};
  }
  function setting(key: string) {
    const keys = Object.keys(state).filter((k) =>
      k.startsWith("electron-owner-value:" + key + ":"),
    );
    return keys.length === 1 ? state[keys[0]] : state[key];
  }
  const selected = setting("selected-project") as
    { type: string; projectId: string } | undefined;
  const legacyId = selected?.type === "local" ? selected.projectId : undefined;
  const mapped =
    state["app-server-project-id-by-legacy-project-id-by-host"]?.[
      "local:" + home
    ]?.[legacyId ?? ""] ?? legacyId;
  const names: Record<string, string> = {};
  const roots = new Set<string>();
  let current: string | undefined;
  function add(path: unknown, name: unknown, active: boolean) {
    const [dir] = paths([path]);
    if (!dir) return;
    roots.add(dir);
    if (typeof name === "string" && name.trim()) names[dir] ??= name;
    if (active) current ??= dir;
  }
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
    const rows = db
      .prepare(
        `SELECT p.id,p.name,r.path FROM projects p
      JOIN project_roots r ON p.id=r.project_id ORDER BY p.position,r.position`,
      )
      .all();
    for (const row of rows) add(row.path, row.name, row.id === mapped);
  } catch {
    // Older desktop installations only have the JSON project list.
  } finally {
    db?.close();
  }
  if (!roots.size) {
    for (const [id, project] of Object.entries(
      state["local-projects"] ?? {},
    ) as [string, { rootPaths?: unknown; name?: string }][]) {
      for (const path of paths(project?.rootPaths))
        add(path, project?.name, id === legacyId);
    }
  }
  if (!roots.size) {
    for (const path of paths(setting("electron-saved-workspace-roots")))
      roots.add(path);
  }
  if (!selected) current ??= paths(setting("active-workspace-roots"))[0];
  return { current, saved: [...roots], names };
}

function addedRoots(store: Store) {
  const row = store.db
    .prepare("SELECT body FROM preferences WHERE key='blank_workspaces'")
    .get();
  try {
    return row ? paths(JSON.parse(String(row.body))) : [];
  } catch {
    return [];
  }
}

export function blankWorkspaces(
  store: Store,
  home: string,
  dirs: string[],
): Workspaces {
  const { current, saved, names } = codexRoots(home);
  const added = addedRoots(store);
  return {
    dirs,
    ...(Object.keys(names).length ? { names } : {}),
    ...(current ? { current } : {}),
    ...(saved.length ? { saved } : {}),
    ...(added.length ? { added } : {}),
  };
}

export const folderScript = `try
  set selectedFolder to choose folder with prompt "选择空白会话的工作目录"
  return POSIX path of selectedFolder
on error number -128
  return ""
end try`;

async function chooseFolder() {
  if (process.platform !== "darwin")
    throw Error("系统文件夹选择器仅支持 macOS。");
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/osascript",
      ["-e", folderScript],
      { timeout: 50000 },
    );
    return stdout.replace(/\n$/, "");
  } catch {
    throw Error("文件夹选择器未能打开或已超时，请重试。");
  }
}

export async function addFolder(store: Store, pick = chooseFolder) {
  const selected = await pick();
  if (!selected) return { selected: null };
  const path = paths([selected])[0];
  if (!path || path.length > 4096 || path.trim() !== path)
    throw Error("所选文件夹不可用，请重新选择。");
  const added = [path, ...addedRoots(store).filter((p) => p !== path)];
  store.db
    .prepare(
      "INSERT OR REPLACE INTO preferences(key,body) VALUES('blank_workspaces',?)",
    )
    .run(JSON.stringify(added));
  return { selected: path };
}
