import { cosine } from "@/assistant/memory";
import type { CatalogField, CatalogTool, ToolOutcome } from "@/lib/automatia-live";

/** A tool we run ourselves. It sits in the same list as provider tools and is ranked the same way. */
export type UtilitySpec = {
  slug: string;
  name: string;
  description: string;
  running: string;
  line: (thing: string) => string;
  inputs: CatalogField[];
  outputs: CatalogField[];
};

export type Embedder = {
  embed(texts: string[]): number[][] | Promise<number[][]>;
};

const DIM = 128;
const embedCache = new Map<string, number[]>();

export const UTILITY_TOOLS: UtilitySpec[] = [
  {
    slug: "UTILITY_SUMMARISE",
    name: "Summarise",
    description: "Summarise a longer passage into a short version that keeps the main points. Extractive by default, using the original sentences. Abstractive is optional and writes new sentences.",
    running: "Summarising…",
    line: (thing) => (thing === "this" ? "I'll summarise this." : `I'll summarise your ${thing}.`),
    inputs: [
      { name: "text", description: "The passage to summarise, such as a caption, post, or message.", required: true },
      { name: "mode", description: "extractive keeps the original sentences. abstractive writes new sentences.", required: false },
    ],
    outputs: [{ name: "summary", description: "The shortened text.", required: false }],
  },
  {
    slug: "UTILITY_EXTRACT_ENTITIES",
    name: "Pick out names",
    description: "Pick the people, places, and other named things out of a passage. The labels can be anything the reader asks for.",
    running: "Picking out the names…",
    line: (thing) => (thing === "this" ? "I'll pick out the names." : `I'll pick the names out of your ${thing}.`),
    inputs: [
      { name: "text", description: "The passage to read.", required: true },
      { name: "labels", description: "The kinds of things to look for.", required: false },
    ],
    outputs: [{ name: "entities", description: "The names that were found, with their labels.", required: false }],
  },
  {
    slug: "UTILITY_CLASSIFY",
    name: "Tag",
    description: "Choose the closest tag for a passage from a set of labels, without a trained list for one app.",
    running: "Choosing a tag…",
    line: () => "I'll tag this.",
    inputs: [
      { name: "text", description: "The passage to tag.", required: true },
      { name: "labels", description: "The tags to choose from.", required: true },
    ],
    outputs: [{ name: "label", description: "The closest tag.", required: false }],
  },
  {
    slug: "UTILITY_TRANSLATE",
    name: "Translate",
    description: "Translate a passage into another language.",
    running: "Translating…",
    line: () => "I'll translate this.",
    inputs: [
      { name: "text", description: "The passage to translate.", required: true },
      { name: "language", description: "The language to translate into.", required: true },
    ],
    outputs: [{ name: "translation", description: "The translated text.", required: false }],
  },
  {
    slug: "UTILITY_FORMAT",
    name: "Join text",
    description: "Join pieces of text into one passage, with a blank line between them.",
    running: "Joining the text…",
    line: () => "I'll join this into one passage.",
    inputs: [{ name: "text", description: "The pieces of text to join.", required: true }],
    outputs: [{ name: "text", description: "The joined text.", required: false }],
  },
  {
    slug: "UTILITY_FILTER",
    name: "Keep what matches",
    description: "Keep the parts of a passage that are about the same thing as a short description, and drop the rest.",
    running: "Keeping what matches…",
    line: () => "I'll keep the parts that match.",
    inputs: [
      { name: "text", description: "The passage to filter.", required: true },
      { name: "keep", description: "What the kept parts should be about.", required: true },
    ],
    outputs: [{ name: "text", description: "The parts that matched.", required: false }],
  },
  {
    slug: "UTILITY_DEDUPE",
    name: "Drop repeats",
    description: "Drop repeated lines, including lines that say the same thing in slightly different words.",
    running: "Dropping repeats…",
    line: () => "I'll drop the repeats.",
    inputs: [{ name: "text", description: "The passage that may repeat itself.", required: true }],
    outputs: [{ name: "text", description: "The passage without repeats.", required: false }],
  },
  {
    slug: "UTILITY_COUNT",
    name: "Count",
    description: "Count how many separate items are in a passage or a list.",
    running: "Counting…",
    line: () => "I'll count these.",
    inputs: [{ name: "text", description: "The items to count.", required: true }],
    outputs: [{ name: "count", description: "How many items there were.", required: false }],
  },
  {
    slug: "UTILITY_SORT",
    name: "Sort",
    description: "Put the lines of a passage in order, either alphabetically or by how close they are to a description.",
    running: "Sorting…",
    line: () => "I'll sort these.",
    inputs: [
      { name: "text", description: "The lines to sort.", required: true },
      { name: "by", description: "Optional description the closest lines should rise to the top.", required: false },
    ],
    outputs: [{ name: "text", description: "The lines in order.", required: false }],
  },
];

