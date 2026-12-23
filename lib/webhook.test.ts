import test from "node:test";
import assert from "node:assert/strict";
import { checkWebhookUrl } from "./webhook.ts";

for (const url of [
  "https://localhost/", "https://localhost./", "https://LOCALHOST./hook", "https://localhost../",
  "https://app.localhost/", "https://app.localhost./",
  "https://metadata.google.internal/", "https://metadata.google.internal./",
  "https://printer.local/", "https://printer.local./",
  "https://intranet/", "https://intranet./", "https://127.0.0.1/", "https://127.0.0.1./", "https://[::1]/",
]) {
  test(`refuses the local or IP host in ${url}`, () => assert.equal(checkWebhookUrl(url).ok, false));
}

for (const url of ["https://hooks.example.com/a?b=1", "https://hooks.example.com./a", "https://localhost.example.com/", "https://notlocalhost.com/"]) {
  test(`accepts the public host in ${url}`, () => assert.deepEqual(checkWebhookUrl(url), { ok: true, url }));
}
