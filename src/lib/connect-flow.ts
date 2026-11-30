/** What a connect click should do. Signed-out people never get a blank tab. */
export function planConnect(input: { signedOut: boolean; status: number; url?: string; secret?: boolean; slug: string }): { openBlank: boolean; signIn: string | null; closeBlank: boolean; navigate: string | null; retry: boolean } {
  const next = `/automatia?connect=${encodeURIComponent(input.slug)}`;
  const signIn = `/signin?next=${encodeURIComponent(next)}`;
  if (input.signedOut || input.status === 401) return { openBlank: false, signIn, closeBlank: input.status === 401, navigate: null, retry: false };
  if (input.secret) return { openBlank: true, signIn: null, closeBlank: true, navigate: null, retry: false };
  if (input.url) return { openBlank: true, signIn: null, closeBlank: false, navigate: input.url, retry: false };
  return { openBlank: true, signIn: null, closeBlank: true, navigate: null, retry: true };
}