export function utilityCatalog(): CatalogTool[] {
  return UTILITY_TOOLS.map((tool) => ({
    slug: tool.slug,
    description: tool.description,
    inputs: tool.inputs,
    outputs: tool.outputs,
  }));
}

export function isUtilityTool(tool: string): boolean {
  return UTILITY_TOOLS.some((item) => item.slug === tool);
}

export function localEmbed(text: string): number[] {
  const vec = new Array<number>(DIM).fill(0);
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  for (const word of words) {
    add(vec, word, 1);
    if (word.length >= 5) add(vec, word.slice(0, 5), 0.9);
    if (word.length >= 6) add(vec, word.slice(0, 6), 0.45);
    for (let index = 0; index < word.length - 2; index += 1) add(vec, word.slice(index, index + 3), 0.12);
  }
  return normalise(vec);
}

export function cachedLocalEmbed(text: string): number[] {
  const key = text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 2000);
  const hit = embedCache.get(key);
  if (hit) return hit;
  const vec = localEmbed(key);
  if (embedCache.size > 2000) embedCache.clear();
  embedCache.set(key, vec);
  return vec;
}

export const localEmbedder: Embedder = {
  embed(texts) {
    return texts.map((text) => cachedLocalEmbed(text));
  },
};

export function toolCard(tool: Pick<CatalogTool, "slug" | "description" | "inputs" | "outputs">): string {
  const fields = [...tool.inputs, ...tool.outputs].map((field) => `${field.name} ${field.description}`).join(" ");
  return `${tool.slug.replace(/_/g, " ")} ${tool.description} ${fields}`;
}

async function rankForWrite<T extends Pick<CatalogTool, "slug" | "description" | "inputs" | "outputs">>(query: string, tools: T[], embedder: Embedder, carrying: boolean): Promise<{ tool: T; score: number }[]> {
  const ranked = await rankByEmbedding(query, tools, embedder);
  if (!carrying) return ranked;
  const cards = tools.flatMap((tool) => tool.inputs.map((field) => `${tool.slug} ${field.name} ${field.description}`));
  const vectors = await vectorsOf(embedder, ["the text to put in the document", ...cards]);
  const wanted = vectors[0] ?? [];
  const affinity = new Map<string, number>();
  let cursor = 1;
  for (const tool of tools) {
    let best = 0;
    for (const _field of tool.inputs) {
      best = Math.max(best, cosine(wanted, vectors[cursor] ?? []));
      cursor += 1;
    }
    affinity.set(tool.slug, best);
  }
  return ranked
    .map((item) => ({ ...item, score: item.score + (affinity.get(item.tool.slug) ?? 0) }))
    .sort((a, b) => b.score - a.score || a.tool.slug.localeCompare(b.tool.slug));
}

export async function rankByEmbedding<T extends Pick<CatalogTool, "slug" | "description" | "inputs" | "outputs">>(query: string, tools: T[], embedder: Embedder = localEmbedder): Promise<{ tool: T; score: number }[]> {
  if (tools.length === 0) return [];
  const cards = tools.map((tool) => toolCard(tool));
  const vectors = await vectorsOf(embedder, [query, ...cards]);
  const wanted = vectors[0] ?? [];
  return tools
    .map((tool, index) => ({ tool, score: cosine(wanted, vectors[index + 1] ?? []) }))
    .sort((a, b) => b.score - a.score || a.tool.slug.localeCompare(b.tool.slug));
}

type LooseStep = {
  id?: string;
  kind?: string;
  tool?: string;
  title?: string;
  text?: string;
  app?: { name?: string; slug?: string };
  depends_on?: string[];
  args?: Record<string, unknown>;
  missing?: string[];
  writes?: boolean;
};

