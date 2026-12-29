# Loop Notion OAuth

Loop opens Notion's consent page in the system browser on desktop or the system browser sheet on mobile. The callback consumes a random state once within ten minutes. The initiating client proves possession of a verifier generated before opening the browser. Only one verified request can claim the encrypted-at-rest result, even if two requests arrive at once. A lost response after that claim requires a fresh authorization. The callback page receives no credentials. Desktop uses Electron safeStorage. The [mobile clients](../../mobile/README.md) use the native secure storage plugin with device-only, non-synchronizing keychain access on iOS.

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

Before binding, Loop reads the selected page and runs the merge planner without creating a database or persisting changes. The preview estimates uploads, downloads, conflicts, deletions, restorations and possible local Markdown links. Confirmation repeats the comparison. A changed plan needs fresh confirmation. An optional local protection snapshot excludes external files and blocks binding if creation fails. Confirmation is required to store the binding and start synchronization. Review the read, insert, and update capabilities in Notion. Reconnecting to the same parent retains the ledger and pending changes.

Loop writes record bodies as compressed, checked revision blocks. Partial writes can resume and a competing revision remains readable. Conflict records preserve the shared baseline and both versions, and can be opened from Loop's Notion settings. Keep `Loop Key`, `Loop Revision`, and the revision blocks intact. The ledger and credentials stay outside Loop's usual task and backup files. Loop blocks uploads containing recognizable credential patterns or device paths, including file URLs and common encoded absolute paths. Binding checks for other visible workspace roots and the selected page's direct parent. Search cannot certify exclusive access. Review page and descendant sharing in Notion. Review free text and relative links before sharing. The filter cannot detect arbitrary sensitive information. External files stay local. A cloud edit to a bound note becomes a draft against the existing file baseline. Content sent to Notion, including earlier revisions, conflict variants and deleted records, can be read by people with access to the dedicated page. The sync format provides no end-to-end encryption.

The Notion settings show the last successful sync and up to 40 local attempts for the bound parent. Entries include timing, outcome, counts when available, and a stable record key when Loop can identify a failed operation. Long notes above 16,000 UTF-16 units show a summary and numbered reading copies in paragraphs. The number in the summary identifies the matching paragraphs. Reading copies are snapshots, including earlier versions. To replace long text, edit in Loop or provide the complete replacement in Edit Markdown.

The conflict dialog compares common fields and provides both original versions. A user can select a base version and override individual task or note fields from the other version. Deletions and structural changes require a whole version. If either side has changed, sync and reopen the conflict before choosing a version. A completed choice is visible across clients and retains the original versions.

The Notion view shortcuts use the [database Views API](https://developers.notion.com/guides/data-apis/working-with-views) with its documented version and the same database and data source as sync. The task board groups by Status and shows Loop group names in a separate display column when available. The inbox shortcut filters Type to inbox. New inbox rows enter Loop as quick captures. All three shortcuts open the sync database with manual setup steps when permissions, an existing view, or an uncertain create prevent automatic setup. Existing views remain editable in Notion.

Tasks sync their ordered knowledge-note IDs, including an explicit empty list. A note can belong to several tasks and retains its original creator. An older cloud snapshot without membership uses the receiving task's existing membership. A new local task uses the application's legacy migration rules. The active tab, local file binding and editing state remain local.

## Continuity and interrupted writes

New connections use the expanded sync scope after confirmation. Existing desktop connections require explicit opt-in and a local snapshot for plans, templates and handoffs. Update every client before enabling this scope. Older builds cannot check multi-row completeness. A target marks a place to continue. Synchronization covers the entire pending workspace.

After a lost creation response, compare the database marker or row key before resuming. Keep the database description unchanged during initial setup. A missing receipt does not expire into a second create. An explicit rejection allows a later retry. A completed batch is readable when every linked revision is present in the current data or its history. If a peer reports an incomplete batch, finish it on the sending device. Avoid changing revision blocks, moving rows, clearing the journal or disconnecting that device while investigating. A source change during recovery requires a new comparison. Restore the original permissions for a blocked connection. A missing page or lost permission must never be treated as a deletion.

## Verify a release candidate

1. Run `node --test tests/notion-sync.test.cjs` and `npm run test:ui:notion`. They cover protocol, persistence, first-upload confirmation, both authorization methods, and two independent hidden Electron profiles. The hidden test uses a loopback API and a disposable encryption provider.
2. On each authorized isolated macOS and Windows runner, run `node tests/notion-sync-live.cjs` once with `LOOP_NOTION_TEST_MODE=oauth` and once with `LOOP_NOTION_TEST_MODE=token`. Provide `LOOP_APP_EXECUTABLE` for the installed candidate, `LOOP_NOTION_ISOLATED_RUNNER=1`, `LOOP_NOTION_TEST_PAGE` for the authorized dedicated parent, and `LOOP_NOTION_EXPECTED_OAUTH_ORIGIN` to compare against the installed manifest. The executable must embed the deployed HTTPS OAuth origin. The runner injects `LOOP_NOTION_TEST_TOKEN` as a secret for the test's Notion checks. In OAuth mode, the authorized runner browser grants consent for the selected page once per profile.
3. The script uses two disposable profiles against that same parent, with synthetic content. It verifies bidirectional transfer and membership, a Notion-side edit, concurrent edits to one task, conflict selection and audit propagation, an offline edit, credential and pending-change survival across restart, and delete/restore. Also verify credential removal after disconnect, reconnection after revocation, and the three Notion view shortcuts on the isolated setup. Record redacted acceptance evidence, the candidate SHA and package digest.
4. Follow the currently adopted [release process](../../RELEASE.md) for package verification and publication. A candidate with any missing cloud or package gate remains unpublished.
