import { QueueManagementTab } from "./QueueManagementTab";
import { ProjectOverview } from "../ProjectOverview";
import { queueProcessor, queueRemovalBlockReason } from "@shared/protocol";
import { BacklogTab } from "./BacklogTab";
import { moveTabFocus } from "./tabNavigation";
import { GraphTab, graphTabStop } from "./GraphTab";
import { PanelView } from "../PanelView";
import { retainConfirmed } from "../../App";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectOverviewSnapshot } from "@shared/protocol";
import { OpsBoard, queueDropTarget } from "./OpsBoard";

type BoardProps = Omit<React.ComponentProps<typeof OpsBoard>, "backlog"> &
  Pick<React.ComponentProps<typeof BacklogTab>, "selectedSpecId" | "detail" | "loading">;

function Board({ selectedSpecId, detail, loading, ...props }: BoardProps) {
  return <OpsBoard {...props} backlog={
    <BacklogTab update={props.update} embedded overview={props.overview} selectedSpecId={selectedSpecId} detail={detail}
      loading={loading} sort={null} onSort={() => {}} onOpenSpec={() => {}} />
  } />;
}

function overviewWithGraph(
  graph: ProjectOverviewSnapshot["graphs"][number],
): ProjectOverviewSnapshot {
  return {
    projectHash: "hash",
    name: "canopy-ext",
    path: "/tmp/workspace",
    status: "active",
    daemonLabel: "ok",
    callout: graph.blocked
      ? `Graph ${graph.name} is blocked${graph.blocker ? `: ${graph.blocker}` : "."}`
      : undefined,
    counts: { active: 1, queued: 0, done: 0, failed: 0, skipped: 0, total: 1 },
    specs: [],
    specsByScope: [],
    graphs: [{ queueId: "q", ...graph }],
    hiddenQueues: [],
    // Queue name matches graph name so Backlog same-named targeting (FEAT-62) sees membership.
    queues: [{ id: "q", name: graph.name }],
    activity: [],
    signals: [],
    updatedAt: 1,
  };
}

describe("OpsBoard graph status", () => {
  it("shows blocked as primary status when running and blocked", () => {
    const html = renderToStaticMarkup(
      <Board
        overview={overviewWithGraph({
          id: "g1",
          name: "Feature to VSIX",
          status: "running",
          blocked: true,
          blocker: "need human",
        })}
      />,
    );
    expect(html).toContain("status-blocked");
    expect(html).toMatch(/status-blocked[^>]*>blocked</);
    expect(html).not.toMatch(/status-running[^>]*>running</);
    expect(html).toContain("need human");
  });

  it("shows running again when blocked clears", () => {
    const html = renderToStaticMarkup(
      <Board
        overview={overviewWithGraph({
          id: "g1",
          name: "Feature to VSIX",
          status: "running",
          blocked: false,
        })}
      />,
    );
    expect(html).toMatch(/status-running[^>]*>running</);
    expect(html).not.toContain("status-blocked");
  });
});

describe("Queue member labels", () => {
  function render(overview: ProjectOverviewSnapshot, preferredId?: string) {
    overview.members = [
      { id: "head", name: "First", status: "running" },
      { id: "next", name: "Second", status: "pending" },
    ];
    const html = renderToStaticMarkup(<Board overview={overview} preferredId={preferredId} />);
    const queue = html.split("<h2>Queue</h2>")[1];
    const list = queueList(html);
    const headLi = list.match(/<li[^>]*data-member="head"[^>]*>/)?.[0] ?? "";
    const nextLi = list.match(/<li[^>]*data-member="next"[^>]*>/)?.[0] ?? "";
    const head = list.split('data-member="head"')[1].split("</li>")[0];
    const next = list.split('data-member="next"')[1].split("</li>")[0];
    expect(next).toMatch(/status-pending[^>]*>Waiting</);
    return { head, headLi, nextLi, list, processor: queue.split("<li")[0] };
  }

  it.each([
    ["paused", false, "Paused", "running", false],
    ["running", false, "Working", "running", false],
    ["paused", true, "blocked", "blocked", true],
    ["running", true, "blocked", "blocked", true],
  ] as const)("shows %s with blocked=%s as %s on the head", (status, blocked, label, pillStatus, problem) => {
    const { head, headLi, nextLi, processor } = render(
      overviewWithGraph({ id: "g", name: "Build", status, blocked }),
    );
    expect(head).toMatch(new RegExp(`status-${pillStatus}[^>]*>${label}<`));
    expect(head).not.toContain(label === "Paused" ? "Working" : "Paused");
    if (problem) {
      expect(headLi).toContain("problem");
      expect(nextLi).not.toContain("problem");
      expect(head).not.toContain(">Working<");
    } else {
      expect(headLi).not.toContain("problem");
      expect(nextLi).not.toContain("problem");
    }
    const primary = blocked ? "blocked" : status;
    expect(processor).toMatch(new RegExp(`status-${primary}[^>]*>${primary}<`));
  });

  it("paints a failed processor head as problem with failed pill", () => {
    const { head, headLi, nextLi, processor } = render(
      overviewWithGraph({ id: "g", name: "Build", status: "failed", blocked: false }),
    );
    expect(headLi).toContain("problem");
    expect(nextLi).not.toContain("problem");
    expect(head).toMatch(/status-failed[^>]*>failed</);
    expect(head).not.toContain(">Working<");
    expect(processor).toMatch(/status-failed[^>]*>failed</);
  });

  it("keeps healthy running head blue Working without problem chrome", () => {
    const { head, headLi, nextLi, list } = render(
      overviewWithGraph({ id: "g", name: "Build", status: "running", blocked: false }),
    );
    expect(head).toMatch(/status-running[^>]*>Working</);
    expect(headLi).not.toContain("problem");
    expect(nextLi).not.toContain("problem");
    expect(list.match(/class="[^"]*problem/g) ?? []).toHaveLength(0);
  });

  it("keeps Working without a bound processor", () => {
    const overview = overviewWithGraph({ id: "g", name: "Build", status: "paused", blocked: false, queueId: "other" });
    expect(render(overview).head).toContain(">Working<");
    expect(render(overview).headLi).not.toContain("problem");
    overview.graphs = [];
    expect(render(overview).head).toContain(">Working<");
  });

  it("follows the preferred processor when graphs share a queue", () => {
    const overview = overviewWithGraph({ id: "a", name: "A", status: "running", blocked: false });
    overview.graphs.push({ id: "b", name: "B", status: "paused", blocked: false, queueId: "q" });
    expect(render(overview, "b").head).toContain(">Paused<");
    expect(render(overview, "a").head).toContain(">Working<");
  });
});

