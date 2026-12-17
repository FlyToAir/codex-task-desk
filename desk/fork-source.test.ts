import test from "node:test";
import assert from "node:assert/strict";
import { latestSource, forkHint, type ForkSource } from "./ui/fork-source";
const dirs = ["/project"];
function source(
  id: string,
  state: ForkSource["state"],
  minute: number,
): ForkSource {
  return {
    id,
    name: id,
    cwd: dirs[0],
    state,
    updated: new Date(minute * 60000).toISOString(),
  };
}
test("分支默认按活跃时间选择，跳过状态未知、执行中、等待输入和无效目录", () => {
  const list = [
    source("old", "结束已读", 1),
    source("new", "结束未读", 2),
    source("unknown", "状态未知", 3),
    source("running", "执行中", 4),
    source("question", "待用户输入", 5),
    source("approval", "待操作确认", 6),
    { ...source("gone", "已结束", 7), cwd: "/missing" },
  ];
  assert.equal(latestSource(list, dirs), "new");
  assert.equal(latestSource(list.reverse(), dirs), "new");
  assert.equal(
    latestSource(
      list.filter((s) => s.id !== "new"),
      dirs,
    ),
    "old",
  );
  assert.equal(forkHint(list, "old", dirs), "");
  assert.match(forkHint(list, "gone", dirs), /目录/);
  assert.match(forkHint(list, "running", dirs), /正在执行/);
  assert.match(forkHint(list, "question", dirs), /先回复/);
  assert.match(forkHint(list, "approval", dirs), /操作确认/);
  assert.match(forkHint(list, "removed", dirs), /移除/);
});
test("无可自动选择的来源时解释原因，未知状态允许手动选择并由后端核验", () => {
  const rows = [source("a", "执行中", 2), source("b", "状态未知", 3)];
  assert.equal(latestSource(rows, dirs), "");
  assert.match(forkHint(rows, "", dirs), /请选择/);
  assert.equal(forkHint(rows, "b", dirs), "");
  assert.match(forkHint(rows.slice(0, 1), "", dirs), /执行/);
  assert.match(forkHint([], "", dirs), /先关联/);
});

test("摘要续聊可默认选中执行中的来源，完整历史仍需等本轮结束", () => {
  const list = [source("done", "结束已读", 1), source("running", "执行中", 2)];
  assert.equal(latestSource(list, dirs, "summary"), "running");
  assert.equal(forkHint(list, "running", dirs, "summary"), "");
  assert.match(forkHint(list, "running", [], "summary"), /目录/);
  assert.equal(latestSource(list, dirs, "full"), "done");
  assert.match(forkHint(list, "running", dirs, "full"), /本轮结束/);
});
