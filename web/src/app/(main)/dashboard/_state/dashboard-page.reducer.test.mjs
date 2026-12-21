import { api } from "@/lib/api";
import { createQueryClient } from "@/lib/query/client";

import { dashboardPageReducer, initialDashboardPageState } from "./dashboard-page.reducer.ts";
import { dashboardQueries } from "./dashboard-queries.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("token view keeps unrelated preferences", () => {
  const view = dashboardPageReducer(initialDashboardPageState, { type: "tokenViewChanged", patch: { days: 7 } });
  assert.deepEqual(view, { days: 7, version: "old", tab: "all" });
});

test("one dashboard refresh uses only the eleven displayed sources and leaves approvals to the layout", async (t) => {
  const calls = [];
  const sources = {
    tasks: { tasks: [] },
    dashboardFindings: { total: 0, recent: [] },
    stats: {},
    settings: {},
    activity: { items: [] },
    conversationTokens: [],
    traffic: { exchanges: [] },
    assetCounts: {},
    tools: [],
    llmProfiles: [],
    usageStats: {},
  };
  for (const [name, value] of Object.entries(sources)) {
    t.mock.method(api, name, async () => {
      calls.push(name);
      return value;
    });
  }
  for (const name of ["interceptPending", "tokenStats", "agents", "mcpServers", "skills", "findings"]) {
    t.mock.method(api, name, () => assert.fail(`unexpected dashboard request: ${name}`));
  }
  await Promise.all(Object.values(dashboardQueries()).map((query) => query.queryFn()));
  assert.deepEqual(calls.sort(), Object.keys(sources).sort());
});

test("independent polls retain a failed source, share unchanged data and scope company totals", async (t) => {
  const client = createQueryClient();
  t.after(() => client.clear());
  const rows = [{ id: "one", nested: { status: "done" } }, { id: "two" }];
  t.mock.method(api, "tasks", async () => ({ tasks: structuredClone(rows) }));
  t.mock.method(api, "dashboardFindings", async (company) => ({ total: 513, recent: [], company }));
  const queries = dashboardQueries("A");
  assert.equal(Object.keys(queries).length, 11);
  assert.equal(Object.values(queries).filter((q) => q.refetchInterval === 5000).length, 6);
  assert.notDeepEqual(queries.findings.queryKey, dashboardQueries("B").findings.queryKey);
  const first = await client.fetchQuery(queries.tasks);
  await client.fetchQuery(queries.tasks);
  assert.equal(client.getQueryData(queries.tasks.queryKey), first);
  const totals = await client.fetchQuery(queries.findings);
  assert.equal(totals.company, "A");
  assert.equal(totals.total, 513);
  rows[1].id = "updated";
  const failure = new Error("test outage");
  t.mock.method(console, "error", () => undefined);
  const [failed, refreshed] = await Promise.allSettled([
    client.fetchQuery({
      ...queries.findings,
      queryFn: async () => {
        throw failure;
      },
    }),
    client.fetchQuery(queries.tasks),
  ]);
  assert.equal(failed.reason, failure);
  assert.equal(client.getQueryData(queries.findings.queryKey), totals);
  assert.equal(client.getQueryData(queries.tasks.queryKey)[0], first[0]);
  assert.equal(refreshed.value[1].id, "updated");
});