it("opens Dashboard with Backlog and Queue and inline graph choices", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "running",
    blocked: true, currentNode: "Compile", queueName: "Primary" });
  overview.specs = ["skipped", "failed", "completed", "custom", "pending", "queued", "running"]
    .map((status, i) => ({ id: String(i), name: "Spec" + i, status, code: "Same", graphId: "g" }));
  overview.queues = [{ id: "q", name: "Build" }];
  overview.members = [{ id: "4", name: "Spec4", status: "pending" }];
  const html = renderToStaticMarkup(<PanelView overview={overview} />);
  expect(html).toMatch(/aria-current="page"[^>]*>\s*Dashboard/);
  expect(html.match(/<h2[^>]*>.*?<\/h2>/g)).toEqual(["<h2>Queue</h2>", '<h2 tabindex="-1">Backlog</h2>']);
  const backlog = html.split('<h2 tabindex="-1">Backlog</h2>')[1];
  expect(html).toMatch(/queue-strip.*class="ws-section"[^>]*>[\s\S]*<h2 tabindex="-1">Backlog<\/h2>[\s\S]*<table/);
  expect(html).not.toMatch(/backlog-tab[\s\S]*queue-summary/);
  expect(backlog).toMatch(/<tbody>.*Spec1.*Spec3.*Spec4.*Spec5.*Spec6/);
  expect(backlog).not.toMatch(/Spec0|Spec2|matching specs|type="search"|All statuses|All scopes/);
  expect(backlog.match(/aria-label="Enqueue Same to Build"/g)).toHaveLength(4);
  expect(backlog).toContain('aria-label="Already queued in Build"');
  expect(backlog.match(/aria-label="Sort by /g)).toHaveLength(2);
  expect(backlog).not.toMatch(/<select|Graph for /);
  expect(backlog.match(/class="ops-icon"/g)).toHaveLength(5);
  expect(backlog).not.toMatch(/<h3|<details|Re-queue|Queued \/ pending|<strong>Queue/);
  expect(html).toContain("Compile");
  expect(html).not.toContain("Run progress");
  expect(html).not.toContain("Project graph");
  expect(html).not.toContain("graph-tab");
  expect(html).not.toMatch(/Node runs|dag-viewport|attempt-details|Conversation|Selected graph views/);
  expect(html).toMatch(/role="tab"[^>]*>Build<span class="queue-tab-status status-blocked"/);
  expect(html).toMatch(/aria-label="Build, blocked"/);
  expect(backlog).toContain('draggable="true"');
  expect(html).not.toContain("kpi");
  expect(html).not.toContain("<strong>Build</strong>");
  expect(html).not.toMatch(/queue <code>Build<\/code>/);
  expect(html).toContain('aria-label="Start queue"');
  expect(html).toContain('aria-label="Stop queue"');
  expect(html).toContain("Spec4");
});

it.each(["active", "queued", "idle", "offline"] as const)("omits workspace header chrome for %s overview", (status) => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.status = status;
  overview.projectHash = "66a74fbd";
  overview.daemonLabel = "daemon-label-xyz";
  const html = renderToStaticMarkup(<PanelView overview={overview} />);
  expect(html).not.toMatch(/workspace-header/);
  expect(html).not.toMatch(/<h1>canopy-ext<\/h1>/);
  expect(html).not.toMatch(/<button[^>]*>Refresh<\/button>/);
  expect(html).toContain('aria-label="Workspace views"');
  expect(html).not.toContain(overview.projectHash);
  expect(html).not.toContain(overview.path);
  expect(html).not.toContain(overview.daemonLabel);

  const legacy = renderToStaticMarkup(<ProjectOverview overview={overview} />);
  const header = legacy.match(/<header class="overview-header".*?<\/header>/s)?.[0];
  expect(header).toContain("<h1>canopy-ext</h1>");
  expect(header).toContain(`<span class="pill status-${status}">${status}</span>`);
  expect(header?.replace(/<[^>]+>/g, "")).not.toContain(overview.projectHash);
  expect(header).toMatch(/<button[^>]*>Refresh<\/button>/);
  expect(header).not.toMatch(/overview-meta|· Queue/);
  expect(header).not.toContain(overview.path);
  expect(header).not.toContain(overview.daemonLabel);
});

it("offers Retry in OpsBoard offline and queueError alerts", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.members = [{ id: "a", name: "A", status: "pending" }];
  const offline = renderToStaticMarkup(
    <Board overview={{ ...overview, status: "offline" }} onRefresh={() => {}} />,
  );
  expect(offline.match(/role="alert"/g)).toHaveLength(1);
  expect(offline).toMatch(/role="alert"[^>]*>Canopy daemon unreachable\.\s*<button[^>]*>Retry<\/button>/);
  expect(offline).toContain("Showing stale membership.");

  const queueErr = renderToStaticMarkup(
    <Board overview={{ ...overview, queueError: "Read failed" }} onRefresh={() => {}} />,
  );
  expect(queueErr.match(/role="alert"/g)).toHaveLength(1);
  expect(queueErr).toMatch(/role="alert"[^>]*>Read failed\.\s*Showing stale membership\.\s*<button[^>]*>Retry<\/button>/);
  expect(renderToStaticMarkup(<Board overview={{ ...overview, status: "offline" }} />))
    .not.toMatch(/>Retry</);
});

it("keeps selection alone in the tablist and links the selected tab to its panel", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.queues.push({ id: "b", name: "Beta" });
  overview.selectedQueueId = "b";
  overview.members = [];
  const render = () => renderToStaticMarkup(<Board overview={overview} />);
  const chrome = render().split('class="project-queues"')[1].split('role="status"')[0];
  expect(chrome).toContain('class="queue-chrome"><div role="tablist" aria-label="Project queues"');
  expect(chrome).toMatch(/aria-controls="queue-panel" aria-selected="false"[^>]*>Build[\s\S]*aria-controls="queue-panel" aria-selected="true"[^>]*>Beta<\/button>/);
  expect(render()).toContain('id="queue-panel" aria-labelledby="queue-tab-b"');
  expect(render()).not.toMatch(/queue-tools|queue-form|aria-label="(Create|Hide|Show) queue"/);
  overview.members = [{ id: "x", name: "Task", status: "pending" }];
  expect(render()).not.toContain("Finish or remove active members first");
  overview.hiddenQueues = [{ id: "duplicate", name: "Beta" }];
  expect(render()).toContain("Beta · b");
});

it.each([{ status: "offline" as const }, { queueError: "Read failed" }, { clearingId: "x" }])(
  "disables queue navigation for %o", state => {
    const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
    overview.queues.push({ id: "b", name: "Beta" });
    const html = renderToStaticMarkup(<Board overview={{ ...overview, members: [], ...state }} />);
    expect(html.match(/role="tab"[^>]*aria-disabled="true"/g)).toHaveLength(2);
    expect(html).not.toContain("queue-tools");
  },
);

