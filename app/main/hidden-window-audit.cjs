const fs = require("node:fs");
const path = require("node:path");

function auditFileIdentity(stat) {
  return `${stat.dev}:${stat.ino}`;
}

function openHiddenWindowAudit(profile, audit, identity, {
  paths = path, realpath = fs.realpathSync.native, stat = fs.statSync, lstat = fs.lstatSync,
  open = fs.openSync, fstat = fs.fstatSync, close = fs.closeSync,
} = {}) {
  const invalid = () => new Error("Hidden UI window audit must be inside the isolated profile.");
  const name = paths.basename(audit);
  if (!paths.isAbsolute(audit) || !/^\.hidden-windows-[a-f0-9-]+\.jsonl$/.test(name) || !identity) throw invalid();

  const canonicalProfile = realpath(profile);
  const canonicalAudit = realpath(audit);
  if (paths.relative(canonicalProfile, realpath(paths.dirname(audit))) ||
      paths.relative(paths.join(canonicalProfile, name), canonicalAudit) ||
      auditFileIdentity(stat(canonicalProfile, { bigint: true })) !==
        auditFileIdentity(stat(paths.dirname(canonicalAudit), { bigint: true }))) {
    throw invalid();
  }

  const named = lstat(audit, { bigint: true });
  if (!named.isFile() || named.nlink !== 1n || auditFileIdentity(named) !== identity) throw invalid();
  const fd = open(canonicalAudit, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fstat(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || auditFileIdentity(opened) !== identity) throw invalid();
    return fd;
  } catch (error) {
    close(fd);
    throw error;
  }
}

module.exports = { auditFileIdentity, openHiddenWindowAudit };
