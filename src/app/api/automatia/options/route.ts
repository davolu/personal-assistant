import { selfOptions } from "@/lib/automatia-self";
import { chooseListTool, extractOptions, isSelfField, normalizeListedTool, slugBag, type ListedTool } from "@/lib/automatia-live";
import { connectionSnapshot } from "@/lib/connection-status";
import { createComposioProvider } from "@/lib/composio-provider";
import { getSession } from "@/lib/session";
import { toolkitComposioSlug } from "@/lib/toolkits";

export const maxDuration = 60;

const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user?.id) return Response.json({ error: "Sign in to see your options." }, { status: 401, headers });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ mode: "type" }, { headers });
  }
  const hint = parseHint(body);
  if (!hint) return Response.json({ mode: "type" }, { headers });
  const snapshot = await connectionSnapshot(session.user.id, hint.name || hint.toolkit);
  if (!snapshot.connected) return Response.json({ mode: "type", reason: "needed" }, { headers });
  if (!process.env.COMPOSIO_API_KEY) return Response.json({ mode: "type" }, { headers });
  if (isSelfField(hint.field, `${hint.help ?? ""} ${hint.label}`)) {
    const own = await selfOptions(session.user.id, hint.toolkit);
    if (own.length === 1 && own[0]) return Response.json({ mode: "fill", value: own[0].id, label: own[0].label }, { headers });
    if (own.length > 1) return Response.json({ mode: "pick", options: own }, { headers });
  }
  const searched = await listToolkitTools(hint.toolkit, `${hint.field} ${hint.label}`.slice(0, 80));
  let match = chooseListTool(searched, hint);
  if (!match) match = chooseListTool(await listToolkitTools(hint.toolkit), hint);
  if (!match) return Response.json({ mode: "type" }, { headers });
  const provider = createComposioProvider({ slugsForUser: async () => slugBag(snapshot.active) });
  const args: Record<string, unknown> = {};
  if (match.queryArg && hint.query) args[match.queryArg] = hint.query;
  try {
    const outcome = await provider.call(session.user.id, match.slug, args);
    if (!outcome.ok) return Response.json({ mode: "type" }, { headers });
    const options = extractOptions(outcome.data);
    if (options.length === 0) return Response.json({ mode: "type" }, { headers });
    return Response.json({ mode: "pick", options }, { headers });
  } catch {
    return Response.json({ mode: "type" }, { headers });
  }
}

function parseHint(body: unknown): { toolkit: string; name: string; field: string; label: string; help?: string; query?: string } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 80) : "";
  const slugRaw = typeof raw.toolkit === "string" ? raw.toolkit.trim().toLowerCase() : "";
  const toolkit = /^[a-z0-9_]{1,64}$/.test(slugRaw) ? slugRaw : name ? toolkitComposioSlug(name) : "";
  const field = typeof raw.field === "string" ? raw.field.trim().slice(0, 80) : "";
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 180) : "";
  if (!toolkit || !field) return null;
  const help = typeof raw.help === "string" ? raw.help.trim().slice(0, 300) : undefined;
  const query = typeof raw.query === "string" ? raw.query.trim().slice(0, 80) : undefined;
  return { toolkit, name: name || toolkit, field, label, help, query };
}

async function listToolkitTools(toolkit: string, search?: string): Promise<ListedTool[]> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const query = search ? { toolkits: [toolkit], search, limit: 25 } : { toolkits: [toolkit], limit: 80 };
    const raw = (await composio.tools.getRawComposioTools(query)) as unknown;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && "items" in raw && Array.isArray(raw.items) ? raw.items : [];
    return list.map((item) => normalizeListedTool(item)).filter((item): item is ListedTool => item !== null);
  } catch {
    return [];
  }
}
