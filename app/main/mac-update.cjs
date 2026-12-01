const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const semver = require("semver");

const REPOSITORY = "tangyuanx/Loop";
const LATEST_RELEASE = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOAD_HOSTS = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const run = promisify(execFile);

function updateError(code) {
  return Object.assign(new Error(code), { code });
}

function releaseInstaller(release, currentVersion, arch) {
  const version = semver.valid(release?.tag_name);
  if (!version || !semver.valid(currentVersion) || release.tag_name !== `v${version}` || release.draft || release.prerelease || semver.prerelease(version)) {
    throw updateError("UPDATE_METADATA_INVALID");
  }
  if (!semver.gt(version, currentVersion)) return null;
  const name = `Loop-${version}-${arch}.dmg`;
  const asset = Array.isArray(release.assets) && release.assets.find(item => item?.name === name && item.state === "uploaded");
  const url = `https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`;
  if (!asset || asset.browser_download_url !== url || !Number.isSafeInteger(asset.size) || asset.size <= 0 || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest ?? "")) {
    throw updateError("UPDATE_MAC_ASSET_UNAVAILABLE");
  }
  return { name, url, size: asset.size, sha256: asset.digest.slice(7).toLowerCase(), version };
}

function requestInstaller(request, originalUrl, cancelSignal = null) {
  const timeoutSignal = AbortSignal.timeout(30 * 60_000);
  const signal = cancelSignal ? AbortSignal.any([timeoutSignal, cancelSignal]) : timeoutSignal;
  return new Promise((resolve, reject) => {
    // Electron net.fetch rejects manual redirects. ClientRequest lets us
    // inspect each destination before following the download.
    const download = request({ url: originalUrl, redirect: "manual" });
    let redirects = 0;
    const fail = (error) => {
      reject(error);
      download.abort();
    };
    const onAbort = () => fail(signal.reason || updateError("UPDATE_CANCELLED"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    download.once("close", () => signal.removeEventListener("abort", onAbort));
    download.on("redirect", (_status, _method, location) => {
      const url = URL.parse(location);
      if (++redirects > 5 || !url || url.protocol !== "https:" || url.username || url.password || url.port || !DOWNLOAD_HOSTS.has(url.hostname)) {
        fail(updateError("UPDATE_INTEGRITY_FAILED"));
        return;
      }
      download.followRedirect();
    });
    download.once("response", (response) => {
      if (response.statusCode !== 200) {
        fail(new Error(`Installer download HTTP ${response.statusCode}`));
        return;
      }
      resolve({ source: response, signal });
    });
    download.once("error", reject);
    download.end();
  });
}

async function quarantineInstaller(file) {
  const timestamp = Math.floor(Date.now() / 1000).toString(16);
  await run("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0001;${timestamp};Loop;`, file]);
}

async function acknowledgeMacUpdate(argv = process.argv, temporaryDirectory = os.tmpdir()) {
  const argument = argv.find(value => value.startsWith("--loop-update-ready="));
  if (!argument) return;
  const file = argument.slice("--loop-update-ready=".length);
  const directory = path.dirname(file);
  if (path.basename(file) !== ".loop-relaunch-ready" || !/^loop-mac-update-[a-z0-9]{6}$/i.test(path.basename(directory))) return;
  const temporary = await fs.realpath(temporaryDirectory);
  const actualDirectory = await fs.realpath(directory);
  if (path.dirname(actualDirectory) !== temporary) return;
  await fs.writeFile(path.join(actualDirectory, ".loop-relaunch-ready"), "ready\n", { flag: "wx", mode: 0o600 });
}

async function openInstallerAfterExit(file, {
  pid = process.pid, destination = "/Applications/Loop.app", profile = "",
} = {}) {
  // Finder must start the handoff after the old app has released its handles.
  // Keep the path and PID as positional arguments instead of embedding them.
  const mount = path.join(path.dirname(file), "installer");
  const receipt = path.join(path.dirname(file), ".loop-relaunch-ready");
  await fs.rm(receipt, { force: true });
  await fs.mkdir(mount, { recursive: true });
  const child = spawn("/bin/sh", ["-c", `
    attempts=0
    while /bin/kill -0 "$1" 2>/dev/null; do
      [ "$attempts" -lt 300 ] || exit 1
      /bin/sleep 0.2
      attempts=$((attempts + 1))
    done
    if ! /usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$3" "$2"; then
      /usr/bin/open "$2" || /usr/bin/open -R "$2"
      exit
    fi
    /usr/bin/open "$3" || /usr/bin/open -R "$2"

    source="$3/Loop.app"
    executable="$4/Contents/MacOS/Loop"
    attempts=0
    while [ -d "$source" ] && [ "$attempts" -lt 600 ]; do
      # Finder may create the bundle before it finishes copying. Compare file
      # contents and symlinks without following framework symlink cycles.
      if [ -x "$executable" ] &&
         /usr/bin/cmp -s "$source/Contents/Info.plist" "$4/Contents/Info.plist" &&
         /usr/bin/codesign --verify --deep --strict "$4" >/dev/null 2>&1 &&
         comparison=$(/usr/bin/rsync -rcln --delete --exclude='.DS_Store' --exclude='._*' --out-format='%i %n' "$source/" "$4/" 2>/dev/null) &&
         [ -z "$comparison" ]; then
        if [ -n "$5" ]; then
          /usr/bin/open -n "$4" --args "--user-data-dir=$5" "--loop-update-ready=$6"
        else
          /usr/bin/open -n "$4" --args "--loop-update-ready=$6"
        fi
        attempts=0
        while [ ! -f "$6" ] && [ "$attempts" -lt 120 ]; do
          /bin/sleep 1
          attempts=$((attempts + 1))
        done
        if [ -f "$6" ]; then
          if /usr/bin/hdiutil detach "$3"; then
            /bin/rm -f "$2" "$6"
            /bin/rmdir "$3" "$(/usr/bin/dirname "$2")" 2>/dev/null
          fi
        else
          /usr/bin/open -R "$4"
        fi
        exit
      fi
      /bin/sleep 1
      attempts=$((attempts + 1))
    done
  `, "loop-open-update", String(pid), file, mount, destination, profile, receipt], { detached: true, stdio: "ignore" });
  await once(child, "spawn");
  child.unref();
}

function createMacInstallerUpdater({ app, fetch, request, profile = "", quarantine = quarantineInstaller, openAfterExit = openInstallerAfterExit,
  architecture = app.runningUnderARM64Translation ? "arm64" : process.arch }) {
  const updater = new EventEmitter();
  let asset;
  let downloaded;
  let lastEtag = "";
  let cachedRelease = null;
  let activeDownloadAbort = null;

  updater.checkForUpdates = async () => {
    const headers = { Accept: "application/vnd.github+json" };
    if (lastEtag && cachedRelease) headers["If-None-Match"] = lastEtag;
    const response = await fetch(LATEST_RELEASE, {
      headers, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    let release;
    if (response.status === 304 && cachedRelease) {
      release = cachedRelease;
    } else {
      asset = null;
      if (response.status === 404) throw updateError("UPDATE_RELEASE_NOT_FOUND");
      if (!response.ok) throw new Error(`Release check HTTP ${response.status}`);
      release = await response.json();
      const etag = response.headers?.get?.("etag");
      if (etag) {
        lastEtag = etag;
        cachedRelease = release;
      }
    }
    asset = releaseInstaller(release, app.getVersion(), architecture);
    if (!asset) {
      updater.emit("update-not-available");
      return;
    }
    updater.emit("update-available", {
      version: asset.version, releaseDate: release.published_at, releaseNotes: release.body, files: [{ size: asset.size }],
    });
  };

  updater.cancelDownload = () => {
    if (!activeDownloadAbort) return false;
    activeDownloadAbort.abort(updateError("UPDATE_CANCELLED"));
    return true;
  };

  updater.downloadUpdate = async () => {
    if (!asset) throw updateError("UPDATE_MAC_ASSET_UNAVAILABLE");
    const directory = await fs.mkdtemp(path.join(app.getPath("temp"), "loop-mac-update-"));
    const file = path.join(directory, asset.name);
    const controller = new AbortController();
    activeDownloadAbort = controller;
    try {
      const { source, signal } = await requestInstaller(request, asset.url, controller.signal);
      const hash = crypto.createHash("sha256");
      const started = Date.now();
      let transferred = 0;
      let lastProgress = 0;
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          transferred += chunk.length;
          if (transferred > asset.size) return callback(updateError("UPDATE_INTEGRITY_FAILED"));
          hash.update(chunk);
          const now = Date.now();
          if (now - lastProgress >= 200 || transferred === asset.size) {
            updater.emit("download-progress", {
              percent: transferred * 100 / asset.size, transferred, total: asset.size,
              bytesPerSecond: transferred * 1000 / Math.max(now - started, 1),
            });
            lastProgress = now;
          }
          callback(null, chunk);
        },
      });
      await pipeline(source, meter, createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal });
      if (transferred !== asset.size || hash.digest("hex") !== asset.sha256) throw updateError("UPDATE_INTEGRITY_FAILED");
      await quarantine(file);
      if (downloaded) await fs.rm(path.dirname(downloaded), { recursive: true, force: true }).catch(() => {});
      downloaded = file;
      updater.emit("update-downloaded", { version: asset.version });
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
      if (controller.signal.aborted && error?.code === "UPDATE_CANCELLED") {
        updater.emit("update-cancelled");
        return;
      }
      throw error;
    } finally {
      if (activeDownloadAbort === controller) activeDownloadAbort = null;
    }
  };

  updater.quitAndInstall = async () => {
    if (!downloaded) throw updateError("UPDATE_MAC_INSTALLER_MISSING");
    const file = await fs.stat(downloaded).catch(() => null);
    if (!file?.isFile() || file.size !== asset?.size) throw updateError("UPDATE_MAC_INSTALLER_MISSING");
    await openAfterExit(downloaded, { profile });
    app.quit();
  };

  return updater;
}

module.exports = { acknowledgeMacUpdate, createMacInstallerUpdater, openInstallerAfterExit };
