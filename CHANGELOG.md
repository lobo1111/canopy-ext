## v0.4.27

- fix(chat): Release Preflight fails on unused Cursor thinkText (#170) (b2457e1)
- fix(chat): Keep chat auto-scroll while the transcript is at the bottom (#168) (7484097)
- feat(settings): Configure the Canopy daemon URL (#166) (697af4e)
- feat(windows): find the Canopy daemon's files in WSL (#162) (2a0be91)
- feat(chat): Show agent think updates as chat bubbles (#165) (0ad4576)

## Unreleased

- feat(projects): List and unregister projects through the daemon on Canopy 3.4 and later; older daemons keep the direct database read
- feat(settings): Configure the Canopy daemon URL with `canopy.daemonUrl`; empty keeps the local `127.0.0.1` plus `canopy.daemonPort` default
- feat(windows): Find the Canopy daemon files in the WSL home when VS Code runs on Windows, with `canopy.home` and `canopy.wslDistro` settings to override detection
- fix(windows): Keep probing the WSL Canopy home until `daemon.token` appears, and treat a `canopy.home` WSL UNC path as a WSL install so the registry opens inside that distro

## v0.4.24

- feat(graphs): Group ensemble members inside one Visualization border (#159) (add6a44)
- fix(dashboard): Hide skipped specs from Dashboard (#157) (11ffdfa)

## v0.4.22

- fix(graphs): Place Graph Visualization nodes to shorten arrows (#153) (cbe66c1)
- fix(dashboard): Dashboard parked approval is readable under Queue (#151) (b7f1bf1)
- feat(dashboard): Dashboard Queue shows parked approval details and Approve (#149) (1cc5b0a)
- fix(dashboard): Dashboard hides a live graph bind behind an empty same-named queue (#147) (595cea2)

## v0.4.18

- fix(graphs): Graph DAG arrows must not overlap (#143) (f2a13f8)
- fix(graphs): Always fit Graph Visualization to the screen (#141) (65a6e48)
- feat(dashboard): Always keep a same-named queue for every graph (#139) (00c089c)
- fix(graphs): Stop DAG retries wrapping around unrelated ranks (#137) (7bbd45b)
- fix(graphs): Graph Visualization layout takes seconds on Feature to VSIX (#135) (0ff4ea6)
- feat(graphs): Pan and zoom the Graph Visualization canvas (#133) (cc7b8f1)
- fix(graphs): Center DAG side ports and simplify skip-rank routes (#131) (3d294d0)
- fix(graphs): Hide Execution unknown when the daemon omits the run ID (#129) (773077f)
- fix(projects): Projects view lists the registry and stays connected when refresh fails (#127) (9c4c880)
- fix(graphs): Graph DAG arrows use centered orthogonal routes (#125) (7abb783)
- fix(graphs): Parked approval graphs can be approved or rejected (#123) (cc898e9)
- feat(graphs): Graph highlights concurrent router branch runs (#121) (0e228ac)
- feat(graphs): Selected graph splits Visualization and Node runs into tabs (#119) (b7ecf9c)
- feat(graphs): Graph draws top to bottom in a larger canvas (#117) (0f58911)
- feat(graphs): Graph shows router and join topology on Canopy 3.2 and 3.3 (#115) (2dfde2e)
- fix(dashboard): Dashboard signals read 3.3 light context excerpts (#113) (130707d)
- fix(release): Release publishes the Feature to VSIX package version (#111) (362c441)

## v0.4.1

- fix(agents): AGENTS.md requires a release order spec (#107) (a1dcd97)
- fix(chat): Chat model selection does not apply in Project or General Chat (#105) (da24c73)
- fix(queues): Same-named queues are unique per project (#103) (4ecf9d3)
- docs(agents): AGENTS.md accepts conventional-commit version proposals (#101) (5b51636)
- fix(chat): AI provider failures use VS Code notify, not chat header strip (#99) (14416fa)

## v0.4.0

- feat(notify): Notify when a queue item goes Working, Blocked, or Done (#95) (648e7ff)
- fix(dashboard): Enqueue hover shows one bubble, not native title stacked on Tooltip (#93) (00816cd)
- fix(dashboard): Grey out enqueue when spec is already in any queue (#91) (b4d7745)
- fix(dashboard): Queue position outcome is notification-only (#89) (d74f33f)
- fix(dashboard): Backlog section border includes the specs table (#87) (7bea01e)
- feat(chat): Middle-click closes a chat tab (#85) (fc48834)
- fix(dashboard): Stop Queue selected toast on tab switch (#83) (50ae2e9)
- fix(dashboard): Restore backlog→queue and in-queue DnD reorder (#81) (e6eccc1)
- feat(ops): Remove project workspace header title badge and Refresh (#79) (013ae29)
- feat(dashboard): Backlog enqueue uses selected queue; icon replaces Add (#77) (7e1c8a4)
- feat(chat): Chat tab strip + button opens a new chat (#75) (6ab3eb1)
- feat(webview): Action outcomes use VS Code notifications instead of webview text (#73) (f1e91f7)
- feat(webview): Hover helper text uses bubble tooltips (#71) (f4d86a4)
- feat(dashboard): Queue tabs show item count and run/block/paused status icon (#69) (ce62bb6)
- feat(dashboard): Highlight blocked or failed Queue strip cards in red (#67) (3c00cc3)
- feat(dashboard): Backlog Add targets graphs; create same-named queue on first enqueue (#65) (a12fc33)

## v0.3.0

- feat(chat): Open Project Chat on graph blocked to investigate and auto-fix easy blockers (#61) (8d247b1)
- feat(chat): Chat tab strip: per-tab close, no confirm, context menu for close/close-others/new (#59) (2bdae9f)
- docs(readme): State Canopy daemon dependency with upstream links (#57) (ae9ced4)
- chore(release): Order canopy-ext release (#55) (7b46cc4)
- fix(delivery): Accept DOCS and CHORE codes in Feature to VSIX Start/Land/Release (#53) (980bc81)
- feat(chat): Bake current general and project skill prompts as built-in defaults (#51) (d8ad98b)
- feat(ops): Backlog Add-to-queue hover hint sits beside the button (#49) (c4eaab9)
- feat(ui): Route extension notifications through native VS Code messages (#47) (b93e94e)
- fix(events): Events tab shows latest 100, newest first (#45) (f765632)
- fix(dashboard): Narrow Ops Queue strip cards (#43) (0ea1376)
- fix(ops): Refuse enqueue to queues hidden from the project (#41) (20ed3d3)
- fix(webview): right-align backlog Add beside queue dropdown (#39) (f09ec30)
- feat(ops): Dedicated Queues tab for create, hide, and restore (#37) (f9821aa)
- feat(graphs): Graph page: switch graphs with tabs instead of a dropdown (#35) (3891f8d)
- feat(ops): Backlog Add sits beside a queue dropdown (#33) (6043f3d)
- feat(ui): Hide workdir hash pill from project header (#31) (b6816aa)
- feat(ops): Backlog Add sits beside a graph dropdown that queues for that graph (#29) (d21abdb)
- feat(ops): Rethink Dashboard queue tab chrome: visible tabs, compact create/hide (#27) (3f65b4d)
- feat(status-bar): Status bar: refresh, last-refresh, and daemon/path chrome (#25) (eed9ba3)
- feat(refresh): Invalidate project state immediately after local daemon writes (#23) (a119b24)
- feat(ops): Multi-queue Dashboard: create/remove queues, select queue, enqueue to selected (#21) (bbbf5d9)
- feat(chat): Disable chat provider fallback; fail the selected provider (#19) (e439eba)

## v0.2.0

- fix: move ghDelivery mock requires into CJS source string (#15) (71ea0a6)
- feat(chat): Route project chat release requests through existing Canopy graphs and repository instructions (#14) (5ffb028)
- feat(chat): Load chat providers from the Canopy CLI config (#13) (897987c)
- fix(canopy-ext): Allow root AGENTS.md through the delivery path audit (#11) (fabd124)
- feat(chat): Surface human approvals for every chat provider (#9) (8b68440)

