const path = require("node:path");
const { readJson, writeJson } = require("./persistence.cjs");

const limit = 40;
const triggers = new Set(["manual", "startup", "quit", "timer", "retry", "binding", "reconnect", "resolution", "verify", "receive", "resume", "replan"]);
const outcomes = new Set(["synced", "pending", "error", "expired", "interrupted"]);
const trackedKinds = new Set(["task", "note", "group", "history", "archive", "state", "conflict", "plan", "template"]);
const counts = ["pushed", "pulled", "pending"];
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const validKey = key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);

function sanitize(entry) {
  if (!triggers.has(entry?.trigger) || !outcomes.has(entry.outcome)
      || !validTime(entry.startedAt) || !validTime(entry.finishedAt)) return null;
  const summary = Object.fromEntries(counts.map(key => [key, Number.isSafeInteger(entry[key]) && entry[key] >= 0 ? entry[key] : null]));
  const record = trackedKinds.has(entry.record?.kind) && validKey(entry.record?.key)
    ? { kind: entry.record.kind, key: entry.record.key } : null;
  const code = typeof entry.code === "string" && /^NOTION_[A-Z_]{1,60}$/.test(entry.code) ? entry.code : "";
  const retryAt = Number.isSafeInteger(entry.retryAt) && entry.retryAt > 0 ? entry.retryAt : null;
  return { trigger: entry.trigger, outcome: entry.outcome, startedAt: entry.startedAt,
    finishedAt: entry.finishedAt, ...summary, code, record, retryAt };
}

function createAttemptLog(directory) {
  const file = parent => path.join(directory, parent, "attempts.json");
  async function read(parent) {
    const entries = await readJson(file(parent), []);
    return Array.isArray(entries) ? entries.slice(0, limit).map(sanitize).filter(Boolean) : [];
  }
  return {
    read,
    async append(parent, entry) {
      const clean = sanitize(entry);
      if (clean) await writeJson(file(parent), [clean, ...await read(parent)].slice(0, limit));
      return clean;
    },
  };
}

module.exports = { createAttemptLog };
