/** Server-side Automatia execution helpers. No secrets and no network. */

import { textSimilarity } from "@/assistant/memory";
import { looksTechnical, spokenAction } from "@/lib/automatia-guide";
import { classifyEffect } from "@/assistant/policy";
import { tokens } from "@/assistant/util";
import type { Plan } from "@/lib/automatia";
import { toolkitComposioSlug } from "@/lib/toolkits";
import { contentLanded, isUtilityTool, passageSent, utilitySpeech } from "@/lib/automatia-utilities";

export const AUTOMATIA_RUNS_PER_HOUR = 8;
const ARG_BUDGET = 20_000;
const MAX_STEPS = 12;

const STOP = new Set(["id", "ids", "the", "a", "an", "which", "what", "your", "you", "should", "for", "to", "of", "in", "on", "my", "me", "please", "select", "choose", "pick", "enter", "type", "this", "that", "and", "with"]);
const QUERY_ARGS = ["query", "q", "search", "search_query", "searchquery"];
const NAME_KEYS = ["name", "title", "display_name", "displayname", "full_name", "fullname", "label", "subject", "caption"];
const CONTENT_FIELD = /(message|body|subject|text|title|description|notes|note|query|prompt|content|markdown|comment|caption|summary|address)/i;
const IDENTITY_FIELD = /(^|_)(id|ids|spreadsheet|sheet|channel|project|list|repo|repository|calendar|board|folder|database|workspace|page|notebook|base|table|mailbox|drive|pipeline|playlist|owner|parent|assignee)s?$/i;
const READ_TOOL = /(^|_)(LIST|GET|SEARCH|FETCH|FIND|QUERY)(_|$)/;
const STEP_ID = "trigger|[A-Za-z][A-Za-z0-9]*";
const TOKEN = new RegExp(`\\{\\{\\s*(${STEP_ID})\\.([A-Za-z0-9_.]+)\\s*\\}\\}|\\{(${STEP_ID})\\.([A-Za-z0-9_.]+)\\}`, "g");
const EXACT = new RegExp(`^\\{\\{\\s*(${STEP_ID})\\.([A-Za-z0-9_.]+)\\s*\\}\\}$|^\\{(${STEP_ID})\\.([A-Za-z0-9_.]+)\\}$`);

export type ListedTool = {
  slug: string;
  description: string;
  required: string[];
  queryArg: string | null;
  outputHasIdentity: boolean;
};

export type CatalogField = { name: string; description: string; required: boolean };

export type CatalogTool = {
  slug: string;
  description: string;
  inputs: CatalogField[];
  outputs: CatalogField[];
};

export type LiveStep = {
  id: string;
  kind?: string;
  tool: string | null;
  title: string;
  text: string;
  appName: string;
  appSlug: string;
  writes: boolean;
  risky: boolean;
  requiresApproval: boolean;
  args: Record<string, unknown>;
};

export type ResultItem = { title: string; subtitle: string };

export type RunEvent =
  | { type: "step"; step_id: string; status: "running" | "done" | "failed"; text: string; items: ResultItem[]; link: string | null; field: string | null; data?: unknown }
  | { type: "done" };

export type FieldGap = { field: string; pick: boolean };

export type ToolOutcome = { ok: true; data: unknown } | { ok: false; error: string };

const runHits = new Map<string, number[]>();

export function slugBag(names: string[]): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    out.add(trimmed.toLowerCase());
    out.add(toolkitComposioSlug(trimmed));
  }
  return [...out];
}

export function allowAnotherRun(recentStarts: number, max = AUTOMATIA_RUNS_PER_HOUR): { ok: true } | { ok: false; message: string } {
  if (recentStarts >= max) return { ok: false, message: "Too many runs just now. Wait a little and try again." };
  return { ok: true };
}

export function rememberedRuns(userId: string, now = Date.now(), windowMs = 60 * 60 * 1000): number {
  return (runHits.get(userId) ?? []).filter((stamp) => now - stamp < windowMs).length;
}

export function rememberRun(userId: string, now = Date.now(), windowMs = 60 * 60 * 1000): number {
  const kept = (runHits.get(userId) ?? []).filter((stamp) => now - stamp < windowMs);
  kept.push(now);
  runHits.set(userId, kept);
  return kept.length;
}

export function isIdField(field: string, label = "", help?: string | null, pickerNote?: string | null): boolean {
  if (pickerNote?.trim()) return true;
  const name = field.trim();
  if (!name || CONTENT_FIELD.test(name)) return false;
  if (IDENTITY_FIELD.test(name)) return true;
  const words = `${label} ${help ?? ""}`.trim();
  if (!words || CONTENT_FIELD.test(label)) return false;
  const squashed = words.replace(/[^A-Za-z0-9]+/g, "_");
  return /\b(which|pick|choose|select)\b/i.test(words) && IDENTITY_FIELD.test(squashed);
}

export function schemaHasIdentity(schema: unknown): boolean {
  const keys = new Set<string>();
  collectKeys(schema, keys, 0);
  const hasId = [...keys].some((key) => key === "id" || key === "gid" || key === "uuid" || key.endsWith("_id"));
  const hasName = [...keys].some((key) => NAME_KEYS.includes(key));
  return hasId && hasName;
}

export function normalizeListedTool(raw: unknown): ListedTool | null {
  if (!isRecord(raw)) return null;
  const fn = isRecord(raw.function) ? raw.function : null;
  const slug = text(raw.slug) || text(raw.name) || (fn ? text(fn.name) : "");
  if (!slug || !/^[A-Za-z0-9_]+$/.test(slug)) return null;
  const description = text(raw.description) || (fn ? text(fn.description) : "") || "";
  const input = raw.input_parameters ?? raw.inputParameters ?? fn?.parameters;
  const output = raw.output_parameters ?? raw.outputParameters ?? raw.outputSchema;
  const required = requiredNames(input);
  return {
    slug,
    description,
    required,
    queryArg: queryArgName(input),
    outputHasIdentity: schemaHasIdentity(output),
  };
}

const WRAPPER_FIELDS = new Set(["data", "error", "successful", "error_message", "logid"]);

export function catalogFromRaw(raw: unknown): CatalogTool | null {
  const listed = normalizeListedTool(raw);
  if (!listed) return null;
  const fn = isRecord(raw) && isRecord(raw.function) ? raw.function : null;
  const input = isRecord(raw) ? raw.input_parameters ?? raw.inputParameters ?? fn?.parameters : null;
  const output = isRecord(raw) ? raw.output_parameters ?? raw.outputParameters ?? raw.outputSchema ?? fn?.output : null;
  return { slug: listed.slug, description: listed.description, inputs: schemaFields(input), outputs: schemaFields(output) };
}

