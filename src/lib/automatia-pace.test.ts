import assert from "node:assert/strict";
import { test } from "node:test";
import { chatFrames, type ChatLogEntry } from "./automatia";
import { acceptStep, applyPace, beginBridge, choiceNeedsFromPlan, clauseLine, friendlyReply, initialPace, nextTokenEnd, noteConnection, paceForLog, presentationAt, PRELUDE_MS, revealAt, settlePace, singularName, splitClauses, stepHeadline, tickBridge, tickPace, WORD_MS } from "./automatia-guide";
import { planConnect } from "./connect-flow";

const PROMPT = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";

test("a summary request names the captions, not the word last", () => {
  const request = "Summarise my last 5 Instagram captions into a new Google Doc";
  const steps = [
    { id: "s1", kind: "action", tool: "INSTAGRAM_GET_IG_USER_MEDIA", title: "Get posts", app: { name: "Instagram", slug: "instagram" } },
    { id: "s2", kind: "action", tool: "UTILITY_SUMMARISE", title: "Summarise", app: { name: "Summarise", slug: "utility" } },
    { id: "s3", kind: "action", tool: "GOOGLEDOCS_CREATE_DOCUMENT", title: "Create document", app: { name: "Google Docs", slug: "googledocs" } },
  ];
  const reply = friendlyReply({ request, steps });
  assert.doesNotMatch(reply, /putting the captions in a new Instagram|putting the last/i);
  assert.match(reply, /getting your last 5 captions/i);
  assert.match(reply, /summarise your captions/i);
  assert.match(reply, /summary in a new Google Doc/i);
  assert.equal(stepHeadline(steps[0]!, request, 0, steps), "1. Get your last 5 Instagram captions");
  assert.equal(stepHeadline(steps[1]!, request, 1, steps), "2. Summarise the captions");
  assert.equal(stepHeadline(steps[2]!, request, 2, steps), "3. Create a new Google Doc with the summary");
  assert.doesNotMatch(stepHeadline(steps[0]!, request, 0, steps), /Create a new Instagram/);
  const needs = choiceNeedsFromPlan({ request, steps: steps.map((step) => ({ ...step, depends_on: [], args: {}, missing: [] })), links: [], status: "ready", assumptions: [], risks: [], ui: [] } as never);
  assert.equal(needs[1]?.apps[0]?.builtIn, true);
  assert.equal(needs.length, 3);
});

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

test("a new message is not fully on screen at the start", () => {
  const reply = "I'll summarise your captions, then I'll put the summary in a document.";
  const start = presentationAt(reply, 3, 0);
  assert.equal(start.text, "");
  assert.notEqual(start.text, reply);
  assert.equal(start.dots, true);
  assert.equal(start.cards, 0);
  const mid = presentationAt(reply, 3, PRELUDE_MS + WORD_MS * 4);
  assert.ok(mid.text.length > 0);
  assert.ok(mid.text.length < reply.length);
  assert.equal(mid.cards, 0);
  const done = presentationAt(reply, 3, PRELUDE_MS + reply.length * WORD_MS + WORD_MS * 4);
  assert.equal(done.text, reply);
  assert.equal(done.cards, 1);
  assert.equal(presentationAt(reply, 3, 0, true).text, reply);
});