export async function weaveUtilityPlan(data: unknown, request: string, catalogs: Record<string, CatalogTool[]>, embedder: Embedder = localEmbedder): Promise<unknown> {
  if (!data || typeof data !== "object" || !Array.isArray((data as { steps?: unknown }).steps)) return data;
  const steps = ((data as { steps: LooseStep[] }).steps).map((step) => ({ ...step, args: { ...(step.args ?? {}) } }));
  const pool = [...Object.values(catalogs).flat(), ...utilityCatalog()];
  const rankedUtilities = await rankByEmbedding(request, utilityCatalog(), embedder);
  const best = rankedUtilities[0];
  const second = rankedUtilities[1]?.score ?? 0;
  const spec = best ? UTILITY_TOOLS.find((tool) => tool.slug === best.tool.slug) : undefined;
  if (best && spec && best.score >= 0.2 && best.score >= second + 0.02 && steps.length >= 2 && !steps.some((step) => step.tool === spec.slug)) {
    const consumer = [...steps].reverse().find((step) => step.tool && !isUtilityTool(step.tool)) ?? steps[steps.length - 1];
    const index = consumer ? steps.indexOf(consumer) : steps.length;
    const source = steps[Math.max(0, index - 1)];
    const sourceField = source?.tool ? await closestOutput(source.tool, catalogs, spec.inputs[0], embedder) : "";
    const thing = humanThing(sourceField);
    const id = `u${steps.filter((step) => step.tool && isUtilityTool(step.tool)).length + 1}`;
    const args: Record<string, unknown> = {};
    if (spec.inputs[0] && source?.id && sourceField) args[spec.inputs[0].name] = bound(source.id, sourceField);
    if (spec.slug === "UTILITY_SUMMARISE") args.mode = argValue(source?.args?.mode) || "extractive";
    steps.splice(Math.max(index, 0), 0, {
      id,
      kind: "action",
      tool: spec.slug,
      title: spec.line(thing),
      text: spec.line(thing),
      app: { name: spec.name, slug: "utility" },
      depends_on: source?.id ? [source.id] : [],
      args,
      missing: [],
      writes: false,
    });
    if (consumer) consumer.depends_on = [...new Set([...(consumer.depends_on ?? []), id])];
  }
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (!step?.tool || isUtilityTool(step.tool)) continue;
    const toolkit = step.tool.split("_")[0]?.toLowerCase() ?? "";
    const catalog = catalogs[toolkit] ?? [];
    if (catalog.length === 0) continue;
    const carrying = steps.some((item) => item.tool && isUtilityTool(item.tool));
    const purpose = carrying ? `${request} place the shortened text into the document` : request;
    const ranked = await rankForWrite(purpose, catalog, embedder, carrying);
    const winner = ranked[0]?.tool;
    const current = ranked.find((item) => item.tool.slug === step.tool);
    if (winner && winner.slug !== step.tool && (ranked[0]?.score ?? 0) > (current?.score ?? 0)) {
      step.tool = winner.slug;
      step.title = "I'll put the text in.";
      step.text = "I'll put the text in.";
    }
  }
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (!step?.id || !step.tool) continue;
    const tool = findTool(step.tool, catalogs);
    if (!tool) continue;
    const previous = steps.slice(0, index).filter((item) => item.id && item.tool);
    for (const input of tool.inputs) {
      if (filled(step.args?.[input.name])) continue;
      if (input.name === "mode") continue;
      const match = await bestSource(input, previous, catalogs, embedder);
      if (!match) continue;
      step.args = { ...(step.args ?? {}), [input.name]: bound(match.stepId, match.field) };
    }
  }
  const wrapped = steps.map(wrapArgs);
  const record = data as { ui?: unknown };
  const ui = Array.isArray(record.ui)
    ? record.ui.map((piece) => {
        if (!piece || typeof piece !== "object" || (piece as { type?: string }).type !== "summary" || !Array.isArray((piece as { steps?: unknown }).steps)) return piece;
        const summary = piece as { steps: { step_id?: string; title?: string }[] };
        const known = new Set(summary.steps.map((item) => item.step_id));
        const extra = wrapped.filter((step) => step.id && !known.has(step.id)).map((step) => ({ step_id: step.id, kind: "action", title: step.title, app: step.app }));
        return { ...summary, steps: [...summary.steps, ...extra] };
      })
    : record.ui;
  return { ...data, steps: wrapped, ui };
}