it("distinguishes empty, unavailable, offline and unbound states", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.graphs = [];
  overview.queues = [];
  const render = () => renderToStaticMarkup(<Board overview={overview} />);
  expect(render()).toContain("No pending, running, or failed specs.");
  expect(render()).not.toContain('aria-label="Create queue"');
  expect(render()).not.toContain('aria-label="Hide queue"');
  overview.specsUnavailable = true;
  expect(render()).toContain("Backlog unavailable");
  overview.specsUnavailable = false;
  expect(render()).toMatch(/No graphs.*No queues in this project/);
  overview.queues = [{ id: "q", name: "Build" }];
  overview.members = [];
  expect(render()).toContain("Queue empty. Choose enqueue beside a backlog spec.");
  overview.graphsUnavailable = true;
  overview.queueError = "Unavailable";
  expect(render()).toMatch(/Graphs unavailable.*Unavailable/);
  expect(render()).not.toContain("Queue empty");
  overview.status = "offline";
  expect(render()).toContain("Canopy daemon unreachable");
});

it("keeps confirmed order during writes, refusal and failed refresh, scoped to queue", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.queues = [{ id: "q", name: "Build" }];
  overview.members = ["First", "Second"].map(name => ({ id: name, name, status: "pending" }));
  const update = { queueId: "q", projectHash: "hash", specId: "Second", requestId: "1", pending: true };
  const render = (snapshot: ProjectOverviewSnapshot, error?: string) =>
    renderToStaticMarkup(<Board overview={snapshot} onChange={() => {}}
      update={{ ...update, pending: !error, error }} />);
  expect(render(overview)).toMatch(/Updating queue.*aria-busy="true".*>First<.*>Second</);
  expect(render(overview)).not.toContain('aria-disabled="false"');
  const refused = render(overview, "Refused");
  expect(refused).toMatch(/aria-busy="false".*>First<.*>Second</);
  expect(refused).not.toMatch(/Refused|role="alert"|Updating queue|at position/);
  const settled = renderToStaticMarkup(<Board overview={overview} update={{ ...update, pending: false }} />);
  expect(settled).not.toContain("Second at position 2");
  expect(settled).not.toMatch(/at position/);
  const failed = { ...overview, members: undefined, queueError: "Read failed" };
  const stale = retainConfirmed(overview, failed);
  expect(render(stale, "Refused")).not.toContain("Refused");
  expect(render(stale, "Refused")).toMatch(/role="alert".*Read failed.*stale membership.*>First<.*>Second</);
  expect(render(stale, "Refused")).not.toContain('aria-disabled="false"');
  expect(retainConfirmed(overview, { ...failed, queues: [{ id: "other", name: "Other" }] }).members).toBeUndefined();
});

it("uses the same disambiguated labels for visible tabs; Backlog enqueues to selected tab", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.queues = [{ id: "abcdefgh-1", name: "Shared" }, { id: "ijklmnop-2", name: "Shared" }];
  overview.selectedQueueId = "ijklmnop-2";
  overview.members = [];
  overview.otherQueueMemberIds = { "abcdefgh-1": [], hidden: [] };
  overview.specs = [{ id: "s", name: "Task", status: "pending" }];
  const html = renderToStaticMarkup(<Board overview={overview} />);
  expect(html).toContain('>Shared · abcdefgh</button>');
  expect(html).toContain('>Shared · ijklmnop</button>');
  expect(html).not.toMatch(/<select|Graph for /);
  expect(html).toContain('aria-label="Enqueue Task to Shared · ijklmnop"');
  expect(html).not.toContain('value="hidden"');
  expect(html).not.toContain("Queue for Task");
});

it("hides completed specs without mutating the snapshot", () => {
  const overview = overviewWithGraph({ id: "1", name: "Alpha", status: "idle", blocked: false });
  overview.graphs.push({ id: "2", name: "Zulu", status: "running", blocked: false },
    { id: "3", name: "Beta", status: "idle", blocked: true });
  overview.specs = [{ id: "a", name: "Active", status: "pending" }, { id: "f", name: "Finished", status: "completed" }];
  const html = renderToStaticMarkup(<Board overview={overview} />);
  expect(html).toContain("Expand Active");
  expect(html).not.toContain("Finished");
  expect(overview.specs).toHaveLength(2);
  const empty = renderToStaticMarkup(<Board overview={{ ...overview, specs: overview.specs.slice(1) }} />);
  expect(empty).toContain("No pending, running, or failed specs.");
  expect(empty).not.toMatch(/filter|<table/);
  expect(html).not.toContain("Add Finished");
  expect(html).not.toContain("<details");
  expect(html).not.toMatch(/<select|Graph for /);
  overview.members = [];
  expect(renderToStaticMarkup(<Board overview={overview} />))
    .toMatch(/backlog-actions"><button[^>]*class="ops-icon"[^>]*aria-label="Enqueue Active to Alpha"/);
  expect(overview.graphs[0].name).toBe("Alpha");
});

it("keeps failed members outside the list and exposes a refusal with named retry", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.queues = [{ id: "q", name: "Build" }];
  overview.members = ["First", "Finished", "Last"].map((name, i) =>
    ({ id: name, name, status: i === 1 ? "failed" : "pending" }));
  const render = () => renderToStaticMarkup(<Board overview={overview} onChange={() => {}}
    onRetry={() => {}} />);
  overview.clearingId = "Finished";
  expect(render()).toContain("Clearing finished…");
  overview.clearingId = undefined;
  overview.removalFailures = [{ id: "Finished", error: "denied", attempt: 1 }];
  const html = render();
  expect(html).toMatch(/>First<.*>Last<.*<\/ol>.*role="alert".*Finished — remove failed.*denied.*Retry removal of Finished/);
  expect(html).not.toContain("Move Finished");
});

it.each(["idle", "running", "blocked", "pause_pending", "queued"])("gates named icon controls for %s", status => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status, blocked: false });
  overview.members = [];
  overview.specs = [{ id: "s", name: "Task", status: "pending" }];
  const render = () => renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  const html = render();
  expect(html).toMatch(new RegExp(`aria-label="Start queue" aria-disabled="${status !== "idle"}"[^>]*>`));
  expect(html).toMatch(new RegExp(`aria-label="Stop queue" aria-disabled="${status === "idle"}"[^>]*>`));
  expect(html).not.toContain('aria-label="Add Task"');
  overview.graphs = [];
  expect(render()).toMatch(/No graph bound.*<h2[^>]*>Backlog.*Expand Task/);
  expect(render()).toMatch(/class="ops-icon"[^>]*aria-label="Enqueue Task to Build"[^>]*aria-disabled="false"/);
  overview.queues = [];
  overview.members = [];
  expect(render()).toMatch(/class="ops-icon"[^>]*aria-disabled="true"/);
  expect(render()).toMatch(/No visible queues/);
});

