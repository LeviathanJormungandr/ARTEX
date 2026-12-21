import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (file) => readFileSync(new URL("../extension/" + file, import.meta.url), "utf8");

test("the worker rejects insecure stored settings at start and flush, and disallows redirects", async () => {
  const calls = [];
  const listener = { addListener() {} };
  const settings = { token: crypto.randomUUID() };
  const context = vm.createContext({
    URL,
    chrome: {
      storage: { local: { get: async () => settings }, session: { set() {} } },
      debugger: { onEvent: listener, onDetach: listener },
      runtime: { onMessage: listener },
    },
    importScripts: (path) => vm.runInContext(read(path), context),
    fetch: async (url, options) => {
      calls.push([url, options.redirect]);
      throw new Error("offline");
    },
  });
  vm.runInContext(read("background.js"), context);
  vm.runInContext("session.queue.push({})", context);
  for (const invalid of ["http://localhost:8787", "http://example.org", "invalid", "https://user@example.org", "https://example.org/?q=1"]) {
    settings.serverUrl = invalid;
    assert.equal((await context.start()).ok, false);
    await context.flush();
  }
  assert.equal(calls.length, 0);
  settings.serverUrl = "https://example.org/base/";
  await context.flush();
  assert.deepEqual(calls, [["https://example.org/base/api/traffic/ingest", "error"]]);
  const manifest = JSON.parse(read("manifest.json"));
  assert.deepEqual(manifest.host_permissions, ["https://*/*"]);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src https:/);
});
