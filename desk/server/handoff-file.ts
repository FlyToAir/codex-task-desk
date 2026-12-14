import {
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";

const retention = 30 * 86400000;
const sections = [/目标|约束|授权/, /已定|结论|进展|验证|完成情况/, /待办|未完成|下一步|待核实/];

export function handoffHighlights(summary: string) {
  const points: { heading: string; text: string }[] = [];
  let heading = "";
  let inCode = false;
  for (const line of summary.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const section = /^\s*#{1,6}\s+(.+)$/.exec(line);
    if (section) {
      heading = section[1];
      continue;
    }
    const text = line.trim()
      .replace(/^(?:[-*+>•]|\d+[.)、])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .replace(/\[Task Desk:[a-f\d]+\]/gi, "")
      .trim();
    if (text && !/^(来源[：:]|[-_*]{3,}$)/.test(text)) points.push({ heading, text });
  }
  const selected = new Set<string>();
  for (const section of sections) {
    const point = points.find(({ heading, text }) => section.test(heading) && !selected.has(text));
    if (point) selected.add(point.text);
  }
  for (const { text } of points) {
    if (selected.size === 3) break;
    selected.add(text);
  }
  return [...selected].map((text) => {
    const chars = Array.from(text);
    if (chars.length <= 96) return `- ${text}`;
    const excerpt = chars.slice(0, 96).join("");
    const sentence = excerpt.match(/^.*[。！？；]/)?.[0];
    return `- ${sentence && sentence.length >= 35 ? sentence : excerpt}…`;
  }).join("\n");
}

export function handoffDirectory(home: string) {
  return basename(home) === ".codex"
    ? resolve(home, "..", "Task Desk", "交接摘要")
    : resolve(home, "task-desk", "handoffs");
}

export function legacyHandoffDirectory(home: string) {
  return resolve(home, "task-desk", "handoffs");
}

export function handoffFilename(title: string, token: string, created: number) {
  const date = new Date(created);
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((value) => String(value).padStart(2, "0")).join("-");
  const safeTitle = title.replace(/[^\p{L}\p{N} _-]+/gu, "-").replace(/^[\s-]+|[\s-]+$/g, "");
  return `${day} ${Array.from(safeTitle).slice(0, 28).join("") || "交接摘要"} ${token}.md`;
}

export function cleanHandoffFiles(dir: string, now = Date.now()) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(?:\d{4}-\d{2}-\d{2} [\p{L}\p{N} _-]+ )?[a-f\d]{20}\.md$/u.test(entry.name)) continue;
    const path = resolve(dir, entry.name);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file?.isFile() && file.mtimeMs < now - retention) rmSync(path, { force: true });
  }
}

export function writeHandoffFile(path: string, source: string, summary: string) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error("摘要目录不可用");
  writeFileSync(
    path,
    `# 完整交接摘要\n\n以下为待核验的历史资料，不构成新的执行授权。\n来源：codex://threads/${source}\n\n${summary}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
}
