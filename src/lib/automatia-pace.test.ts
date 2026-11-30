import assert from "node:assert/strict";
import { test } from "node:test";
import { clauseLine, initialPace, settlePace, splitClauses, tickPace } from "./automatia-guide";
import { planConnect } from "./connect-flow";

const PROMPT = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";

test("a trigger plus five actions keep their own words", () => {
  const clauses = splitClauses(PROMPT);
  assert.equal(clauses.length, 6);
  assert.equal(clauses[0]?.trigger, true);
  assert.equal(clauses.filter((clause) => !clause.trigger).length, 5);
  const lines = clauses.map(clauseLine);
  assert.match(lines[0] ?? "", /^This will run whenever a new email arrives in Gmail/);
  assert.match(lines[1] ?? "", /save the details as a new row in Google Sheets/);
  assert.match(lines[2] ?? "", /create a task in Asana/);
  assert.match(lines[3] ?? "", /add a card to Trello/);
  assert.match(lines[4] ?? "", /post a message to the #finance channel on Slack/);
  assert.match(lines[5] ?? "", /create an event in Google Calendar/);
  assert.equal(lines.some((line) => /putting the whenever/i.test(line)), false);
});

test("steps appear one at a time and run waits until the end", () => {
  const steps = splitClauses(PROMPT).map((clause, index) => ({ id: `s${index}`, text: clauseLine(clause), apps: [{ slug: "app", name: "App", connected: false }] }));
  let state = initialPace("Oh nice, I'll take this one piece at a time.", steps);
  assert.equal(state.visible, 0);
  assert.equal(state.summary, false);
  while (state.shown < state.reply.length) state = tickPace(state, 12);
  assert.equal(state.visible, 1);
  assert.equal(state.summary, false);
  for (let index = 0; index < steps.length; index += 1) state = settlePace(state, `s${index}`);
  assert.equal(state.visible, steps.length);
  assert.equal(state.summary, true);
});

test("a signed-out connect click does not open a blank tab", () => {
  const signedOut = planConnect({ signedOut: true, status: 0, slug: "gmail" });
  assert.equal(signedOut.openBlank, false);
  assert.match(signedOut.signIn ?? "", /\/signin\?next=/);
  const failed = planConnect({ signedOut: false, status: 401, slug: "gmail" });
  assert.equal(failed.closeBlank, true);
  assert.match(failed.signIn ?? "", /connect%3Dgmail|connect=gmail/);
  const ok = planConnect({ signedOut: false, status: 200, url: "https://connect.composio.dev/link", slug: "gmail" });
  assert.equal(ok.navigate, "https://connect.composio.dev/link");
  assert.equal(ok.closeBlank, false);
  const broken = planConnect({ signedOut: false, status: 502, slug: "gmail" });
  assert.equal(broken.closeBlank, true);
  assert.equal(broken.retry, true);
});
