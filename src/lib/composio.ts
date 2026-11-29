import { classifyToolkit, customAuthBody, managedAuthBody, matchToolkit, secretState, type AuthField, type ConnectPlan, type SecretScheme, type ToolkitChoice } from "@/lib/composio-auth";
import { prisma } from "@/lib/prisma";

const BASE = "https://backend.composio.dev/api/v3";
const planCache = new Map<string, { until: number; plan: ConnectPlan }>();

function headers() {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new Error("COMPOSIO_API_KEY is not set");
  return { "x-api-key": key, "Content-Type": "application/json" };
}

/** Look up how a toolkit connects. Cached so status polls do not refetch it. */
export async function describeConnect(slug: string, name: string): Promise<ConnectPlan> {
  const key = `${slug}:${name}`.toLowerCase();
  const cached = planCache.get(key);
  if (cached && cached.until > Date.now()) return cached.plan;
  const loaded = await loadConnectPlan(slug, name);
  if (loaded.cache) planCache.set(key, { until: Date.now() + 10 * 60 * 1000, plan: loaded.plan });
  return loaded.plan;
}

async function loadConnectPlan(slug: string, name: string): Promise<{ plan: ConnectPlan; cache: boolean }> {
  const direct = await toolkitPayload(slug);
  if (direct.kind === "found") return { plan: classifyToolkit(direct.payload), cache: true };
  if (direct.kind === "error") return { plan: { mode: "oauth", slug, name: name || slug }, cache: false };
  const found = await searchToolkits(name || slug);
  const match = matchToolkit(found, slug, name);
  if (!match) return { plan: { mode: "missing", alternatives: found.slice(0, 4) }, cache: true };
  const full = await toolkitPayload(match.slug);
  if (full.kind === "found") return { plan: classifyToolkit(full.payload), cache: true };
  if (full.kind === "error") return { plan: { mode: "oauth", slug: match.slug, name: match.name }, cache: false };
  return { plan: { mode: "missing", alternatives: found.slice(0, 4) }, cache: true };
}

/** Get or create the auth config that matches the toolkit's real scheme. */
export async function ensureAuthConfig(composioSlug: string): Promise<string> {
  const plan = await describeConnect(composioSlug, composioSlug);
  if (plan.mode !== "oauth" && plan.mode !== "secret") throw new Error("Toolkit not found");
  return ensurePlanConfig(plan);
}

export async function ensurePlanConfig(plan: Extract<ConnectPlan, { mode: "oauth" | "secret" }>): Promise<string> {
  const existing = await listAuthConfigs(plan.slug);
  const match = existing.find((item) => configMatches(item, plan));
  if (match) return rememberConfig(plan.slug, match.id);
  const body = plan.mode === "oauth" ? managedAuthBody(plan.slug) : customAuthBody(plan.slug, plan.scheme);
  const res = await fetch(`${BASE}/auth_configs`, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as { auth_config?: { id?: string } } | null;
  const configId = json?.auth_config?.id;
  if (!res.ok || !configId) throw new Error("Toolkit not found");
  return rememberConfig(plan.slug, configId);
}

/** Store a user-supplied key on Composio. The key is not written to our database or to the thrown error. */
export async function createSecretAccount(params: { userId: string; authConfigId: string; scheme: SecretScheme; fields: AuthField[]; values: Record<string, string> }): Promise<{ id: string }> {
  const state = secretState(params.scheme, params.values, params.fields);
  const res = await fetch(`${BASE}/connected_accounts`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ auth_config: { id: params.authConfigId }, connection: { user_id: params.userId, state } }),
  });
  const json = (await res.json().catch(() => null)) as { id?: string } | null;
  if (!res.ok || !json?.id) throw new Error(res.status === 400 || res.status === 401 || res.status === 422 ? "rejected" : "failed");
  return { id: json.id };
}

