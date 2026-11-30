import { buildWorkflow } from "@/lib/n8n-build";
import { validateWorkflow } from "@/lib/n8n-workflow";

export const maxDuration = 60;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the request as JSON." }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as { text?: unknown; steps?: unknown }) : {};
  const text = typeof record.text === "string" ? record.text.trim() : "";
  if (!text) return Response.json({ error: "Say what you want to happen." }, { status: 400 });
  const steps = Array.isArray(record.steps) ? record.steps.filter((step): step is string => typeof step === "string") : undefined;
  try {
    const built = await buildWorkflow(text.slice(0, 500), steps);
    if (!built || !validateWorkflow(built.workflow).ok) return Response.json({ error: "I couldn't build that. Try saying it another way." }, { status: 404 });
    return Response.json({ reply: built.reply, instructions: built.instructions, card: { name: built.name, steps: built.steps.map((step) => step.speech), apps: built.apps, workflow: built.workflow } });
  } catch (error) {
    console.error("workflow build failed", error);
    return Response.json({ error: "I couldn't build that. Try again." }, { status: 502 });
  }
}
