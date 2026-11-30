import { readFileSync } from "node:fs";
import { cosine } from "@/assistant/memory";
import corpusFile from "@/data/n8n-templates.json";

export type N8nNode = {
  name: string;
  type: string;
  typeVersion: number;
  position: number[];
  parameters: Record<string, unknown>;
  credentials?: Record<string, { id: string; name: string }>;
};

export type WorkflowFile = {
  name: string;
  nodes: N8nNode[];
  connections: Record<string, { main?: { node?: string; type?: string; index?: number }[][] }>;
  settings?: { executionOrder?: string };
};

export type StoredTemplate = {
  id: number;
  name: string;
  description: string;
  source: string;
  license: string;
  nodes: { name: string; type: string; displayName: string }[];
  workflow: WorkflowFile;
  embedding: number[];
};

export type NodeExample = {
  type: string;
  displayName: string;
  text: string;
  embedding: number[];
  example: N8nNode;
};

export type TemplateCorpus = {
  model: string;
  fetchedAt: string;
  templates: StoredTemplate[];
  nodeCatalog: NodeExample[];
};

export type TemplateCard = {
  id: number;
  name: string;
  summary: string;
  steps: string[];
  apps: string[];
  source: string;
  license: string;
  workflow: WorkflowFile;
};

const HELPER = /(?:^n8n-nodes-base\.(?:manualTrigger|stickyNote|noOp|set|if|merge|code|function|functionItem|splitOut|splitInBatches|limit|filter|switch|aggregate|wait|itemLists|dateTime|html|crypto|xml|markdown|compression|spreadsheetFile|convertToFile|extractFromFile|removeDuplicates|sort|summarize|executeWorkflow|executeWorkflowTrigger|webhook|respondToWebhook|scheduleTrigger|cron|httpRequest|rssFeedRead)$)|(?:\.(?:agent|lmChat\w*|outputParser\w*|memory\w*|embeddings\w*|document\w*|textSplitter\w*|vectorStore\w*)$)/;

const corpus = corpusFile as unknown as TemplateCorpus;

async function embedTexts(texts: string[]): Promise<number[][]> {
  const { embedTexts: embed } = await import("@/lib/n8n-embed");
  return embed(texts);
}

export function loadCorpus(): TemplateCorpus {
  return corpus.templates ? corpus : (JSON.parse(readFileSync(new URL("../data/n8n-templates.json", import.meta.url), "utf8")) as TemplateCorpus);
}

function clausesOf(request: string): string[] {
  const parts = request
    .split(/\s*(?:,|;)\s*|\s+\b(?:and then|then|and|into)\b\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 8);
  return parts.length > 0 ? parts : [request];
}

function coverage(types: Set<string>, clauseVectors: number[][], catalog: NodeExample[]): number {
  if (clauseVectors.length === 0) return 0;
  const mine = catalog.filter((node) => types.has(node.type) && !HELPER.test(node.type));
  const pool = mine.length > 0 ? mine : catalog.filter((node) => types.has(node.type));
  const total = clauseVectors.reduce((sum, clause) => {
    let best = 0;
    for (const node of pool) best = Math.max(best, cosine(clause, node.embedding));
    return sum + best;
  }, 0);
  return total / clauseVectors.length;
}

export function rankTemplates(query: number[], clauses: number[][], templates: StoredTemplate[], catalog: NodeExample[]): { template: StoredTemplate; score: number }[] {
  return templates
    .map((template) => {
      const types = new Set(template.nodes.map((node) => node.type));
      const score = 0.72 * cosine(query, template.embedding) + 0.28 * coverage(types, clauses, catalog);
      return { template, score };
    })
    .sort((a, b) => b.score - a.score || a.template.id - b.template.id);
}

function cloneWorkflow(workflow: WorkflowFile): WorkflowFile {
  return JSON.parse(JSON.stringify(workflow)) as WorkflowFile;
}

function bestType(vector: number[], catalog: NodeExample[], present: Set<string>): { node: NodeExample; score: number } | null {
  let best: { node: NodeExample; score: number } | null = null;
  for (const node of catalog) {
    if (HELPER.test(node.type)) continue;
    const score = cosine(vector, node.embedding);
    const inWorkflow = present.has(node.type);
    if (!best || score > best.score || (score === best.score && inWorkflow && !present.has(best.node.type))) best = { node, score };
  }
  return best;
}

