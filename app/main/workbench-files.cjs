const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { atomicWriteFile, canonicalFilePath } = require("./knowledge-file.cjs");
const { imageDataUrl, mimeForExtension } = require("./image-store.cjs");

const markdownExtensions = ["md", "markdown"];
const textExtensions = ["txt", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "conf",
  "xml", "html", "htm", "css", "scss", "js", "jsx", "ts", "tsx", "mjs", "cjs", "c", "h", "cpp", "hpp",
  "cc", "rs", "go", "java", "kt", "swift", "py", "rb", "sh", "bash", "zsh", "ps1", "bat", "cmd", "sql",
  "vue", "svelte", "cmake", "make"];
const imageExtensions = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"];
const extensions = [...markdownExtensions, ...textExtensions, "pdf", ...imageExtensions];
function workbenchFileFilters(platform = process.platform) {
  // NSOpenPanel uses the first filter. Let the registry validate the selected
  // file so unregistered UTIs cannot exclude PDF or uncommon source files.
  return [
    { name: "全部支持资料", extensions: platform === "darwin" ? ["*"] : extensions },
    { name: "PDF 文档 (pdf)", extensions: ["pdf"] },
    { name: "Markdown 与文本", extensions: [...markdownExtensions, ...textExtensions] },
    { name: "图片", extensions: imageExtensions },
  ];
}
const maxTextBytes = 4 * 1024 * 1024;
const maxImageBytes = 16 * 1024 * 1024;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const atomic = (target, bytes, beforeReplace) => atomicWriteFile(target, bytes, { fsOps: fs, platform: process.platform, beforeReplace });

function workbenchFileKind(filePath) {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  if (extension === "pdf") return "pdf";
  if (imageExtensions.includes(extension)) return "image";
  if (markdownExtensions.includes(extension)) return "markdown";
  if (textExtensions.includes(extension) || !extension) return "code";
  return "";
}

function decodeFile(bytes) {
  let encoding = "utf8";
  let bom = 0;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = "utf16le"; bom = 2; }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = "utf16be"; bom = 2; }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bom = 3;
  const input = bytes.subarray(bom);
  const bigEndian = encoding === "utf16be" && input.length % 2 === 0;
  const content = bigEndian ? Buffer.from(input).swap16().toString("utf16le") : input.toString(encoding === "utf16be" ? "utf16le" : encoding);
  const endings = new Set(content.match(/\r\n|\r|\n/g));
  const supported = !content.includes("\0") && encodeFile(content, { encoding, bom }).equals(bytes);
  const mixedLineEndings = endings.size > 1;
  return { content: mixedLineEndings ? content : content.replace(/\r\n?/g, "\n"),
    encoding, bom, lineEnding: endings.values().next().value || "\n", mixedLineEndings, editable: supported };
}

function encodeFile(content, { encoding, bom }) {
  const result = Buffer.from(content, encoding === "utf16be" ? "utf16le" : encoding);
  if (encoding === "utf16be") result.swap16();
  if (!bom) return result;
  const prefix = encoding === "utf8" ? [0xef, 0xbb, 0xbf] : encoding === "utf16le" ? [0xff, 0xfe] : [0xfe, 0xff];
  return Buffer.concat([Buffer.from(prefix), result]);
}

async function readWorkbenchFile(filePath) {
  let source;
  try {
    // A reference names the file authorized by the chooser or the trusted drop.
    // Reject replacement with a link to a different target.
    if (await fs.realpath(filePath) !== filePath) throw new Error("文件位置已改变，请重新选择。");
    source = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = await source.stat();
    const kind = workbenchFileKind(filePath);
    if (!info.isFile() || !kind) throw new Error("无法预览此文件。");
    const metadata = { success: true, kind, lastSavedMtime: info.mtimeMs, size: info.size };
    if (kind === "pdf") return metadata;
    const limit = kind === "image" ? maxImageBytes : maxTextBytes;
    if (info.size > limit) throw new Error("文件超过预览大小限制。");
    const buffer = Buffer.alloc(info.size + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await source.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!chunk.bytesRead) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead > info.size) throw new Error("文件正在变化，请重试。");
    const bytes = buffer.subarray(0, bytesRead);
    if (kind === "image") {
      const mime = mimeForExtension(path.extname(filePath).slice(1).toLowerCase());
      const image = imageDataUrl(`data:${mime};base64,${bytes.toString("base64")}`);
      if (!image) throw new Error("图片无法预览。");
      return { ...metadata, dataUrl: image.dataUrl, lastSavedHash: hash(bytes) };
    }
    const decoded = decodeFile(bytes);
    const writable = await fs.access(filePath, constants.W_OK).then(() => true, () => false);
    return { ...metadata, ...decoded, editable: decoded.editable && writable, lastSavedHash: hash(bytes) };
  } catch (error) {
    return { success: false, errorCode: error.code, message: error.message };
  } finally {
    await source?.close();
  }
}

