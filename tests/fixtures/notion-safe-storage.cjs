// Only loaded by the hidden Electron test entry with a loopback Notion API.
// Use a disposable test key so a real macOS Keychain prompt is never opened.
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const key = Buffer.from(process.env.LOOP_NOTION_FIXTURE_KEY || "", "base64");
module.exports = {
  isEncryptionAvailable: () => key.length === 32,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  },
  decryptString(value) {
    const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
    cipher.setAuthTag(value.subarray(12, 28));
    return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString();
  },
};
