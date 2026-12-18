import { moveTabFocus } from "./tabNavigation";
import { queueLabel, type queueDestination } from "./specActions";
import { Icon } from "./OpsIcon";
import { useEffect, useRef, useState } from "react";
import {
  queueBoundProcessor,
  queueTabProcessorStatus,
  selectedQueue,
  type ProjectOverviewSnapshot,
  type QueueUpdate,
  type ProjectQueueRequest,
  type QueueTabProcessorStatus,
} from "@shared/protocol";
import { useExtensionMessage } from "../../hooks/useExtensionMessage";
import { notifyUser, postMessage } from "../../vscodeApi";
import { Tooltip } from "../Tooltip";

function tabA11yLabel(label: string, activeCount?: number, status?: QueueTabProcessorStatus) {
  const parts = [label];
  if (typeof activeCount === "number") parts.push(`${activeCount} in queue`);
  if (status) parts.push(status);
  return parts.join(", ");
}

export function QueueTabs({ overview, busy, onPending, update, hoverTab, onHover, dropTarget }: {
  update?: QueueUpdate;
  hoverTab?: string;
  onHover: (id?: string) => void;
  dropTarget: (event: React.DragEvent, queueId: string, drop: boolean) =>
    ReturnType<ReturnType<typeof queueDestination>> | undefined;
  overview: ProjectOverviewSnapshot;
  busy: boolean;
  onPending?: (request: ProjectQueueRequest) => void;
}) {
  const { queues, projectHash } = overview;
  const queue = selectedQueue(overview);
  const allQueues = [...queues, ...overview.hiddenQueues];
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [focus, setFocus] = useState(queue?.id);
  const pending = useRef<ProjectQueueRequest>();
  const dropped = useRef<{ requestId: string; queueId: string; label: string }>();
  const [dropNotice, setDropNotice] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const disabled = busy || !!overview.queueError || overview.status === "offline";
  useEffect(() => {
    setFocus(queue?.id);
  }, [queue?.id]);

  useExtensionMessage(message => {
    if (message.type !== "projectQueueResult" || !pending.current ||
        message.request.projectHash !== projectHash || message.request.requestId !== pending.current.requestId) return;
    pending.current = undefined;
    if (message.error) {
      setNotice("");
      setError(message.error);
      return;
    }
    setNotice("");
    requestAnimationFrame(() => {
      root.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
    });
  });

  function select(queueId: string) {
    if (disabled || pending.current) return;
    const request: ProjectQueueRequest = { projectHash, requestId: crypto.randomUUID(), action: "select", queueId };
    pending.current = request;
    setError("");
    setNotice("Loading " + queues.find(q => q.id === queueId)?.name);
    onPending?.(request);
    postMessage({ type: "projectQueue", request });
  }

  useEffect(() => {
    const target = dropped.current;
    if (!target) return;
    if (!queues.some(q => q.id === target.queueId)) {
      dropped.current = undefined;
      setDropNotice("");
      return;
    }
    if (!update || update.requestId !== target.requestId || update.projectHash !== projectHash ||
        update.queueId !== target.queueId || update.pending) return;
    dropped.current = undefined;
    if (update.error) {
      setDropNotice("");
      setError(target.label + " — " + update.error);
      return;
    }
    setDropNotice("");
    if (target.queueId !== queue?.id) select(target.queueId);
  }, [update, queues, projectHash, queue?.id]);

  return <div className="project-queues" ref={root}>
    <div className="queue-chrome">
      {!!queues.length && <div role="tablist" aria-label="Project queues">
        {queues.map((q, index) => {
          const label = queueLabel(allQueues, q);
          const count = typeof q.activeCount === "number" ? q.activeCount : undefined;
          const bound = queueBoundProcessor(overview, q.id);
          const tabStatus = bound ? queueTabProcessorStatus(bound) : undefined;
          const a11y = tabA11yLabel(label, count, tabStatus);
          return <Tooltip key={q.id} content={a11y}>
            <button role="tab" id={"queue-tab-" + q.id} type="button" aria-label={a11y}
            className={hoverTab === q.id ? "drop-target" : undefined}
            onDragOver={event => dropTarget(event, q.id, false)}
            onDragLeave={() => onHover(undefined)}
            onDrop={event => {
              const target = dropTarget(event, q.id, true);
              if (!target) return;
              setError("");
              setNotice("");
              if (target.queued) {
                setDropNotice("");
                notifyUser("info", target.hint);
                if (q.id !== queue?.id) select(q.id);
                return;
              }
              const requestId = target.add();
              if (requestId) {
                dropped.current = { requestId, queueId: q.id, label };
                setDropNotice("Adding to " + label + "…");
              }
            }}
            aria-controls="queue-panel" aria-selected={q.id === queue?.id} aria-disabled={disabled}
            tabIndex={q.id === focus ? 0 : -1} onFocus={() => setFocus(q.id)}
            onClick={() => {
              if (disabled || q.id === queue?.id) return;
              setDropNotice("");
              select(q.id);
            }} onKeyDown={event => moveTabFocus(event, index)}>
            {label}
            {count !== undefined && <span className="tab-count">{count}</span>}
            {tabStatus && <span className={"queue-tab-status status-" + tabStatus}>
              <Icon name={tabStatus === "running" ? "start" : tabStatus}/>
            </span>}
          </button>
          </Tooltip>;
        })}
      </div>}
    </div>
    {error && <div role="alert" id="queue-error">{error}
      <button className="btn secondary" onClick={() => {
        setError("");
        postMessage({ type: "refreshOverview", projectHash });
      }}>Refresh</button>
    </div>}
    <div role="status">{dropNotice}</div>
    <div role="status">{notice}</div>
  </div>;
}
