# Graph and attempt history

Open **Graph** in the project panel. It initially selects the queue processor or the first available graph. Switch graphs to inspect the active or latest run. Follow the spec name back to [Backlog](projects.md). For a timeline across steps, open the separate **Events** tab and select a graph.

## Inspect a step

The selected graph has **Visualization** and **Node runs** tabs. **Visualization** shows the DAG. Visualization always scales the DAG to fit the canvas. **Node runs** shows attempt history. Select a DAG node to inspect that step on **Visualization**. Select a **Node runs** row to inspect that attempt on **Node runs**. Structured values have a collapsed **View raw JSON** option. The **Input** tab shows the recorded prompt and context when available. **Conversation** follows live turns automatically or shows saved history. **Output** shows the daemon's output, result and progress. Failed, cancelled and retried attempts remain selectable. Graph shows an execution ID only when the daemon provides one. Legacy runs without an ID stay grouped by spec.

Visualization draws each ensemble as one bordered group, keeps members and the quorum selectable inside the group, and draws arrows that enter or leave the ensemble to that group. Internal member-to-quorum arrows stay separately traceable.

Graph draws the DAG top to bottom in a canvas that fills the Visualization tab, with Start at the top. Graph DAG connectors leave and enter nodes at the face center, use 90-degree turns when the nodes are offset, route skip-rank edges through one straight corridor, and keep a straight approach into each arrowhead. Distinct arrows stay visually separate, neighboring connectors keep a 16px pitch, and arrowheads on the same face do not overlap. Visualization places nodes to keep arrows short. Retry arrows stay beside the steps they connect, and retries do not wrap around unrelated ranks.

Graph keeps daemon kinds `router`, `join`, `gate`, `approval`, and `deliver`. Route edges show the route label. A selected join shows policy fields. Ensemble joins stay `quorum`. This display works on Canopy 3.2 exclusive routers and on Canopy 3.3 structured joins.

A parallel Router/Join run highlights every running or waiting branch plus the open join. Queue shows those names joined by ` · `. On Canopy 3.2 the live set stays one node.

A graph parked in `awaiting_approval` shows the pending node on the Dashboard Queue head card and shows the prompt, **Approve**, and **Reject** on a full-width panel under the Queue strip. Graph still offers the same controls. Queue Start and Stop stay disabled until the park is settled. On Canopy 3.2 this panel stays hidden.

Conversation opens at the latest page. Scroll up to pause following, use **Load earlier** for history, and choose **Jump to latest** to resume. Recording status is separate from step status. A recording failure does not stop the graph.

## Local coverage

Conversation capture and history work in trusted local and Remote–WSL workspaces when extension storage uses the `file:` scheme. The extension must be able to read the project directory and CLI transcripts on the same host. All other remotes, including SSH, Codespaces and Dev Containers, remain unsupported.

The extension polls active graphs independently of the visible panel and rechecks provider files when you open an attempt. A short attempt may finish between polls. History depends on the files the CLI wrote and retained.

| CLI | Live and historical sources |
| --- | --- |
| Codex CLI | Reads structured JSONL from `~/.codex/sessions`. Requires CLI session metadata, matching workspace and a unique user turn within the attempt interval. Uses the provider session ID when available. Without it, the graph, spec, node and workdir in the prompt must all match and the candidate must be unique. |
| Cursor Agent CLI | Reads `~/.cursor/projects/{workspace}/agent-transcripts` JSONL. For the observed untimestamped layout, requires the CLI session ID from Canopy, the corresponding transcript directory and filename, a matching `Cursor session store.db` path, an in-window file lifetime and a single turn. Multi-turn untimestamped files cannot be separated safely. The extension checks store presence only. It does not decode SQLite blobs or encryption keys. |

An older daemon may omit session IDs, prompts, spec membership or times. Missing or ambiguous evidence leaves Conversation unavailable. Editor-only chats and mixed output are never converted into turns. Visible text, assistant Markdown, tool names and results, progress and errors depend on the provider's records. Only explicitly labelled streams appear as stdout or stderr. Incomplete lines wait for more bytes during execution. Terminal attempts accept valid final JSON without a newline. Changed or truncated sources retain the previously saved prefix with a warning.

## Privacy and retention

The extension filters internal records and redacts recognizable credentials and environment dumps before saving or displaying messages. Generated graph prompts show only the objective when available. Markdown links and images are inert. Redaction cannot recognize every free-form secret. Keep credentials out of prompts and tool output.

Sanitized pages are stored locally under the extension's global storage in `conversations`. The journal keeps roughly 10 MiB per attempt and 100 MiB per project, pruning on access after 30 days since the last update. Long messages are shortened. Expired and deleted attempts retain a suppression marker. **Delete saved conversation** asks for confirmation, clears that attempt's local history and stops its reimport. It leaves provider files, daemon Output and other attempts intact.