async function rememberConfig(composioSlug: string, configId: string): Promise<string> {
  await prisma.authConfig.upsert({ where: { composioSlug }, update: { configId }, create: { composioSlug, configId } });
  return configId;
}

async function listAuthConfigs(slug: string): Promise<{ id: string; scheme: string; managed: boolean }[]> {
  try {
    const res = await fetch(`${BASE}/auth_configs?toolkit_slug=${encodeURIComponent(slug)}&limit=20`, { headers: headers(), cache: "no-store" });
    const json = (await res.json().catch(() => null)) as { items?: unknown[] } | null;
    if (!res.ok || !Array.isArray(json?.items)) return [];
    return json.items.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as { id?: unknown; status?: unknown; auth_scheme?: unknown; is_composio_managed?: unknown };
      const id = typeof record.id === "string" ? record.id : "";
      if (!id || record.status === "DISABLED") return [];
      return [{ id, scheme: typeof record.auth_scheme === "string" ? record.auth_scheme.toUpperCase() : "", managed: record.is_composio_managed === true }];
    });
  } catch {
    return [];
  }
}

function configMatches(item: { scheme: string; managed: boolean }, plan: Extract<ConnectPlan, { mode: "oauth" | "secret" }>): boolean {
  if (plan.mode === "secret") return item.scheme === plan.scheme;
  return item.managed || item.scheme === "OAUTH1" || item.scheme === "OAUTH2" || item.scheme === "DCR_OAUTH";
}

async function toolkitPayload(slug: string): Promise<{ kind: "found"; payload: unknown } | { kind: "missing" } | { kind: "error" }> {
  if (!/^[a-z0-9_]{1,64}$/i.test(slug)) return { kind: "missing" };
  try {
    const res = await fetch(`${BASE}/toolkits/${encodeURIComponent(slug)}`, { headers: headers(), cache: "no-store" });
    if (res.status === 404) return { kind: "missing" };
    if (!res.ok) return { kind: "error" };
    return { kind: "found", payload: await res.json() };
  } catch {
    return { kind: "error" };
  }
}

async function searchToolkits(query: string): Promise<ToolkitChoice[]> {
  const search = query.trim().slice(0, 80);
  if (!search) return [];
  try {
    const res = await fetch(`${BASE}/toolkits?search=${encodeURIComponent(search)}&limit=8`, { headers: headers(), cache: "no-store" });
    const json = (await res.json().catch(() => null)) as { items?: unknown[] } | null;
    if (!res.ok || !Array.isArray(json?.items)) return [];
    return json.items.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as { slug?: unknown; name?: unknown };
      const slug = typeof record.slug === "string" ? record.slug.trim().toLowerCase() : "";
      const name = typeof record.name === "string" ? record.name.trim() : slug;
      return /^[a-z0-9_]{1,64}$/.test(slug) ? [{ slug, name }] : [];
    }).slice(0, 8);
  } catch {
    return [];
  }
}

/** Create a hosted OAuth link for the end user. */
export async function createConnectLink(params: {
  authConfigId: string;
  userId: string;
  callbackUrl: string;
}): Promise<{ redirectUrl: string; connectedAccountId: string }> {
  const res = await fetch(`${BASE}/connected_accounts/link`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      auth_config_id: params.authConfigId,
      user_id: params.userId,
      callback_url: params.callbackUrl,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.redirect_url) {
    throw new Error(
      `Composio link failed: ${JSON.stringify(json?.error?.message ?? json).slice(0, 200)}`
    );
  }
  return { redirectUrl: json.redirect_url, connectedAccountId: json.connected_account_id };
}

/** Check a connected account's status (ACTIVE once OAuth completes). */
export async function getConnectedAccountStatus(id: string): Promise<string> {
  const res = await fetch(`${BASE}/connected_accounts/${encodeURIComponent(id)}`, {
    headers: headers(),
    cache: "no-store",
  });
  const json = await res.json();
  return json?.status ?? json?.connectionStatus ?? "UNKNOWN";
}
