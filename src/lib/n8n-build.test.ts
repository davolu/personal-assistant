import assert from "node:assert/strict";
import test from "node:test";
import { buildWorkflow } from "./n8n-build";
import { validateWorkflow } from "./n8n-workflow";

const GMAIL = "find emails with invoices in Gmail and add them to a Google Sheet";
const YOUTUBE = "get comments from my latest YouTube video into a Google Sheet";
const INSTAGRAM = "read my last 5 Instagram posts, summarise the captions and save to a new Google Doc";

function typesOf(workflow: { nodes: { type: string }[] }): string[] {
  return workflow.nodes.map((node) => node.type);
}

test("invoice emails become a Gmail read and a spreadsheet row", async () => {
  const built = await buildWorkflow(GMAIL);
  assert.ok(built);
  const types = typesOf(built.workflow);
  assert.ok(types.includes("n8n-nodes-base.gmail"));
  assert.ok(types.includes("n8n-nodes-base.googleSheets"));
  assert.deepEqual(types.filter((type) => !["n8n-nodes-base.manualTrigger", "n8n-nodes-base.gmail", "n8n-nodes-base.googleSheets"].includes(type)), []);
  assert.match(JSON.stringify(built.workflow), /invoice/i);
  assert.equal(validateWorkflow(built.workflow).ok, true);
  assert.doesNotMatch(built.reply, /n8n-nodes|httpRequest|gmailOAuth/i);
});

test("latest YouTube comments land in a spreadsheet", async () => {
  const built = await buildWorkflow(YOUTUBE);
  assert.ok(built);
  const types = typesOf(built.workflow);
  assert.ok(types.includes("n8n-nodes-base.youTube"));
  assert.ok(types.includes("n8n-nodes-base.googleSheets"));
  assert.ok(types.includes("n8n-nodes-base.httpRequest"));
  assert.match(JSON.stringify(built.workflow), /youtube\.com|googleapis\.com\/youtube/i);
  assert.equal(types.includes("n8n-nodes-base.gmail"), false);
  assert.equal(validateWorkflow(built.workflow).ok, true);
  assert.match(JSON.stringify(built.workflow), /\$json\.id/);
});

test("Instagram captions are summarised into a new document", async () => {
  const built = await buildWorkflow(INSTAGRAM);
  assert.ok(built);
  const types = typesOf(built.workflow);
  assert.ok(types.includes("n8n-nodes-base.facebookGraphApi"));
  assert.ok(types.includes("n8n-nodes-base.code"));
  assert.ok(types.includes("n8n-nodes-base.googleDocs"));
  assert.equal(types.includes("n8n-nodes-base.gmail"), false);
  assert.equal(types.includes("n8n-nodes-base.youTube"), false);
  assert.match(JSON.stringify(built.workflow), /"5"/);
  assert.match(JSON.stringify(built.workflow), /caption/);
  assert.match(JSON.stringify(built.workflow), /summary/);
  assert.equal(validateWorkflow(built.workflow).ok, true);
  assert.equal(built.apps.includes("Workday"), false);
});

test("a Monday morning request is a schedule, not an extra app", async () => {
  const built = await buildWorkflow("Every Monday at 9am, save new Gmail messages to a Google Sheet");
  assert.ok(built);
  const schedule = built.workflow.nodes.find((node) => node.type === "n8n-nodes-base.scheduleTrigger");
  assert.ok(schedule);
  assert.match(JSON.stringify(schedule.parameters), /"triggerAtHour":9/);
  assert.match(JSON.stringify(schedule.parameters), /"triggerAtDay":\[1\]/);
  const types = typesOf(built.workflow);
  assert.ok(types.includes("n8n-nodes-base.gmail"));
  assert.ok(types.includes("n8n-nodes-base.googleSheets"));
});

test("keeping the same steps does not add another app", async () => {
  const built = await buildWorkflow(INSTAGRAM, ["Read the posts", "Summarise the text", "Create a new document"]);
  assert.ok(built);
  const types = typesOf(built.workflow);
  assert.deepEqual(types.filter((type) => !["n8n-nodes-base.manualTrigger", "n8n-nodes-base.facebookGraphApi", "n8n-nodes-base.code", "n8n-nodes-base.googleDocs"].includes(type)), []);
  assert.equal(types.filter((type) => type === "n8n-nodes-base.code").length, 1);
  assert.doesNotMatch(built.reply, /tag/i);
});

test("editing the steps drops a step that was removed", async () => {
  const built = await buildWorkflow(INSTAGRAM, ["Read the posts", "Summarise the captions"]);
  assert.ok(built);
  const types = typesOf(built.workflow);
  assert.equal(types.includes("n8n-nodes-base.googleDocs"), false);
  assert.ok(types.includes("n8n-nodes-base.facebookGraphApi"));
  assert.ok(types.includes("n8n-nodes-base.code"));
});
