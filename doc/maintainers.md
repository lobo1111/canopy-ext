# Maintainer notes

The Marketplace publisher is `lobo1111`. The extension ID is `lobo1111.canopy-ext`. Commands and settings keep the `canopy.*` prefix. Builds under another publisher may have separate editor storage, including chat history.

## Optional WSL and Windows delivery

Ordinary [development](development.md) needs no delivery graph. The Feature-to-VSIX workflow in `graphs/feature-to-vsix.json` expects `canopy-ext-feature.vsix` and runs `scripts/install-vsix.sh` from WSL.

The script force-installs the artifact, potentially replacing existing builds. It looks for Windows `cmd.exe` on PATH or in Windows System32 on the mounted drive and invokes the Windows Cursor and VS Code CLIs. If it cannot find `cmd.exe`, it tries the WSL editor CLIs. It also targets the WSL VS Code and Cursor servers. Cursor Server is optional.

The graph checks for `lobo1111.canopy-ext-*` in the Remote–WSL VS Code server extensions directory. A successful desktop install alone cannot satisfy that check.

## Release one VSIX to both registries

### Operator setup

- Create or claim publisher `lobo1111` in [Visual Studio Marketplace publisher management](https://marketplace.visualstudio.com/manage). Create an Azure DevOps PAT for all accessible organizations with **Marketplace → Manage** and supply it as `VSCE_PAT`.
- Create an Eclipse account, link your GitHub identity, sign the Open VSX Publisher Agreement in [Open VSX settings](https://open-vsx.org/user-settings) and generate an access token for `OVSX_PAT`. If needed, create the namespace once with `npx ovsx create-namespace lobo1111 -p "$OVSX_PAT"`. If it exists, confirm publishing access.
- Load tokens from a secret manager in a private shell with tracing disabled (`set +x`). Never commit tokens or include them in logs. The `-p` argument can be visible to local process monitors.

### Prepare and inspect

Check both [Marketplace](https://marketplace.visualstudio.com/items?itemName=lobo1111.canopy-ext) and [Open VSX](https://open-vsx.org/extension/lobo1111/canopy-ext) for version conflicts. For a new release use a version unused on both. Confirm the repository, issues and README guide links are public on `main`. Save smoke profiles and reports before [package cleanup](development.md).

Run from the repository root in Bash with dependencies ready. Keep the release directory and checksum for retries.

```bash
set -e
file="canopy-ext-$(node -p "require('./package.json').version").vsix"
release=$(mktemp -d)
file="$release/$file"
echo "$file"
npm run typecheck
npm run lint
npm test
npm run package -- --out "$file"
sha256sum "$file" > "$file.sha256"
unzip -l "$file"
unzip -p "$file" extension.vsixmanifest
unzip -p "$file" extension/package.json extension/readme.md
```

Check publisher, name, version, repository, rewritten links, both icons, license, host bundle and webview assets. Stop if specs, graphs, profiles, credentials or private prompts appear.

### Upload after approval

Use the recorded absolute path for `file` if resuming. VSCE reads `VSCE_PAT`. Run each upload only for a registry missing this version.

```bash
sha256sum -c "$file.sha256" && npx vsce publish --packagePath "$file"
sha256sum -c "$file.sha256" && npx ovsx publish "$file" -p "$OVSX_PAT"
```

After a partial failure, check both listings and retry only the missing upload with the original bytes. If the artifact needs changes, release a new version on both.

Confirm both listings show the same version. In clean VS Code and Cursor profiles, search Extensions for `lobo1111.canopy-ext`, check the publisher and install. Allow time for indexing. With the daemon on port 7755, open Canopy → Projects, select a project and verify Project Chat and General Chat after reload.

## Feature to VSIX automation

Use one dedicated WSL checkout per running graph. Before enabling the new route, land the marketplace metadata, workflow and delivery scripts on `origin/main` through a reviewed bootstrap PR. When **Feature to VSIX** is idle, update graph `93f84b73-0b57-4361-b2a2-2bacbf1f69d3` in place from `graphs/feature-to-vsix.json`, export it again and validate with `canopy graph validate graphs/feature-to-vsix.json`. Import creates a second graph. Never switch routes during an active spec.

- Start with clean git on updated main, dependencies ready, Git, Node, npm, flock and gh available to the daemon. Check `gh auth status` and Git push authentication for `lobo1111/canopy-ext`. Grant issue, pull request, branch and release write access, plus workflow write access for workflow changes. Enable squash merges and Actions. Configure repository Actions secrets `VSCE_PAT` and `OVSX_PAT` using the accounts above.
- Queue a FEAT or FIX suitable for a **public** issue. Start reads Canopy's spec file and metadata, checks out `canopy/CODE` from fetched main or resumes the branch, and creates or reuses the open `[CODE]` issue. Keep only intended product edits in this checkout. State lives under the Git common directory in `delivery-CODE.json`.
- After Design, UX UI and Implement, failed typecheck or Vitest returns to Implement. Land requires current main ancestry, bumps an unchanged version by one patch, verifies the lockfile, commits with the Canopy message, pushes, opens or reuses the closing PR, squash merges and removes both branches. It fast-forwards local main to the verified merge. If main advanced before merge, reconcile the branch and rerun Test. Inspect any unexpected paths or conflicting refs before retrying.
- Feature to VSIX Land bumps `package.json` and does not publish; the separate Release graph publishes the current `package.json` version. Local Package → Install proceeds independently using the Windows and WSL setup above. Fix Package changes stay local and need separate review before the next clean Start.
- Inspect Actions for the release asset and marketplace uploads. Missing or wrong `VSCE_PAT` / `OVSX_PAT` skip that registry (notice/warning) after the VSIX is uploaded to the GitHub release; the workflow still succeeds so Feature to VSIX can finish Package → Install. For a skipped registry, download the original release asset, verify it and follow the manual procedure above only for missing listings. Rebuilding or rerunning the upload can collide with an existing asset.
