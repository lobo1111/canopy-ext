import { Icon } from "./OpsIcon";
import { canMoveToGap, dropIntent, queueDragFingerprint } from "@shared/queueDrop";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { queueDestination, type SpecActions } from "./specActions";
import { QueueTabs } from "./QueueTabs";
import { selectedQueue, queueProcessor, queueRemovalBlockReason, processorBusy, queueStopDisabled, effectiveGraphStatus, isAwaitingApprovalGraphStatus, isTerminalSpec, type CleanupRetry, type ProjectOverviewSnapshot,
  type ExtToWebviewMessage, type ProjectQueueRequest, type QueueRequest, type QueueUpdate } from "@shared/protocol";
import { Tooltip } from "../Tooltip";
import { SectionCard, StatusPill } from "./primitives";
import { GraphApprovalPanel } from "./RunProgress";
import { postMessage } from "../../vscodeApi";

type MoveSource = { action: "move" | "add"; specId: string };
type DragState = { source: MoveSource; fingerprint: string };

// Viewport coordinates keep gaps stable when the strip scrolls.
export function queueDropTarget(x: number, cards: readonly Pick<DOMRect, "left" | "width">[]) {
  for (const [i, card] of cards.entries()) {
    if (x < card.left + card.width / 2) return { gap: i, marker: i + "before" };
    if (x < card.left + card.width) return { gap: i + 1, marker: i + "after" };
  }
  return { gap: cards.length, marker: "end" };
}

interface Props {
  switching?: boolean;
  onPending?: (request: ProjectQueueRequest) => void;
  actions?: SpecActions;
  backlog: React.ReactNode;
  overview: ProjectOverviewSnapshot;
  update?: QueueUpdate;
  onRetry?: (retry: CleanupRetry) => void;
  onRefresh?: () => void;
  onChange?: (change: QueueRequest) => void;
  preferredId?: string;
}