function compose(workflow: WorkflowFile, clauseVectors: number[][], catalog: NodeExample[], templateEmbedding: number[]): WorkflowFile {
  const next = cloneWorkflow(workflow);
  const present = () => new Set(next.nodes.map((node) => node.type));
  let x = 280 + next.nodes.length * 40;
  for (const clause of clauseVectors) {
    // A clause the template already expresses stays as it is. A new app is added only for a part the template does not cover, such as a destination it never mentions.
    if (cosine(clause, templateEmbedding) >= 0.34) continue;
    const have = present();
    const winner = bestType(clause, catalog, have);
    if (!winner || have.has(winner.node.type) || winner.score < 0.28) continue;
    let inside = 0;
    for (const node of catalog) {
      if (!have.has(node.type) || HELPER.test(node.type)) continue;
      inside = Math.max(inside, cosine(clause, node.embedding));
    }
    if (winner.score < inside + 0.04) continue;
    const copy = JSON.parse(JSON.stringify(winner.node.example)) as N8nNode;
    copy.name = uniqueName(next, winner.node.displayName);
    copy.position = [x, 280];
    x += 220;
    const previous = [...next.nodes].reverse().find((node) => !HELPER.test(node.type) && !node.type.endsWith("stickyNote"));
    next.nodes.push(copy);
    if (previous) {
      const outs = next.connections[previous.name] ?? { main: [[]] };
      const main = outs.main?.[0] ?? [];
      main.push({ node: copy.name, type: "main", index: 0 });
      next.connections[previous.name] = { ...outs, main: [main] };
    }
  }
  return next;
}

function uniqueName(workflow: WorkflowFile, base: string): string {
  const names = new Set(workflow.nodes.map((node) => node.name));
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

type Candidate = { text: string; value: unknown };

function valueCandidates(request: string): Candidate[] {
  const found: Candidate[] = [];
  const count = request.match(/\b(?:last|latest|first|recent|newest)\s+(\d{1,4})\b/i);
  if (count) found.push({ text: `${request}. How many of the most recent items to fetch: ${count[1]}`, value: Number(count[1]) });
  const when = request.match(/\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday|day|week|morning)\b(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?/i);
  if (when) {
    const hour = hourOf(when[2], when[4]);
    found.push({ text: `a schedule that runs every ${when[1]}${hour !== null ? ` at ${when[2]} ${when[4] ?? ""}` : ""}`.trim(), value: { day: when[1].toLowerCase(), hour } });
  }
  if (/\bthis week\b/i.test(request)) found.push({ text: "only include items from this week", value: "this week" });
  const titled = request.match(/\b(?:called|named|titled)\s+["“']?([^"”'\n,.]{2,80})/i);
  if (titled) found.push({ text: `the name of the document or spreadsheet ${titled[1].trim()}`, value: titled[1].trim() });
  return found;
}

function hourOf(raw: string | undefined, mer: string | undefined): number | null {
  if (!raw) return null;
  let hour = Number(raw);
  if (mer?.toLowerCase() === "pm" && hour < 12) hour += 12;
  if (mer?.toLowerCase() === "am" && hour === 12) hour = 0;
  return hour;
}

const DAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function applyCandidate(node: N8nNode, path: string, candidate: Candidate) {
  if (node.type.endsWith("scheduleTrigger") && candidate.value && typeof candidate.value === "object" && "day" in (candidate.value as object)) {
    const value = candidate.value as { day: string; hour: number | null };
    const day = DAYS[value.day];
    const hour = value.hour ?? 9;
    node.parameters.rule = day === undefined
      ? { interval: [{ triggerAtHour: hour }] }
      : { interval: [{ field: "weeks", triggerAtDay: [day === 0 ? 0 : day], triggerAtHour: hour }] };
    return;
  }
  const parts = path.match(/[^.[\]]+/g) ?? [];
  if (parts.length === 0) return;
  let cursor: unknown = node.parameters;
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (!cursor || typeof cursor !== "object") return;
    const key = parts[index] ?? "";
    cursor = (cursor as Record<string, unknown>)[/^\d+$/.test(key) ? Number(key) : key];
  }
  if (!cursor || typeof cursor !== "object") return;
  const leaf = parts[parts.length - 1] ?? "";
  const key = /^\d+$/.test(leaf) ? Number(leaf) : leaf;
  const current = (cursor as Record<string, unknown>)[key];
  if (typeof candidate.value === "number" && typeof current !== "number" && current !== undefined && current !== "") return;
  if (typeof candidate.value === "string" && typeof current === "string" && current.trim().length > 40) return;
  (cursor as Record<string, unknown>)[key] = candidate.value;
}

function fieldPaths(value: unknown, prefix = ""): { path: string; value: unknown; hint: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((child, index) => {
      const path = `${prefix}[${index}]`;
      if (child && typeof child === "object" && typeof (child as { name?: unknown }).name === "string" && "value" in (child as object)) {
        const named = child as { name: string; value: unknown };
        return [{ path: `${path}.value`, value: named.value, hint: named.name.replace(/[_-]+/g, " ") }];
      }
      return fieldPaths(child, path);
    });
  }
  if (!value || typeof value !== "object") return prefix ? [{ path: prefix, value, hint: "" }] : [];
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 && prefix) return [{ path: prefix, value, hint: "" }];
  return entries.flatMap(([key, child]) => fieldPaths(child, prefix ? `${prefix}.${key}` : key));
}