export async function runUtilityTool(slug: string, args: Record<string, unknown>, options?: { embedder?: Embedder; remote?: (slug: string, args: Record<string, unknown>) => Promise<ToolOutcome | null> }): Promise<ToolOutcome> {
  const remote = options?.remote ? await options.remote(slug, args).catch(() => null) : null;
  if (remote) return remote;
  const spec = UTILITY_TOOLS.find((tool) => tool.slug === slug);
  if (!spec) return { ok: false, error: "That step can't be run." };
  const text = stringArg(args.text) || stringArg(args.passage) || longestString(args);
  const embedder = options?.embedder ?? localEmbedder;
  if (slug === "UTILITY_SUMMARISE") {
    const mode = stringArg(args.mode).toLowerCase();
    const summary = mode === "abstractive" ? await abstractive(text) : textRank(text);
    return { ok: true, data: { summary, mode: mode === "abstractive" ? "abstractive" : "extractive" } };
  }
  if (slug === "UTILITY_EXTRACT_ENTITIES") return { ok: true, data: { entities: await entities(text, stringList(args.labels), embedder) } };
  if (slug === "UTILITY_CLASSIFY") {
    const labels = stringList(args.labels);
    if (labels.length === 0) return { ok: false, error: "Tell me which tags to choose from." };
    return { ok: true, data: { label: await closestLabel(text, labels, embedder) } };
  }
  if (slug === "UTILITY_TRANSLATE") return { ok: false, error: "I couldn't translate that just now." };
  if (slug === "UTILITY_FORMAT") return { ok: true, data: { text: linesOf(text).join("\n\n") } };
  if (slug === "UTILITY_FILTER") return { ok: true, data: { text: await filterLines(text, stringArg(args.keep), embedder) } };
  if (slug === "UTILITY_DEDUPE") return { ok: true, data: { text: await dedupeLines(text, embedder) } };
  if (slug === "UTILITY_COUNT") return { ok: true, data: { count: linesOf(text).filter(Boolean).length } };
  if (slug === "UTILITY_SORT") return { ok: true, data: { text: await sortLines(text, stringArg(args.by), embedder) } };
  return { ok: false, error: "That step can't be run." };
}

export function passageSent(args: Record<string, unknown>): string {
  let best = "";
  for (const value of Object.values(args)) {
    if (typeof value !== "string") continue;
    const cleaned = value.trim();
    if (!cleaned || cleaned.includes("{{")) continue;
    if (cleaned.length > best.length) best = cleaned;
  }
  return best;
}

/** A write counts when the result does not come back with an empty body. An id alone is enough when the passage was sent. */
export function contentLanded(sent: string, data: unknown): boolean {
  const fields = contentValues(data);
  if (fields.length === 0) return sent.trim().length >= 12;
  const probe = sent.trim().slice(0, 24).toLowerCase();
  return fields.some((value) => value.trim().length >= 12 || (probe.length >= 12 && value.toLowerCase().includes(probe)));
}

function contentValues(node: unknown): string[] {
  const found: string[] = [];
  walk(node, 0);
  return found;

  function walk(current: unknown, depth: number) {
    if (depth > 5) return;
    if (Array.isArray(current)) {
      for (const item of current) walk(item, depth + 1);
      return;
    }
    if (!current || typeof current !== "object") return;
    for (const [key, value] of Object.entries(current)) {
      if (/^(body|content|text|markdown|summary|caption|message)$/i.test(key)) {
        if (typeof value === "string") found.push(value);
      } else walk(value, depth + 1);
    }
  }
}

export function utilitySpeech(slug: string): { running: string; done: string } {
  const spec = UTILITY_TOOLS.find((tool) => tool.slug === slug);
  return { running: spec?.running ?? "Working…", done: spec?.line("this") ?? "Done with that." };
}

export async function serviceEmbedder(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<Embedder> {
  return {
    async embed(texts) {
      const missing = texts.filter((text) => !embedCache.has(cacheKey(text)));
      if (missing.length > 0) {
        try {
          const response = await fetchImpl(new URL("/embed", baseUrl), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ texts: missing.slice(0, 64) }),
            signal: AbortSignal.timeout(20_000),
          });
          const payload = (await response.json().catch(() => null)) as { vectors?: number[][] } | null;
          missing.forEach((text, index) => {
            const vector = payload?.vectors?.[index];
            embedCache.set(cacheKey(text), vector && vector.length > 0 ? vector : cachedLocalEmbed(text));
          });
        } catch {
          for (const text of missing) embedCache.set(cacheKey(text), cachedLocalEmbed(text));
        }
      }
      return texts.map((text) => embedCache.get(cacheKey(text)) ?? cachedLocalEmbed(text));
    },
  };
}

