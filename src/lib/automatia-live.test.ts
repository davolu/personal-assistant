import assert from "node:assert/strict";
import { test } from "node:test";
import { asPlan } from "./automatia";
import {
  acceptTypedPick,
  allowAnotherRun,
  approvalRowsFromPlan,
  askedForListener,
  askForField,
  chooseAppendTool,
  chooseCreateTool,
  chooseListTool,
  chooseSelfTool,
  coerceArg,
  enumDecision,
  fieldDescriptions,
  isSelfField,
  optionsFromAccount,
  confirmLine,
  contentChip,
  doneLine,
  explainFailure,
  extractOptions,
  fieldGaps,
  idFromLink,
  isEnumField,
  isIdField,
  matchOption,
  needsRowFollowUp,
  namedLogin,
  needsExplicitApproval,
  normalizeListedTool,
  confirmedRowCount,
  filterSince,
  missingRequiredIds,
  plainMissing,
  parseLiveRun,
  prepareStepArgs,
  presentItems,
  resourceName,
  publicRunError,
  resolveBindings,
  resultCopy,
  resultLink,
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
  const pages: ListedTool = { slug: "APP_SEARCH_PAGE", description: "Search pages", required: [], queryArg: "query", outputHasIdentity: true };
  const comments: ListedTool = { slug: "APP_LIST_COMMENTS", description: "List comments", required: [], queryArg: "query", outputHasIdentity: true };
  assert.equal(chooseListTool([comments, pages], { field: "parent_id", label: "Which parent?" })?.slug, pages.slug);
  const nested: ListedTool = { slug: "APP_CREATE_PAGE", description: "Create a page under a parent", required: ["parent_id"], queryArg: null, outputHasIdentity: false };
  const free: ListedTool = { slug: "APP_CREATE_PAGE", description: "Create a page", required: ["title"], queryArg: null, outputHasIdentity: false };
  assert.equal(chooseCreateTool([nested], "parent_id"), null);
  assert.equal(chooseCreateTool([free], "page_id")?.slug, free.slug);
  assert.equal(idFromLink("https://example.com/AI-agents-for-beginners-1234567890abcdef1234567890abcdef"), "12345678-90ab-cdef-1234-567890abcdef");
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
  const events: { status?: string; text: string; items?: { title: string }[] }[] = [];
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
      if (event.type === "step") events.push({ status: event.status, text: event.text, items: event.items });
    },
  );
  assert.match(events[0]?.text ?? "", /Checking Gmail/);
  assert.match(events[1]?.text ?? "", /latest from Gmail/);
  assert.equal(events[1]?.items?.length, 1);
  assert.match(events[2]?.text ?? "", /Working in Google Sheets/);
  assert.match(events[3]?.text ?? "", /took too long/);
  assert.equal(events.some((event) => event.status === "done" && event.text.startsWith("Done in Google")), false);
  assert.equal(publicRunError("bad api key sk-secret"), "That didn't go through. Nothing after it ran.");
  assert.equal(publicRunError("Slack API error: channel_not_found"), "That didn't go through. Nothing after it ran.");
  assert.equal(publicRunError("401 unauthorized", { app: "Instagram" }), "Instagram needs you to sign in again.");
  assert.equal(publicRunError("Missing required parameter video_id", { app: "YouTube", tool: "YOUTUBE_LIST_COMMENTS", title: "List comments" }), "YouTube needs a video to read comments from.");
  assert.match(doneLine({ kind: "action", appName: "Google Sheets", tool: "GOOGLESHEETS_VALUES_UPDATE", title: "Add spreadsheet row" }, { updatedRows: 3, name: "Invoices" }), /Added 3 rows to Invoices/);
});

