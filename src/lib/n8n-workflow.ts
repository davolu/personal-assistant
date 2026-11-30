export type N8nNode = {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  position: number[];
  parameters: Record<string, unknown>;
  credentials?: Record<string, { id: string; name: string }>;
};

export type WorkflowFile = {
  name: string;
  nodes: N8nNode[];
  connections: Record<string, { main?: { node?: string; type?: string; index?: number }[][] }>;
  settings?: { executionOrder?: string };
};

export function validateWorkflow(workflow: WorkflowFile): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!workflow || !Array.isArray(workflow.nodes) || workflow.nodes.length === 0) errors.push("Add at least one step.");
  const names = new Set<string>();
  for (const node of workflow.nodes ?? []) {
    if (!node.id) errors.push("A step is missing its id.");
    if (!node.name) errors.push("A step is missing its name.");
    if (!node.type) errors.push("A step is missing its type.");
    if (typeof node.typeVersion !== "number") errors.push("A step is missing its type version.");
    if (!Array.isArray(node.position) || node.position.length < 2) errors.push("A step is missing its position.");
    if (!node.parameters || typeof node.parameters !== "object") errors.push("A step is missing its parameters.");
    if (node.name) names.add(node.name);
    for (const credential of Object.values(node.credentials ?? {})) {
      if (credential.id !== "") errors.push("A credential was filled in. Leave it for n8n.");
    }
  }
  for (const [from, outs] of Object.entries(workflow.connections ?? {})) {
    if (!names.has(from)) errors.push("A connection starts at a missing step.");
    for (const row of outs.main ?? []) {
      for (const link of row ?? []) {
        if (link?.node && !names.has(link.node)) errors.push("A connection points at a missing step.");
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function importInstructions(): string[] {
  return [
    "In n8n, open the menu and choose Import from File.",
    "Pick the file you downloaded, or paste the copied workflow.",
    "Connect your accounts where n8n asks, then turn it on.",
  ];
}
