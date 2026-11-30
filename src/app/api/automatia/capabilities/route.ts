import { rankToolkits, type ToolkitCandidate } from "@/lib/automatia-guide";
import { bestCatalogTool, catalogFromRaw, type CatalogTool } from "@/lib/automatia-live";
import { connectionSnapshot } from "@/lib/connection-status";
import { searchToolkitsByName } from "@/lib/composio-provider";
import { sameApp } from "@/lib/connect-url";
import { getSession } from "@/lib/session";

export const maxDuration = 60;

const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user?.id) return Response.json({ needs: [] }, { status: 401, headers });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ needs: [] }, { headers });
  }
  const resolve = parseResolve(body);
  if (resolve) {
    const tool = await resolveTool(resolve.toolkit, resolve.text);
    return Response.json({ tool: tool?.slug ?? "", title: tool?.description.split(/[.!?]/)[0]?.trim() ?? "" }, { headers });
  }
  const needs = parseNeeds(body).slice(0, 6);
  const snapshot = await connectionSnapshot(session.user.id).catch(() => ({ connected: false, active: [] as string[] }));
  const found = await Promise.all(needs.map(async (need) => ({ id: need.id, text: need.text, apps: await candidates(need.text, snapshot.active) })));
  return Response.json({ needs: found }, { headers });
}

async function candidates(need: string, active: string[]): Promise<ToolkitCandidate[]> {
  if (!process.env.COMPOSIO_API_KEY || !need.trim()) return [];
  try {
    const { Composio } = await import("@composio/core");
    const listed = await searchToolkitsByName(new Composio({ apiKey: process.env.COMPOSIO_API_KEY }), need.slice(0, 80));
    const marked = listed.map((item) => ({ ...item, connected: active.some((name) => sameApp(name, item.slug) || sameApp(name, item.name)) }));
    return rankToolkits(need, marked).slice(0, 4);
  } catch {
    return [];
  }
}

function parseResolve(body: unknown): { toolkit: string; text: string } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const resolve = (body as { resolve?: unknown }).resolve;
  if (!resolve || typeof resolve !== "object") return null;
  const toolkit = typeof (resolve as { toolkit?: unknown }).toolkit === "string" ? (resolve as { toolkit: string }).toolkit.trim().toLowerCase() : "";
  const text = typeof (resolve as { text?: unknown }).text === "string" ? (resolve as { text: string }).text.trim().slice(0, 400) : "";
  return /^[a-z0-9_]{1,64}$/.test(toolkit) && text ? { toolkit, text } : null;
}

async function resolveTool(toolkit: string, text: string): Promise<CatalogTool | null> {
  if (!process.env.COMPOSIO_API_KEY) return null;
  try {
    const { Composio } = await import("@composio/core");
    const raw = (await new Composio({ apiKey: process.env.COMPOSIO_API_KEY }).tools.getRawComposioTools({ toolkits: [toolkit], limit: 40 })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const tools = list.map((item) => catalogFromRaw(item)).filter((item): item is CatalogTool => item !== null);
    return bestCatalogTool(text, tools);
  } catch {
    return null;
  }
}

function parseNeeds(body: unknown): { id: string; text: string }[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const needs = (body as { needs?: unknown }).needs;
  if (!Array.isArray(needs)) return [];
  return needs.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const id = typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id.trim() : "";
    const text = typeof (item as { text?: unknown }).text === "string" ? (item as { text: string }).text.trim().slice(0, 180) : "";
    return id && text ? [{ id, text }] : [];
  });
}