test("a recent count uses the list instead of asking for an id", async () => {
  const events: { status?: string; text?: string }[] = [];
  const calls: string[] = [];
  await runLiveSteps(
    [{ id: "s1", tool: "APP_GET_MEDIA", title: "Get media", text: "", appName: "Instagram", appSlug: "instagram", writes: false, risky: false, requiresApproval: false, args: {} }],
    async (tool, args) => {
      calls.push(`${tool}:${String(args.media_id ?? "")}`);
      return { ok: true, data: { caption: "Blue cups" } };
    },
    (event) => { if (event.type === "step") events.push({ status: event.status, text: event.text }); },
    { request: "Summarise my last 5 Instagram captions", describe: async () => ({ required: ["media_id"], dateFields: [], contentFields: [] }), listIds: async () => [{ id: "1789", label: "Blue cups" }, { id: "1790", label: "Second" }, { id: "1791", label: "Third" }, { id: "1792", label: "Fourth" }, { id: "1793", label: "Fifth" }, { id: "1794", label: "Sixth" }] },
  );
  assert.equal(calls.length, 5);
  assert.equal(events.some((event) => /needs a media/i.test(event.text ?? "")), false);
  const empty: string[] = [];
  await runLiveSteps(
    [{ id: "s1", tool: "APP_GET_MEDIA", title: "Get media", text: "", appName: "Instagram", appSlug: "instagram", writes: false, risky: false, requiresApproval: false, args: {} }],
    async () => ({ ok: true, data: {} }),
    (event) => { if (event.type === "step" && event.status === "failed") empty.push(event.text); },
    { request: "Summarise my last 5 Instagram captions", describe: async () => ({ required: ["media_id"], dateFields: [], contentFields: [] }), listIds: async () => [] },
  );
  assert.equal(empty[0], "I couldn't find any recent ones. Nothing after it ran.");
});

test("listed posts are written into the new document with their dates", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const events: { link: string | null }[] = [];
  await runLiveSteps(
    [
      { id: "s1", tool: "APP_GET_MEDIA", title: "Get media", text: "", appName: "Photos", appSlug: "photos", writes: false, risky: false, requiresApproval: false, args: {} },
      { id: "s2", tool: "APP_CREATE_DOCUMENT", title: "Create document", text: "", appName: "Docs", appSlug: "docs", writes: true, risky: false, requiresApproval: true, args: { title: "" } },
    ],
    async (tool, args) => {
      calls.push({ tool, args });
      return { ok: true, data: tool.endsWith("CREATE_DOCUMENT") ? { documentId: "doc_123456" } : {} };
    },
    (event) => {
      if (event.type === "step" && event.status === "done") events.push({ link: event.link });
    },
    {
      request: "Get my latest posts and save the captions to a doc",
      describe: async (tool) =>
        tool.endsWith("GET_MEDIA")
          ? { required: ["media_id"], dateFields: [], contentFields: [], selfDefaults: {} }
          : { required: [], dateFields: [], contentFields: ["text"], selfDefaults: {} },
      supply: async () => ({
        direct: true,
        data: { items: [{ id: "1789", caption: "Agents for beginners", timestamp: "2026-11-26T10:00:00Z" }, { id: "1790", caption: "Second idea", timestamp: "2026-11-27T10:00:00Z" }] },
      }),
    },
  );
  assert.equal(calls.some((call) => call.tool.endsWith("GET_MEDIA")), false);
  const written = String(calls.find((call) => call.tool.endsWith("CREATE_DOCUMENT"))?.args.text ?? "");
  assert.match(written, /Agents for beginners/);
  assert.match(written, /26 Nov/);
  assert.match(written, /Second idea/);
  assert.equal(events.at(-1)?.link, "https://docs.google.com/document/d/doc_123456/edit");
});

test("a trigger that is not a fetch does not pretend to listen", async () => {
  const quiet: string[] = [];
  const once: string[] = [];
  const step = { id: "s1", kind: "trigger", tool: null, title: "When", text: "", appName: "Gmail", appSlug: "gmail", writes: false, risky: false, requiresApproval: false, args: {} };
  await runLiveSteps([step], async () => { throw new Error("should not execute"); }, (event) => { if (event.type === "step") quiet.push(event.text); });
  await runLiveSteps([step], async () => { throw new Error("should not execute"); }, (event) => { if (event.type === "step") once.push(event.text); }, { listener: true });
  assert.deepEqual(quiet, []);
  assert.match(once[0] ?? "", /check once/);
});

