import { createConnectLink, createSecretAccount, describeConnect, ensurePlanConfig } from "@/lib/composio";
import type { AuthField, ToolkitChoice } from "@/lib/composio-auth";
import { prisma } from "@/lib/prisma";
import { toolkitComposioSlug } from "@/lib/toolkits";

const appUrl = () => process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

export type ConnectLinkResult =
  | { url: string; app: string }
  | { secret: true; app: string; slug: string; fields: AuthField[] }
  | { none: true; app: string }
  | { error: string; unavailable?: boolean; alternatives?: ToolkitChoice[] };

/** Hosted Composio connect for one toolkit. Does not send, delete, or pay. */
export async function startConnectLink(
  userId: string,
  toolkitName: string,
  options?: { returnPath?: string; composioSlug?: string },
): Promise<ConnectLinkResult> {
  const app = toolkitName.trim();
  if (!app) return { error: "Name the app to connect." };
  if (!process.env.COMPOSIO_API_KEY) return { error: "COMPOSIO_API_KEY is not set.", unavailable: true };
  const requested = options?.composioSlug?.trim().toLowerCase() ?? "";
  const composioSlug = /^[a-z0-9_]{1,64}$/.test(requested) ? requested : toolkitComposioSlug(app);
  try {
    const plan = await describeConnect(composioSlug, app);
    if (plan.mode === "missing") return { error: `${app} isn't available to connect yet.`, unavailable: true, alternatives: plan.alternatives };
    if (plan.mode === "unsupported") return { error: `${app} isn't available to connect yet.`, unavailable: true };
    if (plan.mode === "none") return { none: true, app };
    if (plan.mode === "secret") return { secret: true, app, slug: plan.slug, fields: plan.fields };
    const authConfigId = await ensurePlanConfig(plan);
    const callback = `${appUrl()}${safeReturn(options?.returnPath)}?connected=${encodeURIComponent(app)}`;
    const link = await createConnectLink({ authConfigId, userId, callbackUrl: callback });
    await prisma.connection.upsert({
      where: { userId_toolkit: { userId, toolkit: app } },
      update: { status: "pending", composioAccountId: link.connectedAccountId, composioSlug: plan.slug },
      create: { userId, toolkit: app, composioSlug: plan.slug, status: "pending", composioAccountId: link.connectedAccountId },
    });
    return { url: link.redirectUrl, app };
  } catch {
    return { error: "Could not start the connection." };
  }
}

export async function saveSecretLink(userId: string, toolkitName: string, composioSlug: string, values: Record<string, string>): Promise<{ ok: true } | { error: string }> {
  const app = toolkitName.trim();
  if (!app || !process.env.COMPOSIO_API_KEY) return { error: "Could not connect that." };
  const plan = await describeConnect(composioSlug, app);
  if (plan.mode !== "secret") return { error: "Could not connect that." };
  try {
    const authConfigId = await ensurePlanConfig(plan);
    const account = await createSecretAccount({ userId, authConfigId, scheme: plan.scheme, fields: plan.fields, values });
    await prisma.connection.upsert({
      where: { userId_toolkit: { userId, toolkit: app } },
      update: { status: "active", composioAccountId: account.id, composioSlug: plan.slug },
      create: { userId, toolkit: app, composioSlug: plan.slug, status: "active", composioAccountId: account.id },
    });
    return { ok: true };
  } catch (error) {
    const rejected = error instanceof Error && error.message === "rejected";
    return { error: rejected ? "That key was rejected. Check it and try again." : "Could not connect that." };
  }
}

function safeReturn(path: string | undefined): string {
  if (!path || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("://")) return "/agentic-chat";
  return path.split("?")[0] || "/agentic-chat";
}
