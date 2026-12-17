import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelMenuList } from "@/app/agentic-chat/chat-ui";
import { createAgentDriver } from "./agent-model";
import { createRunGuard } from "./run-guard";
import { CLAUDE_MODEL_ID, MODCLUSTER_MODEL_ID, listModels } from "./models";
import {
  MODCLUSTER_TOOL_FAILURE,
  buildModclusterRequest,
  completeModcluster,
  interpretModclusterOutput,
  parseToolCall,
  planModclusterTurn,
} from "./modcluster";
import { TOOL_SCHEMAS } from "./tools";
import type { AgenticMessage } from "./types";

const shot = "aW1hZ2U=";
const FULL_SYSTEM = "You are the user's autonomous assistant.\n\nCurrent todo list:\n- [pending] Check the weather\nuse_computer stays on the desktop.";
const GARBAGE = "Your message has been verified successfully. It is now an error.";

/** Recorded shape from the content/chat docs: reply is null and tool_call is the trained JSON. */
const WEATHER_OUTPUT = {
  model: "content/chat",
  reply: null,
  tool_call: { name: "get_weather", arguments: { city: "Lagos", unit: "Celsius" } },
  raw: '<tool_call>{"name":"get_weather","arguments":{"city":"Lagos","unit":"Celsius"}}</tool_call>',
};

const GMAIL_OUTPUT = {
  model: "content/chat",
  reply: null,
  tool_call: { name: "get_latest_email", arguments: { query: "latest" } },
  raw: '<tool_call>{"name":"get_latest_email","arguments":{"query":"latest"}}</tool_call>',
};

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

test("a weather ask uses the trained prompt and the weather tool, not the full assistant prompt", () => {
  const request = buildModclusterRequest({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whara rhe weather?" }],
    tools: TOOL_SCHEMAS,
  });
  const names = request.tools?.map((tool) => tool.name) ?? [];
  assert.equal(names[0], "get_weather");
  assert.ok(names.includes("search_web"));
  assert.ok(names.length >= 2 && names.length <= 3);
  assert.equal(names.includes("web_search"), false);
  assert.equal(names.includes("use_computer"), false);
  const system = request.messages[0];
  assert.equal(system?.role, "system");
  assert.match(system?.content ?? "", /You are a helpful assistant\. You can use these tools when needed/);
  assert.match(system?.content ?? "", /<tool_call>/);
  assert.match(system?.content ?? "", /"name":"get_weather"/);
  assert.equal((system?.content ?? "").includes("autonomous assistant"), false);
  assert.equal((system?.content ?? "").includes("Current todo list"), false);
  assert.equal((system?.content ?? "").includes("use_computer"), false);
  assert.equal(request.temperature, 0);
  assert.ok(request.max_tokens <= 300);
});

test("a Gmail ask offers email tools and maps a recorded call onto search_tools", () => {
  const plan = planModclusterTurn({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whats my latest Gmail?" }],
    tools: TOOL_SCHEMAS,
  });
  const names = plan.request.tools?.map((tool) => tool.name) ?? [];
  assert.deepEqual(names.slice(0, 2), ["get_latest_email", "search_email"]);
  assert.equal(names.includes("web_search"), false);
  assert.equal(names.includes("search_web"), false);
  assert.equal(plan.requireCall, true);
  const turn = interpretModclusterOutput(GMAIL_OUTPUT, plan);
  assert.equal(turn.invalid, false);
  const block = turn.turn.content[0];
  assert.equal(block?.type, "tool_use");
  if (block?.type !== "tool_use") return;
  assert.equal(block.name, "search_tools");
  assert.deepEqual(block.input, { queries: [{ use_case: "Get the latest email in Gmail. latest" }] });
});

test("a Gmail search result becomes one read_email call on the real slug", () => {
  const messages: AgenticMessage[] = [
    { role: "user", content: "Whats my latest Gmail?" },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "search-1", name: "search_tools", input: { queries: [{ use_case: "Get the latest email in Gmail. latest" }] } }],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "search-1", content: '{"primary_tool_slugs":["GMAIL_FETCH_EMAILS"],"has_active_connection":true}' }],
    },
  ];
  const plan = planModclusterTurn({ system: FULL_SYSTEM, messages, tools: TOOL_SCHEMAS });
  assert.deepEqual(plan.request.tools?.map((tool) => tool.name), ["read_email"]);
  assert.equal(JSON.stringify(plan.request.tools).includes("GMAIL_FETCH_EMAILS"), false);
  const turn = interpretModclusterOutput(
    { reply: null, tool_call: { name: "read_email", arguments: { query: "latest" } } },
    plan
  );
  const block = turn.turn.content[0];
  assert.equal(block?.type, "tool_use");
  if (block?.type !== "tool_use") return;
  assert.equal(block.name, "execute_tools");
  assert.deepEqual(block.input, {
    tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { q: "latest" } }],
    thought: "Read the latest Gmail message",
  });

  const disconnected = planModclusterTurn({
    system: FULL_SYSTEM,
    messages: [
      messages[0]!,
      messages[1]!,
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "search-1", content: '{"has_active_connection": false, "primary_tool_slugs":["GMAIL_FETCH_EMAILS"]}' }],
      },
    ],
    tools: TOOL_SCHEMAS,
  });
  assert.equal(disconnected.request.tools, undefined);
});

