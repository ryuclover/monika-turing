import { ensureSchema, getSql } from "@/lib/db";

export type MonikaActivityKind =
  | "idle"
  | "searching"
  | "reading_link"
  | "coding"
  | "twitter";

export async function setMonikaActivity(
  kind: MonikaActivityKind,
  label: string
) {
  try {
    await ensureSchema();
    const sql = getSql();
    await sql`
      INSERT INTO monika_activity (id, kind, label, updated_at)
      VALUES ('global', ${kind}, ${label}, NOW())
      ON CONFLICT (id) DO UPDATE
      SET kind = ${kind}, label = ${label}, updated_at = NOW()
    `;
  } catch {
    // non-fatal
  }
}

export async function clearMonikaActivity() {
  await setMonikaActivity("idle", "");
}

export async function getMonikaActivity(): Promise<{
  kind: MonikaActivityKind;
  label: string;
}> {
  try {
    await ensureSchema();
    const sql = getSql();
    const rows = (await sql`
      SELECT kind, label, updated_at
      FROM monika_activity
      WHERE id = 'global'
      LIMIT 1
    `) as Array<{ kind: string; label: string; updated_at: string }>;

    if (rows.length === 0) return { kind: "idle", label: "" };

    const ageMs = Date.now() - new Date(rows[0].updated_at).getTime();
    if (ageMs > 4 * 60 * 1000) {
      return { kind: "idle", label: "" };
    }

    return {
      kind: (rows[0].kind as MonikaActivityKind) || "idle",
      label: rows[0].label || "",
    };
  } catch {
    return { kind: "idle", label: "" };
  }
}
