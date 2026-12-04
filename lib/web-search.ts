const SEARCH_TRIGGER_REGEX =
  /\b(pesquis[ae]|procur[ae]|busca|busque|google|na internet|na web|not[ií]cias?|o que [eé] |quem [eé] |quando foi|lan[cç]amento|pre[cç]o|search|look up|find out)\b/i;

export async function searchWebIfNeeded(
  userMessage: string
): Promise<string | null> {
  // Se já tem URL explícita, o url-reader cuida disso
  if (/https?:\/\//i.test(userMessage)) return null;
  if (!SEARCH_TRIGGER_REGEX.test(userMessage)) return null;

  const query = userMessage.trim().slice(0, 180);
  if (!query) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(
      `https://s.jina.ai/${encodeURIComponent(query)}`,
      {
        signal: controller.signal,
        headers: {
          Accept: "text/plain",
        },
      }
    );
    if (!res.ok) return null;
    const text = await res.text();
    const clean = text.trim();
    return clean ? clean.slice(0, 7000) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
