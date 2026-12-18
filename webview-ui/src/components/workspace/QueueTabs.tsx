import { queueLabel, type dashboardQueue } from "./specActions";
import { useEffect, useRef, useState } from "react";
import { hideQueueBlockReason, selectedQueue, type ProjectOverviewSnapshot, type QueueUpdate, type ProjectQueueRequest } from "@shared/protocol";
import { useExtensionMessage } from "../../hooks/useExtensionMessage";
import { postMessage } from "../../vscodeApi";
import { Icon } from "./OpsIcon";

export function QueueTabs({ overview, busy, onPending, update, hoverTab, onHover, dropTarget }: {
  update?: QueueUpdate;
  hoverTab?: string;
  onHover: (id?: string) => void;
  dropTarget: (event: React.DragEvent, queueId: string, drop: boolean) =>
    ReturnType<ReturnType<typeof dashboardQueue>> | undefined;
  overview: ProjectOverviewSnapshot;
  busy: boolean;
  onPending: (pending: boolean) => void;
}) {
  const { queues, projectHash } = overview;
  const queue = selectedQueue(overview);
  const [form, setForm] = useState<"create" | "hide">();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [focus, setFocus] = useState(queue?.id);
  const pending = useRef<ProjectQueueRequest>();
  const dropped = useRef<{ requestId: string; queueId: string; label: string }>();
  const [dropNotice, setDropNotice] = useState("");
  const pendingName = useRef("");
  const root = useRef<HTMLDivElement>(null);
  const create = useRef<HTMLButtonElement>(null);
  const hide = useRef<HTMLButtonElement>(null);
  const blocked = hideQueueBlockReason(overview);
  const disabled = busy || !!overview.queueError || overview.status === "offline";
  const invalid = error === "Enter a queue name.";
  useEffect(() => {
    setFocus(queue?.id);
    setForm(old => old === "hide" ? undefined : old);
  }, [queue?.id]);

  useExtensionMessage(message => {
    if (message.type !== "projectQueueResult" || !pending.current ||
        message.request.projectHash !== projectHash || message.request.requestId !== pending.current.requestId) return;
    pending.current = undefined;
    onPending(false);
    if (message.error) {
      setNotice("");
      setError(message.error);
      return;
    }
    setForm(undefined);
    setName("");
    setNotice(message.request.action === "hide" ? `${pendingName.current} hidden from this project`
      : message.request.action === "create" ? `Created ${message.request.name}` : "Queue selected");
    requestAnimationFrame(() => {
      (root.current?.querySelector<HTMLButtonElement>('[aria-selected=true]') ?? create.current)?.focus();
    });
  });

  function send(action: "create" | "select" | "hide", id = queue?.id) {
    if (disabled || pending.current) return;
    if (action === "create" && !name.trim()) return setError("Enter a queue name.");
    if (action !== "create" && !id) return;
    const base = { projectHash, requestId: crypto.randomUUID() };
    const request: ProjectQueueRequest = action === "create"
      ? { ...base, action, name: name.trim() } : { ...base, action, queueId: id! };
    pendingName.current = queue?.name || "Queue";
    pending.current = request;
    setError("");
    setNotice(action === "select" ? "Loading " + queues.find(q => q.id === id)?.name : "Updating queues…");
    onPending(true);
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
    setDropNotice("Added to " + target.label);
    if (target.queueId !== queue?.id) send("select", target.queueId);
  }, [update, queues, projectHash, queue?.id]);

  function cancel() {
    if (pending.current) return;
    (form === "create" ? create : hide).current?.focus();
    setForm(undefined);
    setError("");
  }

  return <div className="project-queues" ref={root} onKeyDown={e => {
    if (form && e.key === "Escape") cancel();
  }}>
    <div className="queue-chrome">
      {!!queues.length && <div role="tablist" aria-label="Project queues">
        {queues.map((q, index) => {
          const label = queueLabel(queues, q);
          return <button role="tab" id={"queue-tab-" + q.id} key={q.id} title={label}
            className={hoverTab === q.id ? "drop-target" : undefined}
            onDragOver={event => dropTarget(event, q.id, false)}
            onDragLeave={() => onHover(undefined)}
            onDrop={event => {
              const target = dropTarget(event, q.id, true);
              if (!target) return;
              setError("");
              setNotice("");
              if (target.queued) {
                setDropNotice(target.hint);
                if (q.id !== queue?.id) send("select", q.id);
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
              setForm(undefined);
              setDropNotice("");
              send("select", q.id);
            }} onKeyDown={event => {
              const next = ({ ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: queues.length - 1 } as Record<string, number>)[event.key];
              if (next === undefined) return;
              event.preventDefault();
              const tab = event.currentTarget.parentElement!.children[(next + queues.length) % queues.length] as HTMLElement;
              tab.focus();
              tab.scrollIntoView?.({ inline: "nearest", block: "nearest" });
            }}>{label}</button>;
        })}
      </div>}
      <div className="queue-tools">
        <button type="button" className="ops-icon" ref={create} title="Create queue" aria-label="Create queue"
          disabled={disabled} aria-disabled={disabled}
          onClick={() => { setError(""); setDropNotice(""); setForm("create"); }}><Icon name="plus"/></button>
        {queue && <button type="button" className="ops-icon" ref={hide} title="Hide queue" aria-label="Hide queue"
          disabled={disabled || !!blocked} aria-disabled={disabled || !!blocked}
          aria-describedby={blocked ? "hide-reason" : undefined}
          onClick={() => { setError(""); setDropNotice(""); setForm("hide"); }}><Icon name="eyeOff"/></button>}
      </div>
    </div>
    {queue && blocked && <div id="hide-reason" className="muted">{blocked}</div>}
    {form && <form key={form} className="queue-form" onSubmit={event => {
      event.preventDefault();
      if (form !== "hide" || !blocked) send(form);
    }}>
      {form === "create" ? <>
        <input autoFocus aria-label="Queue name" placeholder="Queue name" disabled={busy}
          aria-invalid={invalid} aria-describedby={invalid ? "queue-error" : undefined}
          value={name} onChange={event => { setName(event.target.value); setError(""); }}/>
        <button className="btn" disabled={disabled}>Create</button>
      </> : <>
        <span>Hide ‘{queue?.name}’ from this project? The queue and its members stay in Canopy.</span>
        <button className="btn" disabled={disabled || !!blocked}
          aria-describedby={blocked ? "hide-reason" : undefined}>Hide queue</button>
      </>}
      <button type="button" className="btn secondary" disabled={busy} autoFocus={form === "hide"}
        onClick={cancel}>Cancel</button>
    </form>}
    {error && <div role="alert" id="queue-error">{error}
      {!invalid && <button className="btn secondary" onClick={() => {
        setError("");
        postMessage({ type: "refreshOverview", projectHash });
      }}>Refresh</button>}
    </div>}
    <div role="status">{dropNotice}</div>
    <div role="status">{notice}</div>
  </div>;
}
