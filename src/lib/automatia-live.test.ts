import assert from "node:assert/strict";
import { test } from "node:test";
import { asPlan } from "./automatia";
import {
  allowAnotherRun,
  approvalRowsFromPlan,
  chooseListTool,
  doneLine,
  extractOptions,
  isIdField,
  needsExplicitApproval,
  normalizeListedTool,
  parseLiveRun,
  publicRunError,
  resolveBindings,
  runLiveSteps,
  schemaHasIdentity,
  type ListedTool,
} from "./automatia-live";

const sheets: ListedTool = {
  slug: "GOOGLESHEETS_SEARCH_SPREADSHEETS",
  description: "Search the user's spreadsheets",
  required: [],
  queryArg: "query",
  outputHasIdentity: true,
};
const child: ListedTool = {
  slug: "GOOGLESHEETS_LIST_SHEETS",
  description: "List sheets inside one spreadsheet",
  required: ["spreadsheet_id"],
  queryArg: null,
  outputHasIdentity: true,
};
const update: ListedTool = {
  slug: "GOOGLESHEETS_BATCH_UPDATE",
  description: "Update spreadsheet rows",
  required: ["spreadsheet_id"],
  queryArg: null,
  outputHasIdentity: false,
};

test("id-style fields become pickers and free text stays typed", () => {
  assert.equal(isIdField("spreadsheet_id", "Which spreadsheet?"), true);
  assert.equal(isIdField("channel", "Which channel?"), true);
  assert.equal(isIdField("repo", "Which repo?"), true);
  assert.equal(isIdField("calendar_id", "Calendar"), true);
  assert.equal(isIdField("markdown_text", "What should the message say?"), false);
  assert.equal(isIdField("subject", "What is the subject?"), false);
  assert.equal(isIdField("notes", "Anything else?", null, "Pick this once the app is connected."), true);
});

test("a list tool with id and name beats a write and a child list", () => {
  const raw = normalizeListedTool({
    slug: "SLACK_LIST_CHANNELS",
    description: "List channels",
    output_parameters: { properties: { channels: { items: { properties: { id: { type: "string" }, name: { type: "string" } } } } } },
    input_parameters: { properties: { query: { type: "string" } }, required: [] },
  });
  assert.equal(raw?.outputHasIdentity, true);
  assert.equal(raw?.queryArg, "query");
  assert.equal(schemaHasIdentity({ properties: { name: {} } }), false);
  assert.equal(chooseListTool([sheets, child, update], { field: "spreadsheet_id", label: "Which spreadsheet?" })?.slug, sheets.slug);
  assert.equal(chooseListTool([update], { field: "spreadsheet_id", label: "Which spreadsheet?" }), null);
  assert.equal(chooseListTool([sheets], { field: "markdown_text", label: "What should the message say?" }), null);
});

test("options come from id and name pairs anywhere in the payload", () => {
  const options = extractOptions({ data: { spreadsheets: [{ id: "sheet_1", name: "Invoices" }, { id: "sheet_1", name: "Invoices" }, { name: "Missing id" }] } });
  assert.deepEqual(options, [{ id: "sheet_1", label: "Invoices" }]);
});

test("step outputs fill later arguments", () => {
  const outputs = { s1: { subject: "Invoice", sender: { email: "ada@example.com" } }, s2: { data: { id: "abc" } } };
  assert.equal(resolveBindings("{{s1.subject}}", outputs), "Invoice");
  assert.equal(resolveBindings("Hello {s1.subject}", outputs), "Hello Invoice");
  assert.equal(resolveBindings("{s1.sender.email}", outputs), "ada@example.com");
  assert.deepEqual(resolveBindings({ spreadsheet_id: "{{s2.id}}" }, outputs), { spreadsheet_id: "abc" });
  assert.equal(resolveBindings("{{s9.missing}}", outputs), "{{s9.missing}}");
});

