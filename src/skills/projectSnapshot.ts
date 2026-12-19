import type { ProjectService } from "../services/projectService";
import type { ProjectOverviewService } from "../services/projectOverviewService";

export async function buildProjectSnapshotText(
  projects: ProjectService,
  overview: ProjectOverviewService,
  options: { detailed?: boolean } = {},
): Promise<string> {
  const connection = projects.getConnection();
  const filter = projects.getFilter();
  const list = projects.getProjects();
  const refreshError = projects.getRefreshError();
  const daemonLine =
    connection === "connected" && refreshError
      ? `connected (refresh: ${refreshError})`
      : `${connection}${projects.getConnectionError() ? ` (${projects.getConnectionError()})` : ""}`;
  const lines: string[] = [
    "Live Canopy project snapshot:",
    `- Daemon: ${daemonLine}`,
    filter ? `- Active filter: ${filter}` : "- Active filter: none",
    `- Registered projects: ${list.length}`,
  ];

  if (list.length === 0) {
    lines.push("- (none) — offer to add a project folder");
    return lines.join("\n");
  }

  for (const project of list) {
    const { active, queued, done, failed, total } = project.counts;
    lines.push(
      `- ${project.name} | hash=${project.workdir_hash} | path=${project.path} | specs active=${active} queued=${queued} done=${done} failed=${failed} total=${total}`,
    );

    if (!options.detailed) {
      continue;
    }

    try {
      const snap = await overview.getOverview(project.workdir_hash);
      if (!snap) {
        continue;
      }
      lines.push(
        `  status=${snap.status}; graphs=${snap.graphs.length}; queues=${snap.queues.length}; recentSpecs=${snap.specs
          .slice(0, 5)
          .map((s) => `${s.name}:${s.status}`)
          .join(", ") || "none"}`,
      );
      if (snap.selectedQueueId && !snap.queueError) {
        lines.push(`  selected Dashboard queue ID: ${snap.selectedQueueId}`);
      }
      if (snap.callout) {
        lines.push(`  note: ${snap.callout}`);
      }
    } catch {
      lines.push("  overview: unavailable");
    }
  }

  return lines.join("\n");
}