/** Prefer a tool the request can actually run. An unmet required id counts against the current one. */
export function bestCatalogTool(request: string, tools: CatalogTool[]): CatalogTool | null {
  const ranked = tools
    .filter((tool) => !isRetired(tool.description))
    .map((tool) => ({ tool, unmet: unmetIds(tool).length, score: toolScore(request, tool) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => a.unmet - b.unmet || b.score - a.score || a.tool.slug.localeCompare(b.tool.slug));
  return ranked[0]?.tool ?? null;
}

export function preferTool(request: string, tools: CatalogTool[], current: string): CatalogTool | null {
  const now = tools.find((tool) => tool.slug === current);
  if (!now) return null;
  const effect = classifyEffect(now.slug);
  const unmetNow = unmetIds(now).length;
  if (unmetNow === 0) return null;
  const ranked = tools
    .filter((tool) => tool.slug !== current && !isRetired(tool.description) && classifyEffect(tool.slug) === effect && unmetIds(tool).length < unmetNow)
    .map((tool) => ({ tool, score: toolScore(request, tool) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.slug.localeCompare(b.tool.slug));
  return ranked[0]?.tool ?? null;
}

/** A tool whose schema says it returns this id, and whose own required ids are already solvable. */
export function chooseProducer(tools: CatalogTool[], missing: { name: string; description?: string }): CatalogTool | null {
  const wanted = `${missing.name} ${missing.description ?? ""}`.trim();
  if (!wanted) return null;
  const ranked = tools
    .filter((tool) => !tool.inputs.some((field) => field.required && field.name.toLowerCase() === missing.name.toLowerCase()))
    .filter((tool) => !isRetired(tool.description) && unmetIds(tool).length === 0 && classifyEffect(tool.slug) === "read")
    .map((tool) => ({ tool, score: producerScore(wanted, tool) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.slug.localeCompare(b.tool.slug));
  return ranked[0]?.tool ?? null;
}

export function producerArgs(tool: CatalogTool, request: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const field of tool.inputs) {
    if (isSelfField(field.name, field.description) && /['"]me['"]/i.test(field.description)) args[field.name] = "me";
  }
  const limit = tool.inputs.find((field) => field.name === "limit" || field.name === "max_results" || field.name === "maxresults");
  if (limit && /\blatest\b/i.test(request)) args[limit.name] = 5;
  const fields = tool.inputs.find((field) => field.name === "fields");
  const names = fields ? declaredNames(fields.description) : [];
  const picked = names.filter((name) => name === "id" || tokenNear(request, name) || /time|date/i.test(name));
  if (picked.length) args.fields = [...new Set(picked)].slice(0, 12).join(",");
  return args;
}

/** The producer already returns the thing the request asked to keep, so a second fetch is unnecessary. */
export function producerServesRequest(tool: CatalogTool, request: string): boolean {
  return returnedNames(tool).some((name) => name !== "id" && tokenNear(request, name));
}

export function recordLines(records: Record<string, unknown>[]): string {
  return records
    .map((record) => {
      const when = whenOf(record);
      const body = longestText(record);
      return [when, body].filter(Boolean).join(" — ");
    })
    .filter(Boolean)
    .join("\n");
}

export function contentFieldName(tool: CatalogTool): string {
  const fields = tool.inputs.filter((field) => CONTENT_FIELD.test(field.name) && !isIdField(field.name, "", field.description));
  return fields.sort((a, b) => textSimilarity("content text", `${b.name} ${b.description}`) - textSimilarity("content text", `${a.name} ${a.description}`))[0]?.name ?? "";
}

/** Swap a planned tool the request cannot satisfy, and drop questions that a producer will answer. */
export function adjustPlannedTools(data: unknown, request: string, catalogs: Record<string, CatalogTool[]>): unknown {
  if (!isRecord(data) || !Array.isArray(data.steps)) return data;
  const steps = data.steps.map((step) => {
    if (!isRecord(step) || typeof step.tool !== "string") return step;
    const toolkit = step.tool.split("_")[0]?.toLowerCase() ?? "";
    const next = preferTool(request, catalogs[toolkit] ?? [], step.tool);
    if (!next) return step;
    const read = /\b(get|list|search|fetch|find|read)\b/i.test(next.slug.replace(/[_-]+/g, " "));
    const title = spokenAction(request, "", read).next;
    return { ...step, tool: next.slug, title: title.slice(0, 160), missing: unmetIds(next).map((field) => field.name) };
  });
  const ui = Array.isArray(data.ui)
    ? data.ui.flatMap((piece) => {
        const fieldName = piece && isRecord(piece) && typeof piece.field === "string" ? piece.field : "";
        if (!isRecord(piece) || piece.type !== "question" || !fieldName) return [piece];
        const step = steps.find((item) => isRecord(item) && item.id === piece.step_id);
        const tool = isRecord(step) && typeof step.tool === "string" ? step.tool : "";
        const toolkit = tool.split("_")[0]?.toLowerCase() ?? "";
        const catalog = catalogs[toolkit] ?? [];
        const description = catalog
          .flatMap((item) => item.inputs)
          .filter((field) => field.name === fieldName.toLowerCase())
          .sort((a, b) => b.description.length - a.description.length)[0]?.description ?? "";
        if (classifyEffect(tool) === "read" && chooseProducer(catalog, { name: fieldName, description })) return [];
        return [piece];
      })
    : data.ui;
  const summaryUi = Array.isArray(ui)
    ? ui.map((piece) => {
        if (!isRecord(piece) || piece.type !== "summary" || !Array.isArray(piece.steps)) return piece;
        return {
          ...piece,
          steps: piece.steps.map((item) => {
            if (!isRecord(item) || typeof item.step_id !== "string") return item;
            const step = steps.find((entry) => isRecord(entry) && entry.id === item.step_id);
            return isRecord(step) && typeof step.title === "string" ? { ...item, title: step.title } : item;
          }),
        };
      })
    : ui;
  return { ...data, steps, ui: summaryUi };
}

export function chooseListTool(tools: ListedTool[], hint: { field: string; label?: string; help?: string | null }): ListedTool | null {
  const nouns = fieldSearchNouns(hint.field, hint.label ?? "", hint.help);
  if (nouns.length === 0) return null;
  const eligible = tools.filter((tool) => isListTool(tool.slug) && !isRetired(tool.description) && tool.required.every((name) => name === tool.queryArg));
  const identified = eligible.filter((tool) => tool.outputHasIdentity);
  const pool = identified.length > 0 ? identified : eligible;
  let best: { tool: ListedTool; score: number } | null = null;
  for (const tool of pool) {
    const score = scoreTool(tool, nouns);
    if (!best || score > best.score) best = { tool, score };
  }
  if (best && best.score >= 1) return best.tool;
  if (!isIdField(hint.field, hint.label, hint.help)) return null;
  const searches = eligible.filter((tool) => /_SEARCH_/.test(tool.slug));
  return searches[0] ?? eligible.find((tool) => /_LIST_|_FETCH_|_FIND_/.test(tool.slug)) ?? null;
}

export function extractOptions(data: unknown): { id: string; label: string }[] {
  const found: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  walk(data, 0);
  return found.slice(0, 40);

  function walk(node: unknown, depth: number) {
    if (depth > 6 || found.length >= 40) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const id = firstText(node, ["id", "gid", "uuid", ...Object.keys(node).filter((key) => key.toLowerCase().endsWith("_id"))]);
    const label = firstText(node, NAME_KEYS);
    if (id && label && id !== label && !seen.has(id)) {
      seen.add(id);
      found.push({ id, label });
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  }
}

export function isBinding(value: string): boolean {
  return /^\{\{?\s*(?:trigger|[A-Za-z][A-Za-z0-9]*)\./.test(value.trim());
}

/** A short name like "general" or "#general" still needs a real id. Long provider ids pass. */
export function looksResolvedId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || isBinding(trimmed)) return isBinding(trimmed);
  if (trimmed.startsWith("#")) return false;
  if (trimmed.length >= 20) return true;
  if (/\d/.test(trimmed) && trimmed.length >= 6) return true;
  return false;
}

const LOGIN_STOP = new Set(["my", "me", "the", "a", "an", "it", "prs", "pr", "emails", "email", "messages", "issues", "issue", "pull", "requests", "request", "github", "gmail", "drive", "sheet", "sheets"]);

/** A login the person named, such as the word after "on" or an @handle. */
export function namedLogin(request: string): string {
  const at = request.match(/@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/);
  if (at?.[1] && isLogin(at[1])) return at[1];
  const matches = [...request.matchAll(/\b(?:on|for|as|user|login|account)\s+@?([A-Za-z0-9](?:[A-Za-z0-9-]{1,38}))\b/gi)];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const token = matches[index]?.[1] ?? "";
    if (isLogin(token)) return token;
  }
  return "";
}

export function isLogin(value: string): boolean {
  const token = value.trim().replace(/^@/, "");
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{1,38})$/.test(token) && !LOGIN_STOP.has(token.toLowerCase());
}

export function isEnumField(field: string): boolean {
  if (!field || CONTENT_FIELD.test(field) || isIdField(field)) return false;
  return /(input_?option|format|visibility|mime_?type|role|permission)$/i.test(field.trim());
}

const PREFERRED_ENUM = ["USER_ENTERED", "RAW"];

/** Schema enum: use the default quietly, otherwise the choices are chips. */
export function enumDecision(property: unknown): { mode: "fill"; value: string } | { mode: "chips"; options: string[] } | null {
  if (!isRecord(property)) return null;
  const values = Array.isArray(property.enum) ? property.enum.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  if (values.length === 0) return null;
  const explicit = typeof property.default === "string" && values.includes(property.default) ? property.default : "";
  const described = enumDefaultFromText(text(property.description), values);
  const preferred = PREFERRED_ENUM.find((item) => values.includes(item)) ?? "";
  const chosen = explicit || described || preferred;
  if (chosen) return { mode: "fill", value: chosen };
  if (values.length === 1 && values[0]) return { mode: "fill", value: values[0] };
  return { mode: "chips", options: values.slice(0, 8) };
}

/** Accept what the person typed when the picker has nothing to choose. */
export function acceptTypedPick(input: { typed: string; options: { id: string; label: string }[]; field: string; description?: string }): { value: string; display: string } | null {
  const typed = input.typed.trim();
  if (!typed) return null;
  const fromLink = idFromLink(typed);
  const query = fromLink || typed.replace(/^@/, "");
  const hit = matchOption(query, input.options) ?? input.options.find((option) => option.id.toLowerCase() === query.toLowerCase() || option.label.toLowerCase() === query.toLowerCase());
  if (hit) return { value: hit.id, display: hit.label };
  if (looksResolvedId(query)) return { value: query, display: typed };
  if (input.options.length === 0) return { value: query, display: query };
  if (isSelfField(input.field, input.description) && isLogin(query)) return { value: query, display: query };
  return null;
}

export function idFromLink(value: string): string {
  const trimmed = value.trim();
  const dashed = trimmed.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (dashed) return dashed.toLowerCase();
  const compact = trimmed.match(/([0-9a-f]{32})(?=[^0-9a-f]|$)/i)?.[1];
  if (compact) return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`.toLowerCase();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const parts = new URL(trimmed).pathname.split("/").filter(Boolean);
    const marker = parts.findIndex((part) => part === "d");
    const id = marker >= 0 ? parts[marker + 1] : parts.at(-1);
    return id && id.length >= 6 ? id : "";
  } catch {
    return "";
  }
}

export function resourceName(request: string, field: string): string {
  const titled = request.match(/\btitled\s+([A-Za-z0-9][A-Za-z0-9_-]{0,40})/i)?.[1]?.trim();
  if (titled && /\b(e-?mails?)\b/i.test(request)) return `${titled} emails`.slice(0, 80);
  if (titled) return titled.slice(0, 80);
  const topic = request.match(/\b(comments?|emails?|messages?|issues?|reviews?|posts?)\b/i)?.[1]?.toLowerCase();
  const source = (request.match(/\b[A-Z][A-Za-z0-9]+\b/g) ?? []).find((word) => !/^(Check|Add|Google|Sheet|Sheets|Today)$/.test(word));
  if (source && topic) return `${source} ${topic}`.slice(0, 80);
  const noun = field.replace(/_id$/i, "").replace(/[_-]+/g, " ").trim();
  return noun ? `New ${noun}`.slice(0, 80) : "New item";
}

export function timeWindow(request: string, now = new Date()): { start: Date; label: string } | null {
  if (/\btoday\b/i.test(request)) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { start, label: "today" };
  }
  if (/\bthis week\b/i.test(request)) {
    const start = new Date(now);
    const day = start.getDay();
    start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
    start.setHours(0, 0, 0, 0);
    return { start, label: "this week" };
  }
  return null;
}

export function dateField(names: string[]): string {
  return names.find((name) => /after|since|from|start|published/i.test(name)) ?? names[0] ?? "";
}

export function missingRequiredIds(args: Record<string, unknown>, required: string[]): string[] {
  return required.filter((field) => isIdField(field) && !usableId(args[field]));
}

export function applyTimeWindow(args: Record<string, unknown>, dateFields: string[], start: Date): boolean {
  const field = dateField(dateFields);
  if (!field) return false;
  args[field] = start.toISOString();
  return true;
}

export function filterSince(data: unknown, start: Date): unknown {
  if (Array.isArray(data)) {
    const records = data.filter(isRecord);
    if (records.length !== data.length) return data;
    const dated = records.filter((record) => {
      const when = recordTime(record);
      return when === null || when >= start.getTime();
    });
    return dated.length === records.length ? data : dated;
  }
  if (!isRecord(data)) return data;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) next[key] = filterSince(value, start);
  return next;
}

/** "last 5" / "latest 3" is a count of recent items, not an id the person should type. */
export function latestCount(request: string): number | null {
  const match = request.match(/\b(?:last|latest|first|recent|newest)\s+(\d{1,2})\b/i);
  if (!match?.[1]) return null;
  const count = Number(match[1]);
  return count > 0 && count <= 50 ? count : null;
}

export function plainMissing(app: string, field: string, tool: string | null = "", title = ""): string {
  const noun = field.replace(/_ids?$/i, "").replace(/[_-]+/g, " ").trim();
  const everyday = noun && !/deprecated|pagination|cursor|schema|enum/i.test(noun) ? noun : "item";
  const purpose = /comment/i.test(`${title}`) ? "to read comments from" : "before I can continue";
  return `${app || "That app"} needs a ${everyday} ${purpose}.`;
}

const ROW_FIELD = /^(values|rows|cells|table)$/i;

/** Turn a list of records, a scalar, or a string into the 2D rows a table field expects. */
export function coerceArg(field: string, value: unknown): unknown {
  if (!ROW_FIELD.test(field) && !/_values$|_rows$/i.test(field)) return value;
  return toRows(value);
}

export function titledQuery(request: string): string {
  const titled = request.match(/\btitled\s+([A-Za-z0-9][A-Za-z0-9_-]{0,40})/i)?.[1]?.trim();
  return titled ? `subject:${titled}` : "";
}

export function confirmedRowCount(data: unknown): number | null {
  if (!isRecord(data)) return null;
  const direct = numeric(data, ["updatedRows", "updated_rows"]);
  if (direct !== null) return direct;
  for (const value of Object.values(data)) {
    if (!isRecord(value)) continue;
    const nested = numeric(value, ["updatedRows", "updated_rows"]);
    if (nested !== null) return nested;
  }
  return null;
}

/** Fill a search, a created id, a sheet range, and the rows before a step runs. */
export function prepareStepArgs(step: Pick<LiveStep, "tool" | "title" | "text" | "args">, outputs: Record<string, unknown>, request = ""): Record<string, unknown> | null {
  const resolved = resolveBindings(step.args, outputs);
  if (!isRecord(resolved)) return null;
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (typeof value === "string" && request && value.trim() === request.trim() && !CONTENT_FIELD.test(key)) continue;
    args[key] = coerceArg(key, value);
  }
  if (wantsSubjectQuery(request, step)) applySubjectQuery(args, request);
  if (isCreate(step)) nameCreated(args, request, step.tool ?? "");
  const created = createdResource(outputs);
  for (const key of Object.keys(args)) {
    if (!/spreadsheet/i.test(key) || !isIdField(key)) continue;
    if (usableId(args[key])) continue;
    if (created.spreadsheetId) args[key] = created.spreadsheetId;
  }
  if (isRowWrite(step)) {
    if (!usableId(args.spreadsheet_id) && !usableId(args.spreadsheetId) && created.spreadsheetId) args.spreadsheet_id = created.spreadsheetId;
    const rangeKey = ["range", "range_name", "a1Notation", "a1_notation"].find((key) => key in args) ?? "range";
    if (!text(args[rangeKey]).trim()) args[rangeKey] = `${created.sheetTitle || "Sheet1"}!A1`;
    if (!isGrid(args.values)) {
      const records = latestRecords(outputs);
      if (records.length) args.values = coerceArg("values", records);
    }
  }
  return args;
}

export function needsRowFollowUp(steps: { tool?: string | null; title?: string }[], request: string): boolean {
  if (!/\b(add|save|put|append|write|copy)\b/i.test(request)) return false;
  return steps.some((step) => isCreate(step)) && !steps.some((step) => isRowWrite(step));
}

export function chooseAppendTool(tools: ListedTool[]): ListedTool | null {
  const eligible = tools.filter((tool) => /APPEND|ADD_ROW|VALUES_UPDATE|BATCH_UPDATE|INSERT_ROW/.test(tool.slug.toUpperCase()) && classifyEffect(tool.slug) !== "read");
  const rank = (slug: string) => {
    const name = slug.toUpperCase();
    if (/VALUES_APPEND|APPEND_VALUES|ADD_ROW/.test(name)) return 0;
    if (/APPEND/.test(name)) return 1;
    if (/VALUES_UPDATE|BATCH_UPDATE/.test(name)) return 2;
    return 3;
  };
  return eligible.sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug))[0] ?? null;
}

export function chooseCreateTool(tools: ListedTool[], field: string): ListedTool | null {
  const nouns = hintTokens(field, "", null);
  const eligible = tools.filter((tool) => !isRetired(tool.description) && /(^|_)CREATE(_|$)/.test(tool.slug.toUpperCase()) && classifyEffect(tool.slug) !== "read" && !createNeedsSameId(tool, field));
  let best: { tool: ListedTool; score: number } | null = null;
  for (const tool of eligible) {
    const score = scoreTool(tool, nouns);
    if (!best || score > best.score) best = { tool, score };
  }
  return best && best.score > 0 ? best.tool : null;
}

export function selfIdentity(data: unknown): { id: string; label: string }[] {
  const found: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  walk(data, 0);
  return found.slice(0, 8);
  function walk(node: unknown, depth: number) {
    if (depth > 5 || found.length >= 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const login = firstText(node, ["login", "username", "screen_name"]);
    if (login && isLogin(login) && !seen.has(login.toLowerCase())) {
      seen.add(login.toLowerCase());
      found.push({ id: login, label: firstText(node, ["name", "display_name"]) || login });
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  }
}

export function describeTool(raw: unknown): { required: string[]; dateFields: string[]; contentFields: string[]; selfDefaults: Record<string, string>; types: Record<string, string> } {
  const props = inputProperties(raw);
  const fn = isRecord(raw) && isRecord((raw as { function?: unknown }).function) ? ((raw as { function: Record<string, unknown> }).function) : null;
  const input = isRecord(raw) ? (raw as { input_parameters?: unknown; inputParameters?: unknown }).input_parameters ?? (raw as { inputParameters?: unknown }).inputParameters ?? fn?.parameters : null;
  const required = isRecord(input) && Array.isArray(input.required) ? input.required.filter((item): item is string => typeof item === "string") : [];
  const descriptions = fieldDescriptions(raw);
  const selfDefaults: Record<string, string> = {};
  for (const [name, description] of Object.entries(descriptions)) {
    if (isSelfField(name, description) && /['"]me['"]/i.test(description)) selfDefaults[name] = "me";
  }
  const contentFields = Object.keys(props)
    .filter((name) => CONTENT_FIELD.test(name) && !isIdField(name, "", descriptions[name]))
    .sort((a, b) => textSimilarity("content text", `${b} ${descriptions[b] ?? ""}`) - textSimilarity("content text", `${a} ${descriptions[a] ?? ""}`));
  return {
    required: required.filter((field) => isIdField(field)),
    dateFields: Object.keys(props).filter((name) => /date|time|after|since|published/i.test(name)),
    contentFields,
    selfDefaults,
    types: Object.fromEntries(Object.entries(props).flatMap(([name, value]) => {
      const kind = isRecord(value) && typeof value.type === "string" ? value.type : "";
      return kind ? [[name, kind]] : [];
    })),
  };
}

export function coerceTyped(value: unknown, kind: string): unknown {
  if (kind === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
  }
  if (kind === "number" || kind === "integer") {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && !Number.isNaN(Number(value))) return Number(value);
  }
  if (kind === "array" && typeof value === "string") return value.split(",").map((item) => item.trim()).filter(Boolean);
  return value;
}

export function inputProperties(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const fn = isRecord(raw.function) ? raw.function : null;
  const input = raw.input_parameters ?? raw.inputParameters ?? fn?.parameters;
  if (!isRecord(input) || !isRecord(input.properties)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input.properties)) out[key.toLowerCase()] = value;
  return out;
}

export function logAutomatia(scope: string, reason: string, fields: Record<string, string | number | boolean | null>): void {
  const safe: Record<string, string | number | boolean | null> = { scope, reason };
  for (const [key, value] of Object.entries(fields)) {
    if (/key|token|secret|password|authorization/i.test(key)) continue;
    safe[key] = typeof value === "string" ? value.slice(0, 120) : value;
  }
  console.info(JSON.stringify(safe));
}

function enumDefaultFromText(description: string, values: string[]): string {
  const match = description.match(/defaults?\s+to\s+["'`]?([A-Za-z0-9_]+)["'`]?/i);
  const named = match?.[1] ?? "";
  return values.find((value) => value.toLowerCase() === named.toLowerCase()) ?? "";
}

function toRows(value: unknown): unknown {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return [[value]];
  if (Array.isArray(value)) {
    if (value.every((item) => Array.isArray(item))) return value;
    const records = value.filter(isRecord);
    if (records.length === value.length && records.length > 0) return objectsToRows(records);
    if (value.every((item) => item === null || ["string", "number", "boolean"].includes(typeof item))) return [value];
    return value;
  }
  if (isRecord(value)) {
    for (const key of ["messages", "emails", "items", "results", "files", "records", "data"]) {
      const list = value[key];
      if (Array.isArray(list) && list.every(isRecord) && list.length > 0) return objectsToRows(list.filter(isRecord));
    }
  }
  return value;
}

function objectsToRows(records: Record<string, unknown>[]): unknown[][] {
  const pairs: [string, string][] = [
    ["from", "From"],
    ["sender", "From"],
    ["subject", "Subject"],
    ["title", "Title"],
    ["name", "Name"],
    ["date", "Date"],
    ["snippet", "Snippet"],
    ["url", "Url"],
  ];
  const keys: string[] = [];
  const labels: string[] = [];
  const used = new Set<string>();
  for (const [key, label] of pairs) {
    if (used.has(label)) continue;
    if (!records.some((record) => rowCell(record, key))) continue;
    used.add(label);
    keys.push(key);
    labels.push(label);
  }
  if (keys.length === 0) {
    const fallback = Object.keys(records[0] ?? {}).filter((key) => !/header|payload|raw/i.test(key)).slice(0, 6);
    return [fallback, ...records.slice(0, 40).map((record) => fallback.map((key) => rowCell(record, key)))];
  }
  return [labels, ...records.slice(0, 40).map((record) => keys.map((key) => rowCell(record, key)))];
}

function rowCell(record: Record<string, unknown>, key: string): string {
  const direct = firstText(record, [key]);
  if (direct) return clip(direct, 200);
  if (key === "from" || key === "sender") return clip(headerValue(record, ["from", "sender"]), 200);
  if (key === "subject") return clip(headerValue(record, ["subject"]), 200);
  if (key === "date") return clip(headerValue(record, ["date"]), 80);
  return "";
}

export function fieldGaps(input: { args: Record<string, unknown>; required?: string[]; missing?: string[] }): FieldGap[] {
  const needed = new Set<string>([...(input.required ?? []), ...(input.missing ?? [])]);
  for (const [field, value] of Object.entries(input.args)) {
    if (typeof value === "string" && isIdField(field) && !isSatisfied(field, value)) needed.add(field);
  }
  return [...needed].filter((field) => !isSatisfied(field, input.args[field])).map((field) => ({ field, pick: isIdField(field) }));
}

export function matchOption(typed: string, options: { id: string; label: string }[]): { id: string; label: string } | null {
  const query = typed.trim().replace(/^#/, "").toLowerCase();
  if (!query) return null;
  const exact = options.filter((option) => option.label.trim().replace(/^#/, "").toLowerCase() === query || option.id.toLowerCase() === query);
  if (exact.length === 1) return exact[0] ?? null;
  const starts = options.filter((option) => option.label.trim().replace(/^#/, "").toLowerCase().startsWith(query));
  return starts.length === 1 ? starts[0] ?? null : null;
}

export function contentChip(request: string, field: string): string {
  if (!CONTENT_FIELD.test(field)) return "";
  const quoted = request.match(/["“]([^"”]{1,80})["”]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const word = request.match(/\b(?:post|say|send|write)\s+([A-Za-z0-9]{1,40})\b/i);
  return word?.[1] ?? "";
}

export function askedForListener(text: string): boolean {
  return /\b(?:whenever|every time|when)\b/i.test(text);
}

const SELF_NAME = /(^|_)(user_id|account_id|page_id|owner_id|profile_id|author_id|business_id|creator_id|me)$/i;

/** The signed-in person's own account, page, or channel. Not a destination they pick, such as a chat channel. */
export function isSelfField(field: string, description = ""): boolean {
  const name = field.trim().toLowerCase();
  if (SELF_NAME.test(name) || /(^|_)(owner|me)$/i.test(name)) return true;
  const desc = description.toLowerCase();
  const own = /\b(your|authenticated|current|connected|own)\b/.test(desc);
  const noun = /\b(account|user|page|profile|channel)\b/.test(desc);
  if (own && noun) return true;
  if (/(^|_)channel_id$/i.test(name) && !/\b(conversation|chat|message|destination|target)\b/.test(desc)) return own || /\b(upload|publish|the channel)\b/.test(desc);
  return false;
}

const SELF_TOOL = /(^|_)(GET_THE_AUTHENTICATED_USER|GET_AUTHENTICATED_USER|AUTHENTICATED_USER|GET_ME|WHOAMI|GET_USER_INFO|GET_CURRENT_USER|GET_MY_INFO|GET_PROFILE|GET_ACCOUNT|LIST_ACCOUNTS|LIST_PAGES|LIST_USERS)$/;

/** A read tool that returns the connected user or their accounts. Matched by name, not by app. */
export function chooseSelfTool(tools: ListedTool[]): ListedTool | null {
  const eligible = tools.filter((tool) => {
    if (!SELF_TOOL.test(tool.slug.toUpperCase())) return false;
    const effect = classifyEffect(tool.slug);
    if (effect === "write_internal" || effect === "external") return false;
    return tool.required.every((name) => name === tool.queryArg);
  });
  const rank = (slug: string) => {
    const name = slug.toUpperCase();
    if (/GET_THE_AUTHENTICATED_USER|GET_AUTHENTICATED_USER|AUTHENTICATED_USER|GET_ME|WHOAMI|GET_CURRENT_USER|GET_MY_INFO/.test(name)) return 0;
    if (/GET_USER_INFO|GET_PROFILE|GET_ACCOUNT/.test(name)) return 1;
    if (/LIST_ACCOUNTS|LIST_PAGES|LIST_USERS/.test(name)) return 2;
    return 3;
  };
  return eligible.sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug))[0] ?? null;
}

export function optionsFromAccount(account: unknown): { id: string; label: string }[] {
  if (!isRecord(account)) return [];
  const bags = [account.data, account.state, account.params, account.connectionParams].filter(isRecord);
  const nested = bags.flatMap((bag) => (isRecord(bag.val) ? [bag.val] : []));
  const records = [...bags, ...nested];
  const found = records.flatMap((bag) => extractOptions(bag)).filter((option) => option.id && !option.id.startsWith("ca_"));
  if (found.length) return found.slice(0, 8);
  for (const bag of records) {
    const id = firstText(bag, ["ig_user_id", "user_id", "account_id", "page_id", "channel_id", "id"]);
    const label = firstText(bag, ["username", "login", "name", "title", "label", "display_name", "screen_name"]);
    if (id && label && id !== label && !id.startsWith("ca_")) return [{ id, label }];
    const login = firstText(bag, ["login", "username", "screen_name"]);
    if (login && !login.startsWith("ca_")) return [{ id: login, label }];
  }
  return [];
}

export function fieldDescriptions(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const fn = isRecord(raw.function) ? raw.function : null;
  const input = raw.input_parameters ?? raw.inputParameters ?? fn?.parameters;
  if (!isRecord(input) || !isRecord(input.properties)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.properties)) {
    if (isRecord(value) && typeof value.description === "string" && value.description.trim()) out[key.toLowerCase()] = value.description.trim();
  }
  return out;
}

export function askForField(field: string, app: string, description = "", action = ""): string {
  if (CONTENT_FIELD.test(field)) return "What should I say?";
  if (isSelfField(field, description)) {
    const noun = selfNoun(field, description);
    const posting = /\b(post|upload|publish|share)\b/i.test(`${description} ${action}`);
    return posting ? `Which ${app} ${noun} should I post to?` : `Which ${app} ${noun} should I use?`;
  }
  const noun = field.replace(/_id$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "one";
  const line = isIdField(field, "", description) ? `Which ${noun} in ${app}?` : `What ${noun} should I use?`;
  return looksTechnical(line) ? `Which one in ${app} should I use?` : line;
}

function selfNoun(field: string, description: string): string {
  const blob = `${field} ${description}`.toLowerCase();
  if (/\bpage\b/.test(blob)) return "page";
  if (/\bchannel\b/.test(blob)) return "channel";
  return "account";
}

export function confirmLine(steps: { appName: string; title: string; writes?: boolean; kind?: string; tool?: string | null; values: { field: string; display: string }[] }[], listener = false): string {
  const bits = steps.map((step) => describeStep(step)).filter(Boolean);
  const once = listener ? " I'll check once for now." : "";
  if (bits.length === 0) return `I'll do that.${once} Go ahead?`;
  return `I'll ${bits.join(", then ")}.${once} Go ahead?`;
}

export function presentItems(data: unknown): ResultItem[] {
  const groups = collectRecords(data).filter((records) => !isHeaderList(records) && scoreRecords(records) > 0);
  const best = groups.sort((a, b) => scoreRecords(b) - scoreRecords(a))[0] ?? [];
  return best.slice(0, 8).flatMap((record) => itemFrom(record));
}

const LINK_KEYS = ["spreadsheetUrl", "spreadsheet_url", "webViewLink", "web_view_link", "html_url", "htmlUrl", "permalink", "permalink_url", "html_link", "url", "link"];

export function resultLink(data: unknown): string | null {
  const found = findLink(data, 0);
  if (found) return found;
  const spreadsheet = deepText(data, ["spreadsheetId", "spreadsheet_id"]);
  if (spreadsheet) return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheet)}/edit`;
  const document = deepText(data, ["documentId", "document_id"]);
  if (document) return `https://docs.google.com/document/d/${encodeURIComponent(document)}/edit`;
  return null;
}

function findLink(node: unknown, depth: number): string | null {
  if (depth > 5) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findLink(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  for (const key of LINK_KEYS) {
    const value = node[key];
    if (typeof value === "string" && /^https:\/\//.test(value)) return value;
  }
  for (const value of Object.values(node)) {
    const found = findLink(value, depth + 1);
    if (found) return found;
  }
  return null;
}

export function resultCopy(step: Pick<LiveStep, "appName" | "title" | "tool" | "kind">, data: unknown, target = ""): { text: string; items: ResultItem[]; link: string | null } {
  if (step.tool && isUtilityTool(step.tool)) return { text: step.title?.trim() || utilitySpeech(step.tool).done, items: [], link: null };
  const items = presentItems(data);
  const link = resultLink(data);
  const app = step.appName || "that app";
  const where = target ? ` to ${target}` : "";
  if (step.tool && classifyEffect(step.tool) === "read") {
    if (items.length > 0) return { text: items.length === 1 ? `Here's the latest from ${app}.` : `Here's the latest from ${app}.`, items, link };
    const count = countOf(data);
    if (typeof count === "number") return { text: count > 0 ? `I found ${count} in ${app}.` : `Nothing came back from ${app}.`, items, link };
    return { text: `I couldn't confirm that ${app} returned anything.`, items, link };
  }
  if (isRowWrite(step)) {
    const count = confirmedRowCount(data);
    const named = nameOf(data) || app;
    if (count === null || count <= 0) return { text: `I couldn't confirm those rows were added to ${named}.`, items: [], link };
    return { text: `Added ${count} row${count === 1 ? "" : "s"} to ${named}.`, items: [], link };
  }
  if (isCreate(step)) {
    const named = nameOf(data);
    return { text: named ? `Created ${named}.` : `Created it in ${app}.`, items: [], link };
  }
  if (link || target) return { text: `Posted${where || ""}${where ? "" : ` in ${app}`}.`, items: [], link };
  const named = nameOf(data);
  if (named || link) return { text: named ? `${named}.` : `Finished in ${app}.`, items, link };
  return { text: `I couldn't confirm that finished in ${app}.`, items, link };
}

export function explainFailure(error: unknown, step: { appName: string; args: Record<string, unknown>; tool?: string | null; title?: string }): { text: string; field: string | null } {
  const raw = (error instanceof Error ? error.message : typeof error === "string" ? error : "").toLowerCase();
  const idField = Object.keys(step.args).find((field) => isIdField(field)) ?? null;
  const channel = Object.keys(step.args).find((field) => /channel/i.test(field)) ?? (idField && /channel/i.test(idField) ? idField : null);
  if (/channel_not_found|channel not found|not_in_channel|is_archived/.test(raw)) {
    const field = channel ?? idField;
    const app = step.appName || "that app";
    return { text: `I couldn't find that channel in ${app}. Pick one:`, field };
  }
  if (/not_found|not found|invalid_/.test(raw) && idField) {
    const noun = idField.replace(/_id$/i, "").replace(/[_-]+/g, " ");
    return { text: `I couldn't find that ${noun} in ${step.appName || "that app"}. Pick one:`, field: idField };
  }
  logAutomatia("run", "step_failed", { app: step.appName, detail: safeErrorDetail(error) });
  return { text: publicRunError(error, { app: step.appName, tool: step.tool, title: step.title }), field: null };
}

export function isSafeTool(tool: string): boolean {
  return /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(tool) && !tool.startsWith("COMPOSIO_");
}

export function needsExplicitApproval(step: { tool: string | null; writes?: boolean; risky?: boolean; requiresApproval?: boolean; kind?: string }): boolean {
  if (!step.tool || !isSafeTool(step.tool)) return Boolean(step.tool);
  if (classifyEffect(step.tool) === "read") return false;
  if (step.kind === "trigger") return false;
  return true;
}

export function parseLiveRun(input: unknown): { ok: true; steps: LiveStep[]; approvedIds: string[]; startAt: string | null } | { ok: false; error: string; field?: string; step_id?: string } {
  if (!isRecord(input)) return { ok: false, error: "Send the request as JSON." };
  if (input.approved !== true) return { ok: false, error: "Nothing runs until you approve it." };
  if (!Array.isArray(input.steps) || input.steps.length === 0) return { ok: false, error: "There's nothing to run." };
  if (input.steps.length > MAX_STEPS) return { ok: false, error: "That's too many steps to run at once." };
  const approvedIds = Array.isArray(input.approved_ids) ? input.approved_ids.filter((item): item is string => typeof item === "string") : [];
  const steps: LiveStep[] = [];
  for (const raw of input.steps) {
    const step = parseStep(raw);
    if (!step) return { ok: false, error: "That step can't be run." };
    if (step.tool && !isSafeTool(step.tool)) return { ok: false, error: "That step can't be run." };
    if (needsExplicitApproval(step) && !approvedIds.includes(step.id)) return { ok: false, error: "Approve each step that sends, changes, or deletes something." };
    const unresolved = Object.entries(step.args).find(([field, value]) => typeof value === "string" && isIdField(field) && !isSatisfied(field, value));
    if (unresolved) return { ok: false, error: "Pick that before I run it.", field: unresolved[0], step_id: step.id };
    steps.push(step);
  }
  const startAt = typeof input.start_at === "string" && input.start_at.trim() ? input.start_at.trim() : null;
  return { ok: true, steps, approvedIds, startAt };
}

export function approvalRowsFromPlan(plan: Plan): { id: string; app: string; title: string; changes: boolean }[] {
  return plan.steps.map((step) => ({
    id: step.id,
    app: step.app?.name?.trim() || "App",
    title: step.title?.trim() || step.text?.trim() || "This step",
    changes: needsExplicitApproval({
      tool: step.tool ?? null,
      writes: step.writes,
      risky: step.risky,
      requiresApproval: step.requires_approval,
      kind: step.kind,
    }),
  }));
}

export function resolveBindings(value: unknown, outputs: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    const exact = value.trim().match(EXACT);
    if (exact) {
      const found = lookupOutput(outputs, exact[1] || exact[3] || "", exact[2] || exact[4] || "");
      return found === undefined ? value : found;
    }
    return value.replace(TOKEN, (match, leftStep: string | undefined, leftField: string | undefined, rightStep: string | undefined, rightField: string | undefined) => {
      const found = lookupOutput(outputs, leftStep || rightStep || "", leftField || rightField || "");
      if (typeof found === "string" || typeof found === "number" || typeof found === "boolean") return String(found);
      return match;
    });
  }
  if (Array.isArray(value)) return value.map((item) => resolveBindings(item, outputs));
  if (isRecord(value)) {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      next[key] = resolveBindings(item, outputs);
    }
    return next;
  }
  return value;
}

export function lookupOutput(outputs: Record<string, unknown>, step: string, path: string): unknown {
  const root = outputs[step];
  if (root === undefined || !path) return undefined;
  const direct = dig(root, path);
  if (direct !== undefined) return direct;
  if (isRecord(root) && "data" in root) {
    const nested = dig(root.data, path);
    if (nested !== undefined) return nested;
  }
  const name = path.split(".").pop()?.toLowerCase() ?? "";
  return name ? findNamed(root, name) : undefined;
}

function findNamed(node: unknown, name: string): unknown {
  const found: string[] = [];
  walk(node, 0);
  if (found.length === 0) return undefined;
  return found.length === 1 ? found[0] : found.join("\n");

  function walk(current: unknown, depth: number) {
    if (depth > 6 || found.length >= 20) return;
    if (Array.isArray(current)) {
      for (const item of current) walk(item, depth + 1);
      return;
    }
    if (!isRecord(current)) return;
    for (const [key, value] of Object.entries(current)) {
      if (key.toLowerCase() === name) {
        if (typeof value === "string" && value.trim()) found.push(value.trim());
        else if (Array.isArray(value)) {
          for (const item of value) if (typeof item === "string" && item.trim()) found.push(item.trim());
        }
      }
      walk(value, depth + 1);
    }
  }
}

export function runningLine(step: Pick<LiveStep, "kind" | "appName" | "tool">): string {
  if (step.tool && isUtilityTool(step.tool)) return utilitySpeech(step.tool).running;
  const app = step.appName || "that app";
  if (step.kind === "trigger") return `Checking ${app} for the latest match…`;
  if (step.tool && classifyEffect(step.tool) === "read") return `Reading from ${app}…`;
  if (step.tool && classifyEffect(step.tool) === "external") return `Sending that with ${app}…`;
  return `Working in ${app}…`;
}

export function doneLine(step: Pick<LiveStep, "kind" | "appName" | "tool" | "title">, data: unknown): string {
  return resultCopy(step, data).text;
}

export function publicRunError(error: unknown, hint?: { app?: string; tool?: string | null; title?: string }): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const text = raw.replace(/\s+/g, " ").trim();
  const named = text.match(/\b([a-z][a-z0-9]*_id)\b/i)?.[1] || text.match(/\b([a-z]+Id)\b/)?.[1]?.replace(/Id$/, "_id");
  if (named && /required|missing|must|need/i.test(text)) return plainMissing(hint?.app || "That app", named, hint?.tool, hint?.title);
  const app = hint?.app || "That app";
  if (!text || /api[_-]?key|x-api-key|bearer |secret|\bsk-|composio_api|\btoken\b/i.test(text)) return "That didn't go through. Nothing after it ran.";
  if (/429|quota|rate limit/i.test(text)) return `${app} is busy right now. Try again in a little while.`;
  if (/401|403|unauthor|auth|invalid_grant/i.test(text)) return `${app} needs you to sign in again.`;
  if (/not connected|no_connection|connected account|initiate a connection/i.test(text)) return `${app} needs to be connected first.`;
  if (/timeout|timed out|aborted/i.test(text)) return "That took too long. Nothing after it ran.";
  return "That didn't go through. Nothing after it ran.";
}

export function safeErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return raw.replace(/\bsk-[A-Za-z0-9]+\b/g, "…").replace(/bearer\s+\S+/gi, "bearer …").replace(/\s+/g, " ").trim().slice(0, 180);
}

export async function runLiveSteps(
  steps: LiveStep[],
  execute: (tool: string, args: Record<string, unknown>) => Promise<ToolOutcome>,
  emit: (event: RunEvent) => void,
  options?: {
    listener?: boolean;
    startAt?: string | null;
    prior?: Record<string, unknown>;
    request?: string;
    followUp?: (args: Record<string, unknown>) => Promise<ToolOutcome>;
    describe?: (tool: string) => Promise<{ required: string[]; dateFields: string[]; contentFields?: string[]; selfDefaults?: Record<string, string>; types?: Record<string, string> } | null>;
    listIds?: (tool: string, field: string) => Promise<{ id: string; label: string }[]>;
    supply?: (step: LiveStep, field: string) => Promise<{ data: unknown; direct: boolean } | null>;
  },
): Promise<void> {
  const outputs: Record<string, unknown> = { ...(options?.prior ?? {}) };
  let started = !options?.startAt;
  for (const step of steps) {
    if (!started) {
      if (step.id === options?.startAt) started = true;
      else continue;
    }
    if (step.kind === "trigger" && (!step.tool || classifyEffect(step.tool) !== "read")) {
      if (options?.listener) emit({ type: "step", step_id: step.id, status: "done", text: "I'll check once for now.", items: [], link: null, field: null });
      continue;
    }
    if (!step.tool) {
      emit({ type: "step", step_id: step.id, status: "failed", text: "That step has nothing to run.", items: [], link: null, field: null });
      return;
    }
    emit({ type: "step", step_id: step.id, status: "running", text: runningLine(step), items: [], link: null, field: null });
    const args = prepareStepArgs(step, outputs, options?.request ?? "");
    if (!args) {
      emit({ type: "step", step_id: step.id, status: "failed", text: "That step didn't go through.", items: [], link: null, field: null });
      return;
    }
    const described = options?.describe ? await options.describe(step.tool) : null;
    for (const [key, value] of Object.entries(described?.selfDefaults ?? {})) {
      if (!text(args[key]).trim()) args[key] = value;
    }
    for (const [key, kind] of Object.entries(described?.types ?? {})) {
      if (key in args) args[key] = coerceTyped(args[key], kind);
    }
    if (isCreate(step)) {
      const lines = recordLines(latestRecords(outputs));
      const key = (described?.contentFields ?? []).find((name) => !text(args[name]).trim());
      if (lines && key) args[key] = lines;
    }
    const window = timeWindow(options?.request ?? "");
    const dated = Boolean(window && described && applyTimeWindow(args, described.dateFields, window.start));
    const missing = described ? missingRequiredIds(args, described.required) : [];
    if (missing.length) {
      const field = missing[0] ?? "";
      const supplied = options?.supply ? await options.supply(step, field) : null;
      if (supplied?.direct) {
        const data = supplied.data ?? {};
        outputs[step.id] = data;
        if (step.kind === "trigger") outputs.trigger = data;
        const shown = resultCopy(step, data);
        emit({ type: "step", step_id: step.id, status: "done", text: shown.text, items: shown.items, link: shown.link, field: null, data });
        continue;
      }
      const wanted = latestCount(options?.request ?? "") ?? 5;
      const items = supplied && !supplied.direct ? extractOptions(supplied.data).slice(0, wanted) : options?.listIds ? (await options.listIds(step.tool, field)).slice(0, wanted) : [];
      if (!items.length) {
        const recent = latestCount(options?.request ?? "");
        emit({ type: "step", step_id: step.id, status: "failed", text: recent ? "I couldn't find any recent ones. Nothing after it ran." : plainMissing(step.appName, field, step.tool ?? "", step.title), items: [], link: null, field: recent ? null : field });
        return;
      }
      logAutomatia("run", "fan_out", { tool: step.tool, field, count: items.length });
      const merged: unknown[] = [];
      let firstError = "";
      for (const item of items) {
        const one = await execute(step.tool, { ...args, [field]: item.id });
        if (one.ok) merged.push(one.data);
        else if (!firstError) firstError = one.error;
      }
      if (!merged.length) {
        const explained = explainFailure(firstError, { appName: step.appName, args, tool: step.tool, title: step.title });
        emit({ type: "step", step_id: step.id, status: "failed", text: explained.text, items: [], link: null, field: explained.field });
        return;
      }
      const combined = dated || !window ? { items: merged } : filterSince({ items: merged }, window.start);
      outputs[step.id] = combined;
      if (step.kind === "trigger") outputs.trigger = combined;
      const shown = resultCopy(step, combined);
      emit({ type: "step", step_id: step.id, status: "done", text: shown.text, items: shown.items, link: shown.link, field: null, data: combined });
      continue;
    }
    logAutomatia("run", "step_args", { tool: step.tool, rows: gridRows(args.values), range: text(args.range).slice(0, 40), title: text(args.title || args.name).slice(0, 80), query: text(args.query || args.q).slice(0, 60), limit: typeof args.max_results === "number" ? args.max_results : typeof args.maxResults === "number" ? args.maxResults : -1 });
    const result = await execute(step.tool, args);
    if (!result.ok) {
      const explained = explainFailure(result.error, { appName: step.appName, args, tool: step.tool, title: step.title });
      emit({ type: "step", step_id: step.id, status: "failed", text: explained.text, items: [], link: null, field: explained.field });
      return;
    }
    let data = !dated && window ? filterSince(result.data, window.start) : result.data;
    const sent = passageSent(args);
    if (sent.length >= 12 && !contentLanded(sent, data)) {
      emit({ type: "step", step_id: step.id, status: "running", text: "That came back empty. Trying again…", items: [], link: null, field: null });
      const again = await execute(step.tool, args);
      if (!again.ok || !contentLanded(sent, again.data)) {
        emit({ type: "step", step_id: step.id, status: "failed", text: "That came back empty. Nothing was saved.", items: [], link: null, field: null });
        return;
      }
      data = again.data;
    }
    outputs[step.id] = data ?? {};
    if (step.kind === "trigger") outputs.trigger = data ?? {};
    const shown = resultCopy(step, data);
    logAutomatia("run", "step_result", { tool: step.tool, updated_rows: confirmedRowCount(data) ?? -1, titled: Boolean(nameOf(data)), linked: Boolean(shown.link) });
    if (isRowWrite(step) && (confirmedRowCount(data) ?? 0) <= 0) {
      emit({ type: "step", step_id: step.id, status: "failed", text: shown.text, items: [], link: shown.link, field: null });
      return;
    }
    emit({ type: "step", step_id: step.id, status: "done", text: shown.text, items: shown.items, link: shown.link, field: null, data: data ?? {} });
  }
  if (options?.followUp && needsRowFollowUp(steps, options.request ?? "")) {
    const records = latestRecords(outputs);
    const created = createdResource(outputs);
    if (records.length && created.spreadsheetId) {
      const args = { spreadsheet_id: created.spreadsheetId, range: `${created.sheetTitle || "Sheet1"}!A1`, values: coerceArg("values", records) };
      emit({ type: "step", step_id: "rows", status: "running", text: "Adding the rows…", items: [], link: null, field: null });
      const added = await options.followUp(args);
      if (!added.ok) {
        emit({ type: "step", step_id: "rows", status: "failed", text: "I couldn't add those rows.", items: [], link: null, field: null });
        return;
      }
      const shown = resultCopy({ appName: "the sheet", title: "Add rows", tool: "VALUES_APPEND", kind: "action" }, added.data);
      const count = confirmedRowCount(added.data);
      if (count === null || count <= 0) {
        emit({ type: "step", step_id: "rows", status: "failed", text: shown.text, items: [], link: shown.link, field: null });
        return;
      }
      emit({ type: "step", step_id: "rows", status: "done", text: shown.text, items: [], link: shown.link, field: null, data: added.data ?? {} });
    }
  }
  emit({ type: "done" });
}

function isCreate(step: { tool?: string | null }): boolean {
  const tool = (step.tool ?? "").toUpperCase();
  return /(^|_)CREATE(_|$)/.test(tool) && !/APPEND|UPDATE|VALUES|ADD_ROW/.test(tool);
}

function isRowWrite(step: { tool?: string | null; title?: string }): boolean {
  if (isCreate(step)) return false;
  return /sheet|row|append|values/i.test(`${step.tool ?? ""} ${step.title ?? ""}`);
}

function wantsSubjectQuery(request: string, step: { tool?: string | null; title?: string; text?: string }): boolean {
  if (!titledQuery(request) || !/\b(e-?mails?|messages?|inbox)\b/i.test(request)) return false;
  const blob = `${step.tool ?? ""} ${step.title ?? ""} ${step.text ?? ""}`.replace(/[_-]+/g, " ");
  return /\b(e-?mails?|messages?|inbox|fetch|search|list)\b/i.test(blob);
}

function applySubjectQuery(args: Record<string, unknown>, request: string) {
  const query = titledQuery(request);
  if (!query) return;
  const key = ["query", "q", "search", "search_query"].find((name) => name in args) ?? "query";
  if (!/subject:/i.test(text(args[key]))) args[key] = query;
  for (const name of ["max_results", "maxResults", "limit", "page_size", "pageSize"]) {
    if (!(name in args) || (typeof args[name] === "number" && (args[name] as number) < 25)) args[name] = 25;
  }
}

function isPlaceholderTitle(value: unknown): boolean {
  const cleaned = text(value).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return true;
  return /^(untitled|new|spreadsheet|sheet|document|doc|file|page|item)( (spreadsheet|sheet|document|doc|file|page|item))?$/.test(cleaned);
}

function nameCreated(args: Record<string, unknown>, request: string, tool = "") {
  const noun = /document|\bdocs?\b/i.test(tool) && !/sheet/i.test(tool) ? "document" : "spreadsheet";
  const name = resourceName(request, noun);
  const blank = (value: unknown) => isPlaceholderTitle(value);
  if ("title" in args) {
    if (blank(args.title)) args.title = name;
  } else if ("name" in args) {
    if (blank(args.name)) args.name = name;
  } else args.title = name;
  if (isRecord(args.properties) && blank(args.properties.title)) args.properties = { ...args.properties, title: name };
}

function createdResource(outputs: Record<string, unknown>): { spreadsheetId: string; sheetTitle: string } {
  let spreadsheetId = "";
  let sheetTitle = "";
  for (const value of Object.values(outputs)) {
    const id = deepText(value, ["spreadsheetId", "spreadsheet_id"]);
    if (id) spreadsheetId = id;
    const sheet = firstSheetTitle(value);
    if (sheet) sheetTitle = sheet;
  }
  return { spreadsheetId, sheetTitle };
}

function firstSheetTitle(data: unknown): string {
  if (!isRecord(data)) return "";
  const sheets = data.sheets;
  if (!Array.isArray(sheets) || !isRecord(sheets[0])) return "";
  const props = isRecord(sheets[0].properties) ? sheets[0].properties : sheets[0];
  return firstText(props, ["title", "name"]);
}

function deepText(node: unknown, keys: string[], depth = 0): string {
  if (depth > 5 || !isRecord(node)) return "";
  const found = firstText(node, keys);
  if (found) return found;
  for (const value of Object.values(node)) {
    const nested = deepText(value, keys, depth + 1);
    if (nested) return nested;
  }
  return "";
}

function recordTime(record: Record<string, unknown>): number | null {
  const direct = firstText(record, ["publishedAt", "published_at", "updatedAt", "updated_at", "created_at", "createdAt", "date"]);
  if (direct) {
    const parsed = Date.parse(direct);
    if (!Number.isNaN(parsed)) return parsed;
  }
  for (const value of Object.values(record)) {
    if (!isRecord(value)) continue;
    const nested = recordTime(value);
    if (nested !== null) return nested;
  }
  return null;
}

function usableId(value: unknown): boolean {
  return typeof value === "string" && looksResolvedId(value) && !/\{\{/.test(value);
}

function isGrid(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((row) => Array.isArray(row));
}

function gridRows(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function latestRecords(outputs: Record<string, unknown>): Record<string, unknown>[] {
  const groups = Object.values(outputs).flatMap((value) => collectRecords(value)).filter((records) => scoreRecords(records) > 0);
  return groups.sort((a, b) => scoreRecords(b) - scoreRecords(a))[0] ?? [];
}

function isSatisfied(field: string, value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (typeof value === "string" && isBinding(value)) return true;
  if (typeof value === "string" && isSelfField(field) && isLogin(value)) return true;
  if (typeof value === "string" && isIdField(field)) return looksResolvedId(value);
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

function describeStep(step: { appName: string; title: string; tool?: string | null; values: { field: string; display: string }[] }): string {
  const content = step.values.find((item) => CONTENT_FIELD.test(item.field) && item.display.trim() && !item.display.includes("{{"))?.display.trim();
  if (/^I'll /i.test(step.title)) return step.title.replace(/\.$/, "");
  const target = step.values.find((item) => isIdField(item.field) && item.display.trim())?.display.trim();
  const read = step.tool ? classifyEffect(step.tool) === "read" : false;
  if (content && target) return `send "${clip(content, 80)}" to ${target} in ${step.appName}`;
  if (target) return `${step.title.charAt(0).toLowerCase()}${step.title.slice(1)} in ${target}`;
  if (read) return `check ${step.appName}`;
  if (/\bdeprecated\b|[A-Z][A-Z0-9]+_[A-Z0-9_]+|pagination|cursor/i.test(step.title)) return `use ${step.appName}`;
  const title = step.title.charAt(0).toLowerCase() + step.title.slice(1);
  return `${title} in ${step.appName}`;
}

function collectRecords(data: unknown): Record<string, unknown>[][] {
  const groups: Record<string, unknown>[][] = [];
  walk(data, 0);
  return groups;
  function walk(node: unknown, depth: number) {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      const records = node.filter(isRecord);
      if (records.length > 0) groups.push(records);
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    for (const value of Object.values(node)) walk(value, depth + 1);
  }
}

function scoreRecords(records: Record<string, unknown>[]): number {
  if (isHeaderList(records)) return -1;
  return records.reduce((score, record) => {
    if (isHeaderRecord(record)) return score;
    const human = firstText(record, ["subject", "title", "snippet", "caption", "sender", "from", "login"]) || headerValue(record, ["subject", "from", "sender"]);
    return score + (human ? 3 : 0);
  }, 0);
}

function itemFrom(record: Record<string, unknown>): ResultItem[] {
  if (isHeaderRecord(record)) return [];
  const title = firstText(record, ["subject", "title", "summary", "caption", "login"]) || headerValue(record, ["subject", "title"]) || (!isHeaderRecord(record) ? firstText(record, ["name"]) : "");
  const who = person(record) || headerValue(record, ["from", "sender"]);
  const when = whenOf(record) || whenOf({ date: headerValue(record, ["date"]) });
  const snippet = firstText(record, ["snippet", "preview", "text", "body", "description"]);
  const subtitle = [who, when, snippet && snippet !== title ? snippet : ""].filter(Boolean).join(" · ");
  const shown = title || snippet;
  if (!shown) return [];
  return [{ title: clip(shown, 80), subtitle: clip(subtitle === shown ? "" : subtitle, 120) }];
}

function isHeaderList(records: Record<string, unknown>[]): boolean {
  return records.length > 0 && records.every((record) => isHeaderRecord(record));
}

function isHeaderRecord(record: Record<string, unknown>): boolean {
  const keys = Object.keys(record).map((key) => key.toLowerCase());
  const pair = (keys.includes("name") || keys.includes("key")) && keys.includes("value");
  const human = keys.some((key) => ["subject", "snippet", "sender", "from", "title", "login", "id"].includes(key));
  return pair && !human;
}

function headerValue(record: Record<string, unknown>, names: string[]): string {
  const bags = [record.headers, isRecord(record.payload) ? record.payload.headers : undefined];
  for (const bag of bags) {
    if (!Array.isArray(bag)) continue;
    for (const item of bag) {
      if (!isRecord(item)) continue;
      const name = firstText(item, ["name", "key"]).toLowerCase();
      if (!names.includes(name)) continue;
      const value = firstText(item, ["value", "val"]);
      if (value) return value;
    }
  }
  return "";
}

function person(record: Record<string, unknown>): string {
  const direct = firstText(record, ["sender", "from", "author"]);
  if (direct) return clip(direct.replace(/<[^>]+>/g, "").trim(), 40);
  for (const key of ["from", "sender"]) {
    const value = record[key];
    if (isRecord(value)) {
      const named = firstText(value, ["name", "email", "address"]);
      if (named) return clip(named, 40);
    }
  }
  return "";
}

function whenOf(record: Record<string, unknown>): string {
  const raw = firstText(record, ["date", "time", "timestamp", "internalDate", "messageTimestamp", "created_at"]);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return raw.length > 24 ? "" : raw;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month}` : "";
}

function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function parseStep(raw: unknown): LiveStep | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 40) return null;
  const tool = raw.tool === null || raw.tool === undefined || raw.tool === "" ? null : text(raw.tool);
  if (raw.tool && !tool) return null;
  const app = isRecord(raw.app) ? raw.app : {};
  const args = sanitizeArgs(raw.args);
  if (!args) return null;
  return {
    id: raw.id.trim(),
    kind: text(raw.kind) || undefined,
    tool,
    title: (text(raw.title) || "This step").slice(0, 160),
    text: (text(raw.text) || "").slice(0, 400),
    appName: (text(app.name) || "App").slice(0, 80),
    appSlug: (text(app.slug) || "").slice(0, 64),
    writes: raw.writes === true,
    risky: raw.risky === true,
    requiresApproval: raw.requires_approval === true,
    args,
  };
}

function sanitizeArgs(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return null;
  let size = 0;
  try {
    size = JSON.stringify(value).length;
  } catch {
    return null;
  }
  if (size > ARG_BUDGET) return null;
  return value;
}

function schemaFields(schema: unknown): CatalogField[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase()) : []);
  return Object.entries(schema.properties).map(([key, value]) => ({
    name: key.toLowerCase(),
    description: isRecord(value) && typeof value.description === "string" ? value.description : "",
    required: required.has(key.toLowerCase()),
  }));
}

function unmetIds(tool: CatalogTool): CatalogField[] {
  return tool.inputs.filter((field) => field.required && !isSelfField(field.name, field.description) && !satisfiable(field));
}

function satisfiable(field: CatalogField): boolean {
  return CONTENT_FIELD.test(field.name) && !identityInput(field);
}

function identityInput(field: CatalogField): boolean {
  if (isIdField(field.name, "", field.description)) return true;
  return /id$/i.test(field.name) && /\b(id|identifier|uuid)\b/i.test(`${field.name} ${field.description}`);
}

function toolScore(request: string, tool: CatalogTool): number {
  if (isRetired(tool.description)) return 0;
  const wanted = objectNouns(request);
  const hay = `${tool.description} ${tool.outputs.map((field) => `${field.name} ${field.description}`).join(" ")}`;
  const words = new Set(hay.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3));
  let hits = 0;
  for (const noun of wanted) {
    const stem = noun.replace(/s$/, "");
    if ([...words].some((word) => word === noun || word === stem || (stem.length >= 4 && (word.startsWith(stem) || stem.startsWith(word))))) hits += 1;
  }
  const base = wanted.length ? hits / wanted.length : textSimilarity(request, hay);
  const primary = primaryObject(tool);
  const mentioned = wanted.some((noun) => noun === primary || noun.replace(/s$/, "") === primary.replace(/s$/, ""));
  if (primary && !mentioned) return base * 0.2;
  return base;
}

function isRetired(description: string): boolean {
  return /\bdeprecated\b/i.test(description);
}

function objectNouns(text: string): string[] {
  const stop = new Set(["save", "latest", "your", "with", "from", "this", "that", "into", "have", "will", "page", "account", "business", "instead", "use", "using", "tool", "action", "data", "list", "fetch", "search", "create", "make", "send", "post"]);
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !stop.has(word) && !/\b(deprecated|pagination|cursor|endpoint|schema)\b/.test(word));
}

function primaryObject(tool: CatalogTool): string {
  const counts = new Map<string, number>();
  for (const word of objectNouns(`${tool.description} ${tool.outputs.map((field) => field.name).join(" ")}`)) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const field of tool.outputs) {
    const name = field.name.toLowerCase().replace(/_id$/, "");
    if (name.length > 3) counts.set(name, (counts.get(name) ?? 0) + 3);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "";
}

function namesTool(text: string, slug: string): boolean {
  return new RegExp(`(^|[^A-Z0-9])${slug}([^A-Z0-9]|$)`).test(text.toUpperCase());
}

function producerScore(wanted: string, tool: CatalogTool): number {
  const named = namesTool(wanted, tool.slug) ? 2 : 0;
  const fields = returnedNames(tool).reduce((best, name) => Math.max(best, textSimilarity(wanted, `${name} ${tool.description.slice(0, 240)}`)), 0);
  return named + Math.max(fields, textSimilarity(wanted, `${tool.slug.replace(/_/g, " ")} ${tool.description.slice(0, 240)}`));
}

function returnedNames(tool: CatalogTool): string[] {
  const explicit = tool.outputs.filter((field) => !WRAPPER_FIELDS.has(field.name)).map((field) => field.name);
  if (explicit.length) return explicit;
  return [...new Set(tool.inputs.flatMap((field) => declaredNames(field.description)))];
}

function declaredNames(description: string): string[] {
  const match = description.match(/(?:available fields|fields to (?:return|select)[^:]*):\s*([^.]+)/i);
  if (!match?.[1]) return [];
  return match[1].toLowerCase().split(/[^a-z0-9_]+/).filter((name) => name.length > 1);
}

function tokenNear(request: string, name: string): boolean {
  const words = new Set(tokens(request));
  return tokens(name.replace(/_/g, " ")).some((part) => {
    if (words.has(part)) return true;
    if (part.length < 5) return false;
    for (const word of words) if (word.startsWith(part) || part.startsWith(word)) return true;
    return false;
  });
}

function longestText(record: Record<string, unknown>): string {
  let best = "";
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "string") continue;
    const cleaned = value.replace(/\s+/g, " ").trim();
    if (!cleaned || /^https?:\/\//i.test(cleaned) || /^\d{4}-\d{2}-\d{2}/.test(cleaned) || /time|date/i.test(key) || isIdField(key)) continue;
    if (cleaned.length > best.length) best = cleaned;
  }
  return best.slice(0, 500);
}

function isListTool(slug: string): boolean {
  return classifyEffect(slug) === "read" && READ_TOOL.test(slug);
}

function overlaps(noun: string, hay: Set<string>): boolean {
  if (hay.has(noun)) return true;
  if (noun.length < 5) return false;
  for (const token of hay) {
    if (token.startsWith(noun) || (token.length >= 5 && noun.startsWith(token))) return true;
  }
  return false;
}

function scoreTool(tool: ListedTool, nouns: string[]): number {
  const hay = new Set(tokens(`${tool.slug} ${tool.description}`));
  const slug = tool.slug.toLowerCase();
  let score = 0;
  for (const noun of nouns) {
    if (!overlaps(noun, hay)) continue;
    score += slug.includes(noun) ? 3 : 1;
  }
  if (score > 0 && /_LIST_|_SEARCH_|_FIND_/.test(tool.slug)) score += 1;
  return score;
}

function fieldSearchNouns(field: string, label: string, help?: string | null): string[] {
  const stem = field.toLowerCase().replace(/_id$/, "").replace(/s$/, "");
  const extra = stem === "parent" ? ["page", "database", "folder"] : stem === "page" ? ["page"] : stem === "database" ? ["database"] : stem === "folder" ? ["folder"] : [];
  return [...new Set([...hintTokens(field, label, help), ...extra, stem].filter((token) => token.length > 2 && !STOP.has(token)))];
}

function createNeedsSameId(tool: ListedTool, field: string): boolean {
  const asked = field.toLowerCase().replace(/_id$/, "");
  return tool.required.some((name) => {
    const stem = name.toLowerCase().replace(/_id$/, "");
    return stem === asked || (asked === "parent" && ["page", "database", "folder"].includes(stem));
  });
}

function hintTokens(field: string, label: string, help?: string | null): string[] {
  return [...new Set(tokens(`${field} ${label} ${help ?? ""}`).filter((token) => token.length > 2 && !STOP.has(token)))];
}

function requiredNames(input: unknown): string[] {
  if (!isRecord(input) || !Array.isArray(input.required)) return [];
  return input.required.filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase());
}

function queryArgName(input: unknown): string | null {
  if (!isRecord(input) || !isRecord(input.properties)) return null;
  const names = Object.keys(input.properties).map((name) => name.toLowerCase());
  return QUERY_ARGS.find((name) => names.includes(name)) ?? null;
}

function collectKeys(node: unknown, keys: Set<string>, depth: number) {
  if (depth > 8 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === "string") keys.add(item.toLowerCase());
      else collectKeys(item, keys, depth + 1);
    }
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    keys.add(key.toLowerCase());
    collectKeys(value, keys, depth + 1);
  }
}

function countOf(data: unknown): number | null {
  if (Array.isArray(data)) return data.length;
  if (!isRecord(data)) return null;
  const direct = numeric(data, ["count", "updatedRows", "updated_rows"]);
  if (direct !== null) return direct;
  for (const value of Object.values(data)) {
    if (Array.isArray(value)) return value.length;
    if (!isRecord(value)) continue;
    const nested = numeric(value, ["count", "updatedRows", "updated_rows"]);
    if (nested !== null) return nested;
    for (const inner of Object.values(value)) if (Array.isArray(inner)) return inner.length;
  }
  return null;
}

function numeric(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function nameOf(data: unknown): string {
  if (!isRecord(data)) return "";
  const direct = firstText(data, NAME_KEYS);
  if (direct) return direct.length > 80 ? `${direct.slice(0, 77)}…` : direct;
  for (const value of Object.values(data)) {
    if (!isRecord(value)) continue;
    const nested = firstText(value, NAME_KEYS);
    if (nested) return nested.length > 80 ? `${nested.slice(0, 77)}…` : nested;
  }
  return "";
}

function firstText(record: Record<string, unknown>, keys: string[]): string {
  const lowered = new Map(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of keys) {
    const value = lowered.get(key.toLowerCase());
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function dig(node: unknown, path: string): unknown {
  let current = node;
  for (const part of path.split(".")) {
    if (Array.isArray(current)) current = current[0];
    if (!isRecord(current) || !(part in current)) return undefined;
    current = current[part];
  }
  return current;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
