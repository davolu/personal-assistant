import { allowAnotherRun, catalogFromRaw, chooseAppendTool, chooseListTool, chooseProducer, describeTool, extractOptions, logAutomatia, normalizeListedTool, parseLiveRun, producerArgs, producerServesRequest, publicRunError, rememberedRuns, rememberRun, runLiveSteps, slugBag, type CatalogTool, type ListedTool, type RunEvent } from "@/lib/automatia-live";
import { isUtilityTool, localEmbedder, runUtilityTool, serviceEmbedder, serviceUtility } from "@/lib/automatia-utilities";
import { connectionSnapshot } from "@/lib/connection-status";
import { createComposioProvider } from "@/lib/composio-provider";
import { getSession } from "@/lib/session";
export const maxDuration = 300;

const jsonHeaders = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user?.id) return Response.json({ error: "Sign in to run this." }, { status: 401, headers: jsonHeaders });
  if (!process.env.COMPOSIO_API_KEY) return Response.json({ error: "Running isn't available right now." }, { status: 503, headers: jsonHeaders });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the request as JSON." }, { status: 400, headers: jsonHeaders });
  }
  const parsed = parseLiveRun(body);
  if (!parsed.ok) return Response.json({ error: parsed.error, field: parsed.field, step_id: parsed.step_id }, { status: parsed.field ? 422 : 400, headers: jsonHeaders });
  const listener = Boolean(body && typeof body === "object" && (body as { listener?: unknown }).listener === true);
  const prior = body && typeof body === "object" && (body as { prior?: unknown }).prior && typeof (body as { prior?: unknown }).prior === "object" ? ((body as { prior: Record<string, unknown> }).prior) : {};
  const userId = session.user.id;
  const allowed = await admit(userId);
  if (!allowed.ok) return Response.json({ error: allowed.message }, { status: 429, headers: jsonHeaders });

  const snapshot = await connectionSnapshot(userId);
  const provider = createComposioProvider({ slugsForUser: async () => slugBag(snapshot.active) });
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: RunEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const requestText = body && typeof body === "object" && typeof (body as { request?: unknown }).request === "string" ? (body as { request: string }).request.slice(0, 400) : "";
        const toolsUrl = process.env.AUTOMATIA_TOOLS_URL?.trim();
        const embedder = toolsUrl ? await serviceEmbedder(toolsUrl).catch(() => localEmbedder) : localEmbedder;
        await runLiveSteps(parsed.steps, async (tool, args) => {
          if (isUtilityTool(tool)) return runUtilityTool(tool, args, { embedder, remote: toolsUrl ? (slug, input) => serviceUtility(toolsUrl, slug, input) : undefined });
          try {
            const outcome = await provider.call(userId, tool, args);
            if (!outcome.ok || outcome.error) {
              const message = outcome.error?.code === "NOT_CONNECTED" ? "Connect the app first, then try again." : outcome.error?.message || "That step didn't go through.";
              return { ok: false, error: message };
            }
            return { ok: true, data: outcome.data };
          } catch (error) {
            return { ok: false, error: publicRunError(error) };
          }
        }, emit, {
          listener,
          startAt: parsed.startAt,
          prior,
          request: requestText,
          describe: async (tool) => {
            const raw = await rawTool(tool);
            return raw ? describeTool(raw) : null;
          },
          supply: async (step, field) => {
            const toolkit = (step.tool ?? "").split("_")[0]?.toLowerCase() ?? "";
            const catalog = toolkit ? await listCatalog(toolkit) : [];
            const raw = step.tool ? await rawTool(step.tool) : null;
            const producer = chooseProducer(catalog, { name: field, description: fieldDescription(raw, field) });
            if (!producer) return null;
            logAutomatia("run", "producer", { tool: producer.slug, field, direct: producerServesRequest(producer, requestText) });
            try {
              const outcome = await provider.call(userId, producer.slug, producerArgs(producer, requestText));
              if (!outcome.ok) return null;
              return { data: outcome.data, direct: producerServesRequest(producer, requestText) };
            } catch {
              return null;
            }
          },
          listIds: async (tool, field) => {
            const toolkit = tool.split("_")[0]?.toLowerCase() ?? "";
            const list = toolkit ? chooseListTool(await listToolkitTools(toolkit), { field, label: field }) : null;
            if (!list) {
              logAutomatia("run", "no_list_tool", { tool, field });
              return [];
            }
            try {
              const outcome = await provider.call(userId, list.slug, { max_results: 5, maxResults: 5 });
              if (!outcome.ok) {
                logAutomatia("run", "list_failed", { tool: list.slug, code: outcome.error?.code || "failed" });
                return [];
              }
              return extractOptions(outcome.data).slice(0, 5);
            } catch {
              return [];
            }
          },
          followUp: async (args) => {
            const create = parsed.steps.find((step) => step.tool && /_CREATE_/.test(step.tool));
            const toolkit = (create?.tool ?? "").split("_")[0]?.toLowerCase() ?? "";
            const tool = toolkit ? chooseAppendTool(await listToolkitTools(toolkit)) : null;
            if (!tool) {
              logAutomatia("run", "no_append_tool", { toolkit });
              return { ok: false, error: "No way to add the rows." };
            }
            logAutomatia("run", "follow_up", { tool: tool.slug, rows: Array.isArray(args.values) ? args.values.length : 0, range: typeof args.range === "string" ? args.range.slice(0, 40) : "" });
            try {
              const outcome = await provider.call(userId, tool.slug, args);
              if (!outcome.ok || outcome.error) return { ok: false, error: outcome.error?.message || "That step didn't go through." };
              return { ok: true, data: outcome.data };
            } catch (error) {
              return { ok: false, error: publicRunError(error) };
            }
          },
        });
      } catch {
        emit({ type: "step", step_id: "run", status: "failed", text: "That step didn't go through.", items: [], link: null, field: null });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

async function rawTool(tool: string): Promise<unknown> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ tools: [tool] })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    return list.find((item) => normalizeListedTool(item)?.slug === tool) ?? list[0] ?? null;
  } catch {
    return null;
  }
}

function fieldDescription(raw: unknown, field: string): string {
  if (!raw || typeof raw !== "object") return "";
  const tool = catalogFromRaw(raw);
  return tool?.inputs.find((item) => item.name === field.toLowerCase())?.description ?? "";
}

async function listCatalog(toolkit: string): Promise<CatalogTool[]> {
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

async function listToolkitTools(toolkit: string): Promise<ListedTool[]> {
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const raw = (await composio.tools.getRawComposioTools({ toolkits: [toolkit], limit: 40 })) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    return list.map((item) => normalizeListedTool(item)).filter((item): item is ListedTool => item !== null);
  } catch {
    return [];
  }
}

async function admit(userId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  let recent = rememberedRuns(userId);
  try {
    const { prisma } = await import("@/lib/prisma");
    const since = new Date(Date.now() - 60 * 60 * 1000);
    recent = Math.max(recent, await prisma.usageLedger.count({ where: { userId, type: "automatia_run", createdAt: { gte: since } } }));
  } catch {
    // The memory count still applies when the ledger cannot be read.
  }
  const decision = allowAnotherRun(recent);
  if (!decision.ok) return decision;
  rememberRun(userId);
  try {
    const { prisma } = await import("@/lib/prisma");
    await prisma.usageLedger.create({
      data: { userId, type: "automatia_run", units: { source: "automatia" }, credits: 0, costUsd: 0 },
    });
  } catch {
    // The memory slot was already taken.
  }
  return { ok: true };
}
