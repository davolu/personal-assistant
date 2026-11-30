import { randomUUID } from "node:crypto";
import { cosine } from "@/assistant/memory";
import { requestNouns, splitClauses, stepRole, type GuideStep } from "@/lib/automatia-guide";
import { embedTexts } from "@/lib/n8n-embed";
import { importInstructions, type N8nNode, type WorkflowFile } from "@/lib/n8n-workflow";

type ParamKind = "number" | "text" | "fromPrevious" | "columns";

type ParamSpec = {
  path: string;
  description: string;
  kind: ParamKind;
};

type OutputField = { name: string; description: string; path?: string };

type Recipe = {
  type: string;
  typeVersion: number;
  parameters: Record<string, unknown>;
  params: ParamSpec[];
  outputs: OutputField[];
  credential?: string;
  /** A token in jsCode replaced with the output field chosen for this step. */
  codeField?: string;
};

type Operation = {
  id: string;
  app: string;
  slug: string;
  group: string;
  description: string;
  speech: string;
  tool?: string;
  recipes: Recipe[];
};

const FLOOR = 0.31;
const NAMED_GAP = 0.3;
const FIELD_FLOOR = 0.25;

const OPERATIONS: Operation[] = [
  {
    id: "gmail.read",
    app: "Gmail",
    slug: "gmail",
    group: "gmail.read",
    description: "Read emails that are already in a Gmail inbox. Look through messages and find the ones you asked about.",
    speech: "Read the emails",
    recipes: [
      {
        type: "n8n-nodes-base.gmail",
        typeVersion: 2.1,
        credential: "gmailOAuth2",
        parameters: { resource: "message", operation: "getAll", returnAll: false, limit: 25, filters: {} },
        params: [
          { path: "limit", description: "how many emails to read, the last or latest batch", kind: "number" },
          { path: "filters.q", description: "a subject to look for, such as a bill, a receipt, or a newsletter", kind: "text" },
        ],
        outputs: [
          { name: "from", description: "the sender's name on the email" },
          { name: "subject", description: "the subject line of the email" },
          { name: "text", description: "the body of the email" },
          { name: "amount", description: "an amount of money written in the email" },
        ],
      },
    ],
  },
  {
    id: "gmail.arrive",
    app: "Gmail",
    slug: "gmail",
    group: "gmail.arrive",
    description: "Start when a new email arrives in Gmail.",
    speech: "Watch for a new email",
    recipes: [
      {
        type: "n8n-nodes-base.gmailTrigger",
        typeVersion: 1.2,
        credential: "gmailOAuth2",
        parameters: { pollTimes: { item: [{ mode: "everyHour" }] }, filters: {} },
        params: [{ path: "filters.q", description: "a subject to look for, such as a bill, a receipt, or a newsletter", kind: "text" }],
        outputs: [
          { name: "from", description: "the sender's name on the email" },
          { name: "subject", description: "the subject line of the email" },
          { name: "text", description: "the body of the email" },
          { name: "amount", description: "an amount of money written in the email" },
        ],
      },
    ],
  },
  {
    id: "gmail.send",
    app: "Gmail",
    slug: "gmail",
    group: "gmail.send",
    description: "Write and send an email.",
    speech: "Send the email",
    recipes: [
      {
        type: "n8n-nodes-base.gmail",
        typeVersion: 2.1,
        credential: "gmailOAuth2",
        parameters: { resource: "message", operation: "send", sendTo: "", subject: "", message: "", options: {} },
        params: [
          { path: "subject", description: "the subject line of the email to send", kind: "text" },
          { path: "message", description: "the text of the email to send", kind: "fromPrevious" },
        ],
        outputs: [],
      },
    ],
  },
  {
    id: "sheets.append",
    app: "Google Sheets",
    slug: "googlesheets",
    group: "sheets.write",
    description: "Save a row into a Google Sheet spreadsheet.",
    speech: "Add a row to the spreadsheet",
    recipes: [
      {
        type: "n8n-nodes-base.googleSheets",
        typeVersion: 4.5,
        credential: "googleSheetsOAuth2Api",
        parameters: {
          resource: "sheet",
          operation: "append",
          documentId: { __rl: true, mode: "name", value: "" },
          sheetName: { __rl: true, mode: "name", value: "Sheet1" },
          columns: { mappingMode: "defineBelow", value: {}, matchingColumns: [], schema: [] },
          options: {},
        },
        params: [
          { path: "documentId.value", description: "the name of the spreadsheet to add the row to", kind: "text" },
          { path: "columns.value", description: "the fields to write as columns, such as a name or an amount", kind: "columns" },
        ],
        outputs: [],
      },
    ],
  },
  {
    id: "docs.create",
    app: "Google Docs",
    slug: "googledocs",
    group: "docs.write",
    description: "Create a new Google Doc and write a passage of text into it.",
    speech: "Create a new document",
    recipes: [
      {
        type: "n8n-nodes-base.googleDocs",
        typeVersion: 2,
        credential: "googleDocsOAuth2Api",
        parameters: { operation: "create", title: "" },
        params: [{ path: "title", description: "the title of the new document", kind: "text" }],
        outputs: [{ name: "id", description: "the id of the document that was just created" }],
      },
      {
        type: "n8n-nodes-base.googleDocs",
        typeVersion: 2,
        credential: "googleDocsOAuth2Api",
        parameters: {
          operation: "update",
          documentURL: "",
          actionsUi: { actionFields: [{ object: "text", action: "insert", insertSegment: "body", locationChoice: "endOfSegmentLocation", text: "" }] },
        },
        params: [
          { path: "documentURL", description: "the id of the document that was just created", kind: "fromPrevious" },
          { path: "actionsUi.actionFields[0].text", description: "the passage of text to write into the document", kind: "fromPrevious" },
        ],
        outputs: [],
      },
    ],
  },
  {
    id: "youtube.latest",
    app: "YouTube",
    slug: "youtube",
    group: "youtube.video",
    description: "Get the latest video on my YouTube channel.",
    speech: "Get the latest video",
    recipes: [
      {
        type: "n8n-nodes-base.youTube",
        typeVersion: 1,
        credential: "youTubeOAuth2Api",
        parameters: { resource: "video", operation: "getAll", returnAll: false, limit: 1 },
        params: [{ path: "limit", description: "how many videos to get, such as the latest one", kind: "number" }],
        outputs: [
          { name: "id", description: "the id of the video" },
          { name: "title", description: "the title of the video" },
        ],
      },
    ],
  },
  {
    id: "youtube.comments",
    app: "YouTube",
    slug: "youtube",
    group: "youtube.comments",
    description: "Get the comments people wrote on a YouTube video.",
    speech: "Get the comments",
    recipes: [
      {
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        credential: "youTubeOAuth2Api",
        parameters: {
          method: "GET",
          url: "https://www.googleapis.com/youtube/v3/commentThreads",
          authentication: "predefinedCredentialType",
          nodeCredentialType: "youTubeOAuth2Api",
          sendQuery: true,
          queryParameters: {
            parameters: [
              { name: "part", value: "snippet" },
              { name: "videoId", value: "" },
              { name: "maxResults", value: "20" },
              { name: "order", value: "time" },
            ],
          },
        },
        params: [
          { path: "queryParameters.parameters[1].value", description: "the id of the video these comments belong to", kind: "fromPrevious" },
          { path: "queryParameters.parameters[2].value", description: "how many comments to get", kind: "number" },
        ],
        outputs: [{ name: "text", path: "snippet.topLevelComment.snippet.textDisplay", description: "the words of the comment" }],
      },
    ],
  },
  {
    id: "instagram.posts",
    app: "Instagram",
    slug: "instagram",
    group: "instagram.read",
    description: "Read my recent Instagram posts and the captions on them.",
    speech: "Read the posts",
    recipes: [
      {
        type: "n8n-nodes-base.facebookGraphApi",
        typeVersion: 1,
        credential: "facebookGraphApi",
        parameters: {
          hostUrl: "graph.facebook.com",
          httpRequestMethod: "GET",
          graphApiVersion: "v20.0",
          node: "me",
          edge: "media",
          options: { queryParameters: { parameters: [{ name: "fields", value: "id,caption,timestamp" }, { name: "limit", value: "" }] } },
        },
        params: [{ path: "options.queryParameters.parameters[1].value", description: "how many recent posts to read, such as the last few", kind: "number" }],
        outputs: [{ name: "caption", description: "the caption written on the post" }],
      },
    ],
  },
  {
    id: "slack.send",
    app: "Slack",
    slug: "slack",
    group: "slack.write",
    description: "Send a message to a channel in Slack.",
    speech: "Send a Slack message",
    recipes: [
      {
        type: "n8n-nodes-base.slack",
        typeVersion: 2.3,
        credential: "slackApi",
        parameters: { resource: "message", operation: "post", channel: "", text: "" },
        params: [
          { path: "channel", description: "the Slack channel to send the message to", kind: "text" },
          { path: "text", description: "the message text to send", kind: "fromPrevious" },
        ],
        outputs: [],
      },
    ],
  },
  {
    id: "notion.page",
    app: "Notion",
    slug: "notion",
    group: "notion.write",
    description: "Create a new page in Notion and put text on it.",
    speech: "Create a Notion page",
    recipes: [
      {
        type: "n8n-nodes-base.notion",
        typeVersion: 2.2,
        credential: "notionApi",
        parameters: { resource: "page", operation: "create", title: "" },
        params: [{ path: "title", description: "the title of the new Notion page", kind: "text" }],
        outputs: [{ name: "id", description: "the id of the page that was just created" }],
      },
    ],
  },
  {
    id: "calendar.event",
    app: "Google Calendar",
    slug: "googlecalendar",
    group: "calendar.write",
    description: "Add an event to Google Calendar.",
    speech: "Add a calendar event",
    recipes: [
      {
        type: "n8n-nodes-base.googleCalendar",
        typeVersion: 1.3,
        credential: "googleCalendarOAuth2Api",
        parameters: { operation: "create", calendar: { __rl: true, mode: "list", value: "primary" }, start: "", end: "", additionalFields: {} },
        params: [{ path: "additionalFields.summary", description: "the name of the event", kind: "text" }],
        outputs: [],
      },
    ],
  },
  {
    id: "utility.summarise",
    app: "Summarise",
    slug: "utility",
    group: "utility.summarise",
    tool: "UTILITY_SUMMARISE",
    description: "Summarise a longer passage, such as captions, comments, or an email, into a short version that keeps the main points.",
    speech: "Summarise the text",
    recipes: [
      {
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        parameters: {
          mode: "runOnceForEachItem",
          language: "javaScript",
          jsCode: 'const text = String($json.FIELD ?? "");\nconst parts = text.split(/(?<=[.!?])\\s+/).filter(Boolean);\nconst summary = (parts.slice(0, 2).join(" ") || text).trim();\nreturn { json: { summary } };',
        },
        params: [{ path: "FIELD", description: "the passage to summarise, such as a caption or a comment", kind: "fromPrevious" }],
        outputs: [{ name: "summary", description: "the shortened text" }],
        codeField: "FIELD",
      },
    ],
  },
  {
    id: "utility.extract",
    app: "Pick out names",
    slug: "utility",
    group: "utility.extract",
    tool: "UTILITY_EXTRACT_ENTITIES",
    description: "Pick the people, places, and other named things out of a passage.",
    speech: "Pick out the names",
    recipes: [
      {
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        parameters: {
          mode: "runOnceForEachItem",
          language: "javaScript",
          jsCode: 'const text = String($json.FIELD ?? "");\nconst names = text.match(/\\b[A-Z][a-z]+(?:\\s+[A-Z][a-z]+)*\\b/g) ?? [];\nreturn { json: { names: [...new Set(names)].slice(0, 12) } };',
        },
        params: [{ path: "FIELD", description: "the passage to read for names", kind: "fromPrevious" }],
        outputs: [{ name: "names", description: "the names that were found" }],
        codeField: "FIELD",
      },
    ],
  },
  {
    id: "utility.classify",
    app: "Tag",
    slug: "utility",
    group: "utility.classify",
    tool: "UTILITY_CLASSIFY",
    description: "Choose a tag for a passage from a set of labels.",
    speech: "Tag the text",
    recipes: [
      {
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        parameters: {
          mode: "runOnceForEachItem",
          language: "javaScript",
          jsCode: 'const text = String($json.FIELD ?? "").toLowerCase();\nreturn { json: { label: text } };',
        },
        params: [{ path: "FIELD", description: "the passage to tag", kind: "fromPrevious" }],
        outputs: [{ name: "label", description: "the tag that was chosen" }],
        codeField: "FIELD",
      },
    ],
  },
];

