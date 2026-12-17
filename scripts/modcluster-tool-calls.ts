/**
 * Reproducible check for the ModCluster tool adapter.
 *
 * Without MODCLUSTER_API_KEY, replays the recorded content/chat output shape
 * (the same `{ reply, tool_call, raw }` object the hosted API documents).
 * With the key set, also calls POST /api/v1/run for a Gmail ask and a weather ask.
 *
 *   npx tsx scripts/modcluster-tool-calls.ts
 */
import { completeModcluster, interpretModclusterOutput, planModclusterTurn } from "../src/agentic/modcluster";
import { TOOL_SCHEMAS } from "../src/agentic/tools";

const FULL_SYSTEM = "You are the user's autonomous assistant.\n\nCurrent todo list:\n- [pending] Check the weather";

const asks = [
  {
    text: "Whats my latest Gmail?",
    realTool: "search_tools",
    output: {
      reply: null,
      tool_call: { name: "get_latest_email", arguments: { query: "latest" } },
      raw: '<tool_call>{"name":"get_latest_email","arguments":{"query":"latest"}}</tool_call>',
    },
  },
  {
    text: "What's the weather in Lagos right now? Use celsius.",
    realTool: "web_search",
    output: {
      reply: null,
      tool_call: { name: "get_weather", arguments: { city: "Lagos", unit: "Celsius" } },
      raw: '<tool_call>{"name":"get_weather","arguments":{"city":"Lagos","unit":"Celsius"}}</tool_call>',
    },
  },
];

let failed = 0;

for (const ask of asks) {
  const plan = planModclusterTurn({
    system: FULL_SYSTEM,
    messages: [{ role: "user", content: ask.text }],
    tools: TOOL_SCHEMAS,
  });
  const offered = plan.request.tools?.map((tool) => tool.name) ?? [];
  const system = plan.request.messages[0]?.content ?? "";
  const mapped = interpretModclusterOutput(ask.output, plan);
  const block = mapped.turn.content[0];
  const ok =
    !system.includes("autonomous assistant") &&
    system.includes("<tool_call>") &&
    offered.length >= 1 &&
    offered.length <= 3 &&
    mapped.invalid === false &&
    block?.type === "tool_use" &&
    block.name === ask.realTool;
  console.log(
    JSON.stringify({
      ask: ask.text,
      offered,
      mapped: block?.type === "tool_use" ? { name: block.name, input: block.input } : block,
      ok,
    })
  );
  if (!ok) failed += 1;
}

async function liveCalls() {
  if (!process.env.MODCLUSTER_API_KEY?.trim()) {
    console.log("MODCLUSTER_API_KEY is not set. Skipped the live hosted calls. Recorded outputs above were mapped locally.");
    return;
  }
  for (const ask of asks) {
    const turn = await completeModcluster({
      system: FULL_SYSTEM,
      messages: [{ role: "user", content: ask.text }],
      tools: TOOL_SCHEMAS,
      env: process.env,
    });
    const block = turn.content.find((item) => item.type === "tool_use");
    const text = turn.content.find((item) => item.type === "text");
    const ok = block?.type === "tool_use" && block.name === ask.realTool;
    const showedGarbage = text?.type === "text" && /verified successfully/i.test(text.text);
    console.log(
      JSON.stringify({
        live: ask.text,
        tool: block?.type === "tool_use" ? { name: block.name, input: block.input } : null,
        text: text?.type === "text" ? text.text : null,
        ok: ok && !showedGarbage,
      })
    );
    if (!ok || showedGarbage) failed += 1;
  }
}

liveCalls()
  .then(() => {
    if (failed > 0) {
      console.error(`${failed} check(s) failed`);
      process.exit(1);
    }
  })
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
