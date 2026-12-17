import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelMenuList } from "@/app/agentic-chat/chat-ui";
import { createAgentDriver } from "./agent-model";
import { createRunGuard } from "./run-guard";
import { CLAUDE_MODEL_ID, MODCLUSTER_MODEL_ID, listModels } from "./models";
import { buildModclusterRequest, parseToolCall, turnFromModcluster } from "./modcluster";
import { TOOL_SCHEMAS } from "./tools";
import type { AgenticMessage } from "./types";

const shot = "aW1hZ2U=";

test("the picker leads with MODCLUSTER and the exact free model row", () => {
  const models = listModels({ MODCLUSTER_API_KEY: "present", ANTHROPIC_API_KEY: "present" }).filter(
    (model) => model.provider === "modcluster" || model.provider === "anthropic"
  );
  const html = renderToStaticMarkup(createElement(ModelMenuList, { models, value: CLAUDE_MODEL_ID, onChange: () => undefined }));
  assert.ok(html.indexOf("ModCluster") < html.indexOf("Anthropic"));
  assert.match(html, /ModCluster RWKV Base \(Free AI\)/);
  assert.match(html, /Free · fast · tool calling/);
  const start = html.indexOf('data-model-id="modcluster-rwkv-base"');
  const row = html.slice(start, html.indexOf("data-model-id=", start + 10));
  assert.equal(/\sdisabled(?:=|\s|>)/.test(row), false);
  assert.match(row, /Free · fast · tool calling/);
  assert.equal(row.includes("vision"), false);
  assert.equal(row.includes("computer"), false);
});

test("the request uses the model card tool format and drops images and the desktop", () => {
  const messages: AgenticMessage[] = [
    { role: "user", content: "What's the weather in Lagos?" },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "call-1", name: "web_search", input: { query: "Lagos weather", extra: true } }],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "call-1", content: "Sunny, 31 C. ".repeat(200) },
        { type: "image", source: { type: "base64", media_type: "image/png", data: shot } },
      ],
    },
  ];
  const request = buildModclusterRequest({
    system: "You are the user's autonomous assistant.\n\nCurrent todo list:\n- [pending] Check the weather",
    messages,
    tools: TOOL_SCHEMAS,
  });
  assert.equal(request.tools.some((tool) => tool.name === "use_computer"), false);
  assert.equal(request.tools.some((tool) => tool.name === "web_search"), true);
  const system = request.messages[0];
  assert.equal(system?.role, "system");
  assert.match(system?.content ?? "", /<tool_call>/);
  assert.match(system?.content ?? "", /web_search/);
  assert.match(system?.content ?? "", /Current todo list/);
  assert.equal((system?.content ?? "").includes("use_computer"), false);
  const assistant = request.messages.find((message) => message.role === "assistant");
  assert.deepEqual(assistant?.tool_call, { name: "web_search", arguments: { query: "Lagos weather", extra: true } });
  const tool = request.messages.find((message) => message.role === "tool");
  assert.ok((tool?.content ?? "").length <= 800);
  assert.match(JSON.stringify(request), /Image input is unavailable/);
  assert.equal(JSON.stringify(request).includes(shot), false);
});

