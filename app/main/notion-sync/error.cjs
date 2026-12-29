function syncError(code) {
  return Object.assign(new Error(code), { code });
}

module.exports = { syncError };