async function adapt(workflow: WorkflowFile, request: string, catalog: NodeExample[]): Promise<WorkflowFile> {
  const next = cloneWorkflow(workflow);
  const candidates = valueCandidates(request);
  if (candidates.length === 0) return next;
  const byType = new Map(catalog.map((node) => [node.type, node.displayName]));
  const fields = next.nodes.flatMap((node) => fieldPaths(node.parameters).map((field) => ({ node, ...field, label: `${byType.get(node.type) ?? node.name} ${field.hint || field.path.replace(/[._[\]]+/g, " ")}` })));
  if (fields.length === 0) return next;
  const vectors = await embedTexts([...candidates.map((item) => item.text), ...fields.map((field) => field.label)]);
  const candidateVectors = vectors.slice(0, candidates.length);
  const fieldVectors = vectors.slice(candidates.length);
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (!candidate) continue;
    const numeric = typeof candidate.value === "number";
    const schedule = Boolean(candidate.value && typeof candidate.value === "object" && "day" in (candidate.value as object));
    let best = { score: 0, field: undefined as (typeof fields)[number] | undefined };
    fieldVectors.forEach((vector, fieldIndex) => {
      const field = fields[fieldIndex];
      if (!field) return;
      if (numeric && typeof field.value !== "number") return;
      if (schedule && !field.node.type.endsWith("scheduleTrigger")) return;
      if (!numeric && !schedule && typeof field.value === "number") return;
      const score = cosine(candidateVectors[index] ?? [], vector);
      if (score > best.score) best = { score, field };
    });
    const floor = numeric || schedule ? 0.2 : 0.3;
    if (best.field && best.score >= floor) {
      applyCandidate(best.field.node, best.field.path, candidate);
      continue;
    }
    if (numeric) await fillCountInText(next, candidate.value as number, candidateVectors[index] ?? [], byType);
  }
  return next;
}

async function fillCountInText(workflow: WorkflowFile, count: number, vector: number[], byType: Map<string, string>) {
  const hits = workflow.nodes.flatMap((node) => {
    const raw = JSON.stringify(node.parameters);
    return [...raw.matchAll(/([A-Za-z_]*(?:limit|max|count|size|comments|results)[A-Za-z_]*)\s*[:=]\s*"?(\d{1,4})"?/gi)].map((match) => ({ node, key: match[1] ?? "", label: `${byType.get(node.type) ?? node.name} ${match[1]}` }));
  });
  if (hits.length === 0) return;
  const vectors = await embedTexts(hits.map((hit) => hit.label));
  const scored = vectors.map((item, index) => ({ hit: hits[index], score: cosine(vector, item) })).filter((item) => item.hit);
  scored.sort((a, b) => b.score - a.score);
  const comment = scored.find((item) => /comment/i.test(item.hit?.key ?? "") && item.score >= (scored[0]?.score ?? 0) - 0.12);
  const best = comment ?? scored[0];
  if (!best?.hit || best.score < 0.15) return;
  const raw = JSON.stringify(best.hit.node.parameters);
  const replaced = raw.replace(new RegExp(`(${best.hit.key}\\s*[:=]\\s*"?)\\d{1,4}`), `$1${count}`);
  try {
    best.hit.node.parameters = JSON.parse(replaced) as Record<string, unknown>;
  } catch {
    return;
  }
}

