import type { ProjectService } from "./projectService";

// Mark each committed mutation so a later failure still refreshes the snapshot.
export async function withDaemonWrites<T>(
  projects: ProjectService,
  work: (committed: () => void) => Promise<T>,
): Promise<T> {
  let changed = false;
  let result: T;
  try {
    result = await work(() => { changed = true; });
  } catch (error) {
    // A failed reconciliation must not obscure the original operation error.
    if (changed) await projects.refreshAfterWrite().catch(() => undefined);
    throw error;
  }
  if (changed) await projects.refreshAfterWrite();
  return result;
}