it("FIX-38: awaiting_approval disables Start and Stop and shows the park StatusPill", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "awaiting_approval", blocked: false });
  overview.members = [];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  expect(html).toMatch(/aria-label="Start queue" aria-disabled="true"/);
  expect(html).toMatch(/aria-label="Stop queue" aria-disabled="true"/);
  expect(html).toContain("pill status-awaiting_approval");
  expect(html).toMatch(/status-awaiting_approval[^>]*>awaiting_approval</);
  expect(html).toContain('aria-label="Start queue"');
  expect(html).toContain('aria-label="Stop queue"');
});

it("FIX-48: parked Queue head stays compact and approval sits under the strip", () => {
  const overview = overviewWithGraph({
    id: "g", name: "Build", status: "awaiting_approval", blocked: false,
    currentNodeName: "Ship gate",
    pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
  });
  overview.members = [
    { id: "head", name: "First", status: "running" },
    { id: "next", name: "Second", status: "pending" },
  ];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  const list = html.split("<ol ")[1].split("</ol>")[0];
  const head = list.split('data-member="head"')[1].split("</li>")[0];
  const next = list.split('data-member="next"')[1].split("</li>")[0];
  const afterStrip = html.split("</ol>")[1];
  expect(html).toContain('id="queue-panel"');
  expect(head).toMatch(/status-awaiting_approval[^>]*>awaiting_approval</);
  expect(head).toContain("Ship gate");
  expect(head).not.toContain("Approval required");
  expect(head).not.toContain("Approve");
  expect(head).not.toContain("Reject");
  expect(head).not.toContain("Ship it");
  expect(head).not.toContain("Working");
  expect(list).not.toContain("Approval required");
  expect(list).not.toContain("Ship it");
  expect(afterStrip).toContain("Approval required");
  expect(afterStrip).toContain("Approve");
  expect(afterStrip).toContain("Reject");
  expect(afterStrip).toContain("Ship it");
  expect(html).toContain("Approval required");
  expect(html).toContain("Approve");
  expect(html).toContain("Reject");
  expect(html).toContain("Ship it");
  expect(next).toMatch(/status-pending[^>]*>Waiting</);
  expect(next).not.toContain("Approval required");
  expect(html).toMatch(/aria-label="Start queue" aria-disabled="true"/);
  expect(html).toMatch(/aria-label="Stop queue" aria-disabled="true"/);
});

it("FEAT-76: running processor without park does not contain Approval required", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "running", blocked: false });
  overview.members = [{ id: "head", name: "First", status: "running" }];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  expect(html).toMatch(/status-running[^>]*>Working</);
  expect(html).not.toContain("Approval required");
});

it("FEAT-76: parked processor with missing pendingApproval shows awaiting_approval without Approval required", () => {
  const overview = overviewWithGraph({
    id: "g", name: "Build", status: "awaiting_approval", blocked: false, currentNodeName: "Ship gate",
  });
  overview.members = [{ id: "head", name: "First", status: "running" }];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  const head = html.split('data-member="head"')[1].split("</li>")[0];
  expect(head).toMatch(/status-awaiting_approval[^>]*>awaiting_approval</);
  expect(head).toContain("Ship gate");
  expect(head).not.toContain("Approval required");
  expect(head).not.toContain("Working");
  expect(html).not.toContain("Approval required");
});

it("FEAT-76: offline parked snapshot hides Approval required", () => {
  const overview = overviewWithGraph({
    id: "g", name: "Build", status: "awaiting_approval", blocked: false,
    pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
  });
  overview.status = "offline";
  overview.members = [{ id: "head", name: "First", status: "running" }];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  expect(html).not.toContain("Approval required");
  expect(html).toContain("Canopy daemon unreachable");
});

it("FEAT-76: blocked parked processor shows blocked and does not contain Approval required", () => {
  const overview = overviewWithGraph({
    id: "g", name: "Build", status: "awaiting_approval", blocked: true, blocker: "need human",
    pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
  });
  overview.members = [{ id: "head", name: "First", status: "running" }];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  const head = html.split('data-member="head"')[1].split("</li>")[0];
  expect(head).toMatch(/status-blocked[^>]*>blocked</);
  expect(head).not.toContain("Approval required");
  expect(head).not.toContain("Ship it");
  expect(html).not.toContain("Approval required");
});

it("FIX-48: queueError, graphsUnavailable, and a non-running head hide Approval required", () => {
  const parked = {
    id: "g", name: "Build", status: "awaiting_approval" as const, blocked: false,
    pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
  };
  const queueErr = overviewWithGraph(parked);
  queueErr.queueError = "Read failed";
  queueErr.members = [{ id: "head", name: "First", status: "running" }];
  expect(renderToStaticMarkup(<Board overview={queueErr} />)).not.toContain("Approval required");

  const unavailable = overviewWithGraph(parked);
  unavailable.graphsUnavailable = true;
  unavailable.members = [{ id: "head", name: "First", status: "running" }];
  expect(renderToStaticMarkup(<Board overview={unavailable} />)).not.toContain("Approval required");

  const waitingHead = overviewWithGraph(parked);
  waitingHead.members = [{ id: "head", name: "First", status: "pending" }];
  expect(renderToStaticMarkup(<Board overview={waitingHead} />)).not.toContain("Approval required");
});

it("FIX-18: Queue StatusPill keeps completed/paused/blocked labels (never coerce to failed)", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "completed", blocked: false });
  overview.members = [{ id: "w", name: "Waiter", status: "pending" }];
  const render = () => renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  expect(render()).toMatch(/pill status-completed[^>]*>completed</);
  expect(render()).not.toMatch(/<h2>Queue[\s\S]*status-failed[^>]*>failed</);
  expect(render()).toContain('aria-label="Start queue" aria-disabled="false"');
  overview.graphs[0].status = "paused";
  expect(render()).toMatch(/pill status-paused[^>]*>paused</);
  overview.graphs[0].blocked = true;
  expect(render()).toMatch(/pill status-blocked[^>]*>blocked</);
  expect(render()).not.toMatch(/pill status-blocked[^>]*>failed</);
});