export async function serviceUtility(baseUrl: string, slug: string, args: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<ToolOutcome | null> {
  const response = await fetchImpl(new URL("/run", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool: slug, args }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) return null;
  const payload = (await response.json().catch(() => null)) as { data?: unknown; error?: string } | null;
  if (!payload) return null;
  if (payload.error) return { ok: false, error: payload.error };
  return { ok: true, data: payload.data ?? {} };
}

function textRank(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length <= 2) return sentences.join(" ");
  const scores = sentences.map(() => 0);
  for (let left = 0; left < sentences.length; left += 1) {
    for (let right = left + 1; right < sentences.length; right += 1) {
      const shared = overlap(sentences[left] ?? "", sentences[right] ?? "");
      scores[left] = (scores[left] ?? 0) + shared;
      scores[right] = (scores[right] ?? 0) + shared;
    }
  }
  const keep = Math.max(1, Math.ceil(sentences.length * 0.4));
  const chosen = scores
    .map((score, index) => ({ score, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, keep)
    .sort((a, b) => a.index - b.index);
  return chosen.map((item) => sentences[item.index]).join(" ");
}

async function abstractive(text: string): Promise<string> {
  return textRank(text);
}

async function entities(text: string, labels: string[], embedder: Embedder): Promise<{ name: string; label: string }[]> {
  const wanted = labels.length > 0 ? labels : ["person", "place", "organisation"];
  const phrases = [...text.matchAll(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g)].map((match) => match[0]).filter((phrase, index, all) => all.indexOf(phrase) === index).slice(0, 12);
  if (phrases.length === 0) return [];
  const vectors = await vectorsOf(embedder, [...phrases, ...wanted]);
  return phrases.map((phrase, index) => {
    let best = { label: wanted[0] ?? "thing", score: -1 };
    wanted.forEach((label, labelIndex) => {
      const score = cosine(vectors[index] ?? [], vectors[phrases.length + labelIndex] ?? []);
      if (score > best.score) best = { label, score };
    });
    return { name: phrase, label: best.label };
  });
}

async function closestLabel(text: string, labels: string[], embedder: Embedder): Promise<string> {
  const vectors = await vectorsOf(embedder, [text, ...labels]);
  let best = labels[0] ?? "";
  let score = -1;
  labels.forEach((label, index) => {
    const next = cosine(vectors[0] ?? [], vectors[index + 1] ?? []);
    if (next > score) {
      score = next;
      best = label;
    }
  });
  return best;
}

async function filterLines(text: string, keep: string, embedder: Embedder): Promise<string> {
  const lines = linesOf(text);
  if (!keep || lines.length === 0) return lines.join("\n");
  const vectors = await vectorsOf(embedder, [keep, ...lines]);
  return lines.filter((_, index) => cosine(vectors[0] ?? [], vectors[index + 1] ?? []) >= 0.2).join("\n");
}

async function dedupeLines(text: string, embedder: Embedder): Promise<string> {
  const lines = linesOf(text);
  const vectors = await vectorsOf(embedder, lines);
  const kept: string[] = [];
  lines.forEach((line, index) => {
    const repeat = kept.some((_, keptIndex) => cosine(vectors[index] ?? [], vectors[lines.indexOf(kept[keptIndex] ?? "")] ?? []) >= 0.92);
    if (!repeat) kept.push(line);
  });
  return kept.join("\n");
}

async function sortLines(text: string, by: string, embedder: Embedder): Promise<string> {
  const lines = linesOf(text);
  if (!by) return [...lines].sort((a, b) => a.localeCompare(b)).join("\n");
  const vectors = await vectorsOf(embedder, [by, ...lines]);
  return lines
    .map((line, index) => ({ line, score: cosine(vectors[0] ?? [], vectors[index + 1] ?? []) }))
    .sort((a, b) => b.score - a.score || a.line.localeCompare(b.line))
    .map((item) => item.line)
    .join("\n");
}

async function closestOutput(slug: string, catalogs: Record<string, CatalogTool[]>, input: CatalogField | undefined, embedder: Embedder): Promise<string> {
  const tool = findTool(slug, catalogs);
  if (!tool || !input) return "";
  const outputs = tool.outputs.filter((field) => field.name);
  if (outputs.length === 0) return "";
  const vectors = await vectorsOf(embedder, [`${input.name} ${input.description}`, ...outputs.map((field) => `${field.name} ${field.description}`)]);
  let best = { name: "", score: 0 };
  outputs.forEach((field, index) => {
    const score = cosine(vectors[0] ?? [], vectors[index + 1] ?? []);
    if (score > best.score) best = { name: field.name, score };
  });
  return best.score >= 0.15 ? best.name : outputs[0]?.name ?? "";
}

async function bestSource(input: CatalogField, previous: LooseStep[], catalogs: Record<string, CatalogTool[]>, embedder: Embedder): Promise<{ stepId: string; field: string } | null> {
  const candidates: { stepId: string; field: string; card: string }[] = [];
  for (const step of previous) {
    const tool = step.tool ? findTool(step.tool, catalogs) : undefined;
    const outputs = tool?.outputs ?? [];
    for (const field of outputs) candidates.push({ stepId: step.id ?? "", field: field.name, card: `${field.name} ${field.description}` });
  }
  if (candidates.length === 0) return null;
  const vectors = await vectorsOf(embedder, [`${input.name} ${input.description}`, ...candidates.map((item) => item.card)]);
  let best = { stepId: "", field: "", score: 0 };
  for (let index = 0; index < candidates.length; index += 1) {
    const item = candidates[index];
    if (!item) continue;
    const score = cosine(vectors[0] ?? [], vectors[index + 1] ?? []);
    if (score > best.score) best = { stepId: item.stepId, field: item.field, score };
  }
  return best.score >= 0.15 ? { stepId: best.stepId, field: best.field } : null;
}

function findTool(slug: string, catalogs: Record<string, CatalogTool[]>): CatalogTool | undefined {
  return utilityCatalog().find((tool) => tool.slug === slug) ?? Object.values(catalogs).flat().find((tool) => tool.slug === slug);
}

function bound(stepId: string, field: string): { value: string; source: string; auto: true } {
  return { value: `{{${stepId}.${field}}}`, source: `${stepId}.${field}`, auto: true };
}

function wrapArgs(step: LooseStep): LooseStep {
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(step.args ?? {})) {
    if (value && typeof value === "object" && !Array.isArray(value) && "value" in value) args[key] = value;
    else args[key] = { value, source: null, auto: true };
  }
  return { ...step, args };
}

function filled(value: unknown): boolean {
  if (value && typeof value === "object" && "value" in value) return filled((value as { value: unknown }).value);
  return typeof value === "string" ? value.trim().length > 0 : value !== undefined && value !== null;
}

function argValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "value" in value) return argValue((value as { value: unknown }).value);
  return "";
}

