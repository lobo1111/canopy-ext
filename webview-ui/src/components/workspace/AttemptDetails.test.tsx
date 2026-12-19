import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { StepAttempt } from "@shared/protocol";
import { AttemptDetails, AttemptOutput, conversationFollows } from "./AttemptDetails";

describe("output rendering", () => {
  function render(fields: Partial<StepAttempt>) {
    return renderToStaticMarkup(
      <AttemptOutput attempt={{ id: "a", node_id: "A", status: "running", ...fields }} />,
    );
  }

  it("distinguishes metadata states and escapes structured data", () => {
    expect(render({})).toContain("Waiting for first output");
    expect(render({ status: "pending" })).toContain("Pending");
    expect(render({ status: "failed", checked: true })).toContain("No output returned");
    expect(render({ result: { data: "<script>" } })).toContain("&lt;script&gt;");
  });

  it("lists join branches before the structured payload", () => {
    const html = render({
      status: "pass",
      output: { kind: "join", branches: { design: { status: "pass" }, implement: { status: "running" } } },
    });
    expect(html).toContain("design · pass");
    expect(html).toContain("implement · running");
    expect(html).toContain('<ul class="join-branches">');
    expect(html.indexOf("design · pass")).toBeLessThan(html.indexOf("kind"));
    expect(html).toContain("View raw JSON");
  });

  it("renders reported Markdown once alongside structured fields", () => {
    const output = { reported_output: "# Done", count: 4 };
    const html = render({ output, result: output });
    expect(html.match(/<h1>Done<\/h1>/g)).toHaveLength(1);
    expect(html).toContain("count");
    expect(html.split("<details>")[0]).not.toContain("reported_output");
    expect(html).toContain("<dt>count</dt><dd>4</dd>");
    expect(html.match(/<details><summary>View raw JSON<\/summary><pre>/g)).toHaveLength(1);
    expect(html).toContain("&quot;reported_output&quot;");
  });

  it("reparses incomplete GFM snapshots safely", () => {
    let output = "";
    for (const part of ["#", " Heading\n\n-", " item \x60x", "\x60\n\n\x60\x60", "\x60\n  log", "\n\x60\x60\x60"]) {
      output += part;
      expect(render({ output })).toContain("step-output");
    }
    const html = render({ output });
    expect(html).toContain("<h1>Heading</h1>");
    expect(html).toContain("<li>item <code>x</code></li>");
    expect(html.match(/<pre/g)).toHaveLength(1);
    expect(html).toContain("<code>  log");
    expect(render({ output: "<script>alert(1)</script>\n\n[x](javascript:bad)" }))
      .not.toMatch(/<script|javascript:/);
  });
});

it("renders untrusted Markdown links and images as inert text", () => {
  const html = renderToStaticMarkup(<AttemptOutput attempt={{ id:"1", node_id:"n", status:"pass",
    output: "[title](https://example.com) ![alt](https://example.com/a.png)" }} />);
  expect(html).toContain("title alt");
  expect(html).not.toMatch(/<a |<img|https:/);
});

import { atBottom, reconcilePage } from "./conversationWatch";

it("reconciles reconnect overlap, missing sequences, epoch changes and earlier pages", () => {
  const rows = (...seqs: number[]) => seqs.map(seq => ({ seq, role: "Prompt" as const, text: "same" }));
  const page = { epoch: "e", first: 1, last: 6, state: "Live", rows: rows(4,5,6) };
  expect(reconcilePage(rows(3,4), "e", page, false)).toEqual(rows(5,6));
  expect(reconcilePage(rows(1), "e", page, false)).toBe("gap");
  expect(reconcilePage(rows(3), "e", { ...page, rows: rows(4,6) }, false)).toBe("gap");
  expect(reconcilePage(rows(3), "old", page, false)).toBe("reset");
  expect(reconcilePage(rows(1,2), "e", { ...page, first: 2 }, false)).toBe("reset");
  expect(reconcilePage(rows(3,4), "e", { ...page, rows: rows(1,2) }, true)).toEqual(rows(1,2));
  expect(atBottom({ scrollHeight: 100, scrollTop: 78, clientHeight: 20 })).toBe(true);
  expect(atBottom({ scrollHeight: 100, scrollTop: 77, clientHeight: 20 })).toBe(false);
});