it("resolves exact bindings, honors the preferred processor and falls back when a graph disappears", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.graphs.push({ id: "b", name: "Check", status: "running", queueId: "q", blocked: false });
  overview.specs = [{ id: "s", name: "Task", status: "pending" }];
  const render = () => renderToStaticMarkup(<Board overview={overview} preferredId="g"
    onChange={() => {}}/>);
  expect(render()).toMatch(/<h2>Queue.*Build.*Start queue" aria-disabled="false".*<h2[^>]*>Backlog.*Expand Task/);
  overview.graphs.shift();
  expect(render()).toMatch(/<h2>Queue.*Check.*Stop queue" aria-disabled="false".*<h2[^>]*>Backlog.*Expand Task/);
  overview.graphs[0].queueId = undefined;
  overview.graphs[0].queueName = "Primary";
  expect(render()).toMatch(/No graph bound.*Start queue" aria-disabled="true".*Stop queue" aria-disabled="true"/);
});

it("distinguishes unbound progress from offline and unavailable graphs", () => {
  const overview = overviewWithGraph({ id: "g", name: "Other", status: "running", blocked: false, queueId: "other" });
  const progress = () => renderToStaticMarkup(<GraphTab overview={overview} />).split("Run progress").pop();
  expect(progress()).toContain("Other · running");
  expect(progress()).toContain("Loading run progress…");
  expect(progress()).not.toContain("Selected graph views");
  overview.graphsUnavailable = true;
  expect(progress()).toMatch(/role="alert"[^>]*>Graphs unavailable</);
  expect(progress()).not.toContain('title="Graphs unavailable"');
  overview.status = "offline";
  expect(progress()).toMatch(/role="alert"[^>]*>Offline</);
  expect(progress()).not.toContain('title="Offline"');
});

describe("OpsBoard queue reordering", () => {
  function render(statuses: string[]) {
    const overview = overviewWithGraph({ id: "g", name: "Graph", status: "running", blocked: false });
    overview.members = statuses.map((status, i) => ({ id: String(i), name: `Spec${i}`, status }));
    return renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  }

  it("allows only the pending swap below a running head", () => {
    const html = render(["running", "pending", "pending"]);
    expect(html).toContain("Running specs cannot be reordered");
    expect(html).toContain("Cannot move past a running spec");
    expect(html).not.toContain('title="Running specs cannot be reordered"');
    expect(html).not.toContain('title="Cannot move past a running spec"');
    expect(html).toContain('data-position="0" draggable="false"');
    expect(html).toContain('data-position="1" draggable="true"');
    expect(html).toContain('data-position="2" draggable="true"');
    expect([...html.matchAll(/aria-label="Move Spec\d (?:Left|Right)" aria-disabled="(true|false)"/g)]
      .map(match => match[1])).toEqual(["true", "true", "true", "false", "false", "true"]);
  });

  it.each(["running", "paused"])("locks both sides of an interior %s member", status => {
    const html = render(["pending", status, "pending"]);
    expect(html).toContain('data-position="1" draggable="false"');
    for (const move of ["0 Right", "1 Left", "1 Right", "2 Left"]) {
      expect(html).toContain(`aria-label="Move Spec${move}" aria-disabled="true"`);
    }
  });
});

it("lists failed specs without skipped or completed specs and excludes failures from queue cards", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.specs = [
    { id: "s", name: "Deferred", code: "FIX-4", status: "skipped" },
    { id: "c", name: "Complete", status: "completed" },
    { id: "f", name: "Broken", status: "failed" },
  ];
  const render = () => renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  overview.members = [...overview.specs];
  const html = render();
  expect(html).toMatch(/<tbody>.*Broken/);
  expect(html).not.toContain("Deferred");
  expect(html).not.toContain("Complete");
  expect(html).toMatch(/aria-label="Already queued in Build"[^>]*aria-disabled="true"/);
  expect(queueList(html)).not.toContain("Broken");
  expect(html).not.toMatch(/ops-failed|Re-queue Broken|<details/);
  overview.status = "offline";
  expect(render()).toContain("Backlog unavailable");
});

describe("operator removal", () => {
  function queue(status: string) {
    const overview = overviewWithGraph({ id: "g", name: "Build", status, blocked: false });
    overview.members = ["A", "B", "C"].map(id => ({ id, name: id, status: "pending" }));
    overview.specs = [...overview.members];
    return overview;
  }

  it.each(["running", "blocked", "pausing", "pause_pending"])("protects only the active head while %s", status => {
    const overview = queue(status);
    overview.members!.unshift({ id: "done", name: "Done", status: "completed" });
    overview.graphs.push({ id: "other", name: "Other", status: "idle", blocked: false, queueId: "q" });
    const html = renderToStaticMarkup(<Board overview={overview} preferredId="other" onChange={() => {}} />);
    expect(html).not.toContain("Remove Done from queue");
    expect(html).toContain("Stop the queue before removing the first item");
    expect(html).not.toContain('title="Stop the queue before removing the first item"');
    expect(html).toContain('aria-label="Remove A from queue" aria-disabled="true"');
    for (const id of ["B", "C"]) {
      expect(html).toContain(`aria-label="Remove ${id} from queue" aria-disabled="false"`);
    }
  });

  it.each(["idle", "paused"])("allows all removals when %s and retains the backlog disclosure on refresh", status => {
    const overview = queue(status);
    const render = () => renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
    expect(render().match(/aria-label="Remove [ABC] from queue" aria-disabled="false"/g)).toHaveLength(3);
    overview.members!.splice(1, 1);
    const html = render();
    expect(html).toMatch(/>A<.*>C</);
    expect(html).not.toContain("Remove B from queue");
    expect(html).toContain('aria-label="Expand B"');
  });

  it("keeps the refused row available for retry and clears the alert while pending", () => {
    const overview = queue("running");
    const render = (pending: boolean) => renderToStaticMarkup(<Board overview={overview} onChange={() => {}}
      update={{ projectHash: "hash", queueId: "q", requestId: "r", action: "remove", specId: "B",
        pending, error: pending ? undefined : "denied" }} />);
    expect(render(false).match(/role="alert"/g)).toHaveLength(1);
    expect(render(false)).toMatch(/Could not remove B from queue\. denied.*Remove B from queue" aria-disabled="false"/);
    expect(render(true)).not.toContain("denied");
    expect(render(true)).toMatch(/Updating queue.*Remove B from queue" aria-disabled="true".*Move C Left" aria-disabled="true"/);
  });

  it("does not duplicate host-toasted start/stop errors as role=alert", () => {
    const overview = queue("pending");
    for (const action of ["start", "stop", "move"] as const) {
      const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}}
        update={{ projectHash: "hash", queueId: "q", requestId: "r", action, specId: "A",
          pending: false, error: "Refused" }} />);
      expect(html).not.toMatch(/role="alert"[^>]*>Refused/);
      expect(html).not.toContain(">Refused<");
    }
  });
});

