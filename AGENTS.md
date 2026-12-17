# canopy-ext

## Development

Route development changes through Canopy specs. Main is protected. Implement on a feature branch and land through a pull request. Never edit or push directly to main.

## Releases

Only an explicit current request to release this repository authorizes a start. Questions, plans and prior messages are informational. A release needs no spec.

Discover the unique manual Canopy graph named `Release` for this exact workdir. Inspect its definition, live runs and queue. Require clean main synced with origin/main and no competing checkout writers. Preserve queued, active, blocked or paused work and approval gates. Report the existing run or blocker. Ask for direction if anything is missing, ambiguous or unverifiable.

Recheck immediately before starting. Invoke `graph_control` action `run` once with only `graph_id`, without a spec. Default to patch unless explicitly directed otherwise. Report the run ID. Reconcile uncertain starts before any retry. Never substitute manual publishing without explicit instruction.

At Approval, obtain explicit user approval to publish the exact version. A release request, tool permission, silence or denial leaves the gate closed.

Before reporting success, verify and report each destination for that exact version:

- The GitHub release has the matching tag and matching VSIX asset.
- Visual Studio Marketplace lists the version.
- Open VSX lists the version.

Report missing, mismatched or unverified destinations separately. Graph completion alone cannot establish success. Do not automatically republish.
