import { Gunzip, gzipSync as gzip } from "fflate";
export const gzipSync = bytes => Buffer.from(gzip(bytes, { mtime: 0 }));
export function gunzipSync(bytes, { maxOutputLength }) {
  const chunks = [];
  let size = 0;
  const stream = new Gunzip(chunk => {
    size += chunk.length;
    if (size > maxOutputLength) throw new Error("Record too large");
    chunks.push(chunk);
  });
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    stream.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  }
  return Buffer.concat(chunks);
}
