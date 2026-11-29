import { sameApp } from "@/lib/connect-url";

export type AuthField = { name: string; label: string };
export type ToolkitChoice = { slug: string; name: string };
export type SecretScheme = "API_KEY" | "BEARER_TOKEN" | "BASIC";

export type ConnectPlan =
  | { mode: "oauth"; slug: string; name: string }
  | { mode: "secret"; slug: string; name: string; scheme: SecretScheme; fields: AuthField[] }
  | { mode: "none"; slug: string; name: string }
  | { mode: "unsupported"; slug: string; name: string }
  | { mode: "missing"; alternatives: ToolkitChoice[] };

const OAUTH = new Set(["OAUTH1", "OAUTH2", "DCR_OAUTH"]);
const SECRET = new Set<SecretScheme>(["API_KEY", "BEARER_TOKEN", "BASIC"]);

/** How this toolkit is connected, from a Composio toolkit payload. No app names are special-cased. */
export function classifyToolkit(raw: unknown): ConnectPlan {
  if (!isRecord(raw)) return { mode: "missing", alternatives: [] };
  const slug = text(raw.slug);
  const name = text(raw.name) || slug;
  if (!slug) return { mode: "missing", alternatives: [] };
  if (raw.no_auth === true || raw.noAuth === true) return { mode: "none", slug, name };
  const managed = schemes(raw.composio_managed_auth_schemes ?? raw.composioManagedAuthSchemes).concat(schemes(managedModes(raw.composio_managed_auth ?? raw.composioManagedAuth)));
  if (managed.some((scheme) => OAUTH.has(scheme))) return { mode: "oauth", slug, name };
  const details = Array.isArray(raw.auth_config_details) ? raw.auth_config_details : Array.isArray(raw.authConfigDetails) ? raw.authConfigDetails : [];
  for (const detail of details) {
    if (!isRecord(detail)) continue;
    const mode = text(detail.mode).toUpperCase();
    if (mode === "NO_AUTH") return { mode: "none", slug, name };
    if (!SECRET.has(mode as SecretScheme)) continue;
    return { mode: "secret", slug, name, scheme: mode as SecretScheme, fields: initiationFields(detail, mode as SecretScheme) };
  }
  if (managed.length > 0) return { mode: "oauth", slug, name };
  return { mode: "unsupported", slug, name };
}

/** Prefer the toolkit whose slug is the one we asked for. A longer slug is a different toolkit. */
export function matchToolkit(items: ToolkitChoice[], slug: string, name: string): ToolkitChoice | null {
  const exact = items.filter((item) => sameApp(item.slug, slug) || sameApp(item.slug, name) || sameApp(item.name, name) || sameApp(item.name, slug));
  return exact.find((item) => sameApp(item.slug, slug) || sameApp(item.slug, name)) ?? exact[0] ?? null;
}

export function managedAuthBody(slug: string): Record<string, unknown> {
  return { toolkit: { slug }, auth_config: { type: "use_composio_managed_auth", name: slug } };
}

export function customAuthBody(slug: string, scheme: SecretScheme): Record<string, unknown> {
  return { toolkit: { slug }, auth_config: { type: "use_custom_auth", authScheme: scheme, name: slug, credentials: {} } };
}

/** Connection state for a user-supplied secret. The values are not copied into the error. */
export function secretState(scheme: SecretScheme, values: Record<string, string>, fields: AuthField[]): { authScheme: SecretScheme; val: Record<string, string> } {
  const val: Record<string, string> = { status: "ACTIVE" };
  for (const field of fields) {
    const value = values[field.name]?.trim() ?? "";
    if (!value) throw new Error("missing");
    val[field.name] = value.slice(0, 500);
  }
  if (Object.keys(val).length < 2) throw new Error("missing");
  return { authScheme: scheme, val };
}

export function redactSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const secret of secrets) {
    const value = secret.trim();
    if (value.length < 4) continue;
    out = out.split(value).join("…");
  }
  return out.slice(0, 200);
}

function initiationFields(detail: Record<string, unknown>, scheme: SecretScheme): AuthField[] {
  const fields = isRecord(detail.fields) ? detail.fields : {};
  const group = isRecord(fields.connected_account_initiation) ? fields.connected_account_initiation : isRecord(fields.connectedAccountInitiation) ? fields.connectedAccountInitiation : {};
  const required = Array.isArray(group.required) ? group.required : [];
  const parsed = required.flatMap((item) => {
    if (!isRecord(item)) return [];
    const name = text(item.name);
    if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) return [];
    const label = text(item.displayName) || text(item.display_name) || humanField(name);
    return [{ name, label }];
  });
  return parsed.length > 0 ? parsed.slice(0, 6) : defaultFields(scheme);
}

function defaultFields(scheme: SecretScheme): AuthField[] {
  if (scheme === "BEARER_TOKEN") return [{ name: "token", label: "Token" }];
  if (scheme === "BASIC") return [{ name: "username", label: "Username" }, { name: "password", label: "Password" }];
  return [{ name: "api_key", label: "API key" }];
}

function humanField(name: string): string {
  const words = name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "API key";
}

function schemes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const scheme = typeof item === "string" ? item : isRecord(item) ? text(item.mode) : "";
    return scheme ? [scheme.toUpperCase()] : [];
  });
}

function managedModes(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
