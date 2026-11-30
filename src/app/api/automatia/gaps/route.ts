import { selfOptions } from "@/lib/automatia-self";
import { askForField, catalogFromRaw, chooseProducer, enumDecision, fieldDescriptions, fieldGaps, inputProperties, isSelfField, namedLogin, normalizeListedTool, type CatalogTool } from "@/lib/automatia-live";
import { classifyEffect } from "@/assistant/policy";
import { getSession } from "@/lib/session";
import { toolkitComposioSlug } from "@/lib/toolkits";

export const maxDuration = 60;

const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user?.id) return Response.json({ error: "Sign in to continue." }, { status: 401, headers });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ gaps: [] }, { headers });
  }
  const steps = parseSteps(body);
  const asked = requestText(body);
  const login = namedLogin(asked);
  const gaps = [];
  const filled = [];
  for (const step of steps) {
    const schema = step.tool && process.env.COMPOSIO_API_KEY ? await toolSchema(step.tool) : { required: [] as string[], descriptions: {} as Record<string, string>, properties: {} as Record<string, unknown> };
    for (const gap of fieldGaps({ args: step.args, required: schema.required, missing: step.missing })) {
      const description = schema.descriptions[gap.field.toLowerCase()] ?? "";
      const label = askForField(gap.field, step.appName, description, step.title);
      const decision = enumDecision(schema.properties[gap.field.toLowerCase()]);
      if (decision?.mode === "fill") {
        filled.push({ step_id: step.id, field: gap.field, value: decision.value, display: decision.value });
        continue;
      }
      if (decision?.mode === "chips") {
        gaps.push({ step_id: step.id, field: gap.field, pick: true, label, options: decision.options.map((value) => ({ id: value, label: value })), app: { slug: step.appSlug, name: step.appName } });
        if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
        continue;
      }
      if (isSelfField(gap.field, description) && login) {
        filled.push({ step_id: step.id, field: gap.field, value: login, display: login });
        continue;
      }
      if (isSelfField(gap.field, description) && process.env.COMPOSIO_API_KEY) {
        const own = await selfOptions(session.user.id, step.appSlug);
        const optional = !schema.required.some((name) => name.toLowerCase() === gap.field.toLowerCase()) && !step.missing.some((name) => name.toLowerCase() === gap.field.toLowerCase());
        if (own.options.length === 1 && own.options[0]) {
          filled.push({ step_id: step.id, field: gap.field, value: own.options[0].id, display: own.options[0].label });
          continue;
        }
        if (own.options.length === 0 && optional) continue;
        if (own.options.length > 1) {
          gaps.push({ step_id: step.id, field: gap.field, pick: true, self: true, label, options: own.options, app: { slug: step.appSlug, name: step.appName } });
          if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
          continue;
        }
      }
      const property = schema.properties[gap.field.toLowerCase()];
      const kind = property && typeof property === "object" && "type" in property && typeof (property as { type?: unknown }).type === "string" ? (property as { type: string }).type : "";
      if (kind === "boolean") {
        gaps.push({ step_id: step.id, field: gap.field, pick: true, label, options: [{ id: "true", label: "Yes" }, { id: "false", label: "No" }], app: { slug: step.appSlug, name: step.appName } });
        if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
        continue;
      }
      if (gap.pick && step.tool && classifyEffect(step.tool) === "read" && process.env.COMPOSIO_API_KEY) {
        const catalog = await catalogFor(step.tool);
        const description = schema.descriptions[gap.field.toLowerCase()] ?? "";
        if (chooseProducer(catalog, { name: gap.field, description })) continue;
      }
      gaps.push({ step_id: step.id, field: gap.field, pick: gap.pick, label, app: { slug: step.appSlug, name: step.appName } });
      if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
    }
  }
  return Response.json({ gaps, filled }, { headers });
}

async function catalogFor(tool: string): Promise<CatalogTool[]> {
  const toolkit = tool.split("_")[0]?.toLowerCase() ?? "";
  if (!toolkit) return [];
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

async function toolSchema(tool: string): Promise<{ required: string[]; descriptions: Record<string, string>; properties: Record<string, unknown> }> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ tools: [tool] })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const match = list.find((item) => normalizeListedTool(item)?.slug === tool) ?? list[0];
    const found = normalizeListedTool(match);
    return { required: found?.required ?? [], descriptions: fieldDescriptions(match), properties: inputProperties(match) };
  } catch {
    return { required: [], descriptions: {}, properties: {} };
  }
}

function requestText(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "";
  const request = (body as { request?: unknown }).request;
  return typeof request === "string" ? request.slice(0, 400) : "";
}

function parseSteps(body: unknown): { id: string; tool: string | null; appName: string; appSlug: string; args: Record<string, unknown>; missing: string[]; title: string }[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const steps = (body as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const raw = item as { id?: unknown; tool?: unknown; app?: { name?: unknown; slug?: unknown }; args?: unknown; missing?: unknown };
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) return [];
    const name = typeof raw.app?.name === "string" ? raw.app.name.trim().slice(0, 80) : "that app";
    const slugRaw = typeof raw.app?.slug === "string" ? raw.app.slug.trim().toLowerCase() : "";
    const appSlug = /^[a-z0-9_]{1,64}$/.test(slugRaw) ? slugRaw : toolkitComposioSlug(name);
    const args = raw.args && typeof raw.args === "object" && !Array.isArray(raw.args) ? (raw.args as Record<string, unknown>) : {};
    const missing = Array.isArray(raw.missing) ? raw.missing.filter((field): field is string => typeof field === "string").slice(0, 12) : [];
    const tool = typeof raw.tool === "string" && raw.tool.trim() ? raw.tool.trim() : null;
    const title = typeof (raw as { title?: unknown }).title === "string" ? (raw as { title: string }).title : "";
    return [{ id, tool, appName: name, appSlug, args, missing, title }];
  }).slice(0, 12);
}
