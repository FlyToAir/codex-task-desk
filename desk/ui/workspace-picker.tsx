import React, { useState } from "react";
import { Folder, ChevronDown, Check, FolderPlus } from "lucide-react";
import { workspaceOptions, type Workspaces } from "../workspaces";

export function WorkspacePicker({
  data,
  cwd,
  choose,
  add,
  disabled,
}: {
  data: Workspaces;
  cwd: string;
  choose: (path: string) => void;
  add: () => void;
  disabled: boolean;
}) {
  const [open, toggle] = useState(!cwd);
  const [query, search] = useState("");
  const options = workspaceOptions(data);
  const name = (p: string) => data.names?.[p] || p.split("/").pop() || "/";
  const matches = options.filter((o) =>
    (name(o.path) + " " + o.path)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const selected = options.find((o) => o.path === cwd);

  function dismiss() {
    toggle(false);
    search("");
  }
  return (
    <div
      className="blank-workspace"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
    >
      <div className="row">
        工作空间
        <button
          type="button"
          className="flat end"
          onClick={add}
          disabled={disabled}
        >
          <FolderPlus size={14} /> 添加工作目录
        </button>
      </div>
      <button
        type="button"
        className="workspace-item"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => (open ? dismiss() : toggle(true))}
      >
        <Folder size={16} />
        <span>
          {cwd ? name(cwd) : "选择工作空间"}
          {cwd && <small>{cwd}</small>}
        </span>
        <small>{selected?.label}</small>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="workspace-menu">
          <input
            type="search"
            autoFocus
            aria-label="搜索工作空间"
            placeholder="搜索项目名称或路径"
            value={query}
            disabled={disabled}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (matches.length === 1) {
                  choose(matches[0].path);
                  dismiss();
                }
              }
            }}
          />
          <div className="workspace-results">
            {matches.map(({ path, label }, i) => (
              <React.Fragment key={path}>
                {label !== matches[i - 1]?.label && <small>{label}</small>}
                <button
                  type="button"
                  className="workspace-item flat"
                  disabled={disabled}
                  aria-pressed={cwd === path}
                  onClick={() => {
                    choose(path);
                    dismiss();
                  }}
                >
                  <Folder size={15} />
                  <span>
                    {name(path)}
                    <small>{path}</small>
                  </span>
                  {cwd === path && <Check size={15} />}
                </button>
              </React.Fragment>
            ))}
            {!matches.length && (
              <small>
                {query
                  ? "没有匹配的目录"
                  : "暂无可用目录，请点击「添加工作目录」"}
              </small>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
