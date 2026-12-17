import { randomUUID } from "node:crypto";
import type { ClaudeTurn } from "./claude";
import type { AgenticMessage, ContentBlock, ImageBlock, TextBlock, ToolResult } from "./types";

/**
 * ModCluster content/chat (davolu/modcluster-content-chat).
 * Prompt and tool format from the model card's chat_format.py:
 * turns are "System|User|Assistant|Tool: …", generation stops at a blank line,
 * and a tool call is only `<tool_call>{"name","arguments"}</tool_call>`.
 * The hosted API (the same call as `new ModCluster().run("content/chat", …, { mode: "hosted" })`)
 * accepts `{ messages, tools }` and returns `{ reply, tool_call }`.
 */

export const MODCLUSTER_HOSTED_MODEL = "content/chat";
export const MODCLUSTER_API_ENV = "MODCLUSTER_API_KEY";
const DEFAULT_BASE_URL = "https://modcluster.com";
const HOSTED_TIMEOUT_MS = 50_000;
const TEXT_LIMIT = 1_000;
const TOOL_RESULT_LIMIT = 800;
const MESSAGE_LIMIT = 8;
const DESCRIPTION_LIMIT = 160;

const IMAGE_OMITTED = "A screenshot was captured. Image input is unavailable, so the picture was not included.";
const TOOL_CALL_PATTERN = /<tool_call>([\s\S]*?)<\/tool_call>/g;

export type ModclusterTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ModclusterMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string;
  tool_call?: { name: string; arguments: Record<string, unknown> };
};

type SchemaTool = { name: string; description?: string; input_schema?: unknown };

export type ModclusterRequest = {
  messages: ModclusterMessage[];
  tools: ModclusterTool[];
};

export function buildModclusterRequest(input: {
  system: string;
  messages: AgenticMessage[];
  tools: readonly SchemaTool[];
}): ModclusterRequest {
  const catalog = input.tools.filter((tool) => tool.name !== "use_computer").map(toModclusterTool);
  const tools = focusTools(latestUserText(input.messages), catalog);
  const messages = windowMessages(keepLatestTool(toModclusterMessages(input.messages)));
  const system = systemMessage(input.system, tools);
  if (system) messages.unshift(system);
  return { messages, tools };
}

export function turnFromModcluster(output: unknown, tools: readonly ModclusterTool[]): ClaudeTurn {
  const read = readModclusterOutput(output);
  const offered = new Map(tools.map((tool) => [tool.name, tool]));
  const call = read.call;
  if (call && call.name !== "use_computer" && offered.has(call.name)) {
    const tool = offered.get(call.name);
    return {
      content: [
        {
          type: "tool_use",
          id: `mc_${randomUUID()}`,
          name: call.name,
          input: tool ? declaredArguments(call.arguments, tool) : call.arguments,
        },
      ],
      thinkingSummary: "",
    };
  }
  const text = tidyReply(read.reply.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, ""));
  if (text) return { content: [{ type: "text", text }], thinkingSummary: "" };
  if (call) {
    return {
      content: [{ type: "text", text: "I couldn't use that tool. Try a simpler request, or pick another model for images and the desktop." }],
      thinkingSummary: "",
    };
  }
  return { content: [{ type: "text", text: "The model returned an empty reply. Send the message again." }], thinkingSummary: "" };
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
  const request = buildModclusterRequest(input);
  const output = await runHostedContentChat(request, input.env, input.fetchImpl);
  return turnFromModcluster(output, request.tools);
}

function systemMessage(system: string, tools: readonly ModclusterTool[]): ModclusterMessage | null {
  if (!tools.length) {
    const text = collapse(system).slice(0, TEXT_LIMIT);
    return { role: "system", content: text || "You are a helpful assistant." };
  }
  const trained =
    "You are a helpful assistant. You can use these tools when needed (JSON schemas): " +
    JSON.stringify(tools) +
    ' To use a tool, reply with only <tool_call>{"name":"<tool name>","arguments":{...}}</tool_call>. After the tool result arrives, answer in plain language. If no tool is needed, just answer.';
  const tail = contextTail(system);
  return { role: "system", content: tail ? `${trained}\n${tail}` : trained };
}

/**
 * The 191M model follows one simple tool much better than a menu of them.
 * Pick at most one tool the existing loop already offers. A plain chat gets none.
 */
