import { importInstructions, matchRequest, validateWorkflow } from "@/lib/n8n-templates";

export const maxDuration = 60;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the request as JSON." }, { status: 400 });
  }
  const text = body && typeof body === "object" && typeof (body as { text?: unknown }).text === "string" ? (body as { text: string }).text.trim() : "";
  if (!text) return Response.json({ error: "Say what you want to happen." }, { status: 400 });
  try {
    const matched = await matchRequest(text.slice(0, 500));
    const cards = matched.cards.filter((card) => validateWorkflow(card.workflow).ok);
    if (cards.length === 0) return Response.json({ error: "I couldn't find a workflow for that." }, { status: 404 });
    return Response.json({ reply: matched.reply, instructions: importInstructions(), cards });
  } catch (error) {
    console.error("template match failed", error);
    return Response.json({ error: "I couldn't look through the workflows. Try again." }, { status: 502 });
  }
}