test("a recorded weather call maps onto web search with the trained arguments", () => {
  const plan = planModclusterTurn({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "What's the weather in Lagos right now? Use celsius." }],
    tools: TOOL_SCHEMAS,
  });
  const turn = interpretModclusterOutput(WEATHER_OUTPUT, plan);
  assert.equal(turn.invalid, false);
  const block = turn.turn.content[0];
  assert.equal(block?.type, "tool_use");
  if (block?.type !== "tool_use") return;
  assert.equal(block.name, "web_search");
  assert.equal(block.input.query, "current weather in Lagos (celsius)");
  assert.equal(JSON.stringify(block.input).includes("Celsius"), false);
  assert.equal(parseToolCall("no call here"), null);
  assert.equal(parseToolCall('<tool_call>{"name":"get_weather","arguments":"not-json"}</tool_call>'), null);
});

test("plain chat keeps the short system prompt and a factual answer", () => {
  const plan = planModclusterTurn({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Who is the president of American?" }],
    tools: TOOL_SCHEMAS,
  });
  assert.equal(plan.requireCall, false);
  assert.equal(plan.request.tools?.some((tool) => tool.name === "get_latest_email"), false);
  assert.equal(plan.request.tools?.some((tool) => tool.name === "get_weather"), false);
  const system = plan.request.messages[0]?.content ?? "";
  assert.match(system, /^You are a helpful assistant/);
  assert.equal(system.includes("autonomous assistant"), false);
  const turn = interpretModclusterOutput({ reply: "The President of the United States of America is Joe Biden.", tool_call: null }, plan);
  assert.equal(turn.invalid, false);
  assert.equal(turn.turn.content[0]?.type, "text");
  if (turn.turn.content[0]?.type === "text") assert.match(turn.turn.content[0].text, /Joe Biden/);
});

test("images and the desktop stay out of the free model prompt", () => {
  const messages: AgenticMessage[] = [
    { role: "user", content: "What's the weather in Lagos?" },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "call-1", name: "web_search", input: { query: "current weather in Lagos (celsius)" } }],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "call-1", content: "Sunny, 31 C. ".repeat(200) },
        { type: "image", source: { type: "base64", media_type: "image/png", data: shot } },
      ],
    },
  ];
  const request = buildModclusterRequest({ system: FULL_SYSTEM, messages, tools: TOOL_SCHEMAS });
  assert.equal(request.tools, undefined);
  const assistant = request.messages.find((message) => message.role === "assistant");
  assert.match(assistant?.content ?? "", /<tool_call>\{"name":"get_weather","arguments":\{"city":"Lagos","unit":"celsius"\}\}<\/tool_call>/);
  const tool = request.messages.find((message) => message.role === "tool");
  assert.ok((tool?.content ?? "").length <= 700);
  assert.match(JSON.stringify(request), /Image input is unavailable/);
  assert.equal(JSON.stringify(request).includes(shot), false);
  assert.equal(JSON.stringify(request).includes("use_computer"), false);
});

