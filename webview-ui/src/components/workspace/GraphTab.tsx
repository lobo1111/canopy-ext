import { useEffect, useRef, useState } from "react";
import { orderedGraphs, queueProcessor, type ProjectOverviewSnapshot } from "@shared/protocol";
import { RunProgress, type GraphView, type RunFocus } from "./RunProgress";
import { moveTabFocus } from "./tabNavigation";

export function graphTabStop(graphs: ProjectOverviewSnapshot["graphs"], selected?: string, focused?: string) {
  return graphs.find(g => g.id === focused)?.id ?? selected ?? graphs[0]?.id;
}

interface Props {
  overview: ProjectOverviewSnapshot;
  preferredId?: string;
  graphId?: string;
  focus?: RunFocus;
  epoch?: number;
  refresh?: number;
  onSelect?: (id?: string) => void;
  onOpenSpec?: (id: string) => void;
}

export function GraphTab({ overview, preferredId, graphId, focus, epoch, refresh, onSelect, onOpenSpec }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (!returning.current) return;
    returning.current = false;
    container.current?.querySelector<HTMLElement>("#run-title")?.focus();
  }, [epoch]);
  const graphs = orderedGraphs(overview.graphs);
  const pin = focus?.projectHash === overview.projectHash ? focus : undefined;
  const target = pin?.graphId ?? graphId;
  const graph = target ? graphs.find(g => g.id === target) : queueProcessor(overview, preferredId) ?? graphs[0];
  const unavailable = overview.status === "offline" ? "Offline" : overview.graphsUnavailable ? "Graphs unavailable"
    : target && !graph ? "Graph unavailable · " + target : undefined;

  const tabs = overview.status === "offline" || overview.graphsUnavailable ? [] : graphs;
  const selected = tabs.length ? graph?.id : undefined;
  const [focused, setFocused] = useState<string>();
  const stop = graphTabStop(tabs, selected, focused);
  const strip = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<GraphView>("visualization");
  const pinKey = pin ? `${pin.graphId}\0${pin.executionId}` : "";
  useEffect(() => {
    setView("visualization");
  }, [overview.projectHash]);
  useEffect(() => {
    if (pinKey) setView("visualization");
  }, [pinKey]);
  useEffect(() => {
    setFocused(undefined);
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [overview.projectHash, selected]);
  useEffect(() => {
    if (focused && focused !== stop) setFocused(undefined);
  }, [focused, stop]);

  return <div className="graph-tab" ref={container}>
    <div className="graph-tabs" role="tablist" aria-label="Project graphs" ref={strip}>
      {tabs.map((g, index) => <button type="button" role="tab" key={g.id} id={"graph-tab-" + g.id}
        aria-controls="graph-run-panel" aria-selected={g.id === selected} aria-disabled={false}
        tabIndex={g.id === stop ? 0 : -1} onFocus={() => setFocused(g.id)}
        onKeyDown={event => moveTabFocus(event, index)}
        onClick={() => { if (g.id !== selected) onSelect?.(g.id); }}>{g.name}</button>)}
    </div>
    {!unavailable && !tabs.length && <span>No graphs</span>}
    <div role="tabpanel" id="graph-run-panel" aria-labelledby={selected ? "graph-tab-" + selected : undefined}
      aria-label={selected ? undefined : "Graph run"}>
      <RunProgress key={JSON.stringify([overview.projectHash, graph?.id, epoch])}
        projectHash={overview.projectHash} graph={graph} focus={pin} unavailable={unavailable}
        refresh={refresh} specs={overview.specs} view={view} onViewChange={setView} onOpenSpec={onOpenSpec}
        onReturn={() => { returning.current = true; onSelect?.(); }} />
    </div>
  </div>;
}
