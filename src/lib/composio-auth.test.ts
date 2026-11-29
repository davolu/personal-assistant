import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classifyToolkit, customAuthBody, managedAuthBody, matchToolkit, redactSecrets, secretState } from "./composio-auth";

const gmail = {
  slug: "gmail",
  name: "Gmail",
  composio_managed_auth_schemes: ["OAUTH2"],
  auth_config_details: [{ mode: "OAUTH2", fields: { connected_account_initiation: { required: [] } } }],
};

const apiKeyApp = {
  slug: "videolab",
  name: "Video Lab",
  composio_managed_auth_schemes: [],
  auth_config_details: [
    {
      mode: "API_KEY",
      fields: { connected_account_initiation: { required: [{ name: "generic_api_key", displayName: "API key" }] } },
    },
  ],
};

test("managed oauth opens a redirect and an api key stays a secret field", () => {
  assert.equal(classifyToolkit(gmail).mode, "oauth");
  const secret = classifyToolkit(apiKeyApp);
  assert.equal(secret.mode, "secret");
  if (secret.mode === "secret") {
    assert.equal(secret.scheme, "API_KEY");
    assert.deepEqual(secret.fields, [{ name: "generic_api_key", label: "API key" }]);
  }
  assert.equal(classifyToolkit({ slug: "open", name: "Open", no_auth: true }).mode, "none");
  assert.equal(classifyToolkit({ slug: "odd", name: "Odd", auth_config_details: [{ mode: "CUSTOM" }] }).mode, "unsupported");
  assert.equal(classifyToolkit(null).mode, "missing");
});

test("a longer toolkit slug is not treated as the one that was asked for", () => {
  const items = [
    { slug: "videolab_mcp", name: "Video Lab MCP" },
    { slug: "videolab", name: "Video Lab" },
  ];
  assert.equal(matchToolkit(items, "videolab", "Video Lab")?.slug, "videolab");
  assert.equal(matchToolkit([{ slug: "videolab_mcp", name: "Video Lab MCP" }], "videolab", "Video Lab"), null);
});

test("auth bodies follow the toolkit scheme and secrets stay out of errors", () => {
  assert.equal((managedAuthBody("gmail").auth_config as { type: string }).type, "use_composio_managed_auth");
  assert.equal((customAuthBody("videolab", "API_KEY").auth_config as { type: string }).type, "use_custom_auth");
  const state = secretState("API_KEY", { generic_api_key: "super-secret-value" }, [{ name: "generic_api_key", label: "API key" }]);
  assert.equal(state.val.generic_api_key, "super-secret-value");
  assert.throws(() => secretState("API_KEY", {}, [{ name: "generic_api_key", label: "API key" }]), /missing/);
  assert.equal(redactSecrets("rejected super-secret-value", ["super-secret-value"]), "rejected …");
  assert.doesNotMatch(String((() => { try { secretState("API_KEY", { generic_api_key: "" }, [{ name: "generic_api_key", label: "API key" }]); return ""; } catch (error) { return error instanceof Error ? error.message : ""; } })()), /super-secret/);
});

test("the connect click opens a tab before the request, and the route does not log the body", () => {
  const client = readFileSync(new URL("../app/automatia/AutomatiaClient.tsx", import.meta.url), "utf8");
  const connect = client.slice(client.indexOf("async function connectApp"));
  assert.ok(connect.indexOf("window.open") > 0);
  assert.ok(connect.indexOf("window.open") < connect.indexOf("fetch("));
  const route = readFileSync(new URL("../app/api/automatia/connect/route.ts", import.meta.url), "utf8");
  assert.match(route, /action === "secret"/);
  assert.doesNotMatch(route, /console\.(log|error|info|debug)/);
});