test("an invalid tool reply is retried once and never shown", async () => {
  const bodies: { tools?: { name: string }[]; temperature?: number }[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { input?: { tools?: { name: string }[]; temperature?: number } };
    bodies.push({ tools: body.input?.tools, temperature: body.input?.temperature });
    const output = bodies.length === 1 ? { reply: GARBAGE, tool_call: null } : WEATHER_OUTPUT;
    return new Response(JSON.stringify({ output }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const turn = await completeModcluster({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whara rhe weather?" }],
    tools: TOOL_SCHEMAS,
    env: { MODCLUSTER_API_KEY: "mc_test_secret" },
    fetchImpl,
  });
  assert.equal(bodies.length, 2);
  assert.ok((bodies[0]?.tools?.length ?? 0) >= 2);
  assert.deepEqual(bodies[1]?.tools?.map((tool) => tool.name), ["get_weather"]);
  const block = turn.content[0];
  assert.equal(block?.type, "tool_use");
  if (block?.type === "tool_use") assert.equal(block.name, "web_search");
  assert.equal(JSON.stringify(turn).includes("verified"), false);
});

test("two invalid replies become the friendly message", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ output: { reply: GARBAGE, tool_call: null } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const turn = await completeModcluster({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whats my latest Gmail?" }],
    tools: TOOL_SCHEMAS,
    env: { MODCLUSTER_API_KEY: "mc_test_secret" },
    fetchImpl,
  });
  assert.equal(calls, 2);
  assert.equal(turn.content[0]?.type, "text");
  if (turn.content[0]?.type === "text") assert.equal(turn.content[0].text, MODCLUSTER_TOOL_FAILURE);
  assert.equal(JSON.stringify(turn).includes(GARBAGE), false);
  assert.equal(JSON.stringify(turn).includes("verified"), false);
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
    system: FULL_SYSTEM,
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
  assert.equal(seen[0]?.body.input?.messages?.[0]?.content, "You are a helpful assistant.");
  assert.equal(seen[0]?.body.input?.messages?.some((message) => message.content === "Say hello in one sentence."), true);
  assert.equal(JSON.stringify(seen[0]?.body).includes("autonomous assistant"), false);
  assert.equal(JSON.stringify(turn).includes(secret), false);
  assert.equal(JSON.stringify(seen[0]?.body).includes("use_computer"), false);
});

test("Claude and other models keep their own prompt and never call ModCluster", async () => {
  const seen: { modelId: string; system: string; tools: string[] }[] = [];
  let fetches = 0;
  const fetchImpl: typeof fetch = async () => {
    fetches += 1;
    throw new Error("ModCluster fetch should not run");
  };
  const driver = createAgentDriver({
    env: { ANTHROPIC_API_KEY: "present", OPENAI_API_KEY: "present", MODCLUSTER_API_KEY: "present" },
    languageModel: () => ({ modelId: "fake" }),
    fetchImpl,
    generate: async (options) => {
      seen.push({
        modelId: String((options.model as { modelId?: string }).modelId ?? ""),
        system: options.system,
        tools: Object.keys(options.tools),
      });
      return { text: "Done", reasoningText: "Looked it up", toolCalls: [] };
    },
  });
  const claude = await driver.complete({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whats my latest Gmail?" }],
    tools: TOOL_SCHEMAS,
    modelId: CLAUDE_MODEL_ID,
  });
  const gpt = await driver.complete({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Whara rhe weather?" }],
    tools: TOOL_SCHEMAS,
    modelId: "gpt-5.6",
  });
  assert.equal(fetches, 0);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.system, FULL_SYSTEM);
  assert.equal(seen[1]?.system, FULL_SYSTEM);
  assert.equal(seen[0]?.tools.includes("use_computer"), true);
  assert.equal(seen[0]?.tools.includes("search_tools"), true);
  assert.equal(seen[1]?.tools.includes("web_search"), true);
  assert.equal(claude.content.some((block) => block.type === "text" && block.text === "Done"), true);
  assert.match(claude.thinkingSummary, /Looked it up/);
  assert.equal(gpt.content.some((block) => block.type === "text" && block.text === "Done"), true);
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
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: "Reply with exactly: pong" }],
    tools: [],
    modelId: MODCLUSTER_MODEL_ID,
  });
  const text = turn.content.filter((block) => block.type === "text").map((block) => (block.type === "text" ? block.text : "")).join("\n");
  assert.ok(text.trim().length > 0, "hosted model returned an empty reply");
  assert.equal(turn.usage, undefined);
  console.log("LIVE_MODCLUSTER_REPLY", JSON.stringify(text.slice(0, 400)));
});

test("live Gmail and weather asks produce real tool calls when MODCLUSTER_API_KEY is set", async (t) => {
  if (!process.env.MODCLUSTER_API_KEY?.trim()) {
    t.skip("MODCLUSTER_API_KEY is not set");
    return;
  }
  const asks = [
    { text: "Whats my latest Gmail?", tool: "search_tools" },
    { text: "What's the weather in Lagos right now? Use celsius.", tool: "web_search" },
  ];
  for (const ask of asks) {
    const turn = await completeModcluster({
      system: FULL_SYSTEM,
      messages: [{ role: "user", content: ask.text }],
      tools: TOOL_SCHEMAS,
      env: process.env,
    });
    const block = turn.content.find((item) => item.type === "tool_use");
    console.log("LIVE_MODCLUSTER_TOOL", ask.text, JSON.stringify(turn.content).slice(0, 500));
    assert.equal(block?.type, "tool_use", ask.text);
    if (block?.type === "tool_use") assert.equal(block.name, ask.tool);
    assert.equal(JSON.stringify(turn).includes("verified successfully"), false);
  }
});
