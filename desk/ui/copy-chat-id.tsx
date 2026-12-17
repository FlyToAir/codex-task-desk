import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { threadLocation } from "../../shared/thread-location";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Older MCP hosts can omit clipboard-write on the preview iframe.
  }
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.cssText = "position:fixed;left:-9999px;top:0";
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw Error("复制失败");
  } finally {
    field.remove();
    if (previous instanceof HTMLElement)
      previous.focus({ preventScroll: true });
  }
}

export function CopyChatId({ id }: { id: string }) {
  return <CopyText value={threadLocation(id).threadId} label="会话 ID" />;
}

export function CopyText({ value, label }: { value: string; label: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  useEffect(() => {
    if (result !== "copied") return;
    const timer = window.setTimeout(() => setResult(undefined), 1600);
    return () => window.clearTimeout(timer);
  }, [result]);

  return (
    <>
      <button
        type="button"
        className="flat accent"
        onClick={async () => {
          try {
            await copyText(value);
            setResult("copied");
          } catch {
            setResult("failed");
          }
        }}
      >
        {result === "copied" ? (
          <Check size={14} aria-hidden />
        ) : (
          <Copy size={14} aria-hidden />
        )}
        <span aria-live="polite">
          {result === "copied" ? "已复制" : "复制" + label}
        </span>
      </button>
      {result === "failed" && (
        <label className="copy-id-fallback">
          <small>复制失败，可手动选择{label}。</small>
          <textarea
            rows={label === "回复" ? 3 : 1}
            readOnly
            value={value}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
}