const TRIGGER_MANUAL = "Start when I run it myself, a one-off look at what is already there.";
const TRIGGER_SCHEDULE = "Run again and again on a clock, every day or every Monday at a set time.";
const TRIGGER_ARRIVE = "Start at the moment something new arrives, such as a new email or a new message.";

let operationVectors: number[][] | null = null;

async function vectorsForOperations(): Promise<number[][]> {
  if (!operationVectors) operationVectors = await embedTexts(OPERATIONS.map((operation) => `${operation.app}. ${operation.description}`));
  return operationVectors;
}

export type BuiltStep = { speech: string; app: string; types: string[] };

export type BuiltWorkflow = {
  reply: string;
  name: string;
  steps: BuiltStep[];
  apps: string[];
  workflow: WorkflowFile;
  instructions: string[];
};

type Chosen = { operation: Operation; clause: string; score: number; role: "source" | "destination" | "transform" };

export async function buildWorkflow(request: string, edited?: string[]): Promise<BuiltWorkflow | null> {
  const text = request.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!text) return null;
  const pieces = (edited?.map((piece) => piece.trim()).filter((piece) => piece.length > 2) ?? piecesOf(text)).slice(0, 8);
  if (pieces.length === 0) return null;
  const opVectors = await vectorsForOperations();
  const pieceVectors = await embedTexts(pieces);
  const chosen: Chosen[] = [];
  pieces.forEach((clause, index) => {
    const vector = pieceVectors[index] ?? [];
    const ranked = OPERATIONS.map((operation, opIndex) => ({ operation, score: cosine(vector, opVectors[opIndex] ?? []) })).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.score < FLOOR) return;
    const picked: { operation: Operation; score: number }[] = [];
    for (const row of ranked) {
      const named = namedIn(clause, row.operation.app);
      if (row.score < FLOOR || row.score < best.score - NAMED_GAP) break;
      if (picked.length > 0 && !named) continue;
      if (picked.some((item) => item.operation.group === row.operation.group || item.operation.slug === row.operation.slug)) continue;
      picked.push(row);
      if (picked.length === 2) break;
    }
    const ordered = picked
      .map((row) => ({ ...row, clause, role: roleOf(row.operation, clause) }))
      .sort((a, b) => roleRank(a.role) - roleRank(b.role) || b.score - a.score);
    chosen.push(...ordered);
  });
  const steps = await withTrigger(text, await coverInputs(pieces, pieceVectors, opVectors, dedupe(chosen)));
  if (steps.length === 0) return null;
  const workflow = await assemble(text, steps);
  const visible = steps.filter((step) => step.operation.id !== "trigger.manual" && step.operation.id !== "trigger.schedule");
  const speeches = visible.map((step) => step.operation.speech);
  const apps = [...new Set(visible.map((step) => step.operation.app))];
  return {
    reply: replyFor(speeches),
    name: text.slice(0, 80),
    steps: visible.map((step) => ({ speech: step.operation.speech, app: step.operation.app, types: step.operation.recipes.map((recipe) => recipe.type) })),
    apps,
    workflow,
    instructions: importInstructions(),
  };
}

