import type { CSSProperties } from "react";
import type { Kinds } from "../model";

export const statusPalette = [
  { name: "灰色", hex: "#8793a4" },
  { name: "蓝色", hex: "#6289ee" },
  { name: "青色", hex: "#3eb7b5" },
  { name: "绿色", hex: "#57ae77" },
  { name: "黄色", hex: "#deb34e" },
  { name: "橙色", hex: "#e89552" },
  { name: "红色", hex: "#e47078" },
  { name: "粉色", hex: "#d883b4" },
  { name: "紫色", hex: "#a88ae2" },
] as const;

const defaults = new Map([
  ["方案中", "#a88ae2"],
  ["开发中", "#6289ee"],
  ["测试中", "#3eb7b5"],
  ["待发布", "#deb34e"],
  ["待切流", "#e89552"],
  ["切流中", "#d883b4"],
  ["已发布", "#57ae77"],
  ["已完成", "#8793a4"],
]);

export const hexColor = /^#[0-9a-f]{6}$/i;

export function statusColor(item: Kinds["items"][number]) {
  return item.color && hexColor.test(item.color)
    ? item.color
    : defaults.get(item.id) ?? statusPalette[0].hex;
}

export function statusColorStyle(color: string): CSSProperties {
  return { "--status-color": color } as CSSProperties;
}
