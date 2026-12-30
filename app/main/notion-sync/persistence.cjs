const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const { syncError } = require("./error.cjs");

async function readJson(file, missing) {
  let text;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return missing;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw syncError("NOTION_STORAGE_INVALID");
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, file);
    if (process.platform !== "win32") {
      const directory = await fs.open(path.dirname(file), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function createVault(directory, safeStorage, { platform = process.platform } = {}) {
  const useAsync = platform !== "linux" && typeof safeStorage.isAsyncEncryptionAvailable === "function";
  let available = true;
  async function requireEncryption() {
    try {
      available = useAsync ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable();
      if (platform === "linux") {
        const backend = safeStorage.getSelectedStorageBackend?.();
        available = available && Boolean(backend) && !["basic_text", "unknown"].includes(backend);
      }
    } catch {
      available = false;
    }
    if (!available) throw syncError("NOTION_ENCRYPTION_UNAVAILABLE");
  }
  function encryptedRecord(name, valid) {
    const file = path.join(directory, name);
    return {
      async read() {
        const record = await readJson(file, null);
        if (record === null) return null;
        await requireEncryption();
        try {
          if (record.version !== 1 || typeof record.ciphertext !== "string") throw new Error();
          const bytes = Buffer.from(record.ciphertext, "base64");
          const decrypted = useAsync ? await safeStorage.decryptStringAsync(bytes) : { result: safeStorage.decryptString(bytes) };
          const result = JSON.parse(decrypted.result);
          if (!valid(result)) throw new Error();
          if (decrypted.shouldReEncrypt) {
            const ciphertext = (await safeStorage.encryptStringAsync(decrypted.result)).toString("base64");
            await writeJson(file, { version: 1, ciphertext });
          }
          return result;
        } catch {
          throw syncError("NOTION_CREDENTIAL_UNREADABLE");
        }
      },
      async write(value) {
        await requireEncryption();
        const text = JSON.stringify(value);
        const encrypted = useAsync ? await safeStorage.encryptStringAsync(text) : safeStorage.encryptString(text);
        const ciphertext = encrypted.toString("base64");
        await writeJson(file, { version: 1, ciphertext });
      },
      clear: () => fs.rm(file, { force: true }),
    };
  }
  return {
    available: () => available,
    requireEncryption,
    ...encryptedRecord("connection.json", value => value?.accessToken && value.method),
    oauthApp: encryptedRecord("oauth-app.json", value => value?.clientId && value.clientSecret && value.redirectUri),
  };
}

module.exports = { syncError, readJson, writeJson, createVault };
