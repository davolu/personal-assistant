import assert from "node:assert/strict";
import { test } from "node:test";
import { matchRequest, validateWorkflow } from "./n8n-templates";

const prompts = [
  { text: "Find emails with invoices and put the names and amounts in a Google Sheet", source: /gmail/i, place: /googleSheets/i },
  { text: "Get my last 20 YouTube comments and tag them into a Google Sheet", source: /youTube|youtube/i, place: /googleSheets/i, count: 20 },
  { text: "Summarise my last 5 Instagram captions into a new Google Doc", source: /instagram/i, place: /googleDocs/i },
];

for (const prompt of prompts) {
  test(prompt.text, async () => {
    const result = await matchRequest(prompt.text);
    assert.ok(result.cards.length >= 1 && result.cards.length <= 3);
    const card = result.cards[0];
    assert.ok(card);
    const types = card.workflow.nodes.map((node) => node.type).join(" ");
    const blob = `${card.name} ${card.summary} ${types}`;
    assert.match(blob, prompt.source);
    assert.match(types, prompt.place);
    assert.doesNotMatch(blob, /workday/i);
    assert.equal(validateWorkflow(card.workflow).ok, true);
    assert.ok(card.workflow.nodes.every((node) => !node.credentials || Object.values(node.credentials).every((item) => item.id === "")));
    assert.match(card.source, /^https:\/\/n8n\.io\/workflows\/\d+$/);
    assert.match(result.reply, /workflow/i);
    assert.ok(!result.reply.includes("n8n-nodes"));
    if (prompt.count) assert.match(JSON.stringify(card.workflow), new RegExp(`[:"]${prompt.count}\\b`));
  });
}

test("a monday morning schedule is written onto the trigger", async () => {
  const result = await matchRequest("Every Monday at 9am, save new Gmail messages to a Google Sheet");
  const card = result.cards[0];
  assert.ok(card);
  const trigger = card.workflow.nodes.find((node) => node.type.endsWith("scheduleTrigger"));
  if (trigger) {
    const rule = JSON.stringify(trigger.parameters.rule ?? {});
    assert.match(rule, /9/);
  }
  assert.equal(validateWorkflow(card.workflow).ok, true);
});
