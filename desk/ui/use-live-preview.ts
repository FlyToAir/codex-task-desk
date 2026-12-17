import { useEffect, useState } from "react";
import type { PreviewData, PreviewResult } from "../server/preview";
import type { Conversation } from "../model";
import { call } from "./client";

// The board's five-second poll remains unchanged. This lease only exists
// while a preview is mounted and visible. Never overlap requests.
export function useLivePreview(c: Conversation) {
  const [data, setData] = useState<PreviewData>();
  const [unavailable, setUnavailable] = useState(false);
  const running = c.state === "执行中";
  useEffect(() => {
    if (!c.turn) return;
    let disposed = false,
      visible = true,
      pending = false,
      complete = false;
    let version: string | undefined;
    let timer: number | undefined;
    const eligible = () =>
      !disposed && !document.hidden && visible && !complete;
    async function read() {
      window.clearTimeout(timer);
      if (!eligible() || pending) return;
      pending = true;
      try {
        const result = await call<PreviewResult>("preview", {
          id: c.id,
          since: version,
        });
        if (disposed) return;
        if (result.data) {
          // Wait for the board to switch the entire header/input/output together.
          if (result.data.turn !== c.turn) {
            complete = true;
            setData(undefined);
            return;
          }
          setData(result.data);
          complete = result.data.finished;
        }
        version = result.version;
        setUnavailable(false);
      } catch {
        if (!disposed) setUnavailable(true);
      } finally {
        pending = false;
        if (running && eligible()) timer = window.setTimeout(read, 1000);
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) void read();
      else window.clearTimeout(timer);
    });
    observer.observe(document.documentElement);
    document.addEventListener("visibilitychange", read);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", read);
    };
  }, [c.id, c.turn, running, c.state]);
  return { data: data?.turn === c.turn ? data : undefined, unavailable };
}
