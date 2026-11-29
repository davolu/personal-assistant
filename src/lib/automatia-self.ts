import { chooseSelfTool, extractOptions, logAutomatia, normalizeListedTool, optionsFromAccount, selfIdentity, slugBag, type ListedTool } from "@/lib/automatia-live";
import { createComposioProvider, listActiveConnections } from "@/lib/composio-provider";

export type SelfLookup = { options: { id: string; label: string }[]; reason: string };

/** The signed-in user's own accounts for one toolkit. Connected-account metadata first, then a GET_ME-style tool. */
export async function selfOptions(userId: string, toolkit: string): Promise<SelfLookup> {
  const wanted = toolkit.trim().toLowerCase();
  if (!process.env.COMPOSIO_API_KEY || !wanted) return { options: [], reason: "no_api_key" };
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const accounts = await listActiveConnections(composio, userId);
    const matched = accounts.filter((account) => account.toolkit?.slug?.toLowerCase() === wanted);
    const fromAccounts = uniqueOptions(matched.flatMap((account) => optionsFromAccount(account)));
    if (fromAccounts.length) return { options: fromAccounts, reason: "account_metadata" };
    if (matched.length === 0) logAutomatia("self", "no_connected_account", { toolkit: wanted });
    const tools = await listSelfTools(composio, wanted);
    const tool = chooseSelfTool(tools);
    if (!tool) {
      logAutomatia("self", "no_self_tool", { toolkit: wanted, tools: tools.length });
      return { options: [], reason: "no_self_tool" };
    }
    const provider = createComposioProvider({ slugsForUser: async () => slugBag([wanted]) });
    const outcome = await provider.call(userId, tool.slug, {});
    if (!outcome.ok) {
      logAutomatia("self", "self_tool_failed", { toolkit: wanted, tool: tool.slug, code: outcome.error?.code || "failed" });
      return { options: [], reason: "self_tool_failed" };
    }
    const options = uniqueOptions([...selfIdentity(outcome.data), ...extractOptions(outcome.data)]);
    if (!options.length) {
      logAutomatia("self", "self_tool_empty", { toolkit: wanted, tool: tool.slug });
      return { options: [], reason: "self_tool_empty" };
    }
    return { options, reason: "self_tool" };
  } catch {
    logAutomatia("self", "self_lookup_failed", { toolkit: wanted });
    return { options: [], reason: "self_lookup_failed" };
  }
}

async function listSelfTools(composio: { tools: { getRawComposioTools: (query: { toolkits: string[]; search?: string; limit?: number }) => Promise<unknown> } }, toolkit: string): Promise<ListedTool[]> {
  const queries = [{ toolkits: [toolkit], search: "authenticated user", limit: 20 }, { toolkits: [toolkit], limit: 40 }];
  const seen = new Set<string>();
  const tools: ListedTool[] = [];
  for (const query of queries) {
    try {
      const raw = (await composio.tools.getRawComposioTools(query)) as unknown;
      const list = Array.isArray(raw) ? raw : [];
      for (const item of list) {
        const tool = normalizeListedTool(item);
        if (!tool || seen.has(tool.slug)) continue;
        seen.add(tool.slug);
        tools.push(tool);
      }
    } catch {
      logAutomatia("self", "tool_list_failed", { toolkit });
    }
  }
  return tools;
}

function uniqueOptions(options: { id: string; label: string }[]): { id: string; label: string }[] {
  const seen = new Set<string>();
  return options
    .filter((option) => {
      if (!option.id || option.id.startsWith("ca_") || seen.has(option.id.toLowerCase())) return false;
      seen.add(option.id.toLowerCase());
      return true;
    })
    .slice(0, 8);
}
