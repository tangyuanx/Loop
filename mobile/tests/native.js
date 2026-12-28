// The test build replaces only the native boundary. No credentials on disk.
export const Capacitor = { isNativePlatform: () => true };
export const CapacitorHttp = { request: window.loopFixtureRequest };
export const Browser = { close: async () => {}, open: ({ url }) => {
  if (new URL(url).origin !== "https://api.notion.com") throw new Error("Invalid origin");
} };
export const KeychainAccess = { whenUnlockedThisDeviceOnly: 1 };
export const SecureStorage = {
  get: window.fixtureGet, set: window.fixtureSet, remove: window.fixtureRemove,
};
