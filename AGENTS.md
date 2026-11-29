# AGENTS.md

## Product Context
- NoteCal is a notepad-style calculator: users type freeform notes and math expressions, then see line-by-line results instantly.
- The app is useful because calculations stay readable and editable alongside surrounding notes instead of being isolated calculator inputs.
- Users can keep multiple persisted note tabs, each with its own title and text.

## Commands
- Use npm; `package-lock.json` is the source of truth and CI installs with `npm ci`.
- Never run `npm run dev` or otherwise start the dev server; the user handles local serving.
- `npm run build` runs `tsc -b` before `vite build`; use this as the main verification step because there is no test script.
- `npm run lint` runs ESLint over the repo; run it for TS/React changes.
- There is no configured unit test runner or single-test command.

## Git Workflow
- Never run destructive or state-changing git commands, including `git add`, `git commit`, `git push`, `git pull`, resets, checkouts, rebases, or merges; the user handles git operations.
- After completing a feature or bugfix, suggest one conventional commit message at the end of the final response.
- Suggested commit messages must be lowercase, have no parentheses, and the subject after the type must start with a verb, for example `fix: align result panel scrolling`.

## App Structure
- This is a single-package React 19 + TypeScript + Vite app; the runtime entrypoint is `src/main.tsx`, and nearly all UI/evaluation behavior lives in `src/App.tsx`.
- `src/mathLanguage.ts` defines the custom CodeMirror stream language for NoteCal syntax, while `src/mathTheme.ts` defines light/dark CodeMirror themes.
- `src/constants.ts` exports `initMath()` for lazy-loading Math.js with only the needed functions (tree-shaken via explicit `*Dependencies` imports instead of `create(all)`). The math instance is stored in the Jotai `mathAtom`.
- `src/tabUtils.ts` holds tab creation, normalization, and title utility functions.
- `src/evalUtils.ts` holds pure expression helpers: `isMathDisplayObject`, `formatNumber`, `resolveLineReferences`, `stripComments`, `evaluateSingle`, `processLines`, and the `currencyCodes` set for identifying currency unit results.
- `src/hooks/useAutocomplete.ts` provides word-based autocomplete via `@codemirror/autocomplete` — suggests user variables, mathjs functions/constants, common physical units, and currency codes with custom `$`/`#` icons.
- `src/hooks/useCurrencyRates.ts` fetches exchange rates and registers currencies as mathjs units (e.g. `100 usd to eur`) — always fetches on first load when Math.js is ready.
- `src/hooks/useTabBackup.ts` handles JSON export/import of all tabs.
- **Cloud sync (prototype)** — continuous, end-to-end encrypted multi-device sync without accounts:
  - `sync/` is a separate Cloudflare Worker package (own `package.json`, not part of root `npm ci`/`tsc -b`): `sync/src/index.ts` is a Durable Object relay (`SyncRoom`, SQLite-backed, free-plan compatible). One room per sync code; it stores/replays/fans out opaque encrypted blobs. Writes need an auth token derived from the code (hash pinned on first hello), each room has an `epoch` that changes if it is ever wiped, sockets are rate-limited (20 burst, 4/s) and capped at 16 per room, and idle rooms are deleted after 90 days. Typecheck with `cd sync && npm run typecheck` (rerun `npm run types` after editing `wrangler.jsonc`).
  - `src/sync/cloudSync.ts` (lazy-loaded with Yjs via `src/hooks/useCloudSync.ts`) mirrors `tabsAtom` into a Y.Doc (`src/sync/yTabs.ts`): tab text is `Y.Text`, titles/order are last-writer-wins, active tab and `lastModified` are per-device. Closing a tab is a soft delete storing the closer's state vector, so text typed concurrently elsewhere brings the tab back instead of being lost.
  - Duplication invariants — keep them when changing the engine: (1) only one browser tab per device runs a session (Web Locks `notecal-sync`; other tabs are `standby` and reach the leader through `tabsAtom`'s localStorage sync); (2) the Y.Doc is persisted before ops are uploaded and right after remote ops are applied (same task as the atom write); local-only edits need no eager persist because resume re-diffs `tabsAtom` into the doc; a failed persist stops sync; (3) remote changes are written to the atom synchronously, and App.tsx pushes them into CodeMirror from a synchronous `store.sub` (not a React effect), so a keystroke can't send stale editor text back. `textDiff.ts` must never split surrogate pairs.
  - Uploads are incremental Yjs updates batched ≤ 1/s; after each (re)connect `doc − shadow` is sent once as a catch-up diff. Decrypt/apply failures stop sync rather than skipping data. Liveness: pings every 20 s, dead after 45 s or a 15 s missing ack; `online`/visibility events probe the socket.
  - The 16-char sync code never leaves the device: room id = SHA-256 of it; AES-GCM key and relay auth token are HKDF-derived (`src/sync/syncCrypto.ts`). Needs a secure context (crypto.subtle + Web Locks). Joining replaces local tabs (same semantics as import); importing while synced replaces every device's notes (the sync dialog says so). Sync UI is hidden in `?v=` shared view.
  - Dev: Vite proxies `/sync` (ws) to `wrangler dev` on :8787. Production builds only show sync when the `VITE_SYNC_URL` repository variable is set (e.g. `wss://notecal-sync.<subdomain>.workers.dev/sync`). `.github/workflows/sync-relay-deployment.yaml` deploys the Worker only when `sync/**` changes (deploys restart Durable Objects and drop open sockets) or when run manually via `workflow_dispatch`; the relay's `ALLOWED_ORIGINS` comes from the `SYNC_ALLOWED_ORIGINS` repository variable via `wrangler deploy --var` (fails closed when unset); `sync/wrangler.jsonc` only holds the `http://localhost:5173` default for `wrangler dev`. Sync state persists under `localStorage` key `notecal-sync`.
  - UI: a status cloud button in the header (all screen sizes) opens the sync dialog; there is no ⋯ menu entry.
  - Sync QRs work both ways (`src/sync/syncLink.ts`): the active view can show a QR of `#sync=CODE` (behind "Show QR code", since a QR on screen can be scanned from a distance) (scanning it pre-fills the join form), and the join form can show a pairing QR `#sync-pair=PAIRCODE` for a device that can't scan (desktop). Scanning that from a synced device offers to send its sync code; on confirm, `src/hooks/useSyncPairing.ts` sends it over a short-lived Trystero (`@trystero-p2p/nostr`, lazy-loaded) WebRTC room and the new device's join form fills in. Trystero needs `crypto.subtle` and hangs silently without it, so the hook fails explicitly outside secure contexts. Codes ride in the URL fragment so they never reach the server; App.tsx strips the hash on load/`hashchange` and opens the dialog. A scanned QR is attacker-controllable, so links must never act on their own: joining needs a tap on Join (it replaces local notes), sending the code needs a tap on Send code. If the device already syncs another code, the dialog says to stop first. The join input also accepts a pasted `#sync=` link.
  - Size: relay frames are capped at 7 MiB (DO SQLite rows max 8 MB); the practical ceiling is `localStorage` (~5 MB/origin) holding tabs + Y doc + shadow, roughly 1 MB of notes.
  - Known gaps: anyone can create rooms and spend the account's daily free-plan quota (per-IP limiting not implemented); no "delete cloud copy" or code rotation; soft-deleted tabs stay in the doc forever.
- `src/hooks/useScrollSync.ts` synchronizes results panel scrolling with CodeMirror via native DOM scroll events.
- `src/hooks/useCrossTabRef.ts` provides the `ref()` function for cross-tab variable access with lazy evaluation.
- `src/store.ts` defines Jotai atoms for persisted state (tabs, font size, word wrap) and the math instance (`mathAtom`) — no manual `useEffect` persistence.
- `src/components/SortableTab.tsx` is the draggable tab component. On touch screens (`pointer: coarse`) only the active tab shows its ×, so a stray tap can't close an inactive tab.
- Tailwind CSS v4 is wired through `@tailwindcss/vite` in `vite.config.ts` and imported from `src/index.css`; there is no separate Tailwind config file.
- Tooltips use `react-tooltip` via a shared `<Tooltip id="header-tooltip">` in `App.tsx`; anchor elements use `data-tooltip-id` + `data-tooltip-content`.
- Math evaluation uses Math.js. New functions require adding their `*Dependencies` import and entry in `src/constants.ts` — the bundle is built from explicit deps, not `create(all)`.

## Runtime Gotchas
- Currency conversion uses mathjs units (e.g. `100 usd to eur`). Rates are fetched from `https://open.er-api.com/v6/latest/USD` on first load when math.js is ready. Once loaded, any mathjs unit conversion works (e.g. `1 inch to cm`, `90 km/h to m/s`).
- Tabs, font size, and word wrap persist in `localStorage` via Jotai `atomWithStorage` (keys: `notecal-tabs`, `notecal-fontSize`, `notecal-wordWrap`); theme follows `prefers-color-scheme` and is not persisted.
- The open note tab is per browser tab: `windowActiveTabIdAtom` (`sessionStorage` key `notecal-activeTab`) holds this window's tab, so two windows (e.g. Chrome split view) can show different notes while the notes stay shared through `notecal-tabs` (`localStorage` + `storage` events, so edits and `ref()` results update live across windows, with or without cloud sync). `tabsAtom.activeTabId` is only "last used in any window": new windows start there and fall back to it if their tab was closed elsewhere, and App immediately pins whatever a window shows into its own atom (otherwise an untouched window would follow other windows' switches). Tab edits/renames must target App's derived `activeTabId`, never `current.activeTabId` inside a `tabsAtom` updater. Typing in the same note in two windows at once is last-write-wins.
- When word wrap is enabled, the results panel aligns with visual (wrapped) lines: the result appears on the first visual line and empty slots appear on continuation lines, with the results array having one entry per visual line.
- The results panel is line-synchronized to CodeMirror scrolling via direct DOM access to `.cm-scroller`; changes to editor layout, line height, or padding can desync results.
- Numeric shorthand handling (`k`, `m`, `b`) and comment stripping are duplicated for full-line evaluation and selection-popup evaluation; keep behavior aligned when changing expression parsing.
- **Line references** (`$1`, `$-1`, etc.): `resolveLineReferences` rewrites `$1` → `_L1` (a scope variable name). `processLines` stores each line's raw mathjs result in `scope._L{lineNum}` after evaluation, so line refs work with any result type (numbers, units, fractions). Unresolved `$` refs (forward, out-of-range) stay as-is; the `$`-detection check then bails. Selection popup eval works the same way — scope already has `_L{N}` from the main pass.
- **Cross-tab `ref()`**: A `refFn` closure is seeded into the Math.js scope on each evaluation pass. After evaluation, the scope is saved to `tabScopesRef.current[activeTab.title]` for other tabs to read. `ref("tab name", "var name")` returns the variable value (number, unit, or any mathjs type) if found, else `NaN`. Currency units and other complex types pass through unaltered, so `ref("tab", "salary") to eur` works.
- **URL-based state sharing**: `?v=` param loads notebook state from a compressed URL without touching localStorage. A banner above the header offers **Back to my notes** to return to local state. Edits in shared view are ephemeral. Uses `nuqs` + `lz-string`. The ⋯ menu's "Create share link" opens `src/components/ShareModal.tsx`, which builds the link when it opens and explains that it's a snapshot that won't update and that anyone with it can read the notes.

## Deployment
- Pushes to `main` trigger `.github/workflows/pages-deployment.yaml`, which builds with Node 20 and publishes `dist` to Cloudflare Pages project `notecal`.