it("keeps six views and reports missing execution graphs without falling back to the queue", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.graphs.push({ id: "other", name: "Other", status: "running", blocked: false });
  const html = renderToStaticMarkup(<PanelView overview={overview} />);
  expect([...html.matchAll(/id="workspace-([^"]+)"/g)].map(m => m[1])).toEqual([
    "dashboard", "queues", "backlog", "graph", "knowledge", "events",
  ]);
  const focus = { projectHash: "hash", graphId: "other", executionId: "old", attemptIds: ["a"] };
  const render = () => renderToStaticMarkup(<GraphTab overview={overview} graphId="g" focus={focus} />);
  expect(render()).toMatch(/aria-selected="true"[^>]*>Other<\/button>/);
  expect(render()).toContain("Other · Pinned · old");
  expect(render()).toContain("Return to live processor");
  focus.executionId = "";
  expect(render()).toContain("Other · Pinned");
  expect(render()).not.toContain("Pinned · old");
  expect(render()).not.toContain("Execution unknown");
  focus.projectHash = "different";
  expect(render()).toMatch(/aria-selected="true"[^>]*>Build<\/button>/);
  expect(render()).not.toContain("Return to live processor");
  focus.projectHash = "hash";
  overview.graphs.pop();
  expect(render()).toContain("Graph unavailable · other");
  expect(render()).toContain("other · Pinned");
  expect(render()).not.toContain("Execution unknown");
  expect(render()).not.toContain("Build · Pinned");
  expect(render()).toMatch(/Return to live processor.*Retry.*role="alert"/);
  overview.status = "offline";
  expect(render()).toMatch(/role="alert"[^>]*>Offline</);
  expect(render()).not.toContain('title="Offline"');
  expect(render()).not.toContain("Loading run progress");
});

it("orders all graphs and selects the processor independently of row defaults", () => {
  const overview = overviewWithGraph({ id: "idle", name: "Build", status: "idle", blocked: false });
  overview.graphs.push({ id: "live", name: "Other", status: "running", blocked: false });
  const render = (graphId?: string) => renderToStaticMarkup(<GraphTab overview={overview} graphId={graphId} />);
  overview.graphs.push({ id: "blocked", name: "Alpha", status: "idle", blocked: true });
  const html = render();
  expect(html).toContain('role="tablist" aria-label="Project graphs"');
  expect(html).not.toContain("<select");
  const strip = (markup: string) => markup.split('role="tabpanel"')[0];
  expect([...strip(html).matchAll(/role="tab"[^>]*>([^<]+)/g)].map(m => m[1])).toEqual(["Alpha", "Other", "Build"]);
  expect(strip(html)).toMatch(/aria-selected="true"[^>]*tabindex="0">Build/i);
  expect(html).toMatch(/Run progress.*Build/);
  expect(strip(render("live"))).toMatch(/aria-selected="true"[^>]*>Other/);
  expect(render("live")).toMatch(/Run progress.*Other/);
  const missing = render("gone");
  expect(strip(missing)).not.toContain('aria-selected="true"');
  expect(strip(missing)).toMatch(/tabindex="0">Alpha/i);
  expect(missing).toContain("Graph unavailable · gone");
  overview.graphs[1].queueId = "q";
  expect(strip(renderToStaticMarkup(<GraphTab overview={overview} preferredId="idle" />)))
    .toMatch(/aria-selected="true"[^>]*>Build/);
  overview.queues = [];
  expect(strip(render())).toMatch(/aria-selected="true"[^>]*>Alpha/);
});

it("keeps unavailable graphs out of the strip even with stale graph data", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  const render = () => renderToStaticMarkup(<GraphTab overview={overview} />);
  overview.graphsUnavailable = true;
  expect(render()).toMatch(/aria-label="Project graphs"><\/div>.*Retry.*role="alert"[^>]*>Graphs unavailable</);
  expect(render()).not.toContain('title="Graphs unavailable"');
  overview.status = "offline";
  expect(render()).toMatch(/aria-label="Project graphs"><\/div>.*role="alert"[^>]*>Offline</);
  expect(render()).not.toContain('title="Offline"');
  overview.status = "active";
  overview.graphsUnavailable = false;
  overview.graphs = [];
  expect(render()).toMatch(/No graphs.*No project graphs/);
});

it("keeps the graph tab stop by ID across reorder and recovers after removal", () => {
  const graphs = ["a", "b", "c"].map(id => ({ id, name: id, status: "idle", blocked: false }));
  expect(graphTabStop(graphs.reverse(), "a", "b")).toBe("b");
  graphs.splice(1, 1);
  expect(graphTabStop(graphs, "a", "b")).toBe("a");
  expect(graphTabStop(graphs, undefined, "b")).toBe("c");
});

it.each([
  ["ArrowLeft", 0, 2], ["ArrowRight", 2, 0], ["Home", 1, 0], ["End", 1, 2],
  ["Enter", 1, -1], [" ", 1, -1], ["Tab", 1, -1],
] as const)("moves tab focus without activating on %s", (key, index, next) => {
  const children = Array.from({ length: 3 }, () => ({ focus: vi.fn(), scrollIntoView: vi.fn() }));
  const preventDefault = vi.fn();
  moveTabFocus({ key, preventDefault, currentTarget: { parentElement: { children } } } as unknown as React.KeyboardEvent<HTMLButtonElement>, index);
  expect(preventDefault).toHaveBeenCalledTimes(next < 0 ? 0 : 1);
  children.forEach((tab, i) => {
    expect(tab.focus).toHaveBeenCalledTimes(i === next ? 1 : 0);
    expect(tab.scrollIntoView).toHaveBeenCalledTimes(i === next ? 1 : 0);
  });
});

it("renders an expanded pending spec with loading and retry states inside Backlog", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.specs = [{ id: "s", name: "Pending task", status: "pending" }];
  const render = (loading: boolean) => renderToStaticMarkup(
    <Board overview={overview} selectedSpecId="s" loading={loading} />);
  expect(render(true)).toMatch(/<tbody>.*aria-expanded="true".*Pending task.*Loading spec/);
  expect(render(false)).toMatch(/Spec unavailable.*Retry/);
  expect(render(false)).not.toContain("Run progress");
});

it("offers one graph picker and both actions inside the failed spec reader", () => {
  const overview = overviewWithGraph({ id: "a", name: "Alpha", status: "idle", blocked: false });
  overview.graphs.push({ id: "b", name: "Beta", status: "idle", blocked: false, queueId: "q" });
  overview.members = [];
  const spec = { id: "s", name: "Broken", status: "failed" };
  overview.specs = [spec];
  const detail = { ...spec, description: "", sections: [], notes: [],
    projectGraphs: overview.graphs.map(g => ({ ...g, busy: false })) };
  const html = renderToStaticMarkup(<Board overview={overview} selectedSpecId="s" detail={detail}
    onChange={() => {}} />);
  expect(html.match(/<select/g)).toHaveLength(1);
  expect(html).toMatch(/role="region".*<select.*Alpha.*Beta.*Run now.*Add to queue/);
  expect(html).not.toContain("Re-queue Broken");
  expect(html).toContain('aria-label="Enqueue Broken to Alpha"');
});

