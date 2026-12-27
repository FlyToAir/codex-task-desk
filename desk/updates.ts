export type Channel = "GitHub" | "GitLab";
export type UpdateStatus = {
  source: Channel | null;
  distribution?: Channel;
  manual?: boolean;
  hasGitLab?: boolean;
  hasGitHub?: boolean;
  version: string;
  checked?: number;
  latest?: string;
  error?: string;
  enabled: boolean;
  skipped?: string;
  candidate?: { id: string; version: string; notes: string[]; hot: boolean };
};

// The existing launcher validates settings before forwarding requests. Keep
// this wire adapter isolated and never persist its reserved model names.
export const updatePrefix = ".task-desk.v1.";
export type UpdateAction =
  "daily" | "check" | "enable" | "disable" | "skip" | "install" | "origin";
export function updateRequest(action: UpdateAction, id = "") {
  return {
    model: updatePrefix + action + (id ? "." + id : ""),
    effort: "low",
    limit: 1,
  };
}
