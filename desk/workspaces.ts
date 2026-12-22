// Reserved non-filesystem target for the installed desk_chat launcher.
// No actual draft or association token is created for this request.
export const folderRequest = {
  cwd: "task-desk://choose-folder",
  message: "选择文件夹",
};

export type Workspaces = {
  dirs: string[];
  names?: Record<string, string>;
  current?: string;
  saved?: string[];
  added?: string[];
};

export function workspaceOptions({
  dirs,
  current,
  saved = [],
  added = [],
}: Workspaces) {
  const seen = new Set<string>();
  return [
    { label: "任务关联", paths: dirs },
    { label: "当前工作空间", paths: current ? [current] : [] },
    { label: "工作台添加", paths: added },
    { label: "Codex 工作空间", paths: saved },
  ].flatMap(({ label, paths }) =>
    paths.flatMap((path) => {
      if (seen.has(path)) return [];
      seen.add(path);
      return [
        {
          path,
          label:
            path === current && dirs.includes(path) ? "任务关联 · 当前" : label,
        },
      ];
    }),
  );
}