it.each([["pending", "Waiting"], ["running", "Working"]])("shows a requeued %s member in the active Queue", (status, label) => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "running", blocked: false });
  overview.specs = [{ id: "f", name: "Broken", status: "failed" }];
  overview.members = [{ ...overview.specs[0], status }];
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}} />);
  expect(html).not.toContain("Re-queue Broken");
  expect(html.split("<ol ")[1].split("</ol>")[0]).toContain(">f<");
  expect(html.split("<ol ")[1].split("</ol>")[0]).toContain(`>${label}<`);
});

function queueList(html: string) {
  expect(html).toContain('<ol aria-label="Queue"');
  return html.split("<ol ")[1].split("</ol>")[0];
}

it("links active cards in membership order with codes and the preferred running head node", () => {
  const overview = overviewWithGraph({ id: "a", name: "A", status: "running", currentNode: "Compile", blocked: false });
  overview.graphs.push({ id: "b", name: "B", queueId: "q", status: "paused", currentNode: "Review", blocked: false });
  const head = { id: "head", name: "First", status: "running" };
  const next = { id: "123456789", name: "Second", status: "pending" };
  overview.members = [{ id: "f", name: "Failed spec", status: "failed" }, head, next];
  overview.specs = [next, { ...head, code: "FIX-8" }];
  const render = (preferredId = "b") => queueList(renderToStaticMarkup(<Board overview={overview} preferredId={preferredId}/>));
  const list = render();
  expect(list.match(/<li /g)).toHaveLength(2);
  expect(list).not.toMatch(/Failed spec|Compile/);
  expect(list).toMatch(/>FIX-8<.*>Paused<.*>Review<.*<\/li>.*queue-link" aria-hidden="true".*>12345678</);
  expect(list).not.toMatch(/\d+\. (First|Second)|>(First|Second)</);
  expect(list.match(/queue-node/g)).toHaveLength(1);
  expect(render("a")).toMatch(/>Working<.*>Compile</);
  overview.graphs[1].currentNode = " ";
  expect(render()).not.toContain("queue-node");
  overview.members = [next, head];
  expect(render("a")).not.toContain("queue-node");
  overview.members = [];
  expect(render()).not.toContain("<li");
});

it("uses scrolled viewport midpoints, connector gaps and trailing space", () => {
  const cards = [{ left: -60, width: 100 }, { left: 60, width: 100 }];
  expect(queueDropTarget(0, cards)).toEqual({ gap: 1, marker: "0after" });
  for (const x of [41, 59, 109]) expect(queueDropTarget(x, cards)).toEqual({ gap: 1, marker: "1before" });
  expect(queueDropTarget(110, cards)).toEqual({ gap: 2, marker: "1after" });
  expect(queueDropTarget(200, cards)).toEqual({ gap: 2, marker: "end" });
  expect(queueDropTarget(20, [])).toEqual({ gap: 0, marker: "end" });
});

it("keeps stale cards read-only offline and omits the node for a missing processor", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "running", blocked: false,
    queueId: "other", currentNode: "Compile" });
  overview.status = "offline";
  overview.members = ["running", "pending", "pending"].map((status, i) => ({ id: String(i), name: "Spec" + i, status }));
  const html = renderToStaticMarkup(<Board overview={overview} onChange={() => {}}/>);
  expect(html).toMatch(/role="alert".*stale membership/);
  expect(renderToStaticMarkup(<Board overview={overview} onRefresh={() => {}} />))
    .toMatch(/role="alert"[^>]*>[\s\S]*<button[^>]*>Retry<\/button>/);
  const list = queueList(html);
  expect(list).toMatch(/Working.*Waiting.*Waiting/);
  expect(list).not.toMatch(/queue-node|Compile|draggable="true"|aria-disabled="false"/);
});

it("uses the resolved step in the running card and tooltip and hides unresolved IDs", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "running",
    currentNode: id, currentNodeName: "Implement", blocked: false });
  overview.members = [{ id: "s", name: "First", status: "running" }];
  overview.specs = [{ ...overview.members[0], code: "FIX-8" }];
  const render = () => renderToStaticMarkup(<Board overview={overview} />);
  const html = render();
  expect(html).toContain("Build · Implement");
  expect(html).not.toContain('title="Build · Implement"');
  expect(html).not.toContain(id);
  expect(queueList(html)).toMatch(/>FIX-8<[\s\S]*queue-node"[^>]*>Implement</);
  expect(queueList(html)).toContain("Implement");
  expect(queueList(html)).not.toContain('title="Implement"');
  expect(queueList(html)).not.toContain("1. First");
  overview.graphs[0].currentNodeName = "Feedback";
  expect(queueList(render())).toContain(">Feedback<");
  for (const name of [undefined, null, id]) {
    overview.graphs[0].currentNodeName = name;
    expect(render()).not.toContain(id);
    expect(render()).not.toContain("queue-node");
  }
});

it("shows only the selected processor and guards the head and whole queue across bindings", () => {
  const overview = overviewWithGraph({ id: "first", name: "First processor", status: "running", blocked: false });
  // Keep queue tab labels distinct from graph processor names (FEAT-62 same-named is for Add, not strip chrome).
  overview.queues = [{ id: "q", name: "Primary" }, { id: "b", name: "Beta" }];
  overview.selectedQueueId = "b";
  overview.graphs.push({ id: "second", name: "Second processor", queueId: "b", status: "idle", blocked: false });
  overview.members = [{ id: "x", name: "B only", status: "pending" }];
  const render = () => renderToStaticMarkup(<Board overview={overview} preferredId="first" onChange={() => {}} />);
  expect(render()).toMatch(/Second processor.*aria-selected="true"[^>]*>Beta.*B only/);
  expect(render()).not.toContain("First processor");
  expect(queueProcessor(overview, "first")?.id).toBe("second");
  expect(queueRemovalBlockReason(overview, "x")).toBeUndefined();
  overview.graphs.push({ id: "third", name: "Extra", queueId: "b", status: "running", blocked: false });
  expect(queueRemovalBlockReason(overview, "x")).toMatch(/Stop/);
  overview.members = [];
  expect(management(overview)).toContain("Stop all queue processors first");
  const failed = { ...overview, selectedQueueId: "q", members: undefined, queueError: "offline" };
  expect(retainConfirmed(overview, failed).members).toBeUndefined();
});