export function OpsBoard({ switching = false, onPending, actions, backlog, overview, update, onChange, onRetry, onRefresh, preferredId }: Props) {
  const { projectHash, graphs, members: confirmed, queueError } = overview;
  const queue = selectedQueue(overview);
  const members = switching ? undefined : confirmed;
  const offline = overview.status === "offline";
  const result = update && update.projectHash === projectHash && update.queueId === queue?.id
    ? update : undefined;
  const busy = Boolean(switching || (update?.projectHash === projectHash && update.pending) || overview.clearingId);
  const rawIds = members?.map(m => m.id) ?? [];
  const active = members?.filter(m => !isTerminalSpec(m.status));
  const codes = new Map(overview.specs.map(spec => [spec.id, spec.code]));
  const processor = switching ? undefined : queueProcessor(overview, preferredId);
  const current = processor?.currentNode?.trim();
  // Older snapshots can carry a plain step label without a resolution result.
  const label = processor?.currentNodeName === undefined
    ? current && /^\p{Lu}\p{L}+(?: +\p{L}+)*$/u.test(current) ? current : undefined
    : processor.currentNodeName?.trim();
  const step = label && !/^(?:[a-f\d-]{32,}|(?=.*\d)[a-f\d-]{8,})$/i.test(label)
    ? label : undefined;
  const processorParked = !!processor && isAwaitingApprovalGraphStatus(processor.status) && processor.blocked !== true;
  const parkedNode = processorParked ? processor?.pendingApproval?.nodeName?.trim() : undefined;
  const snapshotReady = !switching && !offline && !queueError && !overview.graphsUnavailable;
  const showApproval = processorParked && snapshotReady && !!processor?.pendingApproval;
  const [approvalComment, setApprovalComment] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const approvalRequest = useRef<string>();
  const approvalShown = useRef(false);
  const parkKey = processor?.pendingApproval
    ? JSON.stringify([processor.pendingApproval.runId, processor.pendingApproval.nodeId, processor.id])
    : undefined;
  const previousPark = useRef(parkKey);
  const writable = Boolean(queue && members && !queueError && !busy && !offline && onChange);
  const ids = active?.map(m => m.id) ?? [];
  const controlOrigin = useRef(false);
  const drag = useRef<DragState>();
  const backlogControl = useRef(false);
  const [hoverTab, setHoverTab] = useState<string>();
  const append = useMemo(() => queueDestination(overview, update, onChange), [overview, update, onChange]);
  const [marker, setMarker] = useState<string>();
  const position = result?.specId ? ids.indexOf(result.specId) : -1;
  const fingerprint = queueDragFingerprint(overview);

  const pane = useRef<HTMLDivElement>(null);
  const focused = useRef<{ button: HTMLButtonElement; order: string[]; id: string }>();
  useEffect(() => {
    if (previousPark.current !== parkKey) {
      setApprovalComment("");
      previousPark.current = parkKey;
    }
  }, [parkKey]);
  useEffect(() => {
    const receive = (event: MessageEvent<ExtToWebviewMessage>) => {
      const message = event.data;
      if (!message || message.type !== "graphApprovalResult" ||
          message.projectHash !== projectHash || message.graphId !== processor?.id ||
          message.requestId !== approvalRequest.current) return;
      approvalRequest.current = undefined;
      setApprovalBusy(false);
      if (!message.error) {
        setApprovalComment("");
        postMessage({ type: "refreshOverview", projectHash });
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [projectHash, processor?.id]);
  useEffect(() => {
    if (approvalShown.current && !showApproval) {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest?.(".graph-approval")) {
        const heading = pane.current?.querySelector("h2");
        if (heading) {
          heading.tabIndex = -1;
          heading.focus();
        }
      }
    }
    approvalShown.current = showApproval;
  }, [showApproval]);
  function decideApproval(decision: "approve" | "reject") {
    if (!processor || approvalBusy || approvalRequest.current) return;
    const requestId = crypto.randomUUID();
    approvalRequest.current = requestId;
    setApprovalBusy(true);
    const trimmed = approvalComment.trim();
    postMessage({
      type: "graphApproval",
      projectHash,
      graphId: processor.id,
      decision,
      requestId,
      ...(trimmed ? { comment: trimmed } : {}),
    });
  }
  useEffect(() => {
    const previous = focused.current;
    if (!previous || previous.button.isConnected) return;
    focused.current = undefined;
    if (document.activeElement !== document.body || !pane.current) return;
    const { order, id } = previous;
    const index = order.indexOf(id);
    const nearest = [...order.slice(index + 1), ...order.slice(0, index).reverse()]
      .find(key => ids.includes(key));
    const row = pane.current.querySelector(`[data-position="${ids.indexOf(nearest ?? "")}"]`);
    const target = row?.querySelector<HTMLButtonElement>('button[aria-disabled="false"]') ??
      row?.querySelector("button") ?? pane.current.querySelector("h2");
    if (target) {
      if (target.tagName === "H2") target.tabIndex = -1;
      target.focus();
    }
  }, [members]);

  const moveFocus = useRef<HTMLButtonElement>();
  useEffect(() => {
    const button = moveFocus.current;
    if (!button || busy) return;
    moveFocus.current = undefined;
    if (document.activeElement !== button) return;
    button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (button.getAttribute("aria-disabled") === "true") {
      button.parentElement?.querySelector<HTMLButtonElement>('button[data-move][aria-disabled="false"]')?.focus();
    }
  }, [busy, members]);

  function submit(source: MoveSource, gap: number) {
    if (!writable || !queue) return;
    const intent = dropIntent(active ?? [], source, gap, rawIds);
    if (intent) onChange?.({ ...intent, projectHash, queueId: queue.id, requestId: crypto.randomUUID() });
  }

  function clear() {
    drag.current = undefined;
    setHoverTab(undefined);
    setMarker(undefined);
  }

  function dragAlive(): DragState | undefined {
    const current = drag.current;
    if (!writable || !current || current.fingerprint !== fingerprint) {
      clear();
      return;
    }
    return current;
  }

  function draggable(source: MoveSource, enabled: boolean) {
    return {
      draggable: enabled,
      onPointerDown(event: React.PointerEvent) {
        controlOrigin.current = !!(event.target as Element).closest("button");
      },
      onDragStart(event: DragEvent) {
        if (!enabled || controlOrigin.current) return event.preventDefault();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-canopy-spec", source.specId);
        drag.current = { source, fingerprint };
      },
      onDragEnd: clear,
    };
  }

  function target(event: DragEvent, drop = false) {
    const current = dragAlive();
    if (!current) return;
    const cards = Array.from(event.currentTarget.querySelectorAll("[data-position]"),
      card => card.getBoundingClientRect());
    const { gap, marker } = queueDropTarget(event.clientX, cards);
    if (drop) clear();
    if (!dropIntent(active ?? [], current.source, gap, rawIds)) {
      setMarker(undefined);
      return;
    }
    event.preventDefault();
    if (drop) {
      submit(current.source, gap);
    } else {
      setMarker(marker);
    }
  }

  useEffect(() => {
    if (!writable) return clear();
    const current = drag.current;
    if (current && current.fingerprint !== fingerprint) clear();
  }, [fingerprint, writable]);

  return <div className="ops-board" onMouseDownCapture={event => {
    backlogControl.current = !!(event.target as Element).closest(".backlog-tab :is(select, button)");
  }} onClickCapture={event => {
    if (switching && (event.target as Element).closest(".backlog-tab")) event.stopPropagation();
  }} onDragEnd={clear} onDragStart={event => {
    const row = (event.target as Element).closest<HTMLElement>("tr[draggable=true]");
    const specId = row?.dataset.spec;
    if (!specId) return;
    if (!writable || backlogControl.current || (event.target as Element).closest("select, button")) return event.preventDefault();
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("application/x-canopy-spec", specId);
    drag.current = { source: { action: "add", specId }, fingerprint };
  }}>
    <div className="ops-target" ref={pane}
      onFocus={event => {
        const button = event.target;
        if (!(button instanceof HTMLButtonElement)) return;
        const id = button.closest<HTMLElement>("[data-member]")?.dataset.member;
        if (id) focused.current = { button, id, order: rawIds };
      }}
      onBlur={event => {
        if (event.relatedTarget || event.target.isConnected) focused.current = undefined;
      }}>
      <SectionCard title="Queue" action={switching ? null : <div className="ops-controls">
        {processor ? <>
          <Tooltip content={[processor.name, step, processor.blocker].filter(Boolean).join(" · ")}>
            <span className="ops-name">{processor.name}</span>
          </Tooltip>
          <StatusPill status={effectiveGraphStatus(processor.status, processor.blocked)}/>
        </> : <span>{overview.graphsUnavailable ? "Graphs unavailable" : !graphs.length ?
          "No graphs · No graph bound to this queue" : "No graph bound to this queue"}</span>}
        {(["start", "stop"] as const).map(action => {
          const label = action === "start" ? "Start queue" : "Stop queue";
          const disabled = !processor || !queue || !!queueError || offline || busy || !onChange ||
            (action === "start" ? processorBusy(processor) : queueStopDisabled(processor));
          return <Tooltip key={action} content={label}>
            <button type="button" className="ops-icon" aria-label={label}
              aria-disabled={disabled} onClick={() => {
                if (disabled || !processor) return;
                onChange?.({ projectHash, queueId: queue.id, requestId: crypto.randomUUID(),
                  action, graphId: processor.id, preferredId });
              }}><Icon name={action}/></button>
          </Tooltip>;
        })}
      </div>}>
        <QueueTabs overview={overview} busy={busy} onPending={onPending} update={update}
          hoverTab={hoverTab} onHover={setHoverTab} dropTarget={(event, queueId, drop) => {
            const current = dragAlive();
            if (!actions || !current || current.source.action !== "add" ||
                !event.dataTransfer.types.includes("application/x-canopy-spec") ||
                (drop && event.dataTransfer.getData("application/x-canopy-spec") !== current.source.specId)) return;
            const target = append(current.source.specId, actions, queueId);
            if (target.disabled && !target.queued) return;
            event.preventDefault();
            if (drop) clear();
            else setHoverTab(queueId);
            return target;
          }}/>
        <div className="queue-notices">
          {offline && <div role="alert">Canopy daemon unreachable.
            {onRefresh && <button type="button" className="btn secondary" onClick={onRefresh}>Retry</button>}
            {members && " Showing stale membership."}</div>}
          {!offline && queueError && <div role="alert">{queueError}. {members && "Showing stale membership."}
            {onRefresh && <button type="button" className="btn secondary" onClick={onRefresh}>Retry</button>}
          </div>}
          {!queueError && !offline && !queue && <p>No queues in this project</p>}
          {result?.action === "remove" && result.error && <div role="alert">
            Could not remove {active?.[position]?.name ?? result.specId} from queue. {result.error}
          </div>}
          <div role="status">{overview.clearingId ? "Clearing finished…" : busy ? "Updating queue…" : null}</div>
        </div>
        {queue && <div role="tabpanel" id="queue-panel" aria-labelledby={"queue-tab-" + queue.id} aria-busy={busy}>
        {active && <div className="queue-strip"
          onDragOver={event => target(event)}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setMarker(undefined);
            }
          }} onDrop={event => target(event, true)}>
          {!active.length && !queueError && !offline && <p className={marker === "end" ? "insert-end" : ""}>
            Queue empty. Choose enqueue beside a backlog spec.
          </p>}
          <ol aria-label="Queue" aria-busy={busy}>
            {active.map((member, i) => {
              const source = { action: "move", specId: member.id } as const;
              const node = i === 0 && member.status === "running" && (parkedNode || step);
              const removeLabel = `Remove ${member.name} from queue`;
              const reason = queueRemovalBlockReason(overview, member.id);
              const removeDisabled = !writable || !!reason;
              const insertion = marker === "end" && i === active.length - 1 ? "insert-end"
                : marker === i + "before" ? "insert-before"
                : marker === i + "after" ? "insert-after" : undefined;
              const effective = processor
                ? effectiveGraphStatus(processor.status, processor.blocked)
                : undefined;
              const processorProblem = !!processor &&
                (processor.blocked === true || /^(blocked|failed)$/i.test(effective ?? ""));
              const isActiveHead = i === 0 && member.status === "running";
              const problem = (processorProblem && isActiveHead) || member.status === "failed";
              const problemHead = problem && processorProblem && isActiveHead && effective;
              const parkedHead = processorParked && isActiveHead && !problemHead;
              const pillStatus = problemHead ? effective : parkedHead ? "awaiting_approval" : member.status;
              const pillLabel = problemHead ? effective
                : parkedHead ? "awaiting_approval"
                : member.status === "running"
                  ? (processor?.status === "paused" && !processorProblem ? "Paused" : "Working")
                  : member.status === "pending" ? "Waiting" : member.status;
              return <li key={member.id} data-member={member.id} data-position={i} {...draggable(source, writable && member.status === "pending")}
                className={[insertion, problem && "problem"].filter(Boolean).join(" ") || undefined}>
                {i > 0 && <span className="queue-link" aria-hidden="true"/>}
                <div className="queue-meta">
                  <code className="ops-name">{codes.get(member.id)?.trim() || member.id.slice(0, 8)}</code>
                  <StatusPill status={pillStatus}>{pillLabel}</StatusPill>
                </div>
                {node && <Tooltip content={node}>
                  <span className="ops-name queue-node">{node}</span>
                </Tooltip>}
                {showApproval && isActiveHead && processor?.pendingApproval ? <GraphApprovalPanel
                  pending={processor.pendingApproval}
                  comment={approvalComment}
                  busy={approvalBusy}
                  onComment={setApprovalComment}
                  onDecide={decideApproval}
                /> : null}
                <div className="queue-actions">
                  {["Left", "Right"].map((direction, d) => {
                    const gap = d ? i + 2 : i - 1;
                    const disabled = !writable || !canMoveToGap(active, i, gap);
                    const label = `Move ${member.name} ${direction}`;
                    const neighbor = active[d ? i + 1 : i - 1];
                    const tip = member.status === "running" ? "Running specs cannot be reordered"
                      : member.status !== "pending" ? "Only pending specs can be reordered"
                      : neighbor?.status === "running" ? "Cannot move past a running spec"
                      : neighbor && neighbor.status !== "pending" ? "Only pending specs can be reordered"
                      : !neighbor ? `Already at the ${d ? "end" : "start"} of the queue` : label;
                    return <Tooltip key={direction} content={tip}>
                      <button type="button" data-move className="ops-icon"
                        aria-label={label} aria-disabled={disabled}
                        onClick={event => {
                          if (disabled) return;
                          moveFocus.current = event.currentTarget;
                          submit(source, gap);
                        }}><Icon name={d ? "right" : "left"}/></button>
                    </Tooltip>;
                  })}
                  <Tooltip content={reason ?? removeLabel} id={reason ? "queue-remove-reason" : undefined}>
                    <button type="button" className="ops-icon"
                      aria-label={removeLabel} aria-disabled={removeDisabled}
                      onClick={() => {
                        if (removeDisabled) return;
                        onChange?.({ action: "remove", projectHash, queueId: queue.id, specId: member.id,
                          expected: rawIds, requestId: crypto.randomUUID() });
                      }}><Icon name="remove"/></button>
                  </Tooltip>
                </div>
              </li>;
            })}
          </ol>
        </div>}
        <div className="queue-notices">
          {overview.removalFailures?.map(({ id, error, attempt }) => {
            const member = members?.find(m => m.id === id && isTerminalSpec(m.status));
            return member && <div key={id} data-member={id} className="ops-failure">
              <div role="alert" key={attempt}>{member.name} · Finished — remove failed. {error}</div>
              <Tooltip content={`Retry removal of ${member.name}`}>
                <button type="button" className="ops-icon" aria-label={`Retry removal of ${member.name}`}
                  aria-disabled={!writable || !onRetry} onClick={() => {
                    if (writable) onRetry?.({ projectHash, queueId: queue.id, specId: id });
                  }}><Icon name="retry"/></button>
              </Tooltip>
            </div>;
          })}
        </div>
      </div>}
      </SectionCard>
    </div>
    {backlog}
  </div>;
}
