import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { appBarTitle, isAppPath } from "../components/app-routes";
import {
  activeQuestion,
  assistantOpening,
  answerParts,
  answerDisplay,
  cleanAppSlugs,
  insertToken,
  appsSearchPath,
  composerDocument,
  deleteComposerChip,
  insertComposerChip,
  isImeKey,
  matchApps,
  orderedSubfields,
  wordBefore,
  parseAppCatalog,
  publicPlannerError,
  subfieldSeed,
  approvalLabel,
  asPlan,
  asSwapList,
  chatFrames,
  changeMessage,
  connectorLabel,
  dependencyIds,
  fieldLabel,
  formatArgValue,
  friendlyBindings,
  isFilledIn,
  isOffer,
  optionalInitial,
  paramLabel,
  planningLine,
  isPlanEdit,
  prefersSuggest,
  publicHelp,
  questionPrefill,
  riskyNote,
  runViews,
  sessionExpired,
  summaryStrip,
  triggerLine,
  upstreamCall,
  type Step,
  type UiOptionalField,
} from "./automatia";

const INVOICE = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";
const VAGUE = "an assistant that can plan a week of social media posts, write the captions, generate matching images and schedule them across my accounts";

test("concrete requests use /plan and vague ones use /suggest", () => {
  assert.equal(prefersSuggest(INVOICE), false);
  assert.equal(prefersSuggest(VAGUE), true);
  assert.equal(prefersSuggest("help me stay on top of work"), true);
  assert.equal(prefersSuggest("Send an email to ada@example.com with the subject Hello"), false);
  assert.equal(isPlanEdit("Any PR on GitHub pending on me", true), false);
  assert.equal(isPlanEdit("Any PR on GitHub pending on me", false), false);
  assert.equal(isPlanEdit("change step 2 to use a different sheet"), true);
  assert.equal(isPlanEdit("use #random instead"), true);
  assert.equal(isPlanEdit("also send to the team"), true);
  assert.equal(isPlanEdit("change step 2", true), false);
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

test("the opening sounds like a person and does not repeat the app", () => {
  const plan = asPlan({
    steps: [{ id: "s1", kind: "trigger", depends_on: [], args: {}, missing: [] }],
    ui: [{ type: "trigger", step_id: "s1", text: "When a new email arrives in Gmail with an invoice attached", app: { name: "Gmail" }, variables: [] }],
  });
  assert.ok(plan);
  assert.equal(assistantOpening(plan), "Got it. I'll watch your Gmail for a new email with an invoice attached.");
  assert.doesNotMatch(assistantOpening(plan), /\bplan\b/i);
});

test("the opening summarises every step and connect comes before questions", () => {
  const plan = asPlan({
    steps: [
      { id: "s1", kind: "action", title: "Generate Seedance 2.5 Text Video", app: { name: "Higgsfield", slug: "higgsfield" }, depends_on: [], args: {}, missing: [] },
      { id: "s2", kind: "action", title: "Upload video", app: { name: "TikTok", slug: "tiktok" }, depends_on: ["s1"], args: {}, missing: [] },
      { id: "s3", kind: "action", title: "Upload video", app: { name: "YouTube", slug: "youtube" }, depends_on: ["s1"], args: {}, missing: [] },
      { id: "s4", kind: "action", title: "Publish media", app: { name: "Instagram", slug: "instagram" }, depends_on: ["s1"], args: {}, missing: ["ig_user_id"] },
    ],
    ui: [
      {
        type: "summary",
        text: "4 actions",
        trigger_count: 0,
        action_count: 4,
        complete: false,
        steps: [
          { step_id: "s1", kind: "action", status: "complete", title: "Generate Seedance 2.5 Text Video", app: { name: "Higgsfield" } },
          { step_id: "s2", kind: "action", status: "needs_input", title: "Upload video", app: { name: "TikTok" } },
          { step_id: "s3", kind: "action", status: "needs_input", title: "Upload video", app: { name: "YouTube" } },
          { step_id: "s4", kind: "action", status: "needs_input", title: "Publish media", app: { name: "Instagram" } },
        ],
      },
      { type: "question", id: "s4.ig_user_id", step_id: "s4", field: "ig_user_id", kind: "text", label: "Which ig user?", app: "Instagram", active: true, options: [] },
    ],
  });
  assert.ok(plan);
  assert.equal(assistantOpening(plan), "Got it. I'll make the video in Higgsfield, then post it to TikTok, YouTube and Instagram.");
  const page = asPlan({
    request: "Create a page for my next video idea called AI agents for beginners",
    steps: [{ id: "s1", kind: "action", title: "Create page", app: { name: "Notes", slug: "notes" }, depends_on: [], args: {}, missing: [] }],
    ui: [{ type: "summary", text: "1 action", trigger_count: 0, action_count: 1, complete: false, steps: [{ step_id: "s1", kind: "action", status: "needs_input", title: "Create page", text: "Create a page for my next video idea called AI agents for beginners", app: { name: "Notes" } }] }],
  });
  assert.ok(page);
  assert.equal(assistantOpening(page), 'Got it. I\'ll create the page "AI agents for beginners" in Notes.');
  assert.equal(publicHelp("CRITICAL: Must be either: 1) A valid UUID in dashed format"), null);
  assert.equal(publicHelp("The numeric ID of the Instagram media object from the Graph API. Obtain numeric IDs from a list action."), null);
  const question = activeQuestion(plan);
  assert.ok(question);
  const waiting = chatFrames([{ id: "u1", type: "user", text: "Generate AI viral videos" }, { id: "q1", type: "question", question }], plan, false, {
    connections: [
      { slug: "higgsfield", name: "Higgsfield", status: "needed" },
      { slug: "tiktok", name: "TikTok", status: "needed" },
      { slug: "youtube", name: "YouTube", status: "needed" },
      { slug: "instagram", name: "Instagram", status: "needed" },
    ],
    stage: "ready",
  });
  assert.deepEqual(waiting.map((frame) => frame.type), ["user", "assistant", "question", "connect"]);
  const gate = waiting.find((frame) => frame.type === "connect");
  assert.equal(gate && gate.type === "connect" ? gate.name : "", "Higgsfield");
  const ready = chatFrames([{ id: "u1", type: "user", text: "Generate AI viral videos" }, { id: "q1", type: "question", question }], plan, false, {
    connections: [
      { slug: "higgsfield", name: "Higgsfield", status: "connected" },
      { slug: "tiktok", name: "TikTok", status: "connected" },
      { slug: "youtube", name: "YouTube", status: "connected" },
      { slug: "instagram", name: "Instagram", status: "connected" },
    ],
    stage: "ready",
  });
  assert.deepEqual(ready.map((frame) => frame.type), ["user", "assistant", "question"]);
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
  const chat = readFileSync(new URL("../app/automatia/chat-view.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../app/api/automatia/route.ts", import.meta.url), "utf8");
  const runRoute = readFileSync(new URL("../app/api/automatia/run/route.ts", import.meta.url), "utf8");
  const lib = readFileSync(new URL("./automatia.ts", import.meta.url), "utf8");
  const combined = `${page}\n${chat}\n${route}`;
  assert.doesNotMatch(combined, /\b(claude|gpt-?[0-9]|gemini|llama|mistral|anthropic|openai|llm|gliner)\b/i);
  assert.doesNotMatch(combined, /preview only|Test run \(dry\)|Nothing runs|New plan|useState<"chat" \| "cards">/);
  assert.match(chat, /New chat/);
  assert.match(chat, /Approve & run/);
  assert.match(chat, /Details/);
  assert.doesNotMatch(chat, /Coming soon|Save automation|See the steps|this changes things/);
  assert.doesNotMatch(lib, /Live triggers aren't on yet/);
  assert.match(runRoute, /getSession/);
  assert.match(runRoute, /COMPOSIO_API_KEY/);
  assert.match(chat, /More options/);
  assert.match(chat, /data-automatia-composer/);
  assert.match(chat, /Type a message…/);
  assert.doesNotMatch(`${page}\n${chat}`, /COMPOSIO_API_KEY/);
  assert.match(chat, /<textarea/);
  assert.match(chat, /isImeKey/);
  assert.doesNotMatch(chat, /contentEditable/);
  assert.doesNotMatch(chat, /skip Trello/);
  assert.doesNotMatch(chat, /action:\s*"save"/);
  assert.match(route, /catalog/);
  assert.match(route, /AUTOMATIA_API_URL/);
  assert.match(route, /AUTOMATIA_API_KEY/);
  assert.match(route, /X-API-Key/);
});

test("a picked app chip leaves a real text field the caret can type into", () => {
  const gmail = { name: "Gmail", slug: "gmail", logo: null };
  const picked = insertComposerChip([{ kind: "text", value: "Save it in Gma" }], 0, 15, gmail);
  assert.equal(picked.caret, 0);
  const field = picked.parts[picked.active];
  assert.equal(field?.kind, "text");
  assert.equal(field?.kind === "text" ? field.value : "missing", "");
  const typed = picked.parts.map((part, index) => (index === picked.active && part.kind === "text" ? { ...part, value: " and Slack" } : part));
  const doc = composerDocument(typed);
  assert.equal(doc.text, "Save it in Gmail and Slack");
  assert.deepEqual(doc.apps, ["gmail"]);
  assert.equal(wordBefore(" and Slack", 0), "");
  assert.equal(wordBefore(" and Sla", 8), "Sla");
  const removed = deleteComposerChip(picked.parts, picked.active);
  assert.equal(removed && composerDocument(removed.parts).text, "Save it in ");
  assert.equal(deleteComposerChip([{ kind: "text", value: "Hi" }], 0), null);
  assert.equal(isImeKey({ isComposing: false, keyCode: 229, key: "Unidentified" }), true);
  assert.equal(isImeKey({ isComposing: true, keyCode: 13, key: "Enter" }), true);
  assert.equal(isImeKey({ isComposing: false, keyCode: 13, key: "Enter" }), false);
});

test("typing an app name suggests that app and a plan can carry its slug", () => {
  const apps = [
    { name: "Gmail", slug: "gmail", logo: "https://logos.example/gmail" },
    { name: "Google Sheets", slug: "googlesheets", logo: null },
    { name: "Slack", slug: "slack", logo: null },
  ];
  assert.equal(matchApps("G", apps).length, 0);
  assert.equal(matchApps("Gma", apps)[0]?.name, "Gmail");
  assert.equal(appsSearchPath(" Gma\n", 99), "/apps?q=Gma&limit=12");
  assert.deepEqual(parseAppCatalog({ q: "Gma", items: [{ slug: "gmail", name: "Gmail", logo: "https://logos.composio.dev/api/gmail" }, { slug: "bad slug", name: "Nope" }] }), [{ slug: "gmail", name: "Gmail", logo: "https://logos.composio.dev/api/gmail" }]);
  const task = asPlan({
    steps: [{ id: "s3", depends_on: [], args: {}, missing: [] }],
    ui: [{ type: "question", id: "s3.data", step_id: "s3", field: "data", kind: "object", label: "What are the task details?", active: true, subfields: [
      { field: "notes", label: "Any description or notes?", kind: "text_with_variables", required: false, suggestion: "{trigger.body}" },
      { field: "name", label: "What should the task be called?", kind: "text_with_variables", required: true, suggestion: "{trigger.subject}" },
      { field: "due_on", label: "When is it due?", kind: "date", required: false, suggestion: null },
    ] }],
  });
  const subs = task?.ui.find((piece) => piece.type === "question");
  const grouped = orderedSubfields(subs && subs.type === "question" ? subs.subfields : []);
  assert.deepEqual(grouped.required.map((field) => field.field), ["name"]);
  assert.deepEqual(grouped.extra.map((field) => field.field), ["notes", "due_on"]);
  assert.equal(subfieldSeed(grouped.required[0]), "{trigger.subject}");
  assert.equal(matchApps("she", apps)[0]?.slug, "googlesheets");
  assert.deepEqual(cleanAppSlugs(["gmail", "Gmail", "gmail", "not a slug"]), ["gmail"]);
  const planned = upstreamCall({ action: "plan", text: "When Gmail gets an invoice, save it.", apps: ["gmail", "googlesheets"] });
  assert.deepEqual(planned, { path: "/plan", body: { text: "When Gmail gets an invoice, save it.", suggest_workflow: true, include_schema: false, apps: ["gmail", "googlesheets"] } });
});

test("answer, optional, and edit stay on the planner, and run does not", () => {
  const answer = upstreamCall({ action: "answer", session_id: "abc", step_id: "s5", field: "markdown_text", value: "Hello {trigger.sender}" });
  assert.deepEqual(answer, { path: "/answer", body: { session_id: "abc", step_id: "s5", field: "markdown_text", value: "Hello {trigger.sender}", include_schema: false } });
  const optional = upstreamCall({ action: "optional", session_id: "abc", step_id: "s6", field: "location", value: false });
  assert.deepEqual(optional, { path: "/optional", body: { session_id: "abc", step_id: "s6", field: "location", value: false, include_schema: false } });
  const edited = upstreamCall({ action: "edit", session_id: "abc", text: " remove the Trello step " });
  assert.deepEqual(edited, { path: "/edit", body: { session_id: "abc", text: "remove the Trello step", include_schema: false } });
  const run = upstreamCall({ action: "run", session_id: "abc" });
  assert.equal("error" in run, true);
  assert.equal("error" in upstreamCall({ action: "answer", step_id: "s2", field: "spreadsheet_id", value: "x" }), true);
  assert.equal("error" in upstreamCall({ action: "answer", session_id: "abc", step_id: "s2", field: "spreadsheet_id", value: "  " }), true);
  assert.equal("error" in upstreamCall({ action: "edit", session_id: "abc", text: "x".repeat(501) }), true);
  assert.equal("error" in upstreamCall({ action: "run" }), true);
});

test("ui pieces drive one question, plain labels, and the chat order", () => {
  const plan = asPlan({
    session_id: "s",
    pending: "cards",
    dry_run: true,
    next_question: "s5.markdown_text",
    risky_steps: ["s5", "s1"],
    steps: [
      { id: "s1", kind: "trigger", title: "Fetch emails", app: { name: "Gmail" }, depends_on: [], args: {}, missing: [] },
      { id: "s5", kind: "action", title: "Send message", app: { name: "Slack" }, risky: true, depends_on: [], args: { channel: { value: "finance" } }, missing: [] },
    ],
    ui: [
      { type: "summary", text: "1 trigger and 1 action", trigger_count: 1, action_count: 1, complete: false, steps: [
        { step_id: "s1", kind: "trigger", status: "complete", title: "Fetch emails", text: "a new email arrives", app: { name: "Gmail", logo: "https://logos.example/gmail" } },
        { step_id: "s5", kind: "action", status: "needs_input", title: "Send message", app: { name: "Slack" } },
      ] },
      { type: "trigger", step_id: "s1", text: "When a new email arrives", app: { name: "Gmail" }, variables: [{ token: "{trigger.sender}", field: "sender", label: "sender of the email", step_id: "s1" }] },
      { type: "question", id: "s5.markdown_text", step_id: "s5", field: "markdown_text", kind: "text_with_variables", label: "What should the message say?", active: true, suggestion: "New email from {trigger.sender}", variables: [{ token: "{trigger.sender}", field: "sender", label: "sender of the email", step_id: "s1" }] },
      { type: "optional_fields", step_id: "s5", fields: [{ field: "channel", label: "Which channel?", kind: "text", value: null, default: "finance" }] },
      { type: "action_card", text: "1 step will change things in your apps", changes_count: 1, risky_steps: ["s5", "s1"], missing_count: 1, ready: false, buttons: [{ id: "test_dry_run", label: "Test run (dry)", enabled: false }, { id: "save", label: "Save automation", enabled: false }] },
    ],
  });
  assert.ok(plan);
  assert.equal(activeQuestion(plan)?.label, "What should the message say?");
  assert.equal(questionPrefill(activeQuestion(plan)!), "New email from {trigger.sender}");
  assert.equal(summaryStrip(plan)?.text, "1 trigger and 1 action");
  assert.equal(triggerLine(plan), "When a new email arrives");
  assert.equal(fieldLabel(plan, "s5", "markdown_text"), "What should the message say?");
  assert.equal(fieldLabel(plan, "s5", "channel"), "Which channel?");
  assert.equal(answerDisplay("New email from {trigger.sender}", plan), "New email from sender of the email");
  assert.equal(friendlyBindings("{{s1.sender}}", plan), "sender of the email");
  assert.equal(publicHelp("Use this for normal LLM-written message content."), null);
  assert.equal(riskyNote(plan, plan.ui.find((piece) => piece.type === "action_card") as never), "Needs a closer look: Slack · Send message.");
  const channel = { field: "channel", label: "Which channel?", kind: "text", value: null } as UiOptionalField;
  assert.equal(optionalInitial(channel), null);
  assert.equal(optionalInitial({ ...channel, kind: "boolean", value: null }), false);
  assert.equal(optionalInitial({ ...channel, value: "accounts" }), "accounts");
  const frames = chatFrames(
    [
      { id: "u1", type: "user", text: "Invoice" },
      { id: "q1", type: "question", question: activeQuestion(plan)! },
    ],
    plan,
    false,
  );
  assert.deepEqual(frames.map((frame) => frame.type), ["user", "assistant", "question"]);
  assert.equal(frames.find((frame) => frame.type === "question" && frame.locked), undefined);
  const done = asPlan({ ...plan, next_question: null, ui: plan.ui.map((piece) => piece.type === "question" ? { ...piece, active: false } : piece), edit: { message: "Removed the step “Add card”.", removed: "s4", changed: ["s4"] }, results: [{ step_id: "s1", status: "done", result: { count: 3, name: "item (1)" } }] });
  assert.ok(done);
  assert.equal(activeQuestion(done), null);
  assert.equal(changeMessage(done), "Removed the step “Add card”.");
  assert.equal(runViews(done)[0]?.line, "3 sample items. Nothing was sent.");
  assert.equal(runViews(done)[0]?.app, "Gmail");
  const after = chatFrames([{ id: "u1", type: "user", text: "Invoice" }, { id: "r1", type: "run", results: runViews(done) }], done, true);
  assert.deepEqual(after.map((frame) => frame.type), ["user", "assistant", "action", "run", "typing"]);

  const retried = chatFrames(
    [
      { id: "u1", type: "user", text: "Invoice" },
      { id: "q1", type: "question", question: activeQuestion(plan)!, state: "answered" },
      { id: "a1", type: "user", text: "{trigger.body} {\"name\": \"{trigger.subject}\"}", small: true },
      { id: "e1", type: "error", text: "Say that in a short sentence. You don't need a special format." },
      { id: "q2", type: "question", question: activeQuestion(plan)!, state: "open" },
    ],
    plan,
    false,
  );
  assert.deepEqual(retried.map((frame) => frame.type), ["user", "assistant", "question", "user", "error", "question"]);
  const asked = retried.filter((frame) => frame.type === "question");
  assert.equal(asked.length, 2);
  assert.equal(asked[0]?.type === "question" && asked[0].locked, true);
  assert.equal(asked[1]?.type === "question" && asked[1].locked, false);
});

test("variable pills keep their spacing and object fields stay plain", () => {
  const placed = insertToken('{"name":"{trigger.subject}"}', 0, 0, "{trigger.body}");
  assert.equal(placed.value, '{trigger.body} {"name":"{trigger.subject}"}');
  assert.equal(placed.caret, "{trigger.body} ".length);
  const objectAnswer = upstreamCall({ action: "answer", session_id: "abc", step_id: "s3", field: "data", value: { name: "Review {trigger.subject}" } });
  assert.deepEqual(objectAnswer, { path: "/answer", body: { session_id: "abc", step_id: "s3", field: "data", value: { name: "Review {trigger.subject}" }, include_schema: false } });
  assert.equal(publicPlannerError({ detail: "data needs a JSON object, e.g. {\"name\": \"...\"}" }, "Try again."), "Say that in a short sentence. You don't need a special format.");
  assert.equal(publicPlannerError({ error_text: "Tell me the task name.", detail: "data needs a JSON object" }, "Try again."), "Tell me the task name.");
  const objectPlan = asPlan({
    steps: [{ id: "s3", depends_on: [], args: {}, missing: ["data"] }],
    ui: [{ type: "question", id: "s3.data", step_id: "s3", field: "data", kind: "text_with_variables", format: "json", label: "What are the task details?", active: true, suggestion: "{\"name\": \"{trigger.subject}\"}", subfields: [{ field: "name", label: "Task name", kind: "text", suggestion: "Review {trigger.subject}" }] }],
  });
  assert.equal(questionPrefill(objectPlan!.ui.find((piece) => piece.type === "question") as never), "");
  const parts = answerParts("{trigger.body} {trigger.subject}", objectPlan!);
  assert.deepEqual(parts.flatMap((part) => (part.type === "pill" ? [part.label] : part.text.trim() ? [part.text.trim()] : [])), ["from an earlier step", "from an earlier step"]);
});
