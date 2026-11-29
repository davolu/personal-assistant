import { chooseSelfTool, extractOptions, normalizeListedTool, optionsFromAccount, slugBag, type ListedTool } from "@/lib/automatia-live";
import { createComposioProvider, listActiveConnections } from "@/lib/composio-provider";

/** The signed-in user's own accounts for one toolkit. Connected-account metadata first, then a GET_ME-style tool. */
export async function selfOptions(userId: string, toolkit: string): Promise<{ id: string; label: string }[]> {
  const wanted = toolkit.trim().toLowerCase();
  if (!process.env.COMPOSIO_API_KEY || !wanted) return [];
  try {
    const { Composio } = await import("@composio/core");
    const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
    const accounts = await listActiveConnections(composio, userId);
    const fromAccounts = accounts.filter((account) => account.toolkit?.slug?.toLowerCase() === wanted).flatMap((account) => optionsFromAccount(account));
    if (fromAccounts.length) return uniqueOptions(fromAccounts);
    const raw = (await composio.tools.getRawComposioTools({ toolkits: [wanted], limit: 40 })) as unknown;
    const tools = (Array.isArray(raw) ? raw : []).map((item) => normalizeListedTool(item)).filter((item): item is ListedTool => item !== null);
    const tool = chooseSelfTool(tools);
    if (!tool) return [];
    const provider = createComposioProvider({ slugsForUser: async () => slugBag([wanted]) });
    const outcome = await provider.call(userId, tool.slug, {});
    if (!outcome.ok) return [];
    return uniqueOptions(extractOptions(outcome.data));
  } catch {
    return [];
  }
}

function uniqueOptions(options: { id: string; label: string }[]): { id: string; label: string }[] {
  const seen = new Set<string>();
  return options
    .filter((option) => {
      if (!option.id || option.id.startsWith("ca_") || seen.has(option.id)) return false;
      seen.add(option.id);
      return true;
    })
    .slice(0, 8);
}
