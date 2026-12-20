import { describe, expect, it } from "vitest";
import {
  pairGraphQueue,
  usableProjectLocalBind,
  type QueueClaimContext,
  type QueueIdentityGraph,
} from "../../src/services/projectQueueIdentity";

function ctx(partial: {
  queues: QueueClaimContext["queues"];
  allGraphs: readonly QueueIdentityGraph[];
  optedIn?: string[];
  hidden?: string[];
  tracked?: QueueClaimContext["tracked"];
}): QueueClaimContext {
  const tracked = partial.tracked ?? [{ workdir_hash: "p", path: "/p" }];
  return {
    projectHash: "p",
    projectPath: "/p",
    queues: partial.queues,
    allGraphs: partial.allGraphs,
    scopedGraphIds: new Set(partial.allGraphs.filter(graph => graph.workdir === "/p" || !graph.workdir).map(graph => graph.id).filter((id): id is string => Boolean(id))),
    tracked,
    optedInFor: (hash) => hash === "p" ? (partial.optedIn ?? partial.queues.map(queue => queue.id)) : [],
    hiddenFor: (hash) => hash === "p" ? (partial.hidden ?? []) : [],
  };
}

describe("pairGraphQueue FIX-47", () => {
  it("keeps idle FIX-33 preference for a unique exclusive same-named queue", () => {
    const graph = {
      id: "g",
      name: "Feature to VSIX",
      status: "idle",
      workdir: "/p",
      queue: { id: "alpha", name: "Alpha" },
    };
    const pairing = pairGraphQueue(ctx({
      queues: [
        { id: "alpha", name: "Alpha" },
        { id: "named", name: "Feature to VSIX" },
      ],
      allGraphs: [graph],
    }), {
      name: graph.name,
      queueId: "alpha",
      queueName: "Alpha",
      status: "idle",
    });
    expect(pairing).toMatchObject({
      queueId: "named",
      queueName: "Feature to VSIX",
      queueIdInferred: true,
    });
  });

  it("returns the usable bind for a busy graph even when a same-named queue exists", () => {
    const graph = {
      id: "g",
      name: "Feature to VSIX",
      status: "running",
      workdir: "/p",
      queue: { id: "alpha", name: "Alpha" },
    };
    const pairing = pairGraphQueue(ctx({
      queues: [
        { id: "alpha", name: "Alpha" },
        { id: "named", name: "Feature to VSIX" },
      ],
      allGraphs: [graph],
    }), {
      name: graph.name,
      queueId: "alpha",
      queueName: "Alpha",
      status: "running",
    });
    expect(pairing).toEqual({
      queueId: "alpha",
      queueName: "Alpha",
      queueIdInferred: false,
    });
  });

  it("treats paused as busy pairing", () => {
    const pairing = pairGraphQueue(ctx({
      queues: [
        { id: "alpha", name: "Alpha" },
        { id: "named", name: "Feature to VSIX" },
      ],
      allGraphs: [{
        id: "g",
        name: "Feature to VSIX",
        workdir: "/p",
        queue: { id: "alpha", name: "Alpha" },
      }],
    }), {
      name: "Feature to VSIX",
      queueId: "alpha",
      status: "paused",
    });
    expect(pairing.queueId).toBe("alpha");
    expect(pairing.queueIdInferred).toBe(false);
  });

  it("omitted status keeps idle FIX-33 pairing", () => {
    const pairing = pairGraphQueue(ctx({
      queues: [
        { id: "alpha", name: "Alpha" },
        { id: "named", name: "Feature to VSIX" },
      ],
      allGraphs: [{
        id: "g",
        name: "Feature to VSIX",
        workdir: "/p",
        queue: { id: "alpha", name: "Alpha" },
      }],
    }), {
      name: "Feature to VSIX",
      queueId: "alpha",
    });
    expect(pairing.queueId).toBe("named");
    expect(pairing.queueIdInferred).toBe(true);
  });

  it("does not treat a hidden bind as usable", () => {
    const graph = {
      id: "g",
      name: "Homelab Spec Loop",
      workdir: "/p",
      queue: { id: "homelab-specs", name: "Homelab specs" },
    };
    expect(usableProjectLocalBind(ctx({
      queues: [{ id: "homelab-specs", name: "Homelab specs" }],
      allGraphs: [graph],
      hidden: ["homelab-specs"],
    }), graph)).toBeUndefined();
  });
});