function piecesOf(request: string): string[] {
  return splitClauses(request)
    .flatMap((clause) => clause.text.split(/\s+\binto\b\s+/i))
    .map((part) => part.trim())
    .filter((part) => part.length > 2);
}

function namedIn(clause: string, app: string): boolean {
  const hay = clause.toLowerCase();
  const words = app.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  return words.length > 0 && words.every((word) => hay.includes(word) || hay.includes(word.replace(/s$/, "")));
}

function roleOf(operation: Operation, clause: string): "source" | "destination" | "transform" {
  const guide: GuideStep = { title: operation.description, text: clause, tool: operation.tool, app: { name: operation.app, slug: operation.slug } };
  return stepRole(guide, `${clause} ${operation.description}`);
}

function roleRank(role: "source" | "destination" | "transform"): number {
  if (role === "source") return 0;
  if (role === "transform") return 1;
  return 2;
}

function dedupe(steps: Chosen[]): Chosen[] {
  const seen = new Set<string>();
  return steps.filter((step) => {
    if (seen.has(step.operation.id)) return false;
    seen.add(step.operation.id);
    return true;
  });
}

async function withTrigger(request: string, steps: Chosen[]): Promise<Chosen[]> {
  const vectors = await embedTexts([request, TRIGGER_MANUAL, TRIGGER_SCHEDULE, TRIGGER_ARRIVE]);
  const wanted = vectors[0] ?? [];
  const scores = [cosine(wanted, vectors[1] ?? []), cosine(wanted, vectors[2] ?? []), cosine(wanted, vectors[3] ?? [])];
  const schedule = scores[1] > scores[0] + 0.04 && scores[1] >= (scores[2] ?? 0) - 0.08;
  const arrive = !schedule && scores[2] > scores[0] + 0.04 && scores[2] > scores[1];
  if (arrive) {
    const first = steps.find((step) => step.role === "source");
    const trigger = OPERATIONS.find((operation) => operation.slug === first?.operation.slug && operation.id.endsWith(".arrive"));
    if (first && trigger) {
      return [{ operation: trigger, clause: first.clause, score: first.score, role: "source" }, ...steps.filter((step) => step !== first)];
    }
  }
  const triggerOp: Operation = schedule
    ? {
        id: "trigger.schedule",
        app: "Schedule",
        slug: "schedule",
        group: "trigger",
        description: TRIGGER_SCHEDULE,
        speech: "Run on a schedule",
        recipes: [
          {
            type: "n8n-nodes-base.scheduleTrigger",
            typeVersion: 1.2,
            parameters: { rule: { interval: [scheduleInterval(request)] } },
            params: [],
            outputs: [],
          },
        ],
      }
    : {
        id: "trigger.manual",
        app: "Run",
        slug: "manual",
        group: "trigger",
        description: TRIGGER_MANUAL,
        speech: "Run it when you ask",
        recipes: [{ type: "n8n-nodes-base.manualTrigger", typeVersion: 1, parameters: {}, params: [], outputs: [] }],
      };
  return [{ operation: triggerOp, clause: request, score: 1, role: "source" }, ...steps];
}

