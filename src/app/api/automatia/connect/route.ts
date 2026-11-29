import { saveSecretLink, startConnectLink } from "@/lib/connect-link";
import { connectionSnapshot } from "@/lib/connection-status";
import { describeConnect } from "@/lib/composio";
import { sameApp } from "@/lib/connect-url";
import { getSession } from "@/lib/session";
import { toolkitComposioSlug } from "@/lib/toolkits";

export const maxDuration = 60;

const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user?.id) return Response.json({ error: "Sign in to connect your apps." }, { status: 401, headers });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the request as JSON." }, { status: 400, headers });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Send the request as JSON." }, { status: 400, headers });
  const raw = body as Record<string, unknown>;
  const apps = parseApps(raw.apps ?? raw.app);
  if (raw.action === "status") {
    const snapshot = await connectionSnapshot(session.user.id);
    const listed = await Promise.all(apps.map(async (app) => {
      const connected = snapshot.active.some((name) => sameApp(name, app.slug) || sameApp(name, app.name));
      if (connected) return { slug: app.slug, name: app.name, status: "connected" };
      const plan = process.env.COMPOSIO_API_KEY ? await describeConnect(app.slug, app.name).catch(() => null) : null;
      if (plan?.mode === "secret") return { slug: app.slug, name: app.name, status: "secret", fields: plan.fields };
      if (plan?.mode === "missing") return { slug: app.slug, name: app.name, status: "unavailable", alternatives: plan.alternatives };
      if (plan?.mode === "unsupported") return { slug: app.slug, name: app.name, status: "unavailable" };
      if (plan?.mode === "none") return { slug: app.slug, name: app.name, status: "connected" };
      return { slug: app.slug, name: app.name, status: "needed" };
    }));
    return Response.json({ apps: listed }, { headers });
  }
  const app = apps[0];
  if (!app) return Response.json({ error: "Name the app to connect." }, { status: 400, headers });
  if (raw.action === "secret") {
    const saved = await saveSecretLink(session.user.id, app.name, app.slug, parseValues(raw.values));
    if ("error" in saved) return Response.json({ status: "error", message: saved.error }, { status: 422, headers });
    return Response.json({ status: "connected", name: app.name }, { headers });
  }
  if (raw.action !== "start") return Response.json({ error: "That action is not available." }, { status: 400, headers });
  if (!process.env.COMPOSIO_API_KEY) return Response.json({ status: "unavailable", message: `${app.name} isn't available to connect yet.` }, { headers });
  const result = await startConnectLink(session.user.id, app.name, { returnPath: "/automatia", composioSlug: app.slug });
  if ("secret" in result) return Response.json({ status: "secret", fields: result.fields, name: result.app }, { headers });
  if ("none" in result) return Response.json({ status: "connected", name: result.app }, { headers });
  if ("error" in result) {
    if (result.unavailable) return Response.json({ status: "unavailable", message: `${app.name} isn't available to connect yet.`, alternatives: result.alternatives ?? [] }, { headers });
    return Response.json({ status: "error", message: "I couldn't open the connection. Try again." }, { status: 502, headers });
  }
  return Response.json({ status: "pending", url: result.url, name: result.app }, { headers });
}

function parseValues(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value).slice(0, 6)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key) || typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) out[key] = trimmed.slice(0, 500);
  }
  return out;
}

function parseApps(value: unknown): { slug: string; name: string }[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const apps: { slug: string; name: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as { slug?: unknown; name?: unknown };
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 80) : "";
    const slugRaw = typeof record.slug === "string" ? record.slug.trim().toLowerCase() : "";
    const slug = /^[a-z0-9_]{1,64}$/.test(slugRaw) ? slugRaw : name ? toolkitComposioSlug(name) : "";
    if (!name && !slug) continue;
    apps.push({ slug: slug || toolkitComposioSlug(name), name: name || slug });
  }
  return apps.slice(0, 12);
}
