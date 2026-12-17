import { randomUUID } from "node:crypto";
import type { ClaudeTurn } from "./claude";
import type { AgenticMessage, ContentBlock, ImageBlock, TextBlock, ToolResult } from "./types";

/**
 * ModCluster content/chat (davolu/modcluster-content-chat), used only for that picker row.
 *
 * The model card's chat_format.py is the trained prompt: a short system turn, then
 * `User` / `Assistant` / `Tool` lines, stopping at a blank line. Tools are a short
 * JSON-schema list. A call is only `<tool_call>{"name","arguments"}</tool_call>`.
 * The hosted API (`POST /api/v1/run`, model `content/chat`) takes
 * `{ messages, tools?, max_tokens <= 300, temperature }` and returns
 * `{ reply }` or `{ tool_call: { name, arguments }, raw }`.
 *
 * AgentDocker's long system prompt and full tool list are out of that distribution.
 * This file never sends them. Other models do not import it.
 */

export const MODCLUSTER_HOSTED_MODEL = "content/chat";
export const MODCLUSTER_API_ENV = "MODCLUSTER_API_KEY";
export const MODCLUSTER_TOOL_FAILURE = "I couldn't run that tool with the free model, try a larger model.";

const DEFAULT_BASE_URL = "https://modcluster.com";
const HOSTED_TIMEOUT_MS = 50_000;
const TEXT_LIMIT = 600;
const TOOL_RESULT_LIMIT = 700;
const MESSAGE_LIMIT = 6;
const MAX_OFFERS = 3;
const MAX_TOKENS = 160;

const SYS_PLAIN = "You are a helpful assistant.";
const TOOL_CALL_INSTRUCTION =
  ' To use a tool, reply with only <tool_call>{"name":"<tool name>","arguments":{...}}</tool_call>. After the tool result arrives, answer in plain language. If no tool is needed, just answer.';

const IMAGE_OMITTED = "A screenshot was captured. Image input is unavailable, so the picture was not included.";
const EMPTY_REPLY = "The model returned an empty reply. Send the message again.";
const TOOL_CALL_PATTERN = /<tool_call>([\s\S]*?)<\/tool_call>/;

export type ModclusterTool = {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string"; enum?: string[] }>;
    required: string[];
  };
};

export type ModclusterMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
};

type SchemaTool = { name: string; description?: string; input_schema?: unknown };

export type ModclusterRequest = {
  messages: ModclusterMessage[];
  tools?: ModclusterTool[];
  max_tokens: number;
  temperature: number;
};

type Offer = {
  tool: ModclusterTool;
  score: number;
  mustCall: boolean;
  realName: string;
  toInput: (args: Record<string, string>) => Record<string, unknown>;
};

export type ModclusterPlan = {
  request: ModclusterRequest;
  offers: Offer[];
  requireCall: boolean;
  conversation: ModclusterMessage[];
};

type ParsedCall = { name: string; arguments: Record<string, unknown> };

export function planModclusterTurn(input: {
  system: string;
  messages: AgenticMessage[];
  tools: readonly SchemaTool[];
}): ModclusterPlan {
  void input.system;
  const available = new Set(input.tools.map((tool) => tool.name).filter((name) => name !== "use_computer"));
  const question = latestUserText(input.messages);
  const followUp = followUpOffers(input.messages, available);
  const offers = followUp.length ? followUp : lastTurnIsToolResult(input.messages) ? [] : selectOffers(question, available);
  const conversation = windowMessages(keepLatestTool(toModclusterMessages(input.messages)));
  return {
    request: wireRequest(conversation, offers, 0),
    offers,
    requireCall: offers.some((offer) => offer.mustCall),
    conversation,
  };
}

/** Wire body for one turn. The AgentDocker system prompt is not copied in. */
export function buildModclusterRequest(input: {
  system: string;
  messages: AgenticMessage[];
  tools: readonly SchemaTool[];
}): ModclusterRequest {
  return planModclusterTurn(input).request;
}

