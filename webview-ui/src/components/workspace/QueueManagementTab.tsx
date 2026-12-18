import { useRef, useState } from "react";
import { hideQueueBlockReason, selectedQueue, type ProjectOverviewSnapshot, type ProjectQueueRequest } from "@shared/protocol";
import { useExtensionMessage } from "../../hooks/useExtensionMessage";
import { postMessage } from "../../vscodeApi";
import { Icon } from "./OpsIcon";
import { queueLabel } from "./specActions";

interface Props {
  overview: ProjectOverviewSnapshot;
  active: boolean;
  busy: boolean;
  loading?: boolean;
  onPending: (request: ProjectQueueRequest) => void;
}

export function QueueManagementTab({ overview, active, busy, loading, onPending }: Props) {
  const { projectHash, queues, hiddenQueues, queueError } = overview;
  const [creating, setCreating] = useState(false);
  const [hiding, setHiding] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const trigger = useRef<HTMLButtonElement>();
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<{ request: ProjectQueueRequest; label: string }>();
  const selected = selectedQueue(overview)?.id;
  const invalid = error === "Enter a queue name.";
  const unavailable = overview.status === "offline" ? "Canopy daemon unreachable" : queueError;
  const disabled = busy || !!unavailable || !!loading;
  const controls = { disabled, "aria-disabled": disabled };

  useExtensionMessage(message => {
    if (message.type !== "projectQueueResult" || !pending.current ||
        message.request.projectHash !== projectHash || message.request.requestId !== pending.current.request.requestId) return;
    const { request, label } = pending.current;
    pending.current = undefined;
    if (message.error) {
      setNotice("");
      setError(message.error);
      return;
    }
    setCreating(false);
    setHiding(undefined);
    setName("");
    setNotice(request.action === "create" ? "Created " + request.name
      : request.action === "show" ? "Restored " + label
      : request.action === "hide" ? label + " hidden from this project" : "Queue selected");
    if (active) requestAnimationFrame(() => {
      if (document.activeElement !== document.body && !root.current?.contains(document.activeElement)) return;
      const destination = request.action === "create"
        ? root.current?.querySelector<HTMLElement>('li[aria-current] > span')
        : document.getElementById("queue-label-" + request.queueId);
      destination?.focus();
    });
  });

  // Keep the draft and result listener alive when navigating during a request.
  if (!active) return null;
  const all = [...queues, ...hiddenQueues];
  const reasons = new Map(queues.map(queue => [queue.id, queue.hideBlockReason]));
  function send(action: ProjectQueueRequest["action"], queue?: { id: string; name: string }) {
    if (disabled || pending.current) return;
    const base = { projectHash, requestId: crypto.randomUUID() };
    let request: ProjectQueueRequest;
    if (action === "create") {
      if (!name.trim()) {
        setError("Enter a queue name.");
        input.current?.focus();
        return;
      }
      request = { ...base, action, name: name.trim() };
    } else {
      if (!queue) return;
      request = { ...base, action, queueId: queue.id };
    }
    pending.current = { request, label: queue?.name || "Queue" };
    setError("");
    setNotice("Updating queues…");
    onPending(request);
    postMessage({ type: "projectQueue", request });
  }

  function edit(button?: HTMLButtonElement, id?: string) {
    if (pending.current) return;
    if (!button) trigger.current?.focus();
    if (button && creating && !id) input.current?.focus();
    trigger.current = button;
    setCreating(!!button && !id);
    setHiding(id);
    setError("");
    setNotice("");
  }

  const cancel = (focus: boolean) => <button type="button" className="btn secondary" autoFocus={focus}
    disabled={busy} aria-disabled={busy} onClick={() => edit()}>Cancel</button>;
  return <div className="queue-management" ref={root} onKeyDown={event => {
    if (event.key === "Escape" && (creating || hiding)) edit();
  }}>
    <button className="btn" aria-label="Create queue" {...controls}
      onClick={event => edit(event.currentTarget)}><Icon name="plus"/> Create queue</button>
    {creating && <form className="queue-form" onSubmit={event => { event.preventDefault(); send("create"); }}>
      <input ref={input} autoFocus aria-label="Queue name" placeholder="Queue name" {...controls}
        aria-invalid={invalid} aria-describedby={invalid ? "queue-error" : undefined}
        value={name} onChange={event => { setName(event.target.value); setError(""); }}/>
      <button className="btn" {...controls}>Create</button>
      {cancel(false)}
    </form>}
    {(error || unavailable) && <div role="alert" id="queue-error">{error || unavailable}
      {!invalid && <button className="btn secondary" onClick={() => {
        setError("");
        postMessage({ type: "refreshOverview", projectHash });
      }}>Refresh</button>}
    </div>}
    <div role="status">{notice || (loading && "Loading queues…")}</div>
    {[false, true].map(hidden => {
      const title = hidden ? "Hidden queues" : "Visible queues";
      const rows = hidden ? hiddenQueues : queues;
      return <section key={title}>
        <h2>{title}</h2>
        {!rows.length && !unavailable && !loading && <p className="muted">No {title.toLowerCase()}.</p>}
        <ul aria-label={title}>
          {rows.map(queue => {
            const { id } = queue;
            const label = queueLabel(all, queue);
            const current = id === selected;
            const reason = current ? hideQueueBlockReason(overview) : reasons.get(id);
            const block = disabled || !!reason;
            const description = reason ? "hide-reason-" + id : undefined;
            return <li key={id} aria-current={current || undefined} aria-labelledby={"queue-label-" + id}>
              <span tabIndex={-1} id={"queue-label-" + id}>{label}</span>
              {hidden ? <button className="btn secondary" aria-label="Show queue" {...controls}
                onClick={() => send("show", queue)}><Icon name="eye"/> Show</button> : <>
                {current ? <strong>Selected</strong> : <button className="btn" {...controls}
                  onClick={() => send("select", queue)}>Select</button>}
                <button className="btn secondary" aria-label="Hide queue" disabled={block} aria-disabled={block}
                  aria-describedby={description} onClick={event => edit(event.currentTarget, id)}>
                  <Icon name="eyeOff"/> Hide
                </button>
                {reason && <div className="muted" id={description}>{reason}</div>}
                {hiding === id && <form className="queue-form" onSubmit={event => {
                  event.preventDefault();
                  if (!block) send("hide", queue);
                }}>
                  <span>Hide ‘{label}’ from this project? The queue and its members stay in Canopy.</span>
                  <button className="btn" disabled={block} aria-disabled={block} aria-describedby={description}>Hide queue</button>
                  {cancel(true)}
                </form>}
              </>}
            </li>;
          })}
        </ul>
      </section>;
    })}
  </div>;
}
