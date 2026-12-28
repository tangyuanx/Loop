const text = value => typeof value === "string" ? value : "";

// Only the stable business IDs cross devices. Never send view history,
// file paths, selections or the device's scroll / keyboard state.
function continuation(task) {
  const place = task?.continuation;
  if (!place || !["desktop", "phone", "tablet"].includes(place.target) ||
      typeof place.at !== "string" || !Number.isFinite(Date.parse(place.at))) return null;
  return { target: place.target, at: place.at, nodeId: text(place.nodeId), noteId: text(place.noteId) };
}

module.exports = { continuation };
