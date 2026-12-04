function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) || [];
  const cleaned = matches
    .map((u) => u.replace(/[.,!?;:)]+$/, ""))
    .filter(isPublicHttpUrl);
  return Array.from(new Set(cleaned)).slice(0, 2);
}

async function fetchViaJina(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`https://r.jina.ai/${url}`, {
      signal: controller.signal,
      headers: {
        Accept: "text/plain",
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.trim() ? text.trim().slice(0, 8000) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDirectHtmlText(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MonikaReader/1.0)",
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text") && !contentType.includes("json")) {
      return null;
    }
    const raw = await res.text();
    const stripped = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return stripped ? stripped.slice(0, 6000) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readExternalUrlsFromText(
  text: string
): Promise<string | null> {
  const urls = extractUrls(text);
  if (urls.length === 0) return null;

  const results = await Promise.all(
    urls.map(async (url) => {
      const content =
        (await fetchViaJina(url)) || (await fetchDirectHtmlText(url));
      if (!content) {
        return `URL: ${url}\n(Não foi possível acessar ou extrair texto deste link.)`;
      }
      return `URL: ${url}\nContent:\n${content}`;
    })
  );

  return results.join("\n\n---\n\n");
}