describe("conversation visible helper", () => {
  it("follows only when details are visible and Conversation is selected", () => {
    expect(conversationFollows(false, "Conversation")).toBe(false);
    expect(conversationFollows(true, "Conversation")).toBe(true);
    expect(conversationFollows(true, "Input")).toBe(false);
    expect(conversationFollows(true, "Output")).toBe(false);
  });
});

describe("expanded Graph attempt", () => {
  function details(fields: Partial<StepAttempt>) {
    return renderToStaticMarkup(<AttemptDetails
      attempt={{ id: "a", node_id: "A", status: "running", ...fields }}
      data={{ events: [] }}
      projectHash="p" graphId="g" generation="1" retry={() => {}} />);
  }

  it.each([
    ["running", "partial", null, "Conversation"], ["pending", null, null, "Input"],
    ["pass", false, null, "Output"], ["failed", null, 0, "Output"],
    ["blocked", {}, null, "Output"], ["skipped", null, "done", "Output"],
    ["passed", null, null, "Input"], ["unknown", "draft", null, "Input"],
  ] as const)("defaults %s correctly", (status, output, result, selected) => {
    expect(details({ status, output, result })).toContain(`aria-selected="true" tabindex="0">${selected}</button>`);
  });

  it("renders nested prose and lists with one closed disclosure per structured root", () => {
    const html = details({ input: { values: [{ ok: false }, null, [], {}], message: "**First**" },
      error: { message: "Failed" }, blocker: ["Missing"], result: { count: 1 } });
    expect(html).toMatch(/<strong>First<\/strong>.*<dt>values<\/dt><dd><ul><li><dl><dt>ok<\/dt><dd>false.*<li>null.*No items.*No fields/s);
    expect(html.match(/<details><summary>View raw JSON/g)).toHaveLength(4);
    expect(html.split("<details>")[0]).not.toMatch(/&quot;|<pre>/);
  });

  it("mounts both scroll regions with accessible tabs and inert input", () => {
    const html = details({ prompt: "**Start** [link](https://example.com)",
      input: { prior: "<script>" }, output: "working" });
    expect(html).toContain('role="tablist" aria-label="Attempt details"');
    expect(html.match(/(?:Input|Conversation|Output)<\/button>/g)).toEqual([
      "Input</button>", "Conversation</button>", "Output</button>",
    ]);
    expect(html.match(/role="tabpanel"/g)).toHaveLength(3);
    expect(html.match(/hidden=""/g)).toHaveLength(2);
    expect(html).not.toMatch(/<h5|View output|<a |<script>|Execution ·/);
    expect(html).toContain("<strong>Start</strong>");
    expect(html).not.toMatch(/<button(?! class="btn secondary"| role="tab")/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toMatch(/CLI conversation.*Step output.*Partial output.*working/s);
  });

  it("keeps failed attempt metadata and a distinct result below Conversation", () => {
    const html = details({
      status: "failed", execution_id: "run-42", summary: "Build failed",
      error: "Exit 1", blocker: "Missing dependency", output: "Build log", result: "Failed checks",
    });
    expect(html).toMatch(/CLI conversation.*role="tabpanel".*Execution · run-42/s);
    expect(html).toMatch(/<strong>Summary<\/strong>.*<p>Build failed<\/p>/s);
    expect(html).toMatch(/<strong>Error<\/strong>.*<p>Exit 1<\/p>/s);
    expect(html).toMatch(/<strong>Blocker<\/strong>.*<p>Missing dependency<\/p>/s);
    expect(html).toMatch(/Build log.*<strong>Result<\/strong>.*Failed checks/s);
    expect(html).not.toMatch(/Partial output|Retry output/);
  });

  it("handles absent and duplicate input and keeps partial output during lookup failure", () => {
    expect(details({ status: "pending" })).toContain("Waiting for input");
    expect(details({ status: "pass" })).toContain("Initial input unavailable");
    const html = details({ input: "**once**", prompt: "**once**", output: "draft", lookupError: "failed" });
    expect(html.match(/<strong>once<\/strong>/g)).toHaveLength(1);
    expect(html).toMatch(/Retry conversation.*Output unavailable.*draft.*Retry output/s);
  });
});