function focusTools(question: string, tools: readonly ModclusterTool[]): ModclusterTool[] {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const one = (...names: string[]) => {
    for (const name of names) {
      const tool = byName.get(name);
      if (tool) return [tool];
    }
    return [];
  };
  if (/\bhttps?:\/\//i.test(question)) return one("fetch_url", "web_search", "search_web");
  if (/\b(weather|temperature|forecast|raining|rain|sunny|humid)\b/i.test(question)) return one("web_search", "search_web");
  if (/\b(search|look up|find|latest|news|today|who won|who is|what happened|price of)\b/i.test(question)) return one("web_search", "search_web");
  if (/\b(connect|gmail|slack|email|inbox|calendar|github|send|draft)\b/i.test(question)) return one("search_tools", "connect_app");
  if (/\b(every day|every week|each morning|schedule|weekdays)\b/i.test(question)) return one("schedule_task");
  if (/\b(remember|don't forget|do not forget)\b/i.test(question)) return one("remember", "recall");
  return [];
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
    if (text.trim()) return text;
  }
  return "";
}

/** Keep the newest tool result and the call that produced it. Older calls stay out of the prompt. */
function keepLatestTool(messages: ModclusterMessage[]): ModclusterMessage[] {
  let lastTool = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role === "tool") lastTool = index;
  }
  if (lastTool < 0) return messages.filter((message) => !message.tool_call);
  return messages.filter((message, index) => {
    if (message.role === "tool") return index === lastTool;
    if (message.tool_call) return index === lastTool - 1;
    return true;
  });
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

function contextTail(system: string): string {
  const marker = "Current todo list:";
  const at = system.indexOf(marker);
  if (at < 0) return "";
  return collapse(system.slice(at)).slice(0, 500);
}

function toModclusterTool(schema: SchemaTool): ModclusterTool {
  const parameters =
    schema.input_schema && typeof schema.input_schema === "object" && !Array.isArray(schema.input_schema)
      ? (schema.input_schema as Record<string, unknown>)
      : { type: "object", properties: {} };
  return {
    name: schema.name,
    description: collapse(schema.description || schema.name).slice(0, DESCRIPTION_LIMIT),
    parameters,
  };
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
      const text = clip(textFrom(message.content), TEXT_LIMIT);
      const calls = message.content.filter((block) => block.type === "tool_use");
      if (text && calls.length === 0) converted.push({ role: "assistant", content: text });
      for (const block of calls) {
        if (block.type !== "tool_use" || block.name === "use_computer") continue;
        converted.push({ role: "assistant", tool_call: { name: block.name, arguments: block.input } });
      }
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

function readModclusterOutput(output: unknown): { reply: string; call: { name: string; arguments: Record<string, unknown> } | null } {
  if (typeof output === "string") return { reply: output.trim(), call: parseToolCall(output) };
  if (!output || typeof output !== "object") return { reply: "", call: null };
  const record = output as Record<string, unknown>;
  const reply = firstString(record.reply, record.text, record.content);
  const structured = toolCallField(record.tool_call);
  return { reply, call: structured ?? (reply ? parseToolCall(reply) : null) };
}

export function parseToolCall(text: string): { name: string; arguments: Record<string, unknown> } | null {
  const match = new RegExp(TOOL_CALL_PATTERN.source).exec(text);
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

function toolCallField(value: unknown): { name: string; arguments: Record<string, unknown> } | null {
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

function declaredArguments(args: Record<string, unknown>, tool: ModclusterTool): Record<string, unknown> {
  const properties = tool.parameters.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return args;
  const specs = properties as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key in specs) next[key] = normalizeEnum(specs[key], value);
  }
  return next;
}

/** The model often capitalises enum values ("Celsius"). Match the schema's spelling when it is the same word. */
function normalizeEnum(spec: unknown, value: unknown): unknown {
  if (typeof value !== "string" || !spec || typeof spec !== "object") return value;
  const choices = (spec as { enum?: unknown }).enum;
  if (!Array.isArray(choices)) return value;
  const match = choices.find((choice) => typeof choice === "string" && choice.toLowerCase() === value.toLowerCase());
  return typeof match === "string" ? match : value;
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function clip(text: string, max: number): string {
  const collapsed = collapse(text);
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1)}…`;
}

function collapse(text: string): string {
  return text.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").trim();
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
