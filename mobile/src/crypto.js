import { sha256 } from "@noble/hashes/sha2.js";
const encoded = (bytes, format) => format === "base64url"
  ? Buffer.from(bytes).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
  : Buffer.from(bytes).toString(format);
export const randomUUID = () => crypto.randomUUID();
export function randomBytes(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return { toString: format => encoded(bytes, format) };
}
export function createHash(name) {
  if (name !== "sha256") throw new Error("Unsupported hash");
  const hash = sha256.create();
  return {
    update(text) { hash.update(Buffer.from(text)); return this; },
    digest(format) { return encoded(hash.digest(), format); }
  };
}