test("a new reply is partial at intermediate times and a restored one is whole", () => {
  const reply = "Oh nice, I'll grab the captions, then I'll save them.";
  const steps = [
    { id: "s1", text: "grab the captions", apps: [{ slug: "instagram", name: "Instagram" }] },
    { id: "s2", text: "save them", apps: [{ slug: "googledocs", name: "Google Docs" }] },
  ];
  const freshLog = [
    { id: "user-1", type: "user", text: "Save my captions" },
    { id: "opening", type: "assistant", text: "" },
  ];
  assert.ok(WORD_MS >= 25 && WORD_MS <= 40);
  const fresh = paceForLog(reply, steps, freshLog);
  assert.equal(fresh.shown, 0);
  assert.equal(fresh.visible, 0);
  const first = revealAt(reply, WORD_MS);
  const mid = revealAt(reply, WORD_MS * 4, { reducedMotion: false });
  assert.equal(first, "Oh");
  assert.ok(mid.startsWith("Oh "));
  assert.ok(mid.length > first.length);
  assert.ok(mid.length < reply.length);
  assert.ok(reply.startsWith(mid));
  assert.equal(revealAt(reply, WORD_MS, { reducedMotion: true }), reply);
  let state = fresh;
  for (let tick = 0; tick < 3; tick += 1) state = tickPace(state);
  const partial = applyPace(freshLog, state);
  const opening = partial.find((entry) => entry.id === "opening");
  assert.equal(opening?.text, reply.slice(0, state.shown));
  assert.ok((opening?.text?.length ?? 0) > 0);
  assert.ok((opening?.text?.length ?? 0) < reply.length);
  assert.equal(partial.some((entry) => entry.type === "choices"), false);
  while (state.shown < state.reply.length) state = tickPace(state);
  assert.equal(state.visible, 1);
  const finished = applyPace(freshLog, state);
  assert.equal(finished.find((entry) => entry.id === "opening")?.text, reply);
  assert.equal(finished.some((entry) => entry.id === "choice-s1"), true);
  assert.equal(finished.some((entry) => entry.id === "choice-s2"), false);
  const restored = paceForLog(reply, steps, [{ id: "opening", type: "assistant", text: reply }]);
  assert.equal(restored.shown, reply.length);
  const restoredLog = applyPace([{ id: "opening", type: "assistant", text: reply }], restored);
  assert.equal(restoredLog.find((entry) => entry.id === "opening")?.text, reply);
});

test("a finished connection marks the card and does not reveal the next one yet", () => {
  const steps = [
    { id: "s1", text: "1. Get your captions", apps: [{ slug: "instagram", name: "Instagram", connected: false }] },
    { id: "s2", text: "2. Create a new Google Doc with the summary", apps: [{ slug: "googledocs", name: "Google Docs", connected: false }] },
  ];
  let state = initialPace("Hello there.", steps);
  while (state.shown < state.reply.length) state = tickPace(state);
  state = { ...state, visible: 1 };
  state = noteConnection(state, [{ slug: "instagram", name: "Instagram" }]);
  assert.equal(state.steps[0]?.apps[0]?.connected, true);
  assert.equal(state.visible, 1);
  assert.equal(state.summary, false);
  state = beginBridge(state);
  assert.equal(state.bridging, true);
  assert.equal(state.visible, 1);
  while (state.bridging) state = tickBridge(state);
  assert.equal(state.visible, 2);
  const frames = applyPace([{ id: "opening", type: "assistant", text: "" }], state);
  assert.equal(frames.filter((entry) => entry.type === "choices").length, 2);
  assert.equal(frames.filter((entry) => entry.id === "opening").length, 1);
  assert.equal(singularName("Google Docs"), "Google Doc");
  assert.equal(nextTokenEnd("Oh nice there", 0), 2);
  const reduced = tickPace(initialPace("One two three", steps), { reducedMotion: true });
  assert.equal(reduced.shown, "One two three".length);
});

test("a signed-in saved chat still accepts Looks good when the reply id is not opening", () => {
  const reply = "I'll grab the captions, then I'll save them.";
  const steps = [
    { id: "s1", text: "1. Get your last 5 Instagram captions", apps: [{ slug: "instagram", name: "Instagram", connected: true }] },
    { id: "s2", text: "2. Summarise the captions", apps: [{ slug: "utility", name: "Summarise", builtIn: true }] },
  ];
  const saved: ChatLogEntry[] = [
    { id: "user-1", type: "user", text: "Summarise my last 5 Instagram captions into a new Google Doc" },
    { id: "assistant-9", type: "assistant", text: reply },
    { id: "choice-s1", type: "choices", needs: [steps[0]!] },
  ];
  const state = paceForLog(reply, steps, saved);
  assert.equal(state.instant, true);
  assert.equal(state.visible, 1);
  assert.equal(state.shown, reply.length);
  const accepted = acceptStep(state, "s1");
  assert.equal(accepted.ok, true);
  assert.equal(accepted.state.bridging, true);
  assert.equal(accepted.state.steps[0]?.picked, "instagram");
  let typing = accepted.state;
  while (typing.bridging) typing = tickBridge(typing);
  const moved = applyPace(saved, typing);
  assert.match(moved.find((entry) => entry.id === "bridge-s2")?.text ?? "", /^Next, Summarise/);
  assert.equal(moved.some((entry) => entry.id === "choice-s2"), true);
  assert.equal(acceptStep(state, "missing-step").ok, false);
  const failed = chatFrames(saved, null, false, { cardError: "I couldn't move past that step." });
  assert.equal(failed.some((frame) => frame.type === "error" && frame.retry === true), true);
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
