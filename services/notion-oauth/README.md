# Loop Notion OAuth

The desktop initiates authorization from the Electron main process. The browser grants access on Notion and returns to the registered HTTPS callback. The callback consumes a random state once within ten minutes. Electron retrieves the encrypted-at-rest result over HTTPS by proving possession of the verifier generated before the browser opened. The callback page receives no credentials, and the desktop stores its access and refresh tokens through Electron safeStorage.

## Deploy

Run `node services/notion-oauth/server.cjs` with Node.js 22 behind a TLS ingress. Attach a durable private volume. Run one service replica per volume and restrict the volume to the service account. The hosting platform should expire or clean state files during maintenance and apply rate limits to the four OAuth routes. Keep callback query parameters and all OAuth request and response bodies out of access logs and tracing.

| Environment variable | Value |
| --- | --- |
| `NOTION_OAUTH_ORIGIN` | Exact HTTPS origin, without a trailing slash |
| `NOTION_OAUTH_CLIENT_ID` | Public integration ID from the [Notion integration console](https://www.notion.so/profile/integrations) |
| `NOTION_OAUTH_CLIENT_SECRET` | Integration secret stored in the server platform's secret manager |
| `NOTION_OAUTH_STORAGE_KEY` | A cryptographically random 32-byte key, Base64 encoded and stored in the platform's secret manager |
| `NOTION_OAUTH_STORE` | Absolute directory on the private volume |
| `PORT` | Listener port, defaults to 3100 |

Register the exact redirect URI `<HTTPS origin>/oauth/notion/callback` with the public Notion integration. Enable read, insert and update content for both the public and internal integrations. Verify `GET /health` after deployment. Set the desktop root package manifest's public `notionOAuthOrigin` to the deployed origin before building the release candidate. A development run can use `LOOP_NOTION_OAUTH_ORIGIN`. Client secrets and the storage key belong only on the server.

The production app uses [Notion authorization](https://developers.notion.com/guides/authorization/overview), [data source queries](https://developers.notion.com/reference/query-a-data-source) and [request limits](https://developers.notion.com/reference/request-limits). Its API version is pinned to `2025-09-03`.

## Sync and data recovery

The selected parent contains an inline `Loop 同步` database. Its regular columns show task and note properties. Use the `Edit …` columns for Notion-side changes to synced records. Loop leaves these columns untouched when publishing updated projections. New task rows may begin with the native `Name` column. The `Edit deletion` field or Notion Trash can delete and restore records. The application mirrors deletion receipts in its recently deleted collection.

Loop writes record bodies as compressed, checked revision blocks. Partial writes can resume and a competing revision remains readable. Conflict records preserve the shared baseline and both versions, and can be opened from Loop's Notion settings. Keep `Loop Key`, `Loop Revision`, and the revision blocks intact. The ledger and credentials stay outside Loop's usual task and backup files. Markdown text travels verbatim, including its links. Files referenced by local paths remain local, and a cloud edit to a bound note becomes a draft against the existing file baseline.

## Verify a release candidate

1. Run `node --test tests/notion-sync.test.cjs` and `npm run test:ui:notion`. The first checks protocol, persistence and OAuth using synthetic fixtures. The second uses the real hidden development Electron window with a loopback Notion API and a disposable encryption fixture.
2. Run the live smoke twice against the actual packaged binaries on the authorized isolated macOS and Windows desktops. Use `LOOP_APP_EXECUTABLE`, `LOOP_NOTION_ISOLATED_RUNNER=1`, `LOOP_NOTION_TEST_MODE=token` or `oauth`, and `LOOP_NOTION_TEST_PAGE` set to the authorized dedicated test parent. Supply `LOOP_NOTION_TEST_TOKEN` through the runner secret store. Run `node tests/notion-sync-live.cjs`. The OAuth run needs a runner browser authorized to consent to that parent and a deployed callback matching the packaged origin.
3. On that same isolated setup, verify encryption is available, authorization survives a restart, disconnect removes the credential, and rejected or revoked credentials permit reconnecting the same parent. Use synthetic task and note data for the round trip. Record redacted acceptance evidence and the package digest.
4. Follow the currently adopted [release process](../../RELEASE.md) for package verification and publication. A candidate with any missing cloud or package gate remains unpublished.
