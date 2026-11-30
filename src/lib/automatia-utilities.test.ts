import assert from "node:assert/strict";
import { test } from "node:test";
import { runLiveSteps, type CatalogTool } from "./automatia-live";
import { localEmbedder, rankByEmbedding, runUtilityTool, utilityCatalog, weaveUtilityPlan } from "./automatia-utilities";

const REQUEST = "check my instagram post and summarise it to a google Docs";

const instagram: CatalogTool = {
  slug: "INSTAGRAM_GET_IG_USER_MEDIA",
  description: "Get the recent posts, including each caption.",
  inputs: [],
  outputs: [{ name: "caption", description: "The caption text of the post", required: false }],
};

const listDocs: CatalogTool = {
  slug: "GOOGLEDOCS_LIST_DOCUMENTS",
  description: "List the documents in the account and say how many there are.",
  inputs: [{ name: "query", description: "Optional search", required: false }],
  outputs: [{ name: "documents", description: "The matching documents", required: false }],
};

const createDoc: CatalogTool = {
  slug: "GOOGLEDOCS_CREATE_DOCUMENT",
  description: "Create a new document and write the text into its body.",
  inputs: [
    { name: "title", description: "The document title", required: false },
    { name: "body", description: "The text to put in the document body", required: true },
  ],
  outputs: [
    { name: "document_id", description: "The new document id", required: false },
    { name: "body", description: "The text now in the document", required: false },
  ],
};

const CAPTIONS = "The market was quiet today. We sold out of the blue cups by noon. Come back Friday for the new glaze.";

test("a summary tool outranks a document list, and captions land in the document", async () => {
  const ranked = await rankByEmbedding(REQUEST, [...utilityCatalog(), listDocs, createDoc], localEmbedder);
  assert.equal(ranked[0]?.tool.slug, "UTILITY_SUMMARISE");
  const woven = await weaveUtilityPlan(
    {
      request: REQUEST,
      steps: [
        { id: "s1", kind: "action", tool: instagram.slug, title: "Get posts", app: { name: "Instagram", slug: "instagram" }, depends_on: [], args: {}, missing: [] },
        { id: "s2", kind: "action", tool: listDocs.slug, title: "List documents", app: { name: "Google Docs", slug: "googledocs" }, depends_on: ["s1"], args: {}, missing: [] },
      ],
    },
    REQUEST,
    { instagram: [instagram], googledocs: [listDocs, createDoc] },
    localEmbedder,
  );
  const steps = (woven as { steps: { id: string; tool: string; title?: string; args: Record<string, { value?: string }> }[] }).steps;
  assert.deepEqual(steps.map((step) => step.tool), [instagram.slug, "UTILITY_SUMMARISE", createDoc.slug]);
  assert.match(steps[1]?.title ?? "", /I'll summarise your captions/);
  assert.equal(steps[1]?.args.text?.value, "{{s1.caption}}");
  assert.equal(steps[2]?.args.body?.value, "{{u1.summary}}");

  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const events: { type: string; status?: string; text?: string }[] = [];
  await runLiveSteps(
    steps.map((step, index) => ({
      id: step.id,
      tool: step.tool,
      title: step.title ?? "",
      text: step.title ?? "",
      appName: index === 0 ? "Instagram" : index === 2 ? "Google Docs" : "Summarise",
      appSlug: index === 2 ? "googledocs" : "utility",
      writes: index === 2,
      risky: false,
      requiresApproval: index === 2,
      args: Object.fromEntries(Object.entries(step.args).map(([key, field]) => [key, field.value ?? ""])),
    })),
    async (tool, args) => {
      if (tool === "UTILITY_SUMMARISE") return runUtilityTool(tool, args);
      calls.push({ tool, args });
      if (tool === instagram.slug) return { ok: true, data: { items: [{ caption: CAPTIONS }] } };
      return { ok: true, data: { document_id: "doc_1", body: args.body } };
    },
    (event) => events.push(event),
    { request: REQUEST },
  );
  assert.equal(calls[0]?.tool, instagram.slug);
  const summary = calls.find((call) => call.tool === createDoc.slug);
  assert.ok(summary);
  assert.equal(typeof summary.args.body, "string");
  assert.match(String(summary.args.body), /blue cups|Friday|glaze/);
  assert.equal(events.some((event) => event.type === "done"), true);
  assert.equal(events.some((event) => event.text === "I found 10 in Google Docs."), false);
});

test("an empty document is not called done", async () => {
  const events: { type: string; status?: string; text?: string }[] = [];
  let tries = 0;
  await runLiveSteps(
    [
      {
        id: "s1",
        tool: "GOOGLEDOCS_CREATE_DOCUMENT",
        title: "I'll put the text in.",
        text: "",
        appName: "Google Docs",
        appSlug: "googledocs",
        writes: true,
        risky: false,
        requiresApproval: true,
        args: { body: CAPTIONS },
      },
    ],
    async () => {
      tries += 1;
      return { ok: true, data: { document_id: "doc_1", body: "" } };
    },
    (event) => events.push(event),
  );
  assert.equal(tries, 2);
  assert.equal(events.some((event) => event.type === "done"), false);
  assert.equal(events.some((event) => event.status === "failed" && event.text === "That came back empty. Nothing was saved."), true);
});

test("tags, repeats, and a count stay on the utility handlers", async () => {
  const tagged = await runUtilityTool("UTILITY_CLASSIFY", { text: "The kiln cooled overnight.", labels: ["shipping", "studio"] });
  assert.equal(tagged.ok, true);
  const deduped = await runUtilityTool("UTILITY_DEDUPE", { text: "Same line\nSame line\nAnother line" });
  assert.equal(deduped.ok && deduped.data && typeof deduped.data === "object" && "text" in deduped.data ? deduped.data.text : "", "Same line\nAnother line");
  const counted = await runUtilityTool("UTILITY_COUNT", { text: "one\ntwo\nthree" });
  assert.equal(counted.ok && counted.data && typeof counted.data === "object" && "count" in counted.data ? counted.data.count : 0, 3);
});