test("a hosted reply becomes text, and a known tool call keeps only declared arguments", () => {
  const tools = [
    {
      name: "web_search",
      description: "Search the public web.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  ];
  const text = turnFromModcluster({ reply: "Hello from the small model.", tool_call: null }, tools);
  assert.equal(text.content[0]?.type, "text");
  if (text.content[0]?.type === "text") assert.equal(text.content[0].text, "Hello from the small model.");
  assert.equal(text.usage, undefined);

  const call = turnFromModcluster(
    { reply: "", tool_call: { name: "web_search", arguments: { query: "Lagos", unit: "Celsius" } } },
    tools
  );
  const block = call.content[0];
  assert.equal(block?.type, "tool_use");
  if (block?.type === "tool_use") {
    assert.equal(block.name, "web_search");
    assert.deepEqual(block.input, { query: "Lagos" });
    assert.match(block.id, /^mc_/);
  }

  const tagged = turnFromModcluster({ reply: '<tool_call>{"name":"web_search","arguments":{"query":"news"}}</tool_call>' }, tools);
  assert.equal(tagged.content[0]?.type, "tool_use");

  const cased = turnFromModcluster(
    { reply: "", tool_call: { name: "web_search", arguments: { query: "Lagos", unit: "Celsius" } } },
    [
      {
        name: "web_search",
        description: "Search",
        parameters: { type: "object", properties: { query: { type: "string" }, unit: { type: "string", enum: ["celsius", "fahrenheit"] } }, required: ["query"] },
      },
    ]
  );
  const casedBlock = cased.content[0];
  assert.equal(casedBlock?.type, "tool_use");
  if (casedBlock?.type === "tool_use") assert.equal(casedBlock.input.unit, "celsius");

  const unknown = turnFromModcluster(
    { reply: '<tool_call>{"name":"use_computer","arguments":{"task":"open a browser"}}</tool_call>' },
    tools
  );
  assert.equal(unknown.content[0]?.type, "text");
  assert.equal(parseToolCall("no call here"), null);
  assert.equal(parseToolCall('<tool_call>{"name":"web_search","arguments":"not-json"}</tool_call>'), null);
});

test("selecting the model and sending a message returns the hosted reply", async () => {
  const seen: { url: string; authorization: string; body: { model?: string; input?: { messages?: { role: string; content?: string }[] } } }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      authorization: headers.get("authorization") ?? "",
      body: JSON.parse(String(init?.body ?? "{}")) as { model?: string; input?: { messages?: { role: string; content?: string }[] } },
    });
    return new Response(JSON.stringify({ output: { reply: "Hi. I am the free RWKV model.", tool_call: null } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const secret = "mc_live_test_secret";
  const driver = createAgentDriver({ env: { MODCLUSTER_API_KEY: secret }, fetchImpl });
  const turn = await driver.complete({
    system: "You are a helpful assistant.",
    messages: [{ role: "user", content: "Say hello in one sentence." }],
    tools: TOOL_SCHEMAS,
    modelId: MODCLUSTER_MODEL_ID,
  });
  assert.equal(turn.content.some((block) => block.type === "text" && block.text === "Hi. I am the free RWKV model."), true);
  assert.equal(turn.usage, undefined);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, "https://modcluster.com/api/v1/run");
  assert.equal(seen[0]?.authorization, `Bearer ${secret}`);
  assert.equal(seen[0]?.body.model, "content/chat");
  assert.equal(seen[0]?.body.input?.messages?.some((message) => message.content === "Say hello in one sentence."), true);
  assert.equal(JSON.stringify(turn).includes(secret), false);
  assert.equal(JSON.stringify(seen[0]?.body).includes("use_computer"), false);
});

test("a free model turn does not consult the credit ledger", async () => {
  const guard = createRunGuard("free-user", "free-run");
  assert.equal(await guard.beforeModel(MODCLUSTER_MODEL_ID), null);
  assert.equal(
    await guard.afterModel(MODCLUSTER_MODEL_ID, { inputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 40 }),
    null
  );
});

test("a live hosted reply is returned when MODCLUSTER_API_KEY is set", async (t) => {
  if (!process.env.MODCLUSTER_API_KEY?.trim()) {
    t.skip("MODCLUSTER_API_KEY is not set");
    return;
  }
  const driver = createAgentDriver();
  const turn = await driver.complete({
    system: "You are a helpful assistant.",
    messages: [{ role: "user", content: "Reply with exactly: pong" }],
    tools: [],
    modelId: MODCLUSTER_MODEL_ID,
  });
  const text = turn.content.filter((block) => block.type === "text").map((block) => (block.type === "text" ? block.text : "")).join("\n");
  assert.ok(text.trim().length > 0, "hosted model returned an empty reply");
  assert.equal(turn.usage, undefined);
  console.log("LIVE_MODCLUSTER_REPLY", JSON.stringify(text.slice(0, 400)));
});
