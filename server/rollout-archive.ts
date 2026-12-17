import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import * as zlib from "node:zlib";
import { Decompress } from "fzstd";

function decoder() {
  if (zlib.createZstdDecompress) return zlib.createZstdDecompress();
  // Node 22.13–22.14 lack the native Zstd stream.
  const decompress = new Decompress((chunk) => stream.push(chunk));
  const stream = new Transform({
    transform(chunk, _, done) {
      try {
        decompress.push(chunk);
        done();
      } catch (e) {
        done(e as Error);
      }
    },
    flush(done) {
      try {
        decompress.push(new Uint8Array(), true);
        done();
      } catch (e) {
        done(e as Error);
      }
    },
  });
  return stream;
}

// Compressed rollouts are immutable snapshots. Read line by line, without
// leaving decompressed conversation files on disk or buffering entire logs.
export async function readArchive(
  path: string,
  accept: (line: string) => void,
) {
  await pipeline(createReadStream(path), decoder(), async (chunks) => {
    let bytes = 0;
    let pieces: Buffer[] = [];
    for await (const raw of chunks) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      bytes += chunk.length;
      if (bytes > 180 * 1024 * 1024) throw Error("会话压缩日志超过读取上限");
      let start = 0,
        end;
      while ((end = chunk.indexOf(10, start)) !== -1) {
        const line = chunk.subarray(start, end);
        accept(
          (pieces.length ? Buffer.concat([...pieces, line]) : line).toString(
            "utf8",
          ),
        );
        pieces = [];
        start = end + 1;
      }
      if (start < chunk.length) pieces.push(chunk.subarray(start));
    }
    if (pieces.length) accept(Buffer.concat(pieces).toString("utf8"));
  });
}