test("writes need an explicit yes and reads do not", () => {
  assert.equal(needsExplicitApproval({ tool: "GMAIL_FETCH_EMAILS", writes: true, kind: "trigger" }), false);
  assert.equal(needsExplicitApproval({ tool: "SLACK_SEND_MESSAGE" }), true);
  assert.equal(needsExplicitApproval({ tool: "ASANA_CREATE_TASK", writes: true }), true);
  assert.equal(needsExplicitApproval({ tool: "GOOGLESHEETS_VALUES_UPDATE" }), true);
  const blocked = parseLiveRun({
    approved: true,
    approved_ids: [],
    steps: [{ id: "s2", tool: "SLACK_SEND_MESSAGE", app: { name: "Slack" }, args: { channel: "C1" } }],
  });
  assert.equal("error" in blocked && blocked.error.includes("Approve"), true);
  const allowed = parseLiveRun({
    approved: true,
    approved_ids: ["s2"],
    steps: [
      { id: "s1", kind: "trigger", tool: "GMAIL_FETCH_EMAILS", app: { name: "Gmail" }, args: {} },
      { id: "s2", tool: "SLACK_SEND_MESSAGE", title: "Send message", app: { name: "Slack" }, args: { text: "Hi {{s1.subject}}" } },
    ],
  });
  assert.equal("ok" in allowed && allowed.ok, true);
  assert.equal(parseLiveRun({ approved: false, steps: [{ id: "s1", tool: "GMAIL_FETCH_EMAILS", args: {} }] }).ok, false);
  assert.equal(parseLiveRun({ approved: true, approved_ids: [], steps: [{ id: "s1", tool: "COMPOSIO_MULTI_EXECUTE_TOOL", args: {} }] }).ok, false);
});

test("a run checks once, passes data along, and stops on a friendly failure", async () => {
  const events: { status?: string; text: string }[] = [];
  await runLiveSteps(
    [
      { id: "s1", kind: "trigger", tool: "GMAIL_FETCH_EMAILS", title: "Fetch emails", text: "", appName: "Gmail", appSlug: "gmail", writes: false, risky: false, requiresApproval: false, args: {} },
      { id: "s2", tool: "GOOGLESHEETS_VALUES_UPDATE", title: "Add row", text: "", appName: "Google Sheets", appSlug: "googlesheets", writes: true, risky: false, requiresApproval: true, args: { spreadsheet_id: "{{s1.id}}" } },
    ],
    async (tool, args) => {
      if (tool.startsWith("GMAIL_")) return { ok: true, data: { messages: [{ id: "m1", subject: "Invoice" }], id: "m1" } };
      assert.equal(args.spreadsheet_id, "m1");
      return { ok: false, error: "Timed out waiting for the sheet." };
    },
    (event) => {
      if (event.type === "step") events.push({ status: event.status, text: event.text });
    },
  );
  assert.match(events[0]?.text ?? "", /Checking Gmail/);
  assert.match(events[1]?.text ?? "", /Found 1 recent item/);
  assert.match(events[1]?.text ?? "", /Live triggers aren't on yet/);
  assert.match(events[2]?.text ?? "", /Working in Google Sheets/);
  assert.match(events[3]?.text ?? "", /took too long/);
  assert.equal(events.some((event) => event.status === "done" && event.text.startsWith("Done in Google")), false);
  assert.equal(publicRunError("bad api key sk-secret"), "That step didn't go through. Nothing after it ran.");
  assert.match(doneLine({ kind: "action", appName: "Google Sheets", tool: "GOOGLESHEETS_VALUES_UPDATE", title: "Add spreadsheet row" }, { count: 3, name: "Invoices" }), /Added 3 rows to Invoices/);
});

test("a trigger that is not a fetch does not pretend to listen", async () => {
  const texts: string[] = [];
  await runLiveSteps(
    [{ id: "s1", kind: "trigger", tool: null, title: "When", text: "", appName: "Gmail", appSlug: "gmail", writes: false, risky: false, requiresApproval: false, args: {} }],
    async () => {
      throw new Error("should not execute");
    },
    (event) => {
      if (event.type === "step") texts.push(event.text);
    },
  );
  assert.match(texts[0] ?? "", /Live triggers aren't on yet/);
});

test("approval rows and the hourly cap stay explicit", () => {
  const plan = asPlan({
    steps: [
      { id: "s1", kind: "trigger", tool: "GMAIL_FETCH_EMAILS", title: "Fetch emails", app: { name: "Gmail" }, depends_on: [], args: {}, missing: [] },
      { id: "s2", tool: "SLACK_SEND_MESSAGE", title: "Send message", app: { name: "Slack" }, depends_on: [], args: {}, missing: [], writes: true },
    ],
  });
  assert.ok(plan);
  const rows = approvalRowsFromPlan(plan);
  assert.equal(rows[0]?.changes, false);
  assert.equal(rows[1]?.changes, true);
  assert.equal(allowAnotherRun(7).ok, true);
  assert.equal(allowAnotherRun(8).ok, false);
});
