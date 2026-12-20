import type { ProjectOverviewSnapshot } from "../../shared/protocol";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

const chromium = spawnSync("chromium", ["--version"]).status === 0;

const snapshot: ProjectOverviewSnapshot = {
  projectHash: "p", name: "Test", path: "/test", status: "active", daemonLabel: "ok", updatedAt: 1,
  specs: [{ id: "z", name: "Zulu", status: "failed" }, { id: "a", name: "Alpha", status: "pending" },
    { id: "c", name: "Done", status: "completed" }],
  members: ["First", "Last"].map(name => ({ id: name, name, status: "pending" })),
  hiddenQueues: [],
  queues: [{ id: "11111111-1111-4111-8111-111111111111", name: "Build" }],
  counts: { total: 3, done: 1, failed: 1, active: 0, queued: 0, skipped: 0 },
  graphs: [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "11111111-1111-4111-8111-111111111111" }], activity: [], signals: [], specsByScope: [],
};

it.skipIf(!chromium)("preserves Dashboard sort, disclosure focus and queue move guards across refreshes", () => {
  const dir = mkdtempSync(resolve("dashboard-"));
  try {
    buildSync({
      stdin: { resolveDir: resolve("webview-ui/src"), loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { App } from "./App";
        import { PanelView } from "./components/PanelView";
        import { isDashboardHiddenSpec } from "@shared/protocol";
        import "./styles/vscode.css";

        const root = createRoot(document.querySelector("main"));
        const moves = [];
        const snapshot = ${JSON.stringify(snapshot)};
        const graph = { ...snapshot.graphs[0], busy: false };
        const detail = { ...snapshot.specs[1], description:"", sections:[], notes:[],
          projectGraphs:[graph, { ...graph, id:"alternate", name:"Other" }] };
        let update;
        function render(specs = snapshot.specs) {
          const overview = { ...snapshot, specs };
          flushSync(() => root.render(<PanelView specDetail={detail} overview={overview} update={update} onChangeQueue={m => {
            moves.push(m);
            if (m.action === "add") update = { ...m, queueId: m.queueId ?? "", pending:true };
          }} />));
        }
        const find = selector => document.querySelector(selector);
        function fail(label) {
          document.body.setAttribute("data-result", String(label).replace(/"/g, "'"));
          throw Error(label);
        }
        function check(ok, label) {
          if (!ok) fail(label);
        }
        function click(button) {
          check(button, "click target missing");
          button.focus();
          flushSync(() => button.click());
          check(document.activeElement === button, "lost focus");
        }
        try {
        snapshot.graphs.unshift({...graph,id:"other",name:"Other",queueId:"hidden",queueName:"Hidden"},
          {...graph,id:"none",name:"Unbound",queueId:undefined});
        snapshot.graphs.push({...graph,id:"beta",name:"Beta",queueId:"b"});
        snapshot.queues.push({id:"b", name:"Beta"});
        snapshot.otherQueueMemberIds = {b:[], hidden:[]};
        render();
        check(!find(".backlog-name select") && !find('[aria-label^="Graph for "]'), "no backlog select");
        let add = find('[aria-label="Enqueue Zulu to Build"]');
        check(add && add.classList.contains("ops-icon") && add.querySelector("svg"), "enqueue icon");
        check(!add.getAttribute("title"), "enqueue no native title");
        const submissions = () => moves.filter(m => m.action === "add");
        function respond(ok) {
          update = { ...submissions().at(-1), queueId: submissions().at(-1).queueId ?? "", pending:false, error:ok ? undefined : "Refused" };
          render();
        }
        click(add);
        render();
        add = find('[aria-label="Queueing…"]');
        check(add, "pending control");
        click(add);
        check(submissions().length === 1 && !("graphId" in submissions()[0]) &&
          submissions()[0].queueId === graph.queueId && submissions()[0].specId === "z" &&
          submissions()[0].projectHash === "p" && !find("[role=region]") &&
          add.getAttribute("aria-label") === "Queueing…", "row add to selected queue");
        respond(false);
        check(!find(".backlog-name [role=alert]"), "target failure uses host toast");
        add = find('[aria-label="Enqueue Zulu to Build"]');
        click(add);
        check(submissions().length === 2 && !("graphId" in submissions()[1]) &&
          submissions()[1].queueId === graph.queueId, "retry selected queue");
        respond(true);
        moves.length = 0;
        const original = snapshot.members;
        snapshot.members = [...original, snapshot.specs[0]];
        render();
        add = find('[aria-label="Already queued in Build"]');
        check(add && add.getAttribute("aria-disabled") === "true", "queued on selected tab");
        snapshot.members = original;
        // Member of another visible queue is disabled on the selected tab (FIX-30).
        snapshot.otherQueueMemberIds.b = ["z"];
        render();
        add = find('[aria-label="Already queued in Beta"]');
        check(add && add.getAttribute("aria-disabled") === "true", "other-queue member disabled naming Beta");
        check(!add.closest("tr")?.draggable, "other-queue member not draggable");
        const beforeOtherAdd = submissions().length;
        flushSync(() => add.click());
        check(submissions().length === beforeOtherAdd, "other-queue add() no-op");
        snapshot.otherQueueMemberIds.b = [];
        click(find('[aria-label="Expand Zulu"]'));
        click(find('[aria-label="Sort by Name"]'));
        check(find("tbody tr").dataset.spec === "a" && find("[aria-expanded=true]").closest("tr")
          .nextElementSibling.querySelector("[role=region]"), "disclosure moved");
        find(".backlog-detail button").focus();
        flushSync(() => find(".backlog-detail button").click());
        check(document.activeElement.matches("[aria-expanded=true]"), "retry focus");
        render(snapshot.specs.map(s => s.id === "z" ? {...s, status:"completed"} : s));
        check(!find("[role=region]") && !document.body.textContent.includes("Spec unavailable"), "completed selection");
        check(document.activeElement === find(".backlog-tab h2"), "completion focus");
        setTimeout(() => {
         try {
          render();
          check(!find("[role=region]"), "selection restored after completion");
          check(find('[aria-label="Enqueue Zulu to Build"]'), "enqueue after remount");
          click(find("#workspace-backlog"));
          check(find('[aria-sort=ascending]') && document.querySelectorAll(".backlog-disclosure").length === 3 && find("input[type=search]"), "sort or filters");
          click(find("#workspace-dashboard"));
          check(find('[aria-label="Enqueue Zulu to Build"]')?.classList.contains("ops-icon"), "icon after dashboard return");
          click(find('[aria-label="Expand Zulu"]'));
          render(snapshot.specs.slice(1));
          setTimeout(async () => {
           try {
            check(document.activeElement === find(".backlog-tab h2") &&
              document.body.textContent.includes("Spec unavailable: z"), "missing row focus");
            const strip = find(".queue-strip");
            const drag = type => new DragEvent(type, { bubbles:true, dataTransfer:new DataTransfer(), clientX:9999 });
            find("[data-position]").dispatchEvent(drag("dragstart"));
            render();
            strip.dispatchEvent(drag("drop"));
            check(moves.length === 1 && moves[0].action === "move" && moves[0].specId === "First" &&
              moves[0].beforeSpecId === null && moves[0].expected.join() === "First,Last",
              "equivalent refresh mid-reorder");
            find("[data-position]").dispatchEvent(drag("dragstart"));
            const beforeMembers = snapshot.members;
            snapshot.members = [{ id: "Last", name: "Last", status: "pending" },
              { id: "First", name: "First", status: "pending" }];
            render();
            strip.dispatchEvent(drag("drop"));
            check(moves.length === 1, "meaningful membership mid-drag refused");
            snapshot.members = beforeMembers;
            render();
            click(find('[aria-label="Move First Right"]'));
            check(moves.length === 2 && moves[1].action === "move" && moves[1].beforeSpecId === null &&
              moves[1].expected.join() === "First,Last", "pending move");
            find("[data-position]").dispatchEvent(drag("dragstart"));
            strip.dispatchEvent(drag("drop"));
            check(moves.length === 3 && moves[2].action === "move" && moves[2].specId === "First" &&
              moves[2].beforeSpecId === null, "pending drag");
            click(find('[aria-label="Expand Alpha"]'));
            const select = find(".backlog-detail select");
            select.value = "alternate";
            flushSync(() => select.dispatchEvent(new Event("change", { bubbles:true })));
            const rowAdd = find('[aria-label="Enqueue Alpha to Build"]');
            check(rowAdd.closest("tr")?.draggable, "row draggable without same-named queue gate");
            const readerAdd = find(".backlog-detail button.secondary");
            click(rowAdd);
            render();
            check(!("graphId" in submissions().at(-1)) && submissions().at(-1).queueId === graph.queueId &&
              submissions().at(-1).specId === "a" && readerAdd.disabled &&
              find('[aria-label="Run now Alpha"]').disabled, "selected queue and shared pending");
            respond(false);
            render();
            check(document.activeElement === rowAdd && !readerAdd.disabled &&
              !find('.backlog-name [role="alert"]') &&
              !find('.backlog-detail [role="alert"]'), "row error uses host toast, no duplicate alert");
            flushSync(() => readerAdd.click());
            render();
            const pendingAlpha = find('[aria-label="Queueing…"]') || find('[aria-label="Enqueue Alpha to Build"]');
            check(pendingAlpha && pendingAlpha.getAttribute("aria-disabled") === "true" &&
              !("graphId" in moves.at(-1)) && moves.at(-1).queueId === graph.queueId,
              "reader dashboardAdd follows selected queue");
            update = undefined;

            render();
            const tabs = document.querySelectorAll(".project-queues [role=tab]");
            const count = window.posts.length;
            check(!find('.queue-tools, .queue-form, [aria-label="Create queue"], [aria-label="Hide queue"], [aria-label="Show queue"]'), "selection only");
            const keyDown = key => flushSync(() => document.activeElement.dispatchEvent(
              new KeyboardEvent("keydown", {key, bubbles:true})));
            tabs[0].focus();
            for (const [key,index] of [["ArrowLeft",1],["ArrowRight",0],["End",1],["Home",0],["ArrowRight",1]]) {
              keyDown(key);
              check(document.activeElement === tabs[index] && tabs[index].tabIndex === 0 &&
                tabs[1-index].tabIndex === -1 && tabs[0].ariaSelected === "true" && count === window.posts.length, key);
            }
            click(tabs[1]);
            const request = window.posts.at(-1).request;
            check(request.action === "select" && request.queueId === "b" && !find(".queue-strip"), "switch clears strip");
            function reply(req, error) {
              flushSync(() => window.dispatchEvent(new MessageEvent("message", {data:{
                type:"projectQueueResult", request:req, error
              }})));
            }
            reply({...request, requestId:"late"});
            check(!find(".queue-strip"), "late response");
            reply(request, "Refused");
            check(find(".queue-strip") && find(".project-queues [role=alert]"), "restore failed selection");
            async function dropRow(target, x = 9999, refreshMid = false) {
              const row = find('[aria-label="Enqueue Alpha to Build"]').closest("tr");
              check(row?.draggable, "row draggable for tab drop");
              const dataTransfer = new DataTransfer();
              const send = (node,type) => flushSync(() => node.dispatchEvent(new DragEvent(type,
                {bubbles:true, cancelable:true, dataTransfer, clientX:x})));
              send(row, "dragstart");
              if (refreshMid) render();
              send(target, "dragover");
              if (target === tabs[1]) {
                for (let i = 0; i < 20 && !target.classList.contains("drop-target"); i++) {
                  await new Promise(resolve => setTimeout(resolve, 20));
                }
                check(target.classList.contains("drop-target"), "tab highlight");
              }
              send(target, "drop");
            }
            const stripX = find("[data-position]").getBoundingClientRect().right - 2;
            await dropRow(find(".queue-strip"), stripX, true);
            check(moves.at(-1).action === "add" && moves.at(-1).specId === "a" &&
              moves.at(-1).beforeSpecId === "Last" && moves.at(-1).queueId === graph.queueId,
              "equivalent refresh mid-backlog→strip");
            update = undefined;
            render();
            await dropRow(find(".queue-strip"), stripX);
            check(moves.at(-1).beforeSpecId === "Last" && moves.at(-1).queueId === graph.queueId, "strip gap");
            update = undefined;
            render();
            const beforeDrop = window.posts.length;
            await dropRow(tabs[1]);
            render();
            check(moves.at(-1).queueId === "b" && moves.at(-1).beforeSpecId === null &&
              window.posts.length === beforeDrop, "append before select");
            respond(false);
            check(window.posts.length === beforeDrop && tabs[0].ariaSelected === "true", "failed drop");
            await dropRow(tabs[1]);
            render();
            respond(true);
            check(window.posts.length === beforeDrop + 1 && window.posts.at(-1).request.queueId === "b",
              "select once after drop");
            for (let i = 0; i < 10 && find(".project-queues [role=status]")?.textContent.includes("Adding to"); i++) {
              await new Promise(resolve => setTimeout(resolve, 20));
            }
            const afterAppend = moves.length;
            reply(window.posts.at(-1).request, "Selection refused");
            check(moves.length === afterAppend && !find(".project-queues").textContent.includes("Added to Beta") &&
              find(".project-queues [role=alert]").textContent.includes("Selection refused"), "selection failure after append " + find(".project-queues").textContent);
            click(tabs[1]);
            snapshot.selectedQueueId = "b";
            snapshot.otherQueueMemberIds[graph.queueId] = [];
            snapshot.members = [];
            render();
            reply(window.posts.at(-1).request);
            check(!find("[data-position]") && find(".queue-strip") && tabs[1].ariaSelected === "true", "B empty");
            const alpha = find('[aria-label="Enqueue Alpha to Beta"]');
            check(alpha, "enqueue follows selected tab B");
            alpha.closest("tr").dispatchEvent(drag("dragstart"));
            find(".queue-strip").dispatchEvent(drag("drop"));
            check(moves.at(-1).queueId === "b" && moves.at(-1).specId === "a" && !moves.at(-1).expected.length, "drop to B");
            update = undefined;
            render();
            click(alpha);
            check(!("graphId" in submissions().at(-1)) && submissions().at(-1).queueId === "b" &&
              tabs[1].ariaSelected === "true", "row enqueue follows selected tab");
            respond(true);
            update = undefined;
            render();
            click(find("#workspace-queues"));
            check(!find(".backlog-tab, .queue-strip") && document.body.textContent.includes("No hidden queues."), "standalone queues");
            const createTool = find('[aria-label="Create queue"]');
            const hideFor = id => find("#queue-label-" + id).parentNode.querySelector('[aria-label="Hide queue"]');
            let hideTool = hideFor("b");
            const beforeForms = window.posts.length;
            for (const tool of [createTool, hideTool]) {
              for (const escape of [true,false]) {
                flushSync(() => tool.click());
                check(find(".queue-management .queue-form"), "inline form");
                if (escape) keyDown("Escape");
                else flushSync(() => find(".queue-form button[type=button]").click());
                check(!find(".queue-form") && document.activeElement === tool && window.posts.length === beforeForms,
                  "cancel " + tool.title);
              }
            }
            flushSync(() => createTool.click());
            const input = find(".queue-form input");
            check(document.activeElement === input, "create focus");
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"   ");
            flushSync(() => input.dispatchEvent(new Event("input",{bubbles:true})));
            const submit = () => flushSync(() => input.form.requestSubmit());
            submit();
            check(input.ariaInvalid === "true" && window.posts.length === beforeForms, "blank name");
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input," Gamma ");
            flushSync(() => input.dispatchEvent(new Event("input",{bubbles:true})));
            submit();
            const created = window.posts.at(-1).request;
            check(created.action === "create" && created.name === "Gamma", "trim create");
            reply(created, "Create failed");
            check(input.value === " Gamma " && find("#queue-error").textContent.includes("Create failed"), "retain draft");
            submit();
            const retried = window.posts.at(-1).request;
            check(retried.requestId !== created.requestId && retried.name === "Gamma", "retry create");
            snapshot.queues.push({id:"c",name:"Gamma"});
            snapshot.selectedQueueId = "c";
            render();
            reply(retried);
            check(find("li[aria-current]").textContent.includes("Gamma") &&
              !document.body.textContent.includes("Created Gamma"), "created selected without success notice");
            hideTool = hideFor("c");
            flushSync(() => hideTool.click());
            check(document.activeElement.textContent === "Cancel" && find(".queue-form").textContent.includes("stay in Canopy"), "hide confirmation");
            snapshot.members = original;
            render();
            check(find(".queue-form .btn").disabled && find("#hide-reason-c"), "refreshed hide block");
            flushSync(() => find(".queue-form").requestSubmit());
            check(window.posts.at(-1).request === retried, "blocked submit sent nothing");
            snapshot.members = [];
            render();
            flushSync(() => find(".queue-form").requestSubmit());
            const hidden = window.posts.at(-1).request;
            check(hidden.action === "hide" && hidden.queueId === "c", "hide selected");
            snapshot.hiddenQueues.push(snapshot.queues.pop());
            snapshot.selectedQueueId = graph.queueId;
            snapshot.members = original;
            render();
            reply(hidden);
            check(!document.body.textContent.includes("Gamma hidden from this project") &&
              hideFor(graph.queueId).disabled, "hide fallback without success notice");
            click(find("#workspace-dashboard"));
            check(!find(".project-queues [role=tablist]").textContent.includes("Gamma") && find("[data-position]"), "Dashboard fallback");
            click(find("#workspace-queues"));
            const show = () => flushSync(() => find('[aria-label="Show queue"]').click());
            show();
            const stale = window.posts.at(-1).request;
            check(stale.action === "show" && stale.queueId === "c", "restore id");
            reply(stale, "Queue unavailable. Refresh and try again.");
            check(find('[role=alert]').textContent.includes("Queue unavailable"), "restore error");
            show();
            const restored = window.posts.at(-1).request;
            click(find("#workspace-dashboard"));
            reply(stale);
            check(find("#queue-tab-b").ariaDisabled === "true", "pending across navigation");
            snapshot.queues.push(snapshot.hiddenQueues.pop());
            snapshot.selectedQueueId = "c";
            snapshot.members = [];
            render();
            reply(restored);
            check(find("#queue-tab-c").ariaSelected === "true", "restored tab");
            click(find("#workspace-queues"));
            check(!document.body.textContent.includes("Restored Gamma"), "restore without success notice");
            flushSync(() => find(".queue-management li button").click());
            const selection = window.posts.at(-1).request;
            check(selection.action === "select" && selection.queueId === graph.queueId, "selection visible");
            snapshot.selectedQueueId = graph.queueId;
            reply(selection);
            hideTool = hideFor(graph.queueId);
            snapshot.queues = [snapshot.queues[0]];
            snapshot.members = [];
            snapshot.graphs = [];
            render();
            flushSync(() => hideTool.click());
            flushSync(() => find(".queue-form").requestSubmit());
            const last = window.posts.at(-1).request;
            check(last.action === "hide" && last.queueId === graph.queueId, "hide last");
            snapshot.hiddenQueues = snapshot.queues;
            snapshot.queues = [];
            snapshot.selectedQueueId = undefined;
            render();
            let focusFrame;
            window.requestAnimationFrame = callback => { focusFrame = callback; return 1; };
            reply(last);
            focusFrame();
            check(document.activeElement === find("#queue-label-" + graph.queueId) && !hideTool.isConnected, "last hide focus");
            try {
              flushSync(() => root.render(<App />));
              const message = data => flushSync(() => window.dispatchEvent(new MessageEvent("message",{data})));
              const overview = { ...snapshot, queues:[{id:"a", name:"Same"}, {id:"b", name:"Same"}],
                graphs:[{id:"same", name:"Same", status:"idle", blocked:false, queueId:"a"}],
                selectedQueueId:"a", otherQueueMemberIds:{b:[]}, members:[],
                specs: (snapshot.specs || []).filter(s => !isDashboardHiddenSpec(s.status)) };
              const refresh = () => message({type:"projectOverview", overview:{...overview}});
              refresh();
              check(!find(".backlog-name select"), "no select after App overview");
              let button = find('[aria-label="Enqueue Zulu to Same · a"]');
              check(button && button.classList.contains("ops-icon"), "enqueue after App overview");
              click(button);
              const change = window.posts.at(-1).change;
              check(change && !("graphId" in change) && change.queueId === "a" && change.beforeSpecId === null,
                "App selected-queue destination");
              overview.members = [{id:"z", name:"Zulu", status:"pending"}];
              refresh();
              const result = patch => message({type:"queueResult", update:{
                projectHash: change.projectHash, queueId: change.queueId ?? "", requestId: change.requestId,
                specId: change.specId, pending:false, ...patch}});
              result({requestId:"stale"});
              result({queueId:"b"});
              button = find('[aria-label="Queueing…"]') || find('[aria-label="Enqueue Zulu to Same · a"]') ||
                find('[aria-label="Already queued in Same · a"]');
              check(button.getAttribute("aria-label") === "Queueing…" ||
                button.getAttribute("aria-label") === "Already queued in Same · a",
                "pending across refresh and late replies");
              result({});
              button = find('[aria-label="Already queued in Same · a"]');
              check(button && button.getAttribute("aria-disabled") === "true" &&
                find(".project-queues [aria-selected=true]").textContent.includes("Same · a"),
                "queued on selected tab");
              // Switch selected tab: member of a stays disabled on b, naming holding queue (FIX-30).
              overview.selectedQueueId = "b";
              overview.otherQueueMemberIds = { a: ["z"] };
              overview.members = [];
              refresh();
              button = find('[aria-label="Already queued in Same · a"]');
              check(button && button.getAttribute("aria-disabled") === "true",
                "tab switch keeps other-queue member disabled naming holding queue");
              check(!button.closest("tr")?.draggable, "other-queue member not draggable on other tab");
              overview.selectedQueueId = "a";
              overview.members = [{id:"z", name:"Zulu", status:"pending"}];
              overview.otherQueueMemberIds = { b: [] };
              refresh();
              check(find('[aria-label="Already queued in Same · a"]'), "tab switch back to Queued");
              check(!find('[aria-label="Already queued in Same · a"]').closest("tr")?.draggable,
                "selected-queue member not draggable");
              // Cross-tab DnD still works for a spec that is not queued anywhere (Alpha).
              const previousPosts = window.posts.length;
              const dataTransfer = new DataTransfer();
              const fire = (node, type) => flushSync(() => node.dispatchEvent(new DragEvent(type, {bubbles:true,dataTransfer})));
              const beta = find("#queue-tab-b");
              const alphaRow = () => find('[aria-label="Enqueue Alpha to Same · a"]')?.closest("tr");
              check(alphaRow()?.draggable, "non-queued row draggable");
              fire(alphaRow(), "dragstart");
              overview.members = [{id:"z", name:"Zulu", status:"running"}];
              refresh();
              fire(beta, "drop");
              check(window.posts.length === previousPosts, "meaningful membership mid-drag tab refused");
              overview.members = [{id:"z", name:"Zulu", status:"pending"}];
              refresh();
              fire(alphaRow(), "dragstart");
              refresh();
              fire(beta, "drop");
              const addPost = window.posts.slice(previousPosts).find(post => post.type === "changeQueue");
              check(addPost?.change?.action === "add" && addPost.change.queueId === "b" &&
                addPost.change.specId === "a", "equivalent refresh mid-tab-drop for free row");
              message({type:"queueResult", update:{
                projectHash: addPost.change.projectHash, queueId: addPost.change.queueId,
                requestId: addPost.change.requestId, specId: addPost.change.specId, pending:false}});
              const selectAfterAdd = window.posts.at(-1);
              check(selectAfterAdd?.request?.action === "select" && selectAfterAdd.request.queueId === "b",
                "tab add auto-select");
              overview.selectedQueueId = "b";
              overview.members = [{id:"a", name:"Alpha", status:"pending"}];
              overview.otherQueueMemberIds = { a: ["z"] };
              message({type:"projectQueueResult", request: selectAfterAdd.request});
              refresh();
              overview.selectedQueueId = "a";
              overview.members = [{id:"z", name:"Zulu", status:"pending"}];
              overview.otherQueueMemberIds = { b: ["a"] };
              refresh();
              const liveQueued = find('[aria-label="Already queued in Same · b"]');
              check(liveQueued && liveQueued.getAttribute("aria-disabled") === "true" &&
                !liveQueued.closest("tr")?.draggable,
                "member only of other queue stays disabled and not draggable");
              document.body.setAttribute("data-result", "passed");
            } catch (error) {
              document.body.setAttribute("data-result",
                (error instanceof Error ? error.message : String(error)).replace(/"/g, "'"));
            }
           } catch (error) {
             document.body.setAttribute("data-result",
               (error instanceof Error ? error.message : String(error)).replace(/"/g, "'"));
           }
          }, 50);
         } catch (error) {
           document.body.setAttribute("data-result",
             (error instanceof Error ? error.message : String(error)).replace(/"/g, "'"));
         }
        }, 50);
        } catch (error) {
          document.body.setAttribute("data-result",
            (error instanceof Error ? error.message : String(error)).replace(/"/g, "'"));
        }
      ` },
      bundle: true, jsx: "automatic", alias: { "@shared": resolve("shared") },
      outfile: resolve(dir, "test.js"),
    });
    const file = resolve(dir, "index.html");
    writeFileSync(file, `<link rel="stylesheet" href="test.css"><main></main>
      <script>window.onunhandledrejection = e => document.body.setAttribute("data-result", String(e.reason?.message || e.reason).replace(/"/g, "'")); window.posts = []; window.acquireVsCodeApi = () => ({postMessage: m => window.posts.push(m)}); window.onerror = msg => document.body.setAttribute("data-result", String(msg).replace(/"/g, "'"))</script><script src="test.js"></script>`);
    const run = spawnSync("chromium", ["--headless", "--disable-gpu", "--no-first-run", "--no-sandbox",
      "--user-data-dir=" + resolve(dir, "profile"), "--virtual-time-budget=8000", "--dump-dom",
      pathToFileURL(file).href], { encoding: "utf8", timeout: 30000 });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.match(/data-result="([^"]*)"/)?.[1], run.stdout.slice(0, 1200)).toBe("passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45000);

it.skipIf(!chromium)("right-aligns Backlog enqueue across viewports and enqueue states", () => {
  const dir = mkdtempSync(resolve("dashboard-align-"));
  try {
    buildSync({
      stdin: { resolveDir: resolve("webview-ui/src"), loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { PanelView } from "./components/PanelView";
        import "./styles/vscode.css";

        const root = createRoot(document.querySelector("main"));
        const snapshot = ${JSON.stringify({
          ...snapshot,
          specs: [
            { id: "a", name: "Alpha", status: "pending" },
            { id: "l", name: "LongNameThatShouldWrapWithoutOverlappingTheQueueControls", status: "pending" },
          ],
          members: [],
          queues: [
            { id: "11111111-1111-4111-8111-111111111111", name: "Build" },
            { id: "b", name: "Beta" },
          ],
          graphs: [
            { id: "g", name: "Build", status: "idle", blocked: false, queueId: "11111111-1111-4111-8111-111111111111" },
            { id: "beta", name: "Beta", status: "idle", blocked: false, queueId: "b" },
          ],
          otherQueueMemberIds: { b: [] },
        })};
        let update;
        const moves = [];
        function render(overview = snapshot) {
          flushSync(() => root.render(<PanelView overview={overview} update={update} onChangeQueue={m => {
            moves.push(m);
            if (m.action === "add") update = { ...m, queueId: m.queueId ?? "", pending: true };
          }} />));
        }
        const find = selector => document.querySelector(selector);
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }
        function assertAligned(row, label) {
          const cell = row.querySelector(".backlog-name");
          const name = cell.children[0];
          const actions = cell.querySelector(".backlog-actions");
          const add = cell.querySelector(".ops-icon");
          check(!cell.querySelector("select"), label + ": no select");
          check(!cell.querySelector(".backlog-hint"), label + ": no layout backlog-hint");
          check(!cell.querySelector(".backlog-add"), label + ": no text Add");
          check(name.nextElementSibling === actions, label + ": actions after name");
          check(actions && actions.firstElementChild === add && add.nextElementSibling === null,
            label + ": actions wraps enqueue only");
          const described = add.getAttribute("aria-describedby");
          const hint = described && document.getElementById(described);
          check(hint && hint.classList.contains("sr-only"), label + ": describedby sr-only");
          check(hint && hint.textContent.trim().length > 0, label + ": describedby copy");
          const cellBox = cell.getBoundingClientRect();
          const addBox = add.getBoundingClientRect();
          const actionsBox = actions.getBoundingClientRect();
          const nameBox = name.getBoundingClientRect();
          check(Math.abs((nameBox.top + nameBox.bottom) / 2 - (addBox.top + addBox.bottom) / 2) < 8,
            label + ": same line");
          check(addBox.left - nameBox.right >= 4, label + ": gap after name");
          check(Math.abs(actionsBox.right - cellBox.right) <= 1,
            label + ": right edge " + actionsBox.right + " vs " + cellBox.right);
          check(!(nameBox.right > addBox.left + 1 && nameBox.bottom > addBox.top + 1 &&
            nameBox.top < addBox.bottom - 1 && nameBox.left < addBox.right - 1),
            label + ": name/add overlap");
          for (const node of cell.querySelectorAll('[role="status"], [role="alert"]')) {
            const box = node.getBoundingClientRect();
            check(box.top + 0.5 >= Math.max(addBox.bottom, actionsBox.bottom),
              label + ": feedback below");
          }
          return { add, hint, cell };
        }
        const shortRow = () => find('[aria-label="Enqueue Alpha to Build"]').closest("tr");
        render();
        check(!find(".backlog-name select"), "no select track");
        assertAligned(shortRow(), "default");
        assertAligned(
          find('[aria-label="Enqueue LongNameThatShouldWrapWithoutOverlappingTheQueueControls to Build"]').closest("tr"),
          "long name");
        const { add } = assertAligned(shortRow(), "before enqueue");
        flushSync(() => add.click());
        render();
        check(find('[aria-label="Queueing…"]'), "pending label");
        assertAligned(find('[aria-label="Queueing…"]').closest("tr"), "pending");
        check(!("graphId" in moves.at(-1)) && moves.at(-1).queueId === snapshot.queues[0].id, "selected queueId");
        update = { ...moves.at(-1), queueId: moves.at(-1).queueId ?? "", pending: false, error: "Refused" };
        render();
        check(!find('.backlog-name [role="alert"]'), "error uses host toast, no duplicate alert");
        assertAligned(shortRow(), "error");
        update = { ...moves.at(-1), queueId: moves.at(-1).queueId ?? "", pending: false };
        render();
        check(![...document.querySelectorAll('.backlog-name [role="status"]')]
          .some(node => /Added to/.test(node.textContent)), "no in-row success status");
        assertAligned(shortRow(), "success");
        update = undefined;
        snapshot.otherQueueMemberIds.b = ["a"];
        render();
        check(find('[aria-label="Already queued in Beta"]'), "other-queue member disabled naming Beta");
        check(!find('[aria-label="Already queued in Beta"]').closest("tr")?.draggable,
          "other-queue member not draggable");
        snapshot.members = [{ id: "a", name: "Alpha", status: "pending" }];
        snapshot.otherQueueMemberIds.b = [];
        render();
        check(find('[aria-label="Already queued in Build"]'), "queued on selected");
        assertAligned(find('[aria-label="Already queued in Build"]').closest("tr"), "queued");
        snapshot.selectedQueueId = "b";
        snapshot.members = [];
        snapshot.otherQueueMemberIds = { [snapshot.queues[0].id]: ["a"], b: [] };
        render();
        check(find('[aria-label="Already queued in Build"]'), "tab switch keeps holding-queue disable");
        check(find('[aria-label="Already queued in Build"]').getAttribute("aria-disabled") === "true",
          "holding queue named after tab switch");
        snapshot.queues = [];
        snapshot.members = [];
        snapshot.selectedQueueId = undefined;
        snapshot.otherQueueMemberIds = {};
        snapshot.graphs = [];
        update = undefined;
        render(snapshot);
        const emptyAdd = find(".backlog-actions .ops-icon");
        const emptyDescribed = emptyAdd.getAttribute("aria-describedby");
        const emptyHint = emptyDescribed && document.getElementById(emptyDescribed);
        check(emptyAdd.getAttribute("aria-disabled") === "true", "empty enqueue disabled");
        check(!emptyAdd.getAttribute("title"), "empty enqueue no native title");
        check(emptyHint && /No visible queues/i.test(emptyHint.textContent), "empty hint copy");
        check(!document.querySelector(".backlog-hint"), "no layout backlog-hint when empty");
        flushSync(() => emptyAdd.dispatchEvent(new PointerEvent("pointerenter")));
        const bubble = document.querySelector(".canopy-tooltip");
        check(bubble && /No visible queues/i.test(bubble.textContent), "empty hint bubble on hover");
        document.body.dataset.result = "passed";
      ` },
      bundle: true, jsx: "automatic", alias: { "@shared": resolve("shared") },
      outfile: resolve(dir, "test.js"),
    });
    const file = resolve(dir, "index.html");
    writeFileSync(file, `<link rel="stylesheet" href="test.css"><main></main>
      <script>window.onunhandledrejection = e => document.body.dataset.result ||= e.reason.message; window.posts = []; window.acquireVsCodeApi = () => ({postMessage: m => window.posts.push(m)}); window.onerror = msg => document.body.dataset.result ||= msg</script><script src="test.js"></script>`);
    for (const width of [1200, 760, 600]) {
      const run = spawnSync("chromium", ["--headless", "--disable-gpu", "--no-first-run", "--no-sandbox",
        `--window-size=${width},900`, "--user-data-dir=" + resolve(dir, "profile-" + width),
        "--virtual-time-budget=2000", "--dump-dom", pathToFileURL(file).href],
        { encoding: "utf8", timeout: 20000 });
      expect(run.status, `${width}px: ${run.stderr}`).toBe(0);
      expect(run.stdout.match(/data-result="([^"]*)"/)?.[1], `${width}px: ${run.stdout.slice(0, 500)}`)
        .toBe("passed");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45000);