function management(overview: ProjectOverviewSnapshot, busy = false, loading = false) {
  return renderToStaticMarkup(<QueueManagementTab active overview={overview} busy={busy}
    loading={loading} onPending={vi.fn()} />);
}

describe("FEAT-61 QueueTabs activeCount + processor status", () => {
  function tabMarkup(html: string, queueId: string) {
    const match = html.match(new RegExp(`<button role="tab" id="queue-tab-${queueId}"[\\s\\S]*?</button>`));
    return match?.[0] ?? "";
  }

  it("shows active counts including 0 and omits invented zeros", () => {
    const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
    overview.queues = [
      { id: "q", name: "Build", activeCount: 3 },
      { id: "b", name: "Beta", activeCount: 0 },
      { id: "c", name: "Gamma" },
    ];
    overview.selectedQueueId = "q";
    overview.members = [];
    overview.graphs = [
      { id: "g", name: "Build", status: "idle", blocked: false, queueId: "q" },
      { id: "gb", name: "Beta", status: "idle", blocked: false, queueId: "b" },
    ];
    const html = renderToStaticMarkup(<Board overview={overview} />);
    const build = tabMarkup(html, "q");
    const beta = tabMarkup(html, "b");
    const gamma = tabMarkup(html, "c");
    expect(build).toContain('class="tab-count">3</span>');
    expect(build).toMatch(/aria-label="Build, 3 in queue"/);
    expect(beta).toContain('class="tab-count">0</span>');
    expect(beta).toMatch(/aria-label="Beta, 0 in queue"/);
    expect(gamma).not.toContain("tab-count");
    expect(gamma).not.toMatch(/>0</);
    expect(gamma).toMatch(/aria-label="Gamma"/);
    expect(build).not.toContain("queue-tab-status");
    expect(beta).not.toContain("queue-tab-status");
  });

  it("shows blocked, paused, and running icons from each tab's own processor", () => {
    const overview = overviewWithGraph({ id: "g", name: "Build", status: "running", blocked: false });
    overview.queues = [
      { id: "q", name: "Build", activeCount: 1 },
      { id: "b", name: "Beta", activeCount: 2 },
      { id: "p", name: "PausedQ", activeCount: 1 },
      { id: "x", name: "BlockedQ", activeCount: 1 },
    ];
    overview.selectedQueueId = "q";
    overview.graphs = [
      { id: "idle-preferred", name: "PreferredIdle", status: "idle", blocked: false, queueId: "b" },
      { id: "running-b", name: "BetaRun", status: "running", blocked: false, queueId: "b" },
      { id: "g", name: "Build", status: "idle", blocked: false, queueId: "q" },
      { id: "gp", name: "PauseGraph", status: "paused", blocked: false, queueId: "p" },
      { id: "gx", name: "BlockGraph", status: "running", blocked: true, queueId: "x" },
    ];
    // preferredId would select idle for Start/Stop on selected queue; tabs must ignore it.
    const html = renderToStaticMarkup(<Board overview={overview} preferredId="idle-preferred" />);
    const build = tabMarkup(html, "q");
    const beta = tabMarkup(html, "b");
    const paused = tabMarkup(html, "p");
    const blocked = tabMarkup(html, "x");
    expect(build).not.toContain("queue-tab-status");
    expect(build).toMatch(/aria-label="Build, 1 in queue"/);
    expect(beta).toContain('class="queue-tab-status status-running"');
    expect(beta).toMatch(/aria-label="Beta, 2 in queue, running"/);
    expect(beta).toContain('d="M6 4v16l13-8Z"');
    expect(paused).toContain('class="queue-tab-status status-paused"');
    expect(paused).toMatch(/aria-label="PausedQ, 1 in queue, paused"/);
    expect(blocked).toContain('class="queue-tab-status status-blocked"');
    expect(blocked).toMatch(/aria-label="BlockedQ, 1 in queue, blocked"/);
    // Unselected Beta uses orderedGraphs[0] (running), not preferredId idle.
    expect(beta).not.toMatch(/status-paused|status-blocked/);
  });

  it("FEAT-76: parked tab uses awaiting_approval icon, orange class, and a11y label", () => {
    const overview = overviewWithGraph({ id: "g", name: "Build", status: "awaiting_approval", blocked: false });
    overview.queues = [
      { id: "q", name: "Build", activeCount: 1 },
      { id: "p", name: "Homelab specs", activeCount: 1 },
    ];
    overview.selectedQueueId = "q";
    overview.graphs = [
      { id: "g", name: "Build", status: "idle", blocked: false, queueId: "q" },
      { id: "gp", name: "Homelab Spec Loop", status: "awaiting_approval", blocked: false, queueId: "p" },
    ];
    const html = renderToStaticMarkup(<Board overview={overview} />);
    const parked = tabMarkup(html, "p");
    expect(parked).toContain('class="queue-tab-status status-awaiting_approval"');
    expect(parked).toMatch(/aria-label="Homelab specs, 1 in queue, awaiting_approval"/);
    expect(parked).toContain('d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 12l3 3 5-6"');
    expect(parked).not.toContain('d="M6 4v16l13-8Z"');
    expect(html).not.toContain("Approval required");
  });
});

it("labels duplicate visible and hidden queues and describes each blocked row", () => {
  const overview = overviewWithGraph({ id: "g", name: "Build", status: "idle", blocked: false });
  overview.members = [{ id: "x", name: "Task", status: "pending" }];
  overview.queues.push({ id: "b", name: "Other", hideBlockReason: "Refresh to check queue status" });
  overview.hiddenQueues = [{ id: "123456789", name: "Primary" }];
  const html = management(overview);
  expect(html).toMatch(/Create queue.*Visible queues.*aria-current="true".*Build.*Selected/);
  expect(html).toMatch(/aria-describedby="hide-reason-q".*Finish or remove active members first/);
  expect(html).toMatch(/Select.*aria-describedby="hide-reason-b".*Refresh to check queue status/);
  expect(html).toMatch(/Hidden queues.*Primary.*aria-label="Show queue"/);
  expect(html).not.toMatch(/queue-strip|backlog-tab/);
  for (const blocked of [management(overview, true), management({ ...overview, status: "offline" }),
    management({ ...overview, queueError: "Unavailable" })]) {
    expect(blocked.match(/<button[^>]*disabled="" aria-disabled="true"/g)).toHaveLength(5);
  }
  overview.queues = [];
  overview.hiddenQueues = [];
  expect(management(overview)).toMatch(/No visible queues\..*No hidden queues\./);
  expect(management(overview, false, true)).toContain("Loading queues");
  expect(management({ ...overview, status: "offline" })).not.toContain("No hidden queues.");
});
