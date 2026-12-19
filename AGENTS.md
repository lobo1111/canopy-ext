# canopy-ext

## Development

Route development changes through Canopy specs. Main is protected. Implement on a feature branch and land through a pull request. Never edit or push directly to main.

## Releases

Only an explicit current request to release this repository authorizes a start. Questions, plans and prior messages are informational. A release needs a spec.

Discover the unique manual Canopy graph named `Release` and the unique queue named `Release` for this exact workdir. Inspect the graph definition, live runs and queue. Require clean main synced with origin/main and no competing checkout writers. Preserve queued, active, blocked or paused work and approval gates. Report the existing run or blocker. Ask for direction if anything is missing, ambiguous or unverifiable.

Create one new pending order spec: `spec_edit` action `create` with name `Order canopy-ext release`, `spec_type` `chore`, `spec_scope` `release`, and this workdir. Do not reuse completed order specs, including already-bound completed Release specs CHORE-1 and CHORE-2. Add that pending spec to the Release queue. Recheck immediately before starting. If the Release graph is completed or failed, reset it without reopening completed order history unless the current pending order is the one being retried. Invoke `graph_control` action `run` once with `graph_id` and `queue_id`. Report the run ID. Reconcile uncertain starts before any retry. Never substitute manual publishing without explicit instruction.

Release publishes the version already in `package.json` on main. Feature to VSIX Land owns version bumps. Intermediate Feature to VSIX versions do not need a GitHub release. Do not propose a conventional-commit version and do not rewrite `package.json` to a lower or different version. The current `package.json` version is accepted automatically; do not wait for a touch-file Approval gate.

Before reporting success, verify and report each destination for that exact version:

- The GitHub release has the matching tag and matching VSIX asset.
- Visual Studio Marketplace lists the version.
- Open VSX lists the version.

Report missing, mismatched or unverified destinations separately. Graph completion alone cannot establish success. Do not automatically republish.
