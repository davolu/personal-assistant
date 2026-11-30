import { mkdir, writeFile } from "node:fs/promises";
import { embedTexts, EMBED_MODEL } from "../src/lib/n8n-embed";

const SEARCHES = [
  "gmail",
  "google sheets",
  "youtube",
  "youtube comments",
  "instagram",
  "instagram captions",
  "google docs",
  "slack",
  "notion",
  "calendar",
  "invoice",
  "email",
  "summarize",
  "telegram",
  "airtable",
  "github",
  "rss",
  "whatsapp",
  "google drive",
  "gmail invoice",
  "youtube comments google sheets",
  "instagram graph",
  "save to google docs",
  "summarize google docs",
];

const CORE = new Set([
  "n8n-nodes-base.manualTrigger",
  "n8n-nodes-base.stickyNote",
  "n8n-nodes-base.noOp",
]);

type RawNode = {
  name?: string;
  type?: string;
  typeVersion?: number;
  position?: number[];
  parameters?: Record<string, unknown>;
  credentials?: Record<string, { id?: string; name?: string }>;
};

const seen = new Map<number, { id: number; name: string; description: string }>();

async function search(query: string) {
  const url = new URL("https://api.n8n.io/templates/search");
  url.searchParams.set("search", query);
  url.searchParams.set("rows", "6");
  const response = await fetch(url);
  if (!response.ok) return;
  const data = (await response.json()) as { workflows?: { id: number; name: string; description?: string }[] };
  for (const item of data.workflows ?? []) {
    if (!seen.has(item.id)) seen.set(item.id, { id: item.id, name: item.name, description: item.description ?? "" });
  }
}

function plain(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_`>|]/g, " ")
    .replace(/\[(.*?)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 700);
}

function placeholderCredentials(credentials: RawNode["credentials"]) {
  if (!credentials) return undefined;
  const next: Record<string, { id: string; name: string }> = {};
  for (const [key, value] of Object.entries(credentials)) {
    next[key] = { id: "", name: value?.name?.trim() || "Connect this in n8n" };
  }
  return next;
}

function slimNode(node: RawNode) {
  const credentials = placeholderCredentials(node.credentials);
  return {
    name: node.name ?? "Step",
    type: node.type ?? "",
    typeVersion: node.typeVersion ?? 1,
    position: Array.isArray(node.position) ? node.position.slice(0, 2) : [0, 0],
    parameters: node.parameters ?? {},
    ...(credentials ? { credentials } : {}),
  };
}

function displayName(type: string): string {
  const tail = type.split(".").pop() ?? type;
  return tail
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function main() {
  for (const query of SEARCHES) await search(query);
  console.log("found", seen.size);
  const templates = [];
  const examples = new Map<string, { type: string; displayName: string; text: string; example: ReturnType<typeof slimNode> }>();
  for (const item of seen.values()) {
    const response = await fetch(`https://api.n8n.io/templates/workflows/${item.id}`);
    if (!response.ok) continue;
    const payload = (await response.json()) as { workflow?: { description?: string; workflow?: { nodes?: RawNode[]; connections?: unknown; settings?: unknown; meta?: unknown } } };
    const inner = payload.workflow?.workflow;
    const nodes = (inner?.nodes ?? []).filter((node) => node.type && node.name).map(slimNode);
    if (nodes.length === 0 || !inner?.connections) continue;
    const description = plain(payload.workflow?.description || item.description || item.name);
    const apps = nodes.filter((node) => !CORE.has(node.type));
    for (const node of apps) {
      if (examples.has(node.type)) continue;
      examples.set(node.type, { type: node.type, displayName: displayName(node.type), text: `${displayName(node.type)} ${node.type}`, example: node });
    }
    templates.push({
      id: item.id,
      name: item.name,
      description,
      source: `https://n8n.io/workflows/${item.id}`,
      license: "Community workflow template published on n8n.io for people to import into their own n8n. The n8n application itself is not included.",
      nodes: nodes.map((node) => ({ name: node.name, type: node.type, displayName: displayName(node.type) })),
      workflow: { name: item.name, nodes, connections: inner.connections, settings: inner.settings ?? { executionOrder: "v1" } },
    });
    process.stdout.write(".");
  }
  console.log("\nkept", templates.length, "types", examples.size);
  const templateTexts = templates.map((item) => `${item.name}. ${item.description}. Steps: ${item.nodes.map((node) => node.displayName).join(", ")}`);
  const typeTexts = [...examples.values()].map((item) => item.text);
  const [templateVectors, typeVectors] = [await embedTexts(templateTexts), await embedTexts(typeTexts)];
  const nodeCatalog = [...examples.values()].map((item, index) => ({ ...item, embedding: typeVectors[index] }));
  const withVectors = templates.map((item, index) => ({ ...item, embedding: templateVectors[index] }));
  await mkdir("src/data", { recursive: true });
  await writeFile("src/data/n8n-templates.json", JSON.stringify({ model: EMBED_MODEL, fetchedAt: new Date().toISOString(), templates: withVectors, nodeCatalog }));
  console.log("wrote", withVectors.length);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
