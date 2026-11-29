import { selfOptions } from "@/lib/automatia-self";
import { askForField, fieldDescriptions, fieldGaps, isSelfField, normalizeListedTool } from "@/lib/automatia-live";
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
  const gaps = [];
  const filled = [];
  for (const step of steps) {
    const schema = step.tool && process.env.COMPOSIO_API_KEY ? await toolSchema(step.tool) : { required: [] as string[], descriptions: {} as Record<string, string> };
    for (const gap of fieldGaps({ args: step.args, required: schema.required, missing: step.missing })) {
      const description = schema.descriptions[gap.field.toLowerCase()] ?? "";
      const label = askForField(gap.field, step.appName, description, step.title);
      if (isSelfField(gap.field, description) && process.env.COMPOSIO_API_KEY) {
        const options = await selfOptions(session.user.id, step.appSlug);
        if (options.length === 1 && options[0]) {
          filled.push({ step_id: step.id, field: gap.field, value: options[0].id, display: options[0].label });
          continue;
        }
        if (options.length > 1) {
          gaps.push({ step_id: step.id, field: gap.field, pick: true, self: true, label, options, app: { slug: step.appSlug, name: step.appName } });
          if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
          continue;
        }
      }
      gaps.push({ step_id: step.id, field: gap.field, pick: gap.pick, label, app: { slug: step.appSlug, name: step.appName } });
      if (gaps.length >= 8) return Response.json({ gaps, filled }, { headers });
    }
  }
  return Response.json({ gaps, filled }, { headers });
}

async function toolSchema(tool: string): Promise<{ required: string[]; descriptions: Record<string, string> }> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ tools: [tool] })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const match = list.find((item) => normalizeListedTool(item)?.slug === tool) ?? list[0];
    const found = normalizeListedTool(match);
    return { required: found?.required ?? [], descriptions: fieldDescriptions(match) };
  } catch {
    return { required: [], descriptions: {} };
  }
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