export function interpretModclusterOutput(output: unknown, plan: Pick<ModclusterPlan, "offers" | "requireCall">): { invalid: boolean; turn: ClaudeTurn } {
  const read = readModclusterOutput(output);
  const mapped = read.call ? mapCall(read.call, plan.offers) : null;
  if (read.call && !mapped) return { invalid: true, turn: failureTurn() };
  if (mapped) {
    return {
      invalid: false,
      turn: {
        content: [
          {
            type: "tool_use",
            id: `mc_${randomUUID()}`,
            name: mapped.name,
            input: mapped.input,
          },
        ],
        thinkingSummary: "",
      },
    };
  }
  const text = tidyReply(read.reply.replace(new RegExp(TOOL_CALL_PATTERN.source, "g"), ""));
  if (isGarbage(text)) return { invalid: true, turn: failureTurn() };
  if (plan.requireCall && !isClarifyingQuestion(text)) return { invalid: true, turn: failureTurn() };
  if (text) return { invalid: false, turn: { content: [{ type: "text", text }], thinkingSummary: "" } };
  if (plan.requireCall) return { invalid: true, turn: failureTurn() };
  return { invalid: false, turn: { content: [{ type: "text", text: EMPTY_REPLY }], thinkingSummary: "" } };
}

export async function runHostedContentChat(
  request: ModclusterRequest,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  const key = env[MODCLUSTER_API_ENV]?.trim() ?? "";
  if (!key) throw new Error("Set MODCLUSTER_API_KEY to use ModCluster RWKV Base (Free AI).");
  const base = (env.MODCLUSTER_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const { ModCluster } = await import("modcluster");
  const client = new ModCluster({
    apiKey: key,
    mode: "hosted",
    baseUrl: base,
    credentialsPath: null,
    fetch: withTimeout(fetchImpl, HOSTED_TIMEOUT_MS),
  });
  try {
    return await client.run(MODCLUSTER_HOSTED_MODEL, request, { mode: "hosted" });
  } catch (err) {
    throw publicModclusterError(err);
  }
}

export async function completeModcluster(input: {
  system: string;
  messages: AgenticMessage[];
  tools: readonly SchemaTool[];
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<ClaudeTurn> {
  const plan = planModclusterTurn(input);
  const output = await runHostedContentChat(plan.request, input.env, input.fetchImpl);
  const first = interpretModclusterOutput(output, plan);
  if (!first.invalid) return first.turn;
  const retry = retryPlan(plan);
  const again = await runHostedContentChat(retry.request, input.env, input.fetchImpl);
  const second = interpretModclusterOutput(again, retry);
  if (!second.invalid) return second.turn;
  return failureTurn();
}

export function parseToolCall(text: string): ParsedCall | null {
  const match = text.match(TOOL_CALL_PATTERN);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as { name?: unknown; arguments?: unknown };
    if (typeof parsed.name !== "string" || !parsed.name.trim()) return null;
    const args = argumentsOf(parsed.arguments);
    if (!args) return null;
    return { name: parsed.name.trim(), arguments: args };
  } catch {
    return null;
  }
}

function retryPlan(plan: ModclusterPlan): ModclusterPlan {
  const narrowed = plan.offers.length > 1;
  const offers = narrowed ? plan.offers.slice(0, 1) : plan.offers;
  return {
    request: wireRequest(plan.conversation, offers, narrowed ? 0 : 0.2),
    offers,
    requireCall: offers.some((offer) => offer.mustCall),
    conversation: plan.conversation,
  };
}

function wireRequest(conversation: ModclusterMessage[], offers: readonly Offer[], temperature: number): ModclusterRequest {
  const tools = offers.map((offer) => offer.tool);
  const system = tools.length ? sysTools(tools) : SYS_PLAIN;
  const request: ModclusterRequest = {
    messages: [{ role: "system", content: system }, ...conversation],
    max_tokens: MAX_TOKENS,
    temperature,
  };
  if (tools.length) request.tools = tools;
  return request;
}

/** Exact system line from chat_format.sys_tools. Compact JSON, no AgentDocker text. */
function sysTools(tools: readonly ModclusterTool[]): string {
  return `You are a helpful assistant. You can use these tools when needed (JSON schemas): ${JSON.stringify(tools)}${TOOL_CALL_INSTRUCTION}`;
}

function failureTurn(): ClaudeTurn {
  return { content: [{ type: "text", text: MODCLUSTER_TOOL_FAILURE }], thinkingSummary: "" };
}

/** After search_tools names a Gmail read, offer that one action. The slug stays here, not in the prompt. */
function followUpOffers(messages: AgenticMessage[], available: Set<string>): Offer[] {
  if (!lastTurnIsToolResult(messages) || !available.has("execute_tools")) return [];
  if (!/\b(gmail|e-?mail|inbox)\b/i.test(latestUserText(messages))) return [];
  const slug = gmailReadSlug(latestToolResultText(messages));
  if (!slug) return [];
  return [
    {
      tool: {
        name: "read_email",
        description: "Read the user's Gmail with the connected action",
        parameters: stringParam(["query"], { query: { type: "string" } }),
      },
      score: 10,
      mustCall: false,
      realName: "execute_tools",
      toInput: (args) => ({
        tools: [{ tool_slug: slug, arguments: { q: args.query } }],
        thought: "Read the latest Gmail message",
      }),
    },
  ];
}

function gmailReadSlug(text: string): string | null {
  if (/"has_active_connection"\s*:\s*false/i.test(text)) return null;
  const slugs = text.match(/\bGMAIL_[A-Z0-9_]+\b/g) ?? [];
  return slugs.find((slug) => /FETCH|LIST|GET|SEARCH|READ/.test(slug) && !/SEND|DELETE|TRASH|REPLY|FORWARD|DRAFT/.test(slug)) ?? null;
}

function latestToolResultText(messages: AgenticMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user" || typeof message.content === "string") continue;
    const block = message.content.find((item) => item.type === "tool_result");
    if (!block || block.type !== "tool_result") continue;
    return typeof block.content === "string" ? block.content : textFrom(block.content);
  }
  return "";
}

function selectOffers(question: string, available: Set<string>): Offer[] {
  const ranked: Offer[] = [];
  for (const spec of CATALOG) {
    const score = spec.score(question);
    if (score <= 0) continue;
    const realName = spec.real.find((name) => available.has(name));
    if (!realName) continue;
    ranked.push({
      tool: { name: spec.name, description: spec.description, parameters: spec.parameters },
      score,
      mustCall: spec.mustCall,
      realName,
      toInput: (args) => spec.toInput(args, realName),
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, MAX_OFFERS);
}

type CatalogSpec = {
  name: string;
  description: string;
  parameters: ModclusterTool["parameters"];
  real: string[];
  mustCall: boolean;
  score: (text: string) => number;
  toInput: (args: Record<string, string>, realName: string) => Record<string, unknown>;
};

const stringParam = (required: string[], properties: ModclusterTool["parameters"]["properties"]): ModclusterTool["parameters"] => ({
  type: "object",
  properties,
  required,
});

const CATALOG: readonly CatalogSpec[] = [
  {
    name: "get_weather",
    description: "Get current weather for a city",
    parameters: stringParam(["city"], {
      city: { type: "string" },
      unit: { type: "string", enum: ["celsius", "fahrenheit"] },
    }),
    real: ["web_search", "search_web"],
    mustCall: true,
    score: (text) => (/\b(weather|temperature|forecast|raining|rain|sunny|humid)\b/i.test(text) ? 10 : 0),
    toInput: (args) => ({
      query: `current weather in ${args.city}${args.unit ? ` (${args.unit})` : ""}`,
    }),
  },
  {
    name: "get_latest_email",
    description: "Get the user's latest Gmail message",
    parameters: stringParam(["query"], { query: { type: "string" } }),
    real: ["search_tools"],
    mustCall: true,
    score: (text) => (/\b(gmail|e-?mail|inbox)\b/i.test(text) ? 10 : 0),
    toInput: (args) => ({ queries: [{ use_case: `Get the latest email in Gmail. ${args.query}`.trim() }] }),
  },
  {
    name: "search_email",
    description: "Search the user's Gmail messages",
    parameters: stringParam(["query"], { query: { type: "string" } }),
    real: ["search_tools"],
    mustCall: true,
    score: (text) => (/\b(gmail|e-?mail|inbox)\b/i.test(text) ? 7 : 0),
    toInput: (args) => ({ queries: [{ use_case: `Search Gmail for ${args.query}` }] }),
  },
  {
    name: "connect_app",
    description: "Connect an app such as gmail or slack",
    parameters: stringParam(["toolkit"], { toolkit: { type: "string" } }),
    real: ["connect_app"],
    mustCall: true,
    score: (text) => (/\bconnect\b/i.test(text) ? 12 : 0),
    toInput: (args) => ({ toolkit: args.toolkit.toLowerCase() }),
  },
  {
    name: "search_app",
    description: "Find actions in a connected app",
    parameters: stringParam(["query"], { query: { type: "string" } }),
    real: ["search_tools"],
    mustCall: true,
    score: (text) => (/\b(slack|calendar|github|notion|drive)\b/i.test(text) ? 8 : 0),
    toInput: (args) => ({ queries: [{ use_case: args.query }] }),
  },
  {
    name: "fetch_url",
    description: "Read one public http or https page",
    parameters: stringParam(["url"], { url: { type: "string" } }),
    real: ["fetch_url"],
    mustCall: true,
    score: (text) => (/https?:\/\/\S+/i.test(text) ? 10 : 0),
    toInput: (args) => ({ url: args.url }),
  },
  {
    name: "schedule_task",
    description: "Schedule a repeated task",
    parameters: stringParam(["goal", "cadence", "time"], {
      goal: { type: "string" },
      cadence: { type: "string", enum: ["daily", "weekdays", "weekly"] },
      time: { type: "string" },
    }),
    real: ["schedule_task"],
    mustCall: true,
    score: (text) => (/\b(every day|every week|each morning|weekdays|schedule)\b/i.test(text) ? 10 : 0),
    toInput: (args) => ({ goal: args.goal, cadence: args.cadence, time: args.time }),
  },
  {
    name: "remember",
    description: "Save one fact about the user",
    parameters: stringParam(["text"], { text: { type: "string" } }),
    real: ["remember"],
    mustCall: true,
    score: (text) => (/\b(remember|do not forget|don't forget)\b/i.test(text) ? 10 : 0),
    toInput: (args) => ({ text: args.text }),
  },
  {
    name: "recall",
    description: "Search saved facts",
    parameters: stringParam(["query"], { query: { type: "string" } }),
    real: ["recall"],
    mustCall: true,
    score: (text) => (/\b(recall|what did i say|what did i tell you)\b/i.test(text) ? 8 : 0),
    toInput: (args) => ({ query: args.query }),
  },
  {
    name: "search_web",
    description: "Search the public web",
    parameters: stringParam(["query"], { query: { type: "string" } }),
    real: ["web_search", "search_web"],
    mustCall: false,
    score: (text) => {
      if (/\b(search|look up|lookup|news)\b/i.test(text)) return 8;
      if (/\b(who is|who was|what happened|price of)\b/i.test(text)) return 6;
      if (/\b(weather|forecast|temperature)\b/i.test(text)) return 5;
      return 0;
    },
    toInput: (args) => ({ query: args.query }),
  },
];

function mapCall(call: ParsedCall, offers: readonly Offer[]): { name: string; input: Record<string, unknown> } | null {
  const offer = offers.find((item) => item.tool.name === call.name);
  if (!offer) return null;
  const args = validateArguments(call.arguments, offer.tool);
  if (!args) return null;
  return { name: offer.realName, input: offer.toInput(args) };
}

function validateArguments(raw: Record<string, unknown>, tool: ModclusterTool): Record<string, string> | null {
  const args: Record<string, string> = {};
  for (const [key, spec] of Object.entries(tool.parameters.properties)) {
    const value = raw[key];
    if (value == null || value === "") {
      if (tool.parameters.required.includes(key)) return null;
      continue;
    }
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return null;
    let text = String(value).trim();
    if (!text) {
      if (tool.parameters.required.includes(key)) return null;
      continue;
    }
    if (spec.enum) {
      const normalized = normalizeEnum(key, text, spec.enum);
      if (!normalized) {
        if (tool.parameters.required.includes(key)) return null;
        continue;
      }
      text = normalized;
    }
    if (key === "time") {
      const clock = parseClock(text);
      if (!clock) return null;
      text = clock;
    }
    if (key === "url" && !/^https?:\/\//i.test(text)) return null;
    args[key] = text;
  }
  for (const key of tool.parameters.required) {
    if (!args[key]) return null;
  }
  return args;
}

function normalizeEnum(key: string, value: string, choices: string[]): string | null {
  const direct = choices.find((choice) => choice.toLowerCase() === value.toLowerCase());
  if (direct) return direct;
  if (key !== "cadence") return null;
  const folded = value.toLowerCase();
  if (/\b(every day|daily|each morning)\b/.test(folded)) return choices.includes("daily") ? "daily" : null;
  if (/\bweekdays?\b/.test(folded)) return choices.includes("weekdays") ? "weekdays" : null;
  if (/\b(every week|weekly)\b/.test(folded)) return choices.includes("weekly") ? "weekly" : null;
  return null;
}

function parseClock(value: string): string | null {
  const hm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (hm?.[1] && hm[2]) return `${hm[1].padStart(2, "0")}:${hm[2]}`;
  const ampm = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/i.exec(value.trim());
  if (!ampm?.[1] || !ampm[3]) return null;
  let hour = Number(ampm[1]);
  const minute = ampm[2] ?? "00";
  const suffix = ampm[3].toLowerCase();
  if (hour > 12) return null;
  if (hour === 12) hour = suffix === "am" ? 0 : 12;
  else if (suffix === "pm") hour += 12;
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

function latestUserText(messages: AgenticMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    const text = message.content
      .filter((block): block is TextBlock => block.type === "text" && Boolean(block.text))
      .map((block) => block.text)
      .join("\n");
    if (text.trim() && !message.content.some((block) => block.type === "tool_result")) return text;
  }
  return "";
}

function lastTurnIsToolResult(messages: AgenticMessage[]): boolean {
  const last = messages.at(-1);
  if (!last || last.role !== "user" || typeof last.content === "string") return false;
  return last.content.some((block) => block.type === "tool_result");
}

function toModclusterMessages(messages: AgenticMessage[]): ModclusterMessage[] {
  const converted: ModclusterMessage[] = [];
  for (const message of messages) {
    if (typeof message.content === "string") {
      const text = clip(message.content, TEXT_LIMIT);
      if (text) converted.push({ role: message.role === "assistant" ? "assistant" : "user", content: text });
      continue;
    }
    if (message.role === "assistant") {
      const calls = message.content.filter((block) => block.type === "tool_use" && block.name !== "use_computer");
      const call = calls[0];
      if (call && call.type === "tool_use") {
        converted.push({ role: "assistant", content: renderToolCall(call.name, call.input) });
        continue;
      }
      const text = clip(textFrom(message.content), TEXT_LIMIT);
      if (text) converted.push({ role: "assistant", content: text });
      continue;
    }
    const texts: string[] = [];
    let sawImage = false;
    for (const block of message.content) {
      if (block.type === "tool_result") {
        const text = clip(toolResultText(block), TOOL_RESULT_LIMIT);
        converted.push({ role: "tool", content: text || "{}" });
      } else if (block.type === "text" && block.text) texts.push(block.text);
      else if (block.type === "image") sawImage = true;
    }
    if (sawImage) texts.push(IMAGE_OMITTED);
    const text = clip(texts.join("\n"), TEXT_LIMIT);
    if (text) converted.push({ role: "user", content: text });
  }
  return converted;
}

function renderToolCall(name: string, input: Record<string, unknown>): string {
  const virtual = virtualCall(name, input);
  return `<tool_call>${JSON.stringify({ name: virtual.name, arguments: virtual.arguments })}</tool_call>`;
}

/** Show the model the simple call it was trained to continue from, not the AgentDocker tool name. */
function virtualCall(name: string, input: Record<string, unknown>): { name: string; arguments: Record<string, unknown> } {
  if (name === "web_search" || name === "search_web") {
    const query = String(input.query ?? "");
    const weather = /^current weather in (.+?)(?: \((celsius|fahrenheit)\))?$/i.exec(query);
    if (weather?.[1]) {
      const arguments_: Record<string, unknown> = { city: weather[1] };
      if (weather[2]) arguments_.unit = weather[2].toLowerCase();
      return { name: "get_weather", arguments: arguments_ };
    }
    return { name: "search_web", arguments: { query } };
  }
  if (name === "execute_tools") {
    const tools = Array.isArray(input.tools) ? input.tools : [];
    const first = tools[0] as { tool_slug?: string; arguments?: { q?: unknown; query?: unknown } } | undefined;
    const slug = String(first?.tool_slug ?? "");
    if (/^GMAIL_/.test(slug) && /FETCH|LIST|GET|SEARCH|READ/.test(slug)) {
      const query = first?.arguments?.q ?? first?.arguments?.query ?? "latest";
      return { name: "read_email", arguments: { query: String(query) } };
    }
  }
  if (name === "search_tools") {
    const queries = Array.isArray(input.queries) ? input.queries : [];
    const useCase = String((queries[0] as { use_case?: string } | undefined)?.use_case ?? input.use_case ?? "");
    if (/^Get the latest email in Gmail\./i.test(useCase)) {
      return { name: "get_latest_email", arguments: { query: useCase.replace(/^Get the latest email in Gmail\.\s*/i, "") || "latest" } };
    }
    if (/^Search Gmail for /i.test(useCase)) {
      return { name: "search_email", arguments: { query: useCase.replace(/^Search Gmail for /i, "") } };
    }
    return { name: "search_app", arguments: { query: useCase || "latest" } };
  }
  const arguments_: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") arguments_[key] = value;
  }
  return { name, arguments: arguments_ };
}

function keepLatestTool(messages: ModclusterMessage[]): ModclusterMessage[] {
  let lastTool = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role === "tool") lastTool = index;
  }
  if (lastTool < 0) return messages.filter((message) => !message.content.includes("<tool_call>"));
  return messages.filter((message, index) => {
    if (message.role === "tool") return index === lastTool;
    if (message.content.includes("<tool_call>")) return index === lastTool - 1;
    return true;
  });
}

function windowMessages(messages: ModclusterMessage[]): ModclusterMessage[] {
  if (messages.length <= MESSAGE_LIMIT) return messages;
  let start = messages.length - MESSAGE_LIMIT;
  if (messages[start]?.role === "tool" && start > 0) start -= 1;
  return messages.slice(start);
}

function toolResultText(block: ToolResult): string {
  if (typeof block.content === "string") return block.content;
  const text = block.content
    .filter((part): part is TextBlock => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  const images = block.content.filter((part): part is ImageBlock => part.type === "image");
  if (!images.length) return text;
  return text ? `${text}\n${IMAGE_OMITTED}` : IMAGE_OMITTED;
}

function textFrom(blocks: ContentBlock[]): string {
  return blocks
    .filter((block): block is TextBlock => block.type === "text" && Boolean(block.text))
    .map((block) => block.text)
    .join("\n");
}

function readModclusterOutput(output: unknown): { reply: string; call: ParsedCall | null } {
  if (typeof output === "string") return { reply: output.trim(), call: parseToolCall(output) };
  if (!output || typeof output !== "object") return { reply: "", call: null };
  const record = output as Record<string, unknown>;
  const reply = firstString(record.reply, record.text, record.content);
  const raw = typeof record.raw === "string" ? record.raw : "";
  const structured = toolCallField(record.tool_call);
  const call = structured ?? (reply ? parseToolCall(reply) : null) ?? (raw ? parseToolCall(raw) : null);
  return { reply: reply || raw, call };
}

function toolCallField(value: unknown): ParsedCall | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { name?: unknown; arguments?: unknown };
  if (typeof record.name !== "string" || !record.name.trim()) return null;
  const args = argumentsOf(record.arguments);
  if (!args) return null;
  return { name: record.name.trim(), arguments: args };
}

function argumentsOf(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function isGarbage(text: string): boolean {
  return /verified successfully/i.test(text) && /\berror\b/i.test(text);
}

function isClarifyingQuestion(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.endsWith("?") && trimmed.length <= 180 && !isGarbage(trimmed);
}

function tidyReply(text: string): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const key = line.trim().toLowerCase();
    if (key && seen.has(key)) break;
    if (key) seen.add(key);
    kept.push(line);
  }
  return kept.join("\n").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function clip(text: string, max: number): string {
  const collapsed = text.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1)}…`;
}

function withTimeout(base: typeof fetch, ms: number): typeof fetch {
  return (input, init) => {
    const signal = init?.signal ?? AbortSignal.timeout(ms);
    return base(input, { ...init, signal });
  };
}

function publicModclusterError(err: unknown): Error {
  const message = err instanceof Error ? err.message : "ModCluster is unavailable.";
  if (/api key|unauthor/i.test(message)) return new Error("Set MODCLUSTER_API_KEY to use ModCluster RWKV Base (Free AI).");
  const clean = message.replace(/mc_(live|test)_[A-Za-z0-9_-]+/g, "[key]").slice(0, 280);
  return new Error(`ModCluster could not answer. ${clean}`);
}