test("gmail, slack, and sheets results stay plain", () => {
  const mail = presentItems({
    messages: [{ id: "m1", sender: "Ada <ada@example.com>", subject: "Invoice 12", snippet: "Please pay this", messageTimestamp: "2026-11-28T10:00:00Z" }],
  });
  assert.equal(mail[0]?.title, "Invoice 12");
  assert.match(mail[0]?.subtitle ?? "", /Ada/);
  assert.match(mail[0]?.subtitle ?? "", /28 Nov/);
  assert.match(mail[0]?.subtitle ?? "", /Please pay/);
  const posted = resultCopy({ appName: "Slack", title: "Send message", tool: "SLACK_SEND_MESSAGE", kind: "action" }, { permalink: "https://slack.example/archives/C1/p1" }, "#general");
  assert.equal(posted.text, "Posted to #general.");
  assert.equal(posted.link, "https://slack.example/archives/C1/p1");
  const rows = resultCopy({ appName: "Google Sheets", title: "Add spreadsheet row", tool: "GOOGLESHEETS_VALUES_UPDATE", kind: "action" }, { updates: { updatedRows: 3 }, name: "Invoices" });
  assert.match(rows.text, /Added 3 rows to Invoices/);
  const missed = explainFailure("Slack API error: channel_not_found", { appName: "Slack", args: { channel: "general", text: "Hello" } });
  assert.equal(missed.field, "channel");
  assert.match(missed.text, /couldn't find that channel/);
  assert.doesNotMatch(missed.text, /channel_not_found/);
});

test("a channel name is not an id, and a typed name can match one list item", () => {
  assert.deepEqual(fieldGaps({ args: { text: "Hello" }, required: ["channel", "text"], missing: [] }).map((gap) => gap.field), ["channel"]);
  assert.deepEqual(fieldGaps({ args: { channel: "general", text: "Hello" }, required: [] }).map((gap) => gap.field), ["channel"]);
  assert.deepEqual(fieldGaps({ args: { channel: "C01234567", text: "Hello" }, required: ["channel"] }), []);
  assert.equal(matchOption("#general", [{ id: "C01234567", label: "general" }, { id: "C999", label: "random" }])?.id, "C01234567");
  assert.equal(matchOption("gen", [{ id: "C1", label: "general" }, { id: "C2", label: "genius" }]), null);
  const blocked = parseLiveRun({ approved: true, approved_ids: ["s1"], steps: [{ id: "s1", tool: "SLACK_SEND_MESSAGE", app: { name: "Slack" }, args: { channel: "#general", text: "Hello" } }] });
  assert.equal(blocked.ok, false);
  assert.equal("field" in blocked && blocked.field, "channel");
  assert.equal(confirmLine([{ appName: "Slack", title: "Send message", tool: "SLACK_SEND_MESSAGE", values: [{ field: "text", display: "Hello" }, { field: "channel", display: "#general" }] }]), 'I\'ll send "Hello" to #general in Slack. Go ahead?');
  assert.equal(contentChip("Post hello to my Slack", "text"), "hello");
  assert.equal(contentChip('Send "Invoice paid" now', "markdown_text"), "Invoice paid");
  assert.equal(contentChip("Post hello", "channel"), "");
  assert.equal(askedForListener("Check latest mail in Gmail"), false);
  assert.equal(askedForListener("When a new email arrives, save it"), true);
  assert.match(confirmLine([{ appName: "Gmail", title: "Fetch emails", tool: "GMAIL_FETCH_EMAILS", values: [] }], true), /check once/);
});

test("own-account ids are filled from the signed-in user, not typed", () => {
  assert.equal(isSelfField("ig_user_id"), true);
  assert.equal(isSelfField("user_id"), true);
  assert.equal(isSelfField("page_id"), true);
  assert.equal(isSelfField("channel"), false);
  assert.equal(isSelfField("channel_id", "The conversation to post the message into"), false);
  assert.equal(isSelfField("channel_id", "Your channel to upload the video"), true);
  const me: ListedTool = { slug: "APP_GET_ME", description: "Current user", required: [], queryArg: null, outputHasIdentity: true };
  const accounts: ListedTool = { slug: "APP_LIST_ACCOUNTS", description: "Accounts", required: [], queryArg: null, outputHasIdentity: true };
  const insights: ListedTool = { slug: "APP_GET_ACCOUNT_INSIGHTS", description: "Insights", required: [], queryArg: null, outputHasIdentity: false };
  const childAccount: ListedTool = { slug: "APP_GET_ACCOUNT", description: "One account", required: ["account_id"], queryArg: null, outputHasIdentity: true };
  assert.equal(chooseSelfTool([accounts, insights, childAccount, me])?.slug, me.slug);
  assert.equal(chooseSelfTool([insights, childAccount]), null);
  assert.deepEqual(optionsFromAccount({ id: "ca_123", toolkit: { slug: "instagram" }, data: { ig_user_id: "1784140001", username: "ada" } }), [{ id: "1784140001", label: "ada" }]);
  assert.deepEqual(optionsFromAccount({ id: "ca_123", data: { id: "ca_999", name: "Ada" } }), []);
  assert.equal(askForField("ig_user_id", "Instagram", "The Instagram user that publishes the media", "Publish media"), "Which Instagram account should I post to?");
  assert.equal(askForField("ig_user_id", "Instagram"), "Which Instagram account should I use?");
  assert.equal(askForField("page_id", "Facebook", "Your page"), "Which Facebook page should I use?");
  assert.equal(fieldDescriptions({ input_parameters: { properties: { ig_user_id: { type: "string", description: "Your Instagram account" } } } }).ig_user_id, "Your Instagram account");
  assert.doesNotMatch(askForField("ig_user_id", "Instagram", "publish the media"), /ig user/i);
});

test("an empty account list accepts a typed login instead of rejecting it", () => {
  assert.equal(namedLogin("Check my GitHub for PRs waiting on davolu"), "davolu");
  assert.equal(namedLogin("PRs for me"), "");
  const empty = acceptTypedPick({ typed: "davolu", options: [], field: "owner" });
  assert.deepEqual(empty, { value: "davolu", display: "davolu" });
  const matched = acceptTypedPick({ typed: "davolu", options: [{ id: "davolu", label: "davolu" }], field: "owner" });
  assert.equal(matched?.value, "davolu");
  assert.equal(acceptTypedPick({ typed: "someone", options: [{ id: "ada", label: "Ada" }], field: "spreadsheet_id" }), null);
  const auth: ListedTool = { slug: "APP_GET_THE_AUTHENTICATED_USER", description: "The authenticated user", required: [], queryArg: null, outputHasIdentity: true };
  const listed: ListedTool = { slug: "APP_LIST_ACCOUNTS", description: "Accounts", required: [], queryArg: null, outputHasIdentity: true };
  assert.equal(chooseSelfTool([listed, auth])?.slug, auth.slug);
  assert.deepEqual(optionsFromAccount({ id: "ca_1", state: { val: { login: "davolu" } } }), [{ id: "davolu", label: "davolu" }]);
});

test("resource fields stay pickers, enums pick themselves, and rows stay lists", () => {
  assert.equal(isIdField("spreadsheet_id"), true);
  assert.equal(isIdField("file_id"), true);
  assert.equal(isEnumField("valueInputOption"), true);
  assert.equal(isEnumField("spreadsheet_id"), false);
  assert.deepEqual(enumDecision({ enum: ["RAW", "USER_ENTERED"], description: "How the values are written" }), { mode: "fill", value: "USER_ENTERED" });
  assert.deepEqual(enumDecision({ enum: ["PRIVATE", "PUBLIC"] }), { mode: "chips", options: ["PRIVATE", "PUBLIC"] });
  assert.equal(idFromLink("https://docs.google.com/spreadsheets/d/1b5dYlAES_abc/edit"), "1b5dYlAES_abc");
  assert.equal(resourceName("Check my Gmail for emails titled FNOL and update the sheet", "spreadsheet_id"), "FNOL emails");
  assert.deepEqual(coerceArg("values", [{ from: "Ada", subject: "FNOL", date: "2026-11-28", snippet: "claim" }]), [
    ["From", "Subject", "Date", "Snippet"],
    ["Ada", "FNOL", "2026-11-28", "claim"],
  ]);
  assert.deepEqual(coerceArg("values", "hello"), [["hello"]]);
  assert.equal(coerceArg("text", "hello"), "hello");
  const created = chooseCreateTool(
    [{ slug: "APP_CREATE_SPREADSHEET", description: "Create a spreadsheet", required: ["title"], queryArg: null, outputHasIdentity: true }],
    "spreadsheet_id",
  );
  assert.equal(created?.slug, "APP_CREATE_SPREADSHEET");
});

test("a created sheet gets the request name, the new id, and a real row count", () => {
  const request = "Check my Gmail for emails titled FNOL and add them to a Google Sheet";
  const searched = prepareStepArgs({ tool: "GMAIL_FETCH_EMAILS", title: "Get items", text: "", args: { query: "FNOL", max_results: 1 } }, {}, request);
  assert.equal(searched?.query, "subject:FNOL");
  assert.equal(searched?.max_results, 25);
  assert.equal(searched?.maxResults, 25);
  const created = prepareStepArgs({ tool: "APP_CREATE_SPREADSHEET", title: "Create spreadsheet", text: "", args: { title: "New spreadsheet" } }, {}, request);
  assert.equal(created?.title, "FNOL emails");
  const prior = { s2: { spreadsheetId: "sheet_123456", sheets: [{ properties: { title: "Tab A" } }], spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet_123456/edit" } };
  const messages = [{ from: "Railway", subject: "Build failed for fnol-desk", date: "2026-11-26", snippet: "The build failed" }];
  const append = prepareStepArgs(
    { tool: "APP_VALUES_APPEND", title: "Add spreadsheet row", text: "", args: { spreadsheet_id: "", values: "{{s1.messages}}" } },
    { s1: { messages }, ...prior },
    request,
  );
  assert.equal(append?.spreadsheet_id, "sheet_123456");
  assert.equal(append?.range, "Tab A!A1");
  assert.deepEqual(append?.values, [
    ["From", "Subject", "Date", "Snippet"],
    ["Railway", "Build failed for fnol-desk", "2026-11-26", "The build failed"],
  ]);
  const createdCopy = resultCopy({ appName: "Sheets", title: "Create spreadsheet", tool: "APP_CREATE_SPREADSHEET", kind: "action" }, { properties: { title: "Untitled spreadsheet" }, sheets: [{}] });
  assert.doesNotMatch(createdCopy.text, /Added/);
  assert.match(createdCopy.text, /Created/);
  const unconfirmed = resultCopy({ appName: "Sheets", title: "Add spreadsheet row", tool: "APP_VALUES_APPEND", kind: "action" }, { spreadsheetId: "sheet_123456" });
  assert.match(unconfirmed.text, /couldn't confirm/);
  assert.equal(confirmedRowCount({ updates: { updatedRows: 2 } }), 2);
  assert.equal(resultLink({ spreadsheetId: "sheet_123456" }), "https://docs.google.com/spreadsheets/d/sheet_123456/edit");
  assert.equal(resultLink({ webViewLink: "https://docs.google.com/spreadsheets/d/sheet_123456/edit" }), "https://docs.google.com/spreadsheets/d/sheet_123456/edit");
  assert.equal(needsRowFollowUp([{ tool: "APP_CREATE_SPREADSHEET", title: "Create spreadsheet" }], request), true);
  assert.equal(needsRowFollowUp([{ tool: "APP_CREATE_SPREADSHEET", title: "Create" }, { tool: "APP_VALUES_APPEND", title: "Add row" }], request), false);
  assert.equal(resourceName("Check my YouTube comments today and add them to a Google Sheet", "spreadsheet"), "YouTube comments");
  assert.deepEqual(missingRequiredIds({ video_id: "" }, ["video_id", "text"]), ["video_id"]);
  const kept = filterSince({ items: [{ snippet: { publishedAt: "2026-11-29T10:00:00Z" }, text: "today" }, { snippet: { publishedAt: "2026-11-20T10:00:00Z" }, text: "old" }] }, new Date("2026-11-29T00:00:00Z")) as { items: { text: string }[] };
  assert.deepEqual(kept.items.map((item) => item.text), ["today"]);
  assert.equal(plainMissing("YouTube", "video_id", "LIST_COMMENTS", "List comments"), "YouTube needs a video to read comments from.");
  assert.equal(chooseAppendTool([
    { slug: "APP_BATCH_UPDATE", description: "Update", required: [], queryArg: null, outputHasIdentity: false },
    { slug: "APP_VALUES_APPEND", description: "Append rows", required: [], queryArg: null, outputHasIdentity: false },
  ])?.slug, "APP_VALUES_APPEND");
});

test("result cards use messages, not header names", () => {
  const items = presentItems({
    messages: [
      {
        snippet: "Please pay",
        payload: {
          headers: [
            { name: "Received", value: "by mx" },
            { name: "From", value: "Ada <ada@example.com>" },
            { name: "Subject", value: "Invoice 12" },
            { name: "Date", value: "2026-11-28" },
            { name: "ARC-Seal", value: "i=1" },
          ],
        },
      },
    ],
  });
  assert.equal(items[0]?.title, "Invoice 12");
  assert.match(items[0]?.subtitle ?? "", /Ada/);
  assert.doesNotMatch(items.map((item) => item.title).join(" "), /ARC-Seal|Received/);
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
