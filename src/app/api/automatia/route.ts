import { connection } from "next/server";
import { appsSearchPath, publicPlannerError, upstreamCall } from "@/lib/automatia";
import { adjustPlannedTools, catalogFromRaw, type CatalogTool } from "@/lib/automatia-live";
import { localEmbedder, serviceEmbedder, weaveUtilityPlan } from "@/lib/automatia-utilities";

export const maxDuration = 300;

const UPSTREAM_TIMEOUT_MS = 150_000;

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  if (url.searchParams.get("catalog") === "apps") {
    const limit = Number(url.searchParams.get("limit") ?? "6");
    return forward(appsSearchPath(url.searchParams.get("q") ?? "", limit));
  }
  return forward("/health");
}

export async function POST(request: Request) {
  await connection();
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "Send the request as JSON." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const call = upstreamCall(input);
  if ("error" in call) return Response.json({ error: call.error }, { status: 400, headers: { "cache-control": "no-store" } });
  return forward(call.path, call.body);
}

async function forward(path: string, body?: Record<string, unknown>) {
  const base = configuredBase();
  if (!base) return Response.json({ error: "The planner is not configured." }, { status: 503, headers: { "cache-control": "no-store" } });
  const headers = new Headers({ accept: "application/json" });
  if (body) headers.set("content-type", "application/json");
  const key = process.env.AUTOMATIA_API_KEY?.trim();
  if (key) headers.set("X-API-Key", key);
  try {
    const response = await fetch(new URL(path, base), {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const text = await response.text();
    const data: unknown = text ? parseJson(text) : {};
    if (!response.ok) {
      const error = publicPlannerError(data, fallbackError(response.status));
      const errorText = data && typeof data === "object" && "error_text" in data && typeof data.error_text === "string" ? data.error_text : undefined;
      return Response.json({ error, error_text: errorText }, { status: passStatus(response.status), headers: { "cache-control": "no-store" } });
    }
    const requestText = typeof body?.text === "string" ? body.text : "";
    const adjusted = requestText && data && typeof data === "object" && Array.isArray((data as { steps?: unknown }).steps) ? await retarget(data, requestText) : data;
    return Response.json(adjusted, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    const message = timeout ? "The planner took too long. Try again." : "The planner could not be reached. Try again.";
    return Response.json({ error: message }, { status: timeout ? 504 : 502, headers: { "cache-control": "no-store" } });
  }
}

function configuredBase(): URL | null {
  const raw = process.env.AUTOMATIA_API_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return new URL(url.origin);
  } catch {
    return null;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function passStatus(status: number): number {
  if (status === 401 || status === 404 || status === 409 || status === 422) return status;
  if (status >= 500) return 502;
  return status >= 400 ? status : 502;
}

async function retarget(data: unknown, request: string): Promise<unknown> {
  if (!process.env.COMPOSIO_API_KEY || !data || typeof data !== "object") return data;
  const steps = (data as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return data;
  const toolkits = [...new Set(steps.flatMap((step) => {
    if (!step || typeof step !== "object" || typeof (step as { tool?: unknown }).tool !== "string") return [];
    const toolkit = (step as { tool: string }).tool.split("_")[0]?.toLowerCase() ?? "";
    return toolkit ? [toolkit] : [];
  }))];
  const catalogs: Record<string, CatalogTool[]> = {};
  await Promise.all(toolkits.map(async (toolkit) => {
    catalogs[toolkit] = await toolkitCatalog(toolkit);
  }));
  const adjusted = adjustPlannedTools(data, request, catalogs);
  const toolsUrl = process.env.AUTOMATIA_TOOLS_URL?.trim();
  const embedder = toolsUrl ? await serviceEmbedder(toolsUrl).catch(() => localEmbedder) : localEmbedder;
  return weaveUtilityPlan(adjusted, request, catalogs, embedder);
}

async function toolkitCatalog(toolkit: string): Promise<CatalogTool[]> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ toolkits: [toolkit], limit: 80 })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    return list.map((item) => catalogFromRaw(item)).filter((item): item is CatalogTool => item !== null);
  } catch {
    return [];
  }
}

function fallbackError(status: number): string {
  if (status === 401) return "The planner needs an API key.";
  if (status === 404) return "That chat expired. Describe it again.";
  if (status === 409) return "That suggestion is no longer waiting.";
  if (status >= 500) return "The planner had a problem. Try again.";
  return "The planner could not build that. Try again.";
}