export function validateWorkflow(workflow: WorkflowFile): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) errors.push("The workflow has no steps.");
  if (!workflow.connections || typeof workflow.connections !== "object") errors.push("The workflow has no connections.");
  const names = new Set<string>();
  for (const node of workflow.nodes ?? []) {
    if (!node.name || !node.type) errors.push("A step is missing its name.");
    if (!Array.isArray(node.position) || node.position.length < 2) errors.push(`${node.name || "A step"} is missing its place on the canvas.`);
    if (!node.parameters || typeof node.parameters !== "object") errors.push(`${node.name || "A step"} is missing its settings.`);
    if (node.name) names.add(node.name);
  }
  for (const [from, outs] of Object.entries(workflow.connections ?? {})) {
    if (!names.has(from)) errors.push(`A connection starts at a missing step.`);
    for (const row of outs.main ?? []) {
      for (const link of row ?? []) {
        if (link?.node && !names.has(link.node)) errors.push(`A connection points at a missing step.`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function firstSentence(text: string): string {
  const clean = text.replace(/\bn8n\b/gi, "").replace(/^quick overview\s+/i, "").replace(/\s+/g, " ").trim();
  const cut = clean.split(/(?<=[.!])\s/)[0] ?? clean;
  return (cut || "This workflow does what you described.").slice(0, 180);
}

const PLUMBING = /(?:^n8n-nodes-base\.(?:manualTrigger|stickyNote|noOp|set|if|merge|code|function|functionItem|splitOut|splitInBatches|limit|filter|switch|aggregate|wait|itemLists|dateTime|html|crypto|xml|markdown|compression|spreadsheetFile|convertToFile|extractFromFile|removeDuplicates|sort|summarize|executeWorkflow|executeWorkflowTrigger|webhook|respondToWebhook|scheduleTrigger|cron)$)|(?:\.(?:outputParser\w*|memory\w*|embeddings\w*|textSplitter\w*|vectorStore\w*|lmChat\w*)$)/;
const GENERIC_NAME = /^(http request\d*|webhook\d*|ai agent\d*|openai chat model\d*|structured output parser\d*|sticky note.*|code\d*)$/i;

function plainLabel(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\s+tool$/i, "").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

export function humanSteps(workflow: WorkflowFile): string[] {
  const labels: string[] = [];
  for (const node of workflow.nodes) {
    if (PLUMBING.test(node.type) || GENERIC_NAME.test(node.name.trim())) continue;
    const raw = /n8n-nodes|[_A-Z]{4,}/.test(node.name) ? node.type.split(".").pop() ?? node.name : node.name;
    const label = plainLabel(raw);
    if (label && !labels.includes(label)) labels.push(label);
    if (labels.length === 6) break;
  }
  return labels;
}

export function appNames(workflow: WorkflowFile, catalog: NodeExample[]): string[] {
  const byType = new Map(catalog.map((node) => [node.type, node.displayName]));
  const names: string[] = [];
  for (const node of workflow.nodes) {
    if (PLUMBING.test(node.type) || node.type.endsWith("httpRequest") || node.type.endsWith(".agent")) continue;
    const raw = byType.get(node.type) || node.type.split(".").pop() || "App";
    const name = plainLabel(raw)
      .replace(/\s+Trigger$/i, "")
      .replace(/^Lm Chat /i, "")
      .replace("Open Ai", "OpenAI")
      .replace("You Tube", "YouTube");
    if (name && !names.includes(name)) names.push(name);
  }
  return names.slice(0, 4);
}

function replyFor(steps: string[]): string {
  if (steps.length === 0) return "I found a workflow you can use.";
  const spoken = steps.slice(0, 3).map((step) => (/[A-Z]/.test(step.slice(1)) ? step : `${step.charAt(0).toLowerCase()}${step.slice(1)}`));
  return `I found a workflow you can use. It will ${spoken.join(", then ")}.`;
}

export async function matchRequest(request: string, source: TemplateCorpus = loadCorpus()): Promise<{ reply: string; cards: TemplateCard[] }> {
  const text = request.replace(/\s+/g, " ").trim().slice(0, 500);
  const clauses = clausesOf(text);
  const vectors = await embedTexts([text, ...clauses]);
  const ranked = rankTemplates(vectors[0] ?? [], vectors.slice(1), source.templates, source.nodeCatalog).slice(0, 3);
  const cards: TemplateCard[] = [];
  for (const item of ranked) {
    const composed = compose(item.template.workflow, vectors.slice(1), source.nodeCatalog, item.template.embedding);
    const workflow = await adapt(composed, text, source.nodeCatalog);
    const check = validateWorkflow(workflow);
    if (!check.ok) continue;
    const steps = humanSteps(workflow);
    cards.push({
      id: item.template.id,
      name: item.template.name,
      summary: firstSentence(item.template.description),
      steps,
      apps: appNames(workflow, source.nodeCatalog),
      source: item.template.source,
      license: item.template.license,
      workflow: { ...workflow, name: item.template.name },
    });
  }
  return { reply: replyFor(cards[0]?.steps ?? []), cards };
}

export function importInstructions(): string[] {
  return [
    "In n8n, open the menu and choose Import from File.",
    "Pick the file you downloaded, or paste the copied workflow.",
    "Connect your accounts where n8n asks, then turn it on.",
  ];
}