function scheduleInterval(text: string): Record<string, unknown> {
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const day = days.findIndex((name) => new RegExp(`\\b${name}\\b`, "i").test(text));
  const clock = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  let hour: number | undefined;
  if (clock) {
    hour = Number(clock[1]);
    const mer = clock[3]?.toLowerCase();
    if (mer === "pm" && hour < 12) hour += 12;
    if (mer === "am" && hour === 12) hour = 0;
  }
  if (/\bhourly\b/i.test(text)) return { field: "hours" };
  if (day >= 0 || /\bweekly\b|\bevery\s+week\b/i.test(text)) {
    return { field: "weeks", triggerAtDay: [day >= 0 ? day : 1], ...(hour !== undefined ? { triggerAtHour: hour } : {}) };
  }
  return { field: "days", ...(hour !== undefined ? { triggerAtHour: hour } : {}) };
}

type Carried = { field: OutputField; from: string };

type BuiltNode = { node: N8nNode; outputs: OutputField[] };

async function coverInputs(pieces: string[], pieceVectors: number[][], opVectors: number[][], steps: Chosen[]): Promise<Chosen[]> {
  const needs = OPERATIONS.flatMap((operation) => operation.recipes.flatMap((recipe) => recipe.params.filter((param) => param.kind === "fromPrevious").map((param) => ({ operation, param }))));
  const produced = OPERATIONS.flatMap((operation) => operation.recipes.flatMap((recipe) => recipe.outputs.map((output) => ({ operation, output }))));
  const vectors = await embedTexts([...needs.map((item) => item.param.description), ...produced.map((item) => item.output.description)]);
  const needVectors = vectors.slice(0, needs.length);
  const producedVectors = vectors.slice(needs.length);
  const next = [...steps];
  for (let index = 0; index < next.length; index += 1) {
    const step = next[index];
    if (!step) continue;
    const clauseVector = pieceVectors[Math.max(0, pieces.indexOf(step.clause))] ?? [];
    for (const recipe of step.operation.recipes) {
      for (const param of recipe.params) {
        if (param.kind !== "fromPrevious") continue;
        const needIndex = needs.findIndex((item) => item.operation === step.operation && item.param === param);
        const wanted = needVectors[needIndex] ?? [];
        const covered = next.slice(0, index).some((prev) => prev.operation.recipes.some((prevRecipe) => prevRecipe.outputs.some((output) => {
          const outputIndex = produced.findIndex((item) => item.operation === prev.operation && item.output === output);
          return cosine(wanted, producedVectors[outputIndex] ?? []) >= 0.4;
        })));
        if (covered) continue;
        const providesItself = step.operation.recipes.some((own) => own.outputs.some((output) => {
          const outputIndex = produced.findIndex((item) => item.operation === step.operation && item.output === output);
          return cosine(wanted, producedVectors[outputIndex] ?? []) >= 0.45;
        }));
        if (providesItself) continue;
        const match = (operation: Operation) => {
          let field = 0;
          for (const candidate of operation.recipes.flatMap((item) => item.outputs)) {
            const outputIndex = produced.findIndex((item) => item.operation === operation && item.output === candidate);
            field = Math.max(field, cosine(wanted, producedVectors[outputIndex] ?? []));
          }
          return field;
        };
        const later = next.findIndex((item, itemIndex) => itemIndex > index && match(item.operation) >= 0.4);
        if (later > index) {
          const [moved] = next.splice(later, 1);
          if (moved) next.splice(index, 0, moved);
          index += 1;
          continue;
        }
        let best: { operation: Operation; score: number; field: number } | null = null;
        for (const [opIndex, operation] of OPERATIONS.entries()) {
          if (next.some((item) => item.operation.id === operation.id)) continue;
          const sameApp = operation.slug === step.operation.slug && operation.slug !== "utility";
          if (!sameApp && !namedIn(step.clause, operation.app)) continue;
          const clauseScore = cosine(clauseVector, opVectors[opIndex] ?? []);
          if (clauseScore < FLOOR) continue;
          const field = match(operation);
          if (!best || field > best.field) best = { operation, score: clauseScore, field };
        }
        if (best && best.field >= 0.45) {
          next.splice(index, 0, { operation: best.operation, clause: step.clause, score: best.score, role: "source" });
          index += 1;
        }
      }
    }
  }
  return next;
}