function humanThing(field: string): string {
  const word = field
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .find((part) => part.length > 3 && !["text", "content", "body", "value", "data", "field", "summary"].includes(part));
  if (!word) return "this";
  return word.endsWith("s") ? word : `${word}s`;
}

function stringArg(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string").join("\n");
  return "";
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (typeof value === "string") return value.split(/[,|\n]/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function longestString(args: Record<string, unknown>): string {
  return passageSent(args);
}

function linesOf(text: string): string[] {
  return text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
}

function overlap(left: string, right: string): number {
  const a = new Set(left.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3));
  const b = right.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3);
  if (a.size === 0 || b.length === 0) return 0;
  let shared = 0;
  for (const word of b) if (a.has(word)) shared += 1;
  return shared / Math.sqrt(a.size * b.length);
}

async function vectorsOf(embedder: Embedder, texts: string[]): Promise<number[][]> {
  const vectors = await embedder.embed(texts);
  return vectors.length === texts.length ? vectors : texts.map((text) => cachedLocalEmbed(text));
}

function add(vec: number[], token: string, weight: number) {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) hash = Math.imul(hash ^ token.charCodeAt(index), 16777619);
  vec[Math.abs(hash) % DIM] = (vec[Math.abs(hash) % DIM] ?? 0) + weight;
  vec[Math.abs(Math.imul(hash, 2246822519)) % DIM] = (vec[Math.abs(Math.imul(hash, 2246822519)) % DIM] ?? 0) + weight * 0.5;
}

function normalise(vec: number[]): number[] {
  let sum = 0;
  for (const value of vec) sum += value * value;
  const scale = Math.sqrt(sum);
  if (scale === 0) return vec;
  return vec.map((value) => value / scale);
}

function cacheKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 2000);
}
