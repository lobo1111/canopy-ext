# Projects and Dashboard

Open **Canopy → Projects** in the Activity Bar. The tree shows active, queued and done counts. Filter by name to find a project. Clear the filter and refresh if a project seems missing. Projects stays connected when the daemon answers `agent status`; a later list/spec/graph refresh error is shown in the tree and status-bar tooltip, and `Daemon offline` means the daemon status call failed. For connection errors see [daemon troubleshooting](architecture.md).

Use **Canopy: Add Project** to register a directory accessible to the daemon. Select its entry to open the project panel. To unregister a project, choose **Remove Project** and confirm the target. The daemon removes the registration and keeps the folder on disk.

## Read a spec

**Dashboard** combines Backlog and Queue. Dashboard Backlog hides completed and skipped specs. Find skipped work on the separate **Backlog** tab, which still lists every status including skipped. Search, filter by status or scope and select a sortable column heading to change the order. Expand Done for completed work. Open a spec to read its details and notes. An execution link switches to [Graph](graph.md) for that run.

## Process work

1. If you see **Queue empty**, choose a graph beside a backlog spec. The first ordered graph is the default.
2. Choose **Add** or drag the spec to Queue. Reorder queued work by dragging or using **Up** and **Down**. Sorting Backlog leaves queue order unchanged.
3. Choose **Start queue** to run the processor or **Stop queue** to stop it. Inspect the processor in Graph. A graph parked in `awaiting_approval` shows the pending node on the Dashboard Queue head card and shows the prompt, **Approve**, and **Reject** on a full-width panel under the Queue strip. Graph still offers the same controls. Queue Start and Stop stay disabled until the park is settled.
4. Finished members leave automatically. If cleanup fails, use **Retry removal** below Queue. This retries cleanup without rerunning the spec.
