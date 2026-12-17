# Installation and development

For a packaged build, choose **Install from VSIX…** in the Extensions menu, select the supplied file and reload if prompted. In remote workspaces check that the extension runs on the host with daemon access. Follow the [Quick Start](../README.md) to open a project.

## Run from a clone

Use Node.js and npm with workspace support. From the repository root run

```sh
npm install
npm run build
```

Open that root in VS Code. Select **Run Extension** and press **F5**. The launch configuration starts the **watch** task for both bundles. Use the new Extension Development Host window for testing. Reload that window after changing host code.

## Scripts

Run each with `npm run`.

| Script | Effect |
| --- | --- |
| `build:ext`, `build:webview` | Bundle the host with esbuild or the React UI with Vite |
| `watch:ext`, `watch:webview`, `watch` | Rebuild the host, UI or both on changes |
| `typecheck` | Check TypeScript in both workspaces, including unit tests |
| `lint` | Run ESLint |
| `test:unit` | Run Vitest |
| `test:integration` | Run the VS Code test runner |

## Create a local VSIX

Save any needed smoke profiles and reports first. `npm run package` uses Bash to run `scripts/package-prep.sh`, which removes root `attempt-tabs-*/`, `.playwright-mcp/`, `playwright-report/` and `test-results/`. It then runs `vsce package --no-dependencies`. The `vscode:prepublish` hook builds both bundles once. VSCE rewrites relative README links using the GitHub repository. To choose a filename, use `npm run package -- --out canopy-ext-feature.vsix`. See the [maintainer notes](maintainers.md) for dual publication and optional local delivery.

## FEAT-41 · Canopy Live evaluation

**Keep Live test-only.** Neither chat scope exposes a Live setting or picker.
Auto still tries Cursor then Codex by default. A failed probe has no access to
the native router, chat history or extension tools. No prompt is retried.

### Reproduce

Run `npm run typecheck` and `node_modules/.bin/vitest run`. The real shell
test is skipped unless explicitly enabled. On a local Linux Canopy daemon
listening on port 7755, with the existing lockfile's Undici and Node 20.18.1+
in the Node 20 series, run the suite with the probe enabled using

```sh
CANOPY_LIVE_SHELL=1 node_modules/.bin/vitest run
```

The test reads the local Canopy daemon token solely for the loopback
WebSocket handshake. Only a fresh terminal ID from the matching spawn
request is eligible for attach, input and kill. The list is used only
to check removal. If the daemon disappears before returning the ID or
during cleanup, disposal cannot be confirmed. Never recover ownership
from a name or list entry.

### Observations on 2026-12-17

Canopy 3.2.3 accepted authenticated /sessions/ws protocol 2. The catalog
listed cursor, claude and codex. No AI CLI was launched. No paid calls
or graph executions were used for chat.

* A fresh /bin/sh reported the expected temporary workdir. The first
  command stored 473. A new connection recovered first=473 in its
  snapshot. A delayed second calculation returned 474 without resending
  the first command.
* Raw Ctrl-C interrupted a six-second sleep. A subsequent command
  returned resumed=473 within two seconds. Kill was acknowledged and
  the ID was absent from a new listing.
* These markers test known shell commands only. An ok frame acknowledges
  delivery. Silence, terminal text and process exit cannot prove an AI
  answer is complete or that a tool stopped.
* Synthetic replay supports exact first-line echo, UTF-8 fragments,
  SGR, OSC and line redraws. It replaces a single partial record on
  overlapping snapshots. Sequence gaps, unsupported cursor movement,
  invalid bytes and conflicting snapshots stop the replay. This limited
  decoder has not been validated against full-screen AI interfaces.

### Evidence needed to enable chat

No provider/model pair passed qualification. Registry entries and model
flags cannot prove the effective choice. Test a non-billable pair with
a trustworthy resolved identity, isolated chat and canonical workdir,
two remembered turns, and correlated final and cancellation events
that survive reconnect. Require a revocable per-turn binding to extension
tools with native bypass disabled. Demonstrate approved, denied, duplicate
and cross-chat calls, including a disconnect after an effect. Existing
native bridge tests do not establish those guarantees for Live.
Until then no interactive flag, saved Live preference or fallback path
is warranted. The environment switch only runs the shell test.