async function assemble(request: string, steps: Chosen[]): Promise<WorkflowFile> {
  const built: BuiltNode[] = [];
  const names = new Set<string>();
  const carried: Carried[] = [];
  for (const step of steps) {
    for (const recipe of step.operation.recipes) {
      const parameters = JSON.parse(JSON.stringify(recipe.parameters)) as Record<string, unknown>;
      const name = uniqueName(names, step.operation.speech);
      const immediate = built[built.length - 1]?.node.name ?? "";
      await fill(parameters, recipe, step.clause, request, step.operation, carried, immediate, steps.map((item) => item.operation.app));
      const node: N8nNode = {
        id: randomUUID(),
        name,
        type: recipe.type,
        typeVersion: recipe.typeVersion,
        position: [built.length * 240, 0],
        parameters,
      };
      if (recipe.credential) node.credentials = { [recipe.credential]: { id: "", name: "Connect this in n8n" } };
      built.push({ node, outputs: recipe.outputs });
      carried.push(...recipe.outputs.map((field) => ({ field, from: name })));
    }
  }
  const connections: WorkflowFile["connections"] = {};
  for (let index = 0; index < built.length - 1; index += 1) {
    const from = built[index]?.node.name;
    const to = built[index + 1]?.node.name;
    if (!from || !to) continue;
    connections[from] = { main: [[{ node: to, type: "main", index: 0 }]] };
  }
  return { name: request.slice(0, 80), nodes: built.map((item) => item.node), connections, settings: { executionOrder: "v1" } };
}

