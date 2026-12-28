const { buildSync } = require("esbuild");
const { copyFileSync, mkdirSync } = require("node:fs");
const { oauthOrigin } = require("../shared/notion-sync/oauth.cjs");
const requested = process.env.LOOP_NOTION_OAUTH_ORIGIN || require("../package.json").notionOAuthOrigin || "";
const origin = oauthOrigin(requested);
if (requested && !origin) throw new Error("Expected an HTTPS origin for OAuth");
mkdirSync("dist", { recursive: true });
for (const name of ["index.html", "app.css"]) copyFileSync("src/" + name, "dist/" + name);
buildSync({
  entryPoints: ["src/app.js"], outfile: "dist/app.js", bundle: true, target: ["safari16", "chrome110"],
  alias: { "node:crypto": "./src/crypto.js", "node:zlib": "./src/compression.js", "node:timers/promises": "./src/timers.js" },
  define: { LOOP_OAUTH_ORIGIN: JSON.stringify(origin) }, inject: ["./src/globals.js"], minify: true,
});
