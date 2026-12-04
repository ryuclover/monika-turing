import fs from "node:fs/promises";
import path from "node:path";

export interface FoundImage {
  url: string;
  title: string;
}

export async function searchPublicImages(
  query: string,
  limit = 4
): Promise<FoundImage[]> {
  const q = query.trim().slice(0, 120);
  if (!q) return [];

  // 1. Tenta Openverse (CC/domínio público, rápido e sem API key)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(
      `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=${limit}`,
      {
        signal: controller.signal,
        headers: { "User-Agent": "MonikaAgent/1.0" },
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const results = Array.isArray(data?.results) ? data.results : [];
      const valid = results
        .filter(
          (r: { url?: string }) =>
            typeof r.url === "string" &&
            /\.(jpe?g|png|webp)(\?|$)/i.test(r.url)
        )
        .map((r: { url: string; title?: string }) => ({
          url: r.url,
          title: r.title || q,
        }));
      if (valid.length > 0) return valid;
    }
  } catch {
    // fallback abaixo
  }

  // 2. Fallback Wikimedia Commons
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}&gsrlimit=${limit}&prop=imageinfo&iiprop=url|mime&format=json`,
      {
        signal: controller.signal,
        headers: { "User-Agent": "MonikaAgent/1.0" },
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
      const valid: FoundImage[] = [];
      for (const p of pages as Array<{
        title?: string;
        imageinfo?: Array<{ url?: string; mime?: string }>;
      }>) {
        const info = p?.imageinfo?.[0];
        if (
          info?.url &&
          info?.mime &&
          /^image\/(jpeg|png|webp)$/i.test(info.mime)
        ) {
          valid.push({
            url: info.url,
            title: p.title || q,
          });
        }
      }
      return valid;
    }
  } catch {
    // ignore
  }

  return [];
}

const TEMP_DIR = "/tmp/monika-files";

export async function saveTempFile(
  filename: string,
  content: Buffer | string
): Promise<string> {
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const fullPath = path.join(TEMP_DIR, safeName);
  await fs.writeFile(fullPath, content);
  return fullPath;
}
