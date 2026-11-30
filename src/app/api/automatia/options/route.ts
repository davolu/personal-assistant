import { selfOptions } from "@/lib/automatia-self";
import { catalogFromRaw, chooseCreateTool, chooseListTool, chooseProducer, enumDecision, extractOptions, inputProperties, isEnumField, isSelfField, logAutomatia, namedLogin, normalizeListedTool, producerArgs, resourceName, slugBag, type CatalogTool, type ListedTool } from "@/lib/automatia-live";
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
  const login = namedLogin(hint.request);
  if (isSelfField(hint.field, `${hint.help ?? ""} ${hint.label}`) && login) return Response.json({ mode: "fill", value: login, label: login }, { headers });
  if (isSelfField(hint.field, `${hint.help ?? ""} ${hint.label}`)) {
    const own = await selfOptions(session.user.id, hint.toolkit);
    if (own.options.length === 1 && own.options[0]) return Response.json({ mode: "fill", value: own.options[0].id, label: own.options[0].label }, { headers });
    if (own.options.length > 1) return Response.json({ mode: "pick", options: own.options }, { headers });
    if (!hint.required) return Response.json({ mode: "skip", reason: own.reason }, { headers });
    return Response.json({ mode: "link", options: [], reason: own.reason }, { headers });
  }
  if (hint.tool && isEnumField(hint.field)) {
    const property = await enumProperty(hint.tool, hint.field);
    const decision = enumDecision(property);
    if (decision?.mode === "fill") return Response.json({ mode: "fill", value: decision.value, label: decision.value }, { headers });
    if (decision?.mode === "chips") return Response.json({ mode: "pick", options: decision.options.map((value) => ({ id: value, label: value })) }, { headers });
  }
  const loaded = await listToolkitRaw(hint.toolkit);
  const catalog = loaded.listed;
  const searched = hint.query ? await listToolkitTools(hint.toolkit, `${hint.query} ${hint.field}`.slice(0, 80)) : await listToolkitTools(hint.toolkit, `${hint.field} ${hint.label}`.slice(0, 80));
  const producer = chooseProducer(loaded.catalog, { name: hint.field, description: hint.help });
  let match = producer ? loaded.listed.find((tool) => tool.slug === producer.slug) ?? null : null;
  if (!match) match = chooseListTool(searched, hint);
  if (!match) match = chooseListTool(catalog, hint);
  const create = chooseCreateTool(catalog, hint.field);
  const createLabel = create ? `Create new ${hint.field.replace(/_id$/i, "").replace(/[_-]+/g, " ").trim() || "item"}` : "";
  if (hint.action === "create" && create) {
    const provider = createComposioProvider({ slugsForUser: async () => slugBag(snapshot.active) });
    const name = resourceName(hint.request, hint.field);
    const outcome = await provider.call(session.user.id, create.slug, { title: name, name });
    const created = outcome.ok ? extractOptions(outcome.data)[0] : undefined;
    if (created) return Response.json({ mode: "fill", value: created.id, label: created.label }, { headers });
    logAutomatia("options", "create_failed", { toolkit: hint.toolkit, tool: create.slug, field: hint.field });
    return Response.json({ mode: "link", options: [], createLabel }, { headers });
  }
  if (!match) {
    logAutomatia("options", "no_list_tool", { toolkit: hint.toolkit, field: hint.field, tools: catalog.length });
    return Response.json({ mode: "link", options: [], createLabel }, { headers });
  }
  const provider = createComposioProvider({ slugsForUser: async () => slugBag(snapshot.active) });
  const args: Record<string, unknown> = producer && producer.slug === match.slug ? producerArgs(producer, hint.request) : {};
  if (match.queryArg) args[match.queryArg] = hint.query ?? "";
  try {
    const outcome = await provider.call(session.user.id, match.slug, args);
    if (!outcome.ok) {
      logAutomatia("options", "list_tool_failed", { toolkit: hint.toolkit, tool: match.slug, field: hint.field, code: outcome.error?.code || "failed" });
      return Response.json({ mode: "link", options: [], createLabel }, { headers });
    }
    const options = extractOptions(outcome.data);
    if (options.length === 0) {
      logAutomatia("options", "list_empty", { toolkit: hint.toolkit, tool: match.slug, field: hint.field });
      return Response.json({ mode: "link", options: [], createLabel }, { headers });
    }
    return Response.json({ mode: "pick", options, createLabel }, { headers });
  } catch {
    logAutomatia("options", "list_tool_failed", { toolkit: hint.toolkit, tool: match.slug, field: hint.field, code: "threw" });
    return Response.json({ mode: "link", options: [], createLabel }, { headers });
  }
}

async function enumProperty(tool: string, field: string): Promise<unknown> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ tools: [tool] })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const match = list.find((item) => normalizeListedTool(item)?.slug === tool) ?? list[0];
    return inputProperties(match)[field.toLowerCase()];
  } catch {
    return null;
  }
}

function parseHint(body: unknown): { toolkit: string; name: string; field: string; label: string; help?: string; query?: string; request: string; tool: string; required: boolean; action: string } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 80) : "";
  const slugRaw = typeof raw.toolkit === "string" ? raw.toolkit.trim().toLowerCase() : "";
  const toolkit = /^[a-z0-9_]{1,64}$/.test(slugRaw) ? slugRaw : name ? toolkitComposioSlug(name) : "";
  const field = typeof raw.field === "string" ? raw.field.trim().slice(0, 80) : "";
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 180) : "";
  if (!toolkit || !field) return null;
  const help = typeof raw.help === "string" ? raw.help.trim().slice(0, 800) : undefined
  const query = typeof raw.query === "string" ? raw.query.trim().slice(0, 80) : undefined;
  const request = typeof raw.request === "string" ? raw.request.trim().slice(0, 400) : "";
  const tool = typeof raw.tool === "string" && /^[A-Za-z0-9_]+$/.test(raw.tool) ? raw.tool : "";
  const required = raw.required !== false;
  const action = raw.action === "create" ? "create" : "";
  return { toolkit, name: name || toolkit, field, label, help, query, request, tool, required, action };
}

async function listToolkitRaw(toolkit: string): Promise<{ listed: ListedTool[]; catalog: CatalogTool[] }> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ toolkits: [toolkit], limit: 80 })) as unknown;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && "items" in raw && Array.isArray(raw.items) ? raw.items : [];
    return {
      listed: list.map((item) => normalizeListedTool(item)).filter((item): item is ListedTool => item !== null),
      catalog: list.map((item) => catalogFromRaw(item)).filter((item): item is CatalogTool => item !== null),
    };
  } catch {
    return { listed: [], catalog: [] };
  }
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