function createWorkbenchFiles(userData) {
  const indexPath = path.join(userData, "workbench-local-files.json");
  const edits = new Map();
  let index;
  let queue = Promise.resolve();
  function serialize(operation) {
    const running = queue.then(operation);
    queue = running.catch(() => {});
    return running;
  }
  async function list() {
    if (!index) {
      try {
        const stored = JSON.parse(await fs.readFile(indexPath, "utf8"));
        index = stored.filter(item => /^local_[a-f0-9-]{36}$/.test(item.id) && typeof item.filePath === "string" && path.isAbsolute(item.filePath));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        index = [];
      }
    }
    return index;
  }
  function summary(entry) {
    return { id: entry.id, title: path.basename(entry.filePath), kind: workbenchFileKind(entry.filePath), local: true };
  }
  async function entryFor(id) {
    const entry = (await list()).find(item => item.id === id);
    if (!entry) throw new Error("本机文件需要重新选择。");
    return entry;
  }
  async function open(id) {
    const entry = await entryFor(id);
    const result = await readWorkbenchFile(entry.filePath);
    return { ...result, ...summary(entry) };
  }
  async function approve(filePath) {
    const target = await fs.realpath(filePath);
    const result = await readWorkbenchFile(target);
    if (!result.success) return result;
    return serialize(async () => {
      const current = await list();
      const existing = current.find(item => canonicalFilePath(item.filePath) === canonicalFilePath(target));
      if (existing) return { ...result, ...summary(existing) };
      const entry = { id: "local_" + randomUUID(), filePath: target };
      const next = [...current, entry];
      await atomic(indexPath, JSON.stringify(next));
      index = next;
      return { ...result, ...summary(entry) };
    });
  }
  async function unlock(id) {
    const result = await open(id);
    if (result.success && result.editable) edits.set(id, result.lastSavedHash);
    return result;
  }
  function save(id, content, expected) {
    return serialize(async () => {
      const entry = await entryFor(id);
      if (!expected || edits.get(id) !== expected || typeof content !== "string" || Buffer.byteLength(content) > maxTextBytes) {
        return { success: false, code: "EDIT_REQUIRED", message: "请先启用原文件编辑。" };
      }
      const current = await readWorkbenchFile(entry.filePath);
      if (!current.success) return current;
      const conflict = { success: false, code: "EXTERNAL_CHANGE", message: "原文件已更改，草稿仍在本机。", current };
      if (current.lastSavedHash !== expected) return conflict;
      if (!current.editable) return { success: false, message: "原文件无法安全写入。" };
      const bytes = encodeFile(current.mixedLineEndings ? content : content.replace(/\r\n?|\n/g, current.lineEnding), current);
      if (bytes.length > maxTextBytes) return { success: false, message: "文件超过编辑大小限制。" };
      try {
        await atomic(entry.filePath, bytes, async () => {
          if (await fs.realpath(entry.filePath) !== entry.filePath || hash(await fs.readFile(entry.filePath)) !== expected) {
            throw Object.assign(new Error(conflict.message), { code: "EXTERNAL_CHANGE" });
          }
        });
      } catch (error) {
        if (error.code === "EXTERNAL_CHANGE") return { ...conflict, current: await readWorkbenchFile(entry.filePath) };
        throw error;
      }
      const lastSavedHash = hash(bytes);
      edits.set(id, lastSavedHash);
      return { success: true, lastSavedHash, lastSavedMtime: Date.now() };
    });
  }
  // Only the existing approval list can supply a path. Searches never open a
  // native view, establish an edit grant or persist a copy of the text.
  let searchSequence = 0;
  async function search(query) {
    const sequence = ++searchSequence;
    const term = typeof query === "string" ? query.trim().toLocaleLowerCase() : "";
    const ids = [];
    if (!term) return ids;
    for (const entry of await list()) {
      if (sequence !== searchSequence) return [];
      if (entry.filePath.toLocaleLowerCase().includes(term)) ids.push(entry.id);
      else if (["markdown", "code"].includes(workbenchFileKind(entry.filePath))) {
        const file = await readWorkbenchFile(entry.filePath);
        if (file.content?.toLocaleLowerCase().includes(term)) ids.push(entry.id);
      }
    }
    return ids;
  }
  function forget(id) {
    return serialize(async () => {
      const current = await list();
      const next = current.filter(entry => entry.id !== id);
      if (next.length === current.length) return;
      await atomic(indexPath, JSON.stringify(next));
      index = next;
      edits.delete(id);
      searchSequence++;
    });
  }
  async function catalog() {
    return Promise.all((await list()).map(async entry => {
      const stat = await fs.lstat(entry.filePath).catch(() => null);
      return { ...summary(entry), displayPath: path.join(path.basename(path.dirname(entry.filePath)), path.basename(entry.filePath)),
        lastSavedMtime: stat?.isFile() ? stat.mtimeMs : null };
    }));
  }
  return { approve, open, unlock, save, entryFor, search, forget, catalog, async list() { return (await list()).map(summary); },
    lock(id) { edits.delete(id); }, reset() { edits.clear(); } };
}

module.exports = { createWorkbenchFiles, readWorkbenchFile, extensions, workbenchFileKind, workbenchFileFilters };
