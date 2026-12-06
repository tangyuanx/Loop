// Shared by browser preferences and the Electron task database.
(function (root, factory) {
  const model = factory();
  if (typeof module === "object" && module.exports) module.exports = model;
  else root.LoopFeatureGuideModel = model;
})(globalThis, function () {
  const reasons = new Set(["acknowledged", "dismissed", "used"]);
  const guideId = /^[a-z][a-z0-9-]{0,79}$/;
  const versionPattern = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

  function normalizeVersion(value) {
    const match = typeof value === "string" && value.length <= 64 && value.match(versionPattern);
    if (!match || match[2]?.split(".").some(part => /^0\d+$/.test(part))) return "";
    return match[1] + (match[2] ? "-" + match[2] : "");
  }

  function compareVersions(left, right) {
    const a = normalizeVersion(left);
    const b = normalizeVersion(right);
    if (!a || !b) throw new TypeError("Feature guides require valid application versions");
    const [aCore, aPre] = a.split(/-(.*)/);
    const [bCore, bPre] = b.split(/-(.*)/);
    const compare = (x, y) => x === y ? 0 : x < y ? -1 : 1;
    const number = (x, y) => compare(x.length, y.length) || compare(x, y);
    const mainParts = aCore.split(".");
    const rightParts = bCore.split(".");
    for (let i = 0; i < mainParts.length; i++) {
      const order = number(mainParts[i], rightParts[i]);
      if (order) return order;
    }
    if (!aPre || !bPre) return compare(Number(!aPre), Number(!bPre));
    const aParts = aPre.split(".");
    const bParts = bPre.split(".");
    for (let i = 0; i < Math.min(aParts.length, bParts.length); i++) {
      const x = aParts[i], y = bParts[i];
      const numericX = /^\d+$/.test(x), numericY = /^\d+$/.test(y);
      const order = numericX && numericY ? number(x, y)
        : numericX !== numericY ? compare(Number(numericY), Number(numericX)) : compare(x, y);
      if (order) return order;
    }
    return compare(aParts.length, bParts.length);
  }

  function normalizePreferences(value) {
    const version = normalizeVersion(value?.lastSeenAppVersion);
    const records = value?.seenFeatureGuides;
    const seen = Object.fromEntries(Object.entries(records && typeof records === "object" ? records : {}).flatMap(([id, record]) => {
      const version = normalizeVersion(record?.version);
      if (!guideId.test(id) || !version || !reasons.has(record?.reason) ||
          typeof record.time !== "string" || !Number.isFinite(Date.parse(record.time))) return [];
      return [[id, { version, time: new Date(record.time).toISOString(), reason: record.reason }]];
    }));
    const pending = Array.isArray(value?.pendingFeatureGuides)
      ? [...new Set(value.pendingFeatureGuides.filter(id => typeof id === "string" && guideId.test(id) && !Object.hasOwn(seen, id)))]
      : [];
    return {
      ...(version ? { lastSeenAppVersion: version } : {}),
      ...(Object.keys(seen).length ? { seenFeatureGuides: seen } : {}),
      ...(pending.length ? { pendingFeatureGuides: pending } : {}),
    };
  }

  function availableGuides(guides, version) {
    return normalizeVersion(version)
      ? guides.filter(guide => compareVersions(guide.introducedIn, version) <= 0)
      : [];
  }

  function startSession(value, { version, hasWorkspace, guides }) {
    const prefs = normalizePreferences(value);
    const current = normalizeVersion(version);
    if (!current) return prefs;
    const previous = prefs.lastSeenAppVersion;
    if (previous && compareVersions(current, previous) <= 0) return prefs;
    // Missing versions on existing databases predate the guide registry. Keep
    // unoffered guides pending across restarts without holding back the version.
    const newlyAvailable = hasWorkspace ? availableGuides(guides, current)
      .filter(guide => !previous || compareVersions(guide.introducedIn, previous) > 0)
      .map(guide => guide.id) : [];
    return normalizePreferences({ ...prefs, lastSeenAppVersion: current,
      pendingFeatureGuides: [...(prefs.pendingFeatureGuides || []), ...newlyAvailable] });
  }

  return { normalizeVersion, compareVersions, normalizePreferences, availableGuides, startSession };
});
