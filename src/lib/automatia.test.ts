import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { appBarTitle, isAppPath } from "../components/app-routes";
import {
  approvalLabel,
  asPlan,
  asSwapList,
  connectorLabel,
  dependencyIds,
  formatArgValue,
  isFilledIn,
  isOffer,
  paramLabel,
  planningLine,
  prefersSuggest,
  sessionExpired,
  upstreamCall,
  type Step,
} from "./automatia";

const INVOICE = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";
const VAGUE = "an assistant that can plan a week of social media posts, write the captions, generate matching images and schedule them across my accounts";

test("concrete requests use /plan and vague ones use /suggest", () => {
  assert.equal(prefersSuggest(INVOICE), false);
  assert.equal(prefersSuggest(VAGUE), true);
  assert.equal(prefersSuggest("help me stay on top of work"), true);
  assert.equal(prefersSuggest("Send an email to ada@example.com with the subject Hello"), false);
});

test("plan and suggest bodies stay dry-run and schema-free", () => {
  const plan = upstreamCall({ action: "plan", text: "  Save the invoice.  " });
  assert.deepEqual(plan, { path: "/plan", body: { text: "Save the invoice.", suggest_workflow: true, include_schema: false } });
  const suggest = upstreamCall({ action: "suggest", text: VAGUE });
  assert.deepEqual(suggest, { path: "/suggest", body: { text: VAGUE, include_schema: false } });
  assert.deepEqual(upstreamCall({ action: "plan", text: "   " }), { error: "Describe the automation in plain language." });
  assert.equal("error" in upstreamCall({ action: "plan", text: "x".repeat(4001) }), true);
});

test("swap and workflow bodies only forward the fields the planner accepts", () => {
  const listed = upstreamCall({ action: "swap", session_id: "abc", step: "s2" });
  assert.deepEqual(listed, { path: "/swap", body: { session_id: "abc", step: "s2", include_schema: false } });
  const expired = upstreamCall({ action: "swap", step: "s2", tool: "SLACK_SEND_MESSAGE", text: "post it" });
  assert.deepEqual(expired, { path: "/swap", body: { step: "s2", tool: "SLACK_SEND_MESSAGE", text: "post it", include_schema: false } });
  assert.equal("error" in upstreamCall({ action: "swap", step: "s2" }), true);
  const accept = upstreamCall({ action: "workflow", session_id: "abc", workflow_action: "accept" });
  assert.deepEqual(accept, { path: "/workflow", body: { session_id: "abc", action: "accept", include_schema: false } });
  const remove = upstreamCall({ action: "workflow", session_id: "abc", workflow_action: "remove", index: 1 });
  assert.deepEqual(remove, { path: "/workflow", body: { session_id: "abc", action: "remove", index: 1, include_schema: false } });
  assert.equal("error" in upstreamCall({ action: "workflow", session_id: "abc", workflow_action: "remove" }), true);
  assert.equal("error" in upstreamCall({ action: "nope" }), true);
});

test("a plan response becomes cards and an offer stays an offer", () => {
  const cards = asPlan({
    session_id: "s",
    pending: "cards",
    dry_run: true,
    steps: [{ id: "s1", depends_on: [], tool: "GMAIL_SEND_EMAIL", title: "Send Email", app: { name: "Gmail" }, args: { subject: { value: "Hello", auto: null } }, missing: ["body"], risky: true, writes: true, requires_approval: true }],
    links: [],
    risky_steps: ["s1"],
    write_steps: ["s1"],
  });
  assert.ok(cards);
  assert.equal(isOffer(cards), false);
  assert.equal(cards.steps[0].missing[0], "body");
  assert.equal(cards.steps[0].args.subject.value, "Hello");

  const offer = asPlan({
    pending: "workflow",
    is_offer: true,
    offer: { subject: "", dropped: ["fly"], notes: ["3-5 minutes"], needs_inputs: ["a script"], actions: ["accept", "cancel"] },
    steps: [{ id: "s1", link: "then", depends_on: ["s0"], args: {}, missing: [] }],
    links: [{ from: "s3", to: "s4" }, { from: "nope" }],
  });
  assert.ok(offer);
  assert.equal(isOffer(offer), true);
  assert.deepEqual(offer.offer?.dropped, ["fly"]);
  assert.deepEqual(offer.links, [{ from: "s3", to: "s4" }]);
  assert.equal(asPlan({ reply: "nope" }), null);
  assert.equal(asPlan("Plan accepted"), null);
});

