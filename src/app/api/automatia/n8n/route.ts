import { validateWorkflow, type WorkflowFile } from "@/lib/n8n-templates";

export const maxDuration = 30;

function configured() {
  return Boolean(process.env.N8N_BASE_URL?.trim() && process.env.N8N_API_KEY?.trim());
}

export async function GET() {
  return Response.json({ configured: configured() });
}

export async function POST(request: Request) {
  if (!configured()) return Response.json({ error: "n8n isn't connected on this server." }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the workflow as JSON." }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as { confirm?: unknown; workflow?: WorkflowFile }) : {};
  if (record.confirm !== true) return Response.json({ error: "Confirm before creating it in n8n." }, { status: 400 });
  const workflow = record.workflow;
  if (!workflow) return Response.json({ error: "Choose a workflow first." }, { status: 400 });
  const check = validateWorkflow(workflow);
  if (!check.ok) return Response.json({ error: "That workflow isn't ready to import." }, { status: 400 });
  const base = process.env.N8N_BASE_URL?.trim().replace(/\/$/, "") ?? "";
  try {
    const response = await fetch(`${base}/api/v1/workflows`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-N8N-API-KEY": process.env.N8N_API_KEY?.trim() ?? "" },
      body: JSON.stringify({ name: workflow.name, nodes: workflow.nodes, connections: workflow.connections, settings: workflow.settings ?? { executionOrder: "v1" } }),
    });
    if (!response.ok) return Response.json({ error: "n8n didn't accept the workflow." }, { status: 502 });
    const data = (await response.json().catch(() => null)) as { id?: string; name?: string } | null;
    return Response.json({ id: data?.id ?? "", name: data?.name || workflow.name });
  } catch {
    return Response.json({ error: "I couldn't reach n8n." }, { status: 502 });
  }
}