async function fill(parameters: Record<string, unknown>, recipe: Recipe, clause: string, request: string, operation: Operation, carried: Carried[], immediate: string, apps: string[]): Promise<void> {
  const outputs = carried.map((item) => item.field);
  const count = clause.match(/\b(?:last|latest|first|recent|newest)\s+(\d{1,4})\b/i)?.[1];
  const nouns = requestNouns(request, apps);
  const topicNouns = requestNouns(clause, apps);
  const texts = [
    count ? `how many, the last ${count}` : "",
    ...recipe.params.filter((param) => param.kind === "number").map((param) => param.description),
    ...topicNouns,
    ...recipe.params.filter((param) => param.kind === "text").map((param) => param.description),
    ...nouns,
    operation.description,
    ...recipe.params.filter((param) => param.kind === "fromPrevious" || param.kind === "columns").map((param) => param.description),
    ...outputs.map((output) => output.description),
  ].filter((item) => item.length > 0);
  if (texts.length === 0) return;
  const vectors = await embedTexts(texts);
  let cursor = 0;
  const countVector = count ? vectors[cursor++] : null;
  const numberParams = recipe.params.filter((param) => param.kind === "number");
  const numberVectors = vectors.slice(cursor, cursor + numberParams.length);
  cursor += numberParams.length;
  const topicVectors = vectors.slice(cursor, cursor + topicNouns.length);
  cursor += topicNouns.length;
  const textParams = recipe.params.filter((param) => param.kind === "text");
  const textVectors = vectors.slice(cursor, cursor + textParams.length);
  cursor += textParams.length;
  const nounVectors = vectors.slice(cursor, cursor + nouns.length);
  cursor += nouns.length;
  const operationVector = vectors[cursor] ?? [];
  cursor += 1;
  const flowParams = recipe.params.filter((param) => param.kind === "fromPrevious" || param.kind === "columns");
  const flowVectors = vectors.slice(cursor, cursor + flowParams.length);
  cursor += flowParams.length;
  const outputVectors = vectors.slice(cursor, cursor + outputs.length);

  if (count && countVector) {
    let best = -1;
    let score = 0;
    numberParams.forEach((param, index) => {
      const next = cosine(countVector, numberVectors[index] ?? []);
      if (next > score) {
        score = next;
        best = index;
      }
    });
    const param = numberParams[best];
    if (param && score >= FIELD_FLOOR) setPath(parameters, param.path, recipe.type.includes("http") || recipe.type.includes("facebook") ? count : Number(count));
  }

  textParams.forEach((param, index) => {
    let bestNoun = "";
    let score = 0;
    topicNouns.forEach((noun, nounIndex) => {
      if (appStem(noun)) return;
      const next = cosine(topicVectors[nounIndex] ?? [], textVectors[index] ?? []);
      if (next > score) {
        score = next;
        bestNoun = noun;
      }
    });
    if (bestNoun && score >= 0.28) setPath(parameters, param.path, bestNoun);
  });

  for (let index = 0; index < flowParams.length; index += 1) {
    const param = flowParams[index];
    if (!param) continue;
    if (param.kind === "columns") {
      const columns: Record<string, string> = {};
      nouns.forEach((noun, nounIndex) => {
        let best: OutputField | null = null;
        let score = 0;
        outputs.forEach((output, outputIndex) => {
          const next = cosine(nounVectors[nounIndex] ?? [], outputVectors[outputIndex] ?? []);
          if (next > score) {
            score = next;
            best = output;
          }
        });
        const aboutThisStep = cosine(nounVectors[nounIndex] ?? [], operationVector);
        const source = carried.find((item) => item.field === best);
        if (best && source && score >= FIELD_FLOOR && score > aboutThisStep) columns[noun.charAt(0).toUpperCase() + noun.slice(1)] = expression(source, immediate);
      });
      const fallback = carried[0];
      if (Object.keys(columns).length === 0 && fallback) columns.Details = expression(fallback, immediate);
      setPath(parameters, param.path, columns);
      continue;
    }
    let best: OutputField | null = null;
    let score = 0;
    for (const [outputIndex, output] of outputs.entries()) {
      const next = cosine(flowVectors[index] ?? [], outputVectors[outputIndex] ?? []);
      if (next > score) {
        score = next;
        best = output;
      }
    }
    if (!best || score < FIELD_FLOOR) continue;
    const chosen = best;
    const source = carried.find((item) => item.field === chosen);
    if (!source) continue;
    const value = expression(source, immediate);
    if (recipe.codeField && param.path === recipe.codeField) {
      const code = parameters.jsCode;
      if (typeof code === "string") parameters.jsCode = code.replaceAll(recipe.codeField, chosen.name);
      continue;
    }
    setPath(parameters, param.path, value);
  }
}