test("swap lists are not mistaken for plans", () => {
  const list = asSwapList({
    step: "s2",
    current: "GOOGLESHEETS_CREATE_SPREADSHEET_ROW",
    alternatives: [{ tool: "GOOGLESHEETS_UPSERT_ROWS", title: "Upsert Rows", app: { name: "Google Sheets" }, writes: true }],
    search: [],
  });
  assert.equal(list?.alternatives[0].title, "Upsert Rows");
  assert.equal(asSwapList({ steps: [], alternatives: [] }), null);
});

test("filled inputs, missing labels, bindings, and approval copy", () => {
  assert.equal(paramLabel("spreadsheet_id"), "Spreadsheet id");
  assert.equal(paramLabel("idList"), "Id list");
  assert.equal(formatArgValue("{{s2.url}}"), "From step 2");
  assert.equal(formatArgValue(["ada@example.com", ""]), "ada@example.com");
  assert.equal(formatArgValue(false), "No");
  assert.equal(formatArgValue(""), null);
  assert.equal(isFilledIn({ value: "x", auto: "auto: example from the tool description" }), true);
  assert.equal(isFilledIn({ value: "Hello", auto: null, source: "as typed" }), false);
  const step = { id: "s1", risky: false, writes: true, requires_approval: true, depends_on: [], args: {}, missing: [] } as Step;
  assert.equal(approvalLabel(step, [], []), "Needs approval");
  assert.equal(approvalLabel({ ...step, risky: true }, [], []), "Risky · needs approval");
  assert.equal(approvalLabel({ ...step, writes: false, requires_approval: false }, [], []), null);
});

test("dependencies merge step links and name the connector", () => {
  const step = { id: "s4", depends_on: ["s3"], link: "then", args: {}, missing: [] } as Step;
  assert.deepEqual(dependencyIds(step, [{ from: "s1", to: "s4" }]), ["s3", "s1"]);
  assert.equal(connectorLabel(step.link, true), "Uses the step above");
  assert.equal(connectorLabel("and", false), "And");
  assert.equal(connectorLabel("seq", false), "Then");
  assert.equal(connectorLabel(null, false), "Next");
});

test("expired sessions are distinguishable from a missing step", () => {
  assert.equal(sessionExpired(404, { detail: "Unknown or expired session_id. Call /plan again." }), true);
  assert.equal(sessionExpired(404, { error: "Unknown or expired session_id. Call /plan again." }), true);
  assert.equal(sessionExpired(404, { detail: "No step 's2'." }), false);
  assert.equal(sessionExpired(409, { detail: "Unknown or expired session_id." }), false);
});

test("the loading line stays calm and stretches on a cold start", () => {
  assert.match(planningLine(2, false), /Reading/);
  assert.match(planningLine(12, false), /Laying the steps/);
  assert.match(planningLine(3, true), /minute/);
  assert.match(planningLine(25, false), /minute/);
});

test("automatia is an inner page and its copy does not name a model", () => {
  assert.equal(isAppPath("/automatia"), true);
  assert.equal(appBarTitle("/automatia"), "Automatia");
  const page = readFileSync(new URL("../app/automatia/AutomatiaClient.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../app/api/automatia/route.ts", import.meta.url), "utf8");
  const combined = `${page}\n${route}`;
  assert.doesNotMatch(combined, /\b(claude|gpt-?[0-9]|gemini|llama|mistral|anthropic|openai|llm|gliner)\b/i);
  assert.match(page, /Nothing runs/);
  assert.match(route, /AUTOMATIA_API_URL/);
  assert.match(route, /AUTOMATIA_API_KEY/);
  assert.match(route, /X-API-Key/);
});
