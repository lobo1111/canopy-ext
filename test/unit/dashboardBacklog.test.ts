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
  queues: [{ id: "11111111-1111-4111-8111-111111111111", name: "" }],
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
        import { PanelView } from "./components/PanelView";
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
            if (m.action === "add") update = { ...m, pending:true };
          }} />));
        }
        const find = selector => document.querySelector(selector);
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }
        function click(button) {
          button.focus();
          flushSync(() => button.click());
          check(document.activeElement === button, "lost focus on " + button.outerHTML);
        }
        snapshot.graphs.unshift({...graph,id:"other",name:"Other",queueId:"hidden",queueName:"Hidden"},
          {...graph,id:"none",name:"Unbound",queueId:undefined});
        snapshot.otherQueueMemberIds = {hidden:[]};
        render();
        const add = find('[aria-label="Add Zulu to queue"]');
        let picker = find('[aria-label="Graph for Zulu"]');
        const choose = id => {
          picker.value = id;
          flushSync(() => picker.dispatchEvent(new Event("change",{bubbles:true})));
        };
        const submissions = () => window.posts.filter(m => m.type === "queueSpec");
        function respond(ok) {
          flushSync(() => window.dispatchEvent(new MessageEvent("message",{data:{
            ...submissions().at(-1),type:"specActionResult",action:"queue",ok,message:ok?"Queued":"Refused"
          }})));
        }
        check(picker.nextElementSibling === add && picker.value === "g", "ordered default");
        choose("none");
        click(add);
        check(!submissions().length && add.ariaDisabled === "true" &&
          document.getElementById(add.getAttribute("aria-describedby")).textContent.includes("No queue"),"unbound");
        choose("other");
        click(add);
        render();
        click(add);
        check(submissions().length === 1 && submissions()[0].graphId === "other" &&
          submissions()[0].queueId === "hidden" && submissions()[0].specId === "z" &&
          submissions()[0].projectHash === "p" && !find("[role=region]") && add.textContent === "Queueing…" &&
          find('[aria-label="Graph for Alpha"]').value === "g", "row add");
        choose("g");
        click(add);
        check(submissions().length === 1, "pending across choices");
        respond(false);
        check(!find(".backlog-name [role=alert]"), "late failure scoped");
        click(add);
        check(submissions().length === 2 && submissions()[1].graphId === "g" &&
          submissions()[1].queueId === graph.queueId && !moves.length, "default queue");
        respond(true);
        const original = snapshot.members;
        snapshot.members = [...original, snapshot.specs[0]];
        render();
        check(document.activeElement === add && add.textContent === "Queued", "add focus");
        snapshot.members = original;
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
          render();
          check(!find("[role=region]"), "selection restored after completion");
          picker = find('[aria-label="Graph for Zulu"]');
          choose("other");
          check(picker.value === "other", "selection before remount");
          click(find("#workspace-backlog"));
          check(find('[aria-sort=ascending]') && document.querySelectorAll(".backlog-disclosure").length === 3 && find("input[type=search]"), "sort or filters");
          click(find("#workspace-dashboard"));
          check(find('[aria-label="Graph for Zulu"]').value === "g", "reset on remount");
          click(find('[aria-label="Expand Zulu"]'));
          render(snapshot.specs.slice(1));
          setTimeout(() => {
            check(document.activeElement === find(".backlog-tab h2") &&
              document.body.textContent.includes("Spec unavailable: z"), "missing row focus");
            const strip = find(".queue-strip");
            const drag = type => new DragEvent(type, { bubbles:true, dataTransfer:new DataTransfer(), clientX:9999 });
            find("[data-position]").dispatchEvent(drag("dragstart"));
            render();
            strip.dispatchEvent(drag("drop"));
            check(!moves.length, "accepted stale drag");
            click(find('[aria-label="Move First Right"]'));
            check(moves.length === 1 && moves[0].action === "move" && moves[0].beforeSpecId === null &&
              moves[0].expected.join() === "First,Last", "pending move");
            find("[data-position]").dispatchEvent(drag("dragstart"));
            strip.dispatchEvent(drag("drop"));
            check(moves.length === 2 && moves[1].action === "move" && moves[1].specId === "First" &&
              moves[1].beforeSpecId === null, "pending drag");
            click(find('[aria-label="Expand Alpha"]'));
            const select = find(".backlog-detail select");
            select.value = "alternate";
            flushSync(() => select.dispatchEvent(new Event("change", { bubbles:true })));
            const rowAdd = find('.backlog-add[aria-label="Add Alpha to queue"]');
            const readerAdd = find(".backlog-detail button.secondary");
            click(rowAdd);
            render();
            check(submissions().at(-1).queueId === graph.queueId && submissions().at(-1).specId === "a" && readerAdd.disabled &&
              find('[aria-label="Run now Alpha"]').disabled, "selected queue and shared pending");
            respond(false);
            render();
            check(document.activeElement === rowAdd && !readerAdd.disabled &&
              find('.backlog-name [role="alert"]').textContent === "Refused" &&
              !find('.backlog-detail [role="alert"]'), "row error routing");
            flushSync(() => readerAdd.click());
            render();
            check(moves.at(-1).queueId === graph.queueId && !moves.at(-1).graphId && rowAdd.ariaDisabled === "true",
              "reader uses Dashboard queue despite alternate graph");
            update = undefined;
            snapshot.queues.push({id:"b", name:"Beta"});
            render();
            const tabs = document.querySelectorAll(".project-queues [role=tab]");
            const count = window.posts.length;
            const createTool = find('.queue-tools [aria-label="Create queue"]');
            const hideTool = find('.queue-tools [aria-label="Hide queue"]');
            flushSync(() => hideTool.click());
            check(hideTool.disabled && !find(".queue-form"), "blocked hide");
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
            click(tabs[1]);
            snapshot.selectedQueueId = "b";
            snapshot.otherQueueMemberIds[graph.queueId] = [];
            snapshot.members = [];
            render();
            reply(window.posts.at(-1).request);
            check(!find("[data-position]") && find(".queue-strip") && tabs[1].ariaSelected === "true", "B empty");
            const alpha = find('.backlog-add[aria-label="Add Alpha to queue"]');
            alpha.closest("tr").dispatchEvent(drag("dragstart"));
            find(".queue-strip").dispatchEvent(drag("drop"));
            check(moves.at(-1).queueId === "b" && moves.at(-1).specId === "a" && !moves.at(-1).expected.length, "drop to B");
            update = undefined;
            render();
            click(alpha);
            check(submissions().at(-1).queueId === graph.queueId && submissions().at(-1).graphId === "g" &&
              tabs[1].ariaSelected === "true", "row independent of tab B");
            respond(true);
            update = undefined;
            render();
            const beforeForms = window.posts.length;
            for (const tool of [createTool, hideTool]) {
              for (const escape of [true,false]) {
                flushSync(() => tool.click());
                check(find(".queue-form").previousElementSibling.matches(".queue-chrome"), "inline form");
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
            snapshot.queues.push({id:"c",name:"Gamma"});
            snapshot.selectedQueueId = "c";
            render();
            reply(created);
            check(find(".project-queues [aria-selected=true]").textContent === "Gamma", "created selected");
            flushSync(() => hideTool.click());
            check(document.activeElement.textContent === "Cancel" && find(".queue-form").textContent.includes("stay in Canopy"), "hide confirmation");
            snapshot.members = original;
            render();
            check(find(".queue-form .btn").disabled && find("#hide-reason"), "refreshed hide block");
            flushSync(() => find(".queue-form").requestSubmit());
            check(window.posts.at(-1).request === created, "blocked submit sent nothing");
            snapshot.members = [];
            render();
            flushSync(() => find(".queue-form").requestSubmit());
            const hidden = window.posts.at(-1).request;
            check(hidden.action === "hide" && hidden.queueId === "c", "hide selected");
            snapshot.queues.pop();
            snapshot.selectedQueueId = graph.queueId;
            snapshot.members = original;
            render();
            reply(hidden);
            check(!find(".project-queues [role=tablist]").textContent.includes("Gamma") && document.body.textContent.includes("Gamma hidden from this project") && find("[data-position]"), "hide fallback");
            snapshot.queues = [snapshot.queues[0]];
            snapshot.members = [];
            snapshot.graphs = [];
            render();
            flushSync(() => hideTool.click());
            flushSync(() => find(".queue-form").requestSubmit());
            const last = window.posts.at(-1).request;
            check(last.action === "hide" && last.queueId === graph.queueId, "hide last");
            snapshot.queues = [];
            snapshot.selectedQueueId = undefined;
            render();
            let focusFrame;
            window.requestAnimationFrame = callback => { focusFrame = callback; return 1; };
            reply(last);
            focusFrame();
            check(document.activeElement === createTool && !hideTool.isConnected, "last hide focus");
            document.body.dataset.result = "passed";
          }, 50);
        }, 50);
      ` },
      bundle: true, jsx: "automatic", alias: { "@shared": resolve("shared") },
      outfile: resolve(dir, "test.js"),
    });
    const file = resolve(dir, "index.html");
    writeFileSync(file, `<link rel="stylesheet" href="test.css"><main></main>
      <script>window.posts = []; window.acquireVsCodeApi = () => ({postMessage: m => window.posts.push(m)}); window.onerror = msg => document.body.dataset.result ||= msg</script><script src="test.js"></script>`);
    const run = spawnSync("chromium", ["--headless", "--disable-gpu", "--no-first-run", "--no-sandbox",
      "--user-data-dir=" + resolve(dir, "profile"), "--virtual-time-budget=2000", "--dump-dom",
      pathToFileURL(file).href], { encoding: "utf8", timeout: 20000 });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.match(/data-result="([^"]*)"/)?.[1], run.stdout.slice(0, 500)).toBe("passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
