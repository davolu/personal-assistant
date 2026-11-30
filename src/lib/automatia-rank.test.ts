import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantOpening, asPlan, publicHelp } from "./automatia";
import { adjustPlannedTools, chooseProducer, preferTool, producerServesRequest, type CatalogField, type CatalogTool } from "./automatia-live";

const REQUEST = "Get my latest Instagram posts and save the captions to a Google Doc";

test("the real toolkit catalog ranks a document the request can fill above one that needs a source id", async () => {
  const docs = parseCatalog(await readCatalog("https://docs.composio.dev/toolkits/googledocs.md"));
  const instagram = parseCatalog(await readCatalog("https://docs.composio.dev/toolkits/instagram.md"));
  assert.ok(docs.some((tool) => tool.slug === "GOOGLEDOCS_COPY_DOCUMENT"));
  assert.ok(docs.some((tool) => tool.slug === "GOOGLEDOCS_CREATE_DOCUMENT"));
  const chosen = preferTool(REQUEST, docs, "GOOGLEDOCS_COPY_DOCUMENT");
  assert.ok(chosen, "a create tool should outrank a copy that still needs a source id");
  assert.match(chosen.slug, /^GOOGLEDOCS_CREATE_DOCUMENT/);
  assert.ok(chosen.inputs.some((field) => field.name !== "title" && /text|markdown|content|body/.test(field.name)), chosen.slug);
  const media = instagram.find((tool) => tool.slug === "INSTAGRAM_GET_IG_MEDIA");
  const missing = media?.inputs.find((field) => field.name === "ig_media_id");
  assert.ok(missing?.description);
  const producer = chooseProducer(instagram, { name: missing.name, description: missing.description });
  assert.equal(producer?.slug, "INSTAGRAM_GET_IG_USER_MEDIA");
  assert.equal(producer ? producerServesRequest(producer, REQUEST) : false, true);
  const adjusted = adjustPlannedTools(
    {
      request: REQUEST,
      steps: [
        { id: "s1", kind: "action", tool: "INSTAGRAM_GET_IG_MEDIA", title: "Get ig media", app: { name: "Instagram", slug: "instagram" }, depends_on: [], args: {}, missing: ["ig_media_id"] },
        { id: "s2", kind: "action", tool: "GOOGLEDOCS_COPY_DOCUMENT", title: "Copy Google Document", app: { name: "Google Docs", slug: "googledocs" }, depends_on: ["s1"], args: {}, missing: ["document_id"] },
      ],
      ui: [
        { type: "summary", text: "2 actions", trigger_count: 0, action_count: 2, complete: false, steps: [
          { step_id: "s1", kind: "action", title: "Get ig media", app: { name: "Instagram" } },
          { step_id: "s2", kind: "action", title: "Copy Google Document", app: { name: "Google Docs" } },
        ] },
        { type: "question", id: "s1.ig_media_id", step_id: "s1", field: "ig_media_id", kind: "text", label: "Which ig media?", help: missing.description, active: true, options: [] },
      ],
    },
    REQUEST,
    { instagram, googledocs: docs },
  );
  const plan = asPlan(adjusted);
  assert.ok(plan);
  assert.match(plan.steps[1]?.tool ?? "", /^GOOGLEDOCS_CREATE_DOCUMENT/);
  assert.equal(plan.ui.some((piece) => piece.type === "question"), false);
  assert.doesNotMatch(assistantOpening(plan), /copy/i);
  assert.equal(publicHelp(missing.description), null);
});

async function readCatalog(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  assert.equal(response.ok, true);
  return response.text();
}

function parseCatalog(markdown: string): CatalogTool[] {
  return markdown.split("\n### ").slice(1).flatMap((part) => {
    const slug = part.match(/\*\*Slug:\*\*\s*`([A-Z0-9_]+)`/)?.[1];
    if (!slug) return [];
    const description = part.split("#### Input")[0]?.split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim() ?? "";
    return [{ slug, description, inputs: table(part, "#### Input Parameters"), outputs: table(part, "#### Output") }];
  });
}

function table(part: string, heading: string): CatalogField[] {
  const start = part.indexOf(heading);
  if (start < 0) return [];
  const block = part.slice(start).split("\n#### ")[0] ?? "";
  return block.split("\n").flatMap((line) => {
    const cells = line.split("|").map((cell) => cell.trim()).filter(Boolean);
    if (cells.length < 4 || cells[0] === "Parameter" || cells[0].startsWith("---")) return [];
    return [{ name: cells[0].replace(/`/g, "").toLowerCase(), description: cells[3] ?? "", required: /^yes$/i.test(cells[2] ?? "") }];
  });
}