function expression(item: Carried, immediate: string): string {
  const path = item.field.path ?? item.field.name;
  if (item.from === immediate) return `={{ $json.${path} }}`;
  return `={{ $('${item.from.replaceAll("'", "\\'")}').item.json.${path} }}`;
}

function appStem(noun: string): boolean {
  return OPERATIONS.some((operation) => operation.app.toLowerCase().split(/[^a-z0-9]+/).some((word) => word.length > 2 && (word.startsWith(noun) || noun.startsWith(word))));
}

function setPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.match(/[^.[\]]+/g) ?? [];
  if (parts.length === 0) return;
  let cursor: unknown = root;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index] ?? "";
    const nextKey = parts[index + 1] ?? "";
    const asRecord = cursor as Record<string, unknown>;
    if (asRecord[key] == null) asRecord[key] = /^\d+$/.test(nextKey) ? [] : {};
    cursor = asRecord[key];
  }
  const last = parts[parts.length - 1] ?? "";
  (cursor as Record<string, unknown>)[last] = value;
}

function uniqueName(names: Set<string>, base: string): string {
  const clean = base.trim() || "Step";
  if (!names.has(clean)) {
    names.add(clean);
    return clean;
  }
  let index = 2;
  while (names.has(`${clean} ${index}`)) index += 1;
  const name = `${clean} ${index}`;
  names.add(name);
  return name;
}

function replyFor(speeches: string[]): string {
  if (speeches.length === 0) return "I'll build that workflow.";
  const spoken = speeches.map((speech) => `${speech.charAt(0).toLowerCase()}${speech.slice(1)}`);
  return `I'll ${spoken.join(", then ")}.`;
}
