import { runningStep, pendingStep, type StepAttempt, type StepSnapshot } from "@shared/protocol";
import { ConversationPane } from "./ConversationPane";
import { Markdown } from "../Markdown";
import { StructuredPayload } from "./StructuredPayload";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

const tabs = ["Input", "Conversation", "Output"] as const;
type Tab = typeof tabs[number];

function defaultTab({ status, output, result }: StepAttempt, live: boolean): Tab {
  if (runningStep(status) || (pendingStep(status) && live)) return "Conversation";
  const terminal = /^(pass|passed|success|completed|done|fail|failed|error|blocked|skipped)$/i.test(status);
  return terminal && ((output != null && output !== "") || (result != null && result !== ""))
    ? "Output" : "Input";
}

/** ConversationPane follows only when details are shown and Conversation is selected. */
export function conversationFollows(detailsVisible: boolean, selectedTab: string) {
  return detailsVisible && selectedTab === "Conversation";
}

export function AttemptDetails({ attempt, data, projectHash, graphId, generation, retry, visible = true }: {
  attempt: StepAttempt;
  data: Pick<StepSnapshot, "events">;
  projectHash: string;
  graphId: string;
  generation: string;
  retry: () => void;
  visible?: boolean;
}) {
  const { prompt, input, status } = attempt;
  const hasInput = input != null && input !== "";
  const id = useId();
  const [choice, select] = useState<Tab>();
  const [live, setLive] = useState(false);
  const selected = choice ?? defaultTab(attempt, live);
  const strip = useRef<HTMLDivElement>(null);

  function activate(tab: Tab) {
    select(tab);
    document.getElementById(id + tab)?.focus();
  }

  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (strip.current?.contains(focused) ||
        tabs.some(tab => tab !== selected && document.getElementById(id + tab + "-panel")?.contains(focused))) {
      document.getElementById(id + selected)?.focus();
    }
  }, [selected, id]);

  function panel(tab: Tab) {
    return { role: "tabpanel", id: id + tab + "-panel", "aria-labelledby": id + tab,
      hidden: selected !== tab, tabIndex: 0, className: "attempt-panel" };
  }

  return <>
    <div role="tablist" aria-label="Attempt details" className="attempt-tabs" ref={strip}>
      {tabs.map((tab, index) => <button key={tab} role="tab" id={id + tab}
        aria-controls={id + tab + "-panel"} aria-selected={selected === tab}
        tabIndex={selected === tab ? 0 : -1} onClick={() => activate(tab)}
        onKeyDown={event => {
          const { key } = event;
          if (key === "Home") activate(tabs[0]);
          else if (key === "End") activate(tabs[tabs.length - 1]);
          else if (key === "ArrowLeft" || key === "ArrowRight") {
            activate(tabs[(index + (key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length]);
          } else return;
          event.preventDefault();
        }}>{tab}</button>)}
    </div>
    <div {...panel("Input")}>
      {prompt && <Markdown inert content={prompt} className="step-markdown" />}
      {hasInput && input !== prompt && <>
        {prompt && <strong>Upstream context</strong>}
        <StructuredPayload value={input} />
      </>}
      {!prompt && !hasInput && <p className="muted">
        {pendingStep(status) || runningStep(status) ? "Waiting for input…" : "Initial input unavailable"}
      </p>}
    </div>
    <div {...panel("Conversation")}>
      <ConversationPane visible={conversationFollows(visible, selected)} onLiveChange={setLive} scope={{ projectHash, graphId, generation,
        nodeId: attempt.node_id, attemptId: attempt.id, executionId: attempt.execution_id }} />
    </div>
    <div {...panel("Output")}>
      {attempt.execution_id && <div>Execution · {attempt.execution_id}</div>}
      <div>Started · {attempt.started_at ?? "—"} · Finished · {attempt.completed_at ?? "—"}</div>
      {attempt.summary != null && attempt.summary !== "" && <div>
        <strong>Summary</strong><StructuredPayload value={attempt.summary} />
      </div>}
      {attempt.error != null && <div className="step-error">
        <strong>Error</strong><StructuredPayload value={attempt.error} />
      </div>}
      {attempt.blocker != null && <div>
        <strong>Blocker</strong><StructuredPayload value={attempt.blocker} />
      </div>}
      {data.events.some(e => e.attemptId === attempt.id) && <details>
        <summary>Attempt progress</summary>
        <ol>{data.events.filter(e => e.attemptId === attempt.id).map(e => <li key={e.id}>{e.message}</li>)}</ol>
      </details>}
      <AttemptOutput visible={selected === "Output"} attempt={attempt} />
      {attempt.lookupError && <button className="btn secondary" onClick={retry}>Retry output</button>}
    </div>
  </>;
}

function JoinSettleReadout({ output }: { output: unknown }) {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const record = output as Record<string, unknown>;
  if (record.kind !== "join" || !record.branches || typeof record.branches !== "object" || Array.isArray(record.branches)) {
    return null;
  }
  const branches = record.branches as Record<string, unknown>;
  const routes = Object.keys(branches);
  if (routes.length === 0) return null;
  const winner = typeof record.winner_route === "string" && record.winner_route.length > 0
    ? record.winner_route
    : undefined;
  return <>
    <ul className="join-branches">
      {routes.map(route => {
        const branch = branches[route];
        const status = branch && typeof branch === "object" && !Array.isArray(branch)
          ? (branch as { status?: unknown }).status
          : undefined;
        const text = typeof status === "string" && status.length > 0 ? `${route} · ${status}` : route;
        return <li key={route}>{text}</li>;
      })}
    </ul>
    {winner && <p>Winner · {winner}</p>}
  </>;
}

export function AttemptOutput({ attempt, visible = true }: { attempt: StepAttempt; visible?: boolean }) {
  const pane = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const element = pane.current;
    if (visible && element && follow.current) element.scrollTop = element.scrollHeight;
  }, [attempt, visible]);
  const { output, result, status, checked, lookupError } = attempt;
  const hasOutput = output != null && output !== "";
  const live = runningStep(status);
  return <div ref={pane} className="step-output" role="region" aria-label="Step output" tabIndex={0}
    onScroll={e => {
      const el = e.currentTarget;
      if (visible) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
    }}>
    {lookupError && <p className="step-error">Output unavailable</p>}
    {!lookupError && !hasOutput && result == null && (
      pendingStep(status) ? "Pending · no output yet" :
      live ? "Waiting for first output · metadata only" :
      checked ? "No output returned" : "Checking final output…"
    )}
    {live && hasOutput && <small>Partial output</small>}
    {hasOutput && <JoinSettleReadout output={output} />}
    {hasOutput && <StructuredPayload value={output} />}
    {result != null && (!hasOutput || JSON.stringify(result) !== JSON.stringify(output)) && <>
      <strong>Result</strong>
      <StructuredPayload value={result} />
    </>}
  </div>;
}
