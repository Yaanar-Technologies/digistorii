import type { PoolClient } from "pg";
import { normalizePosBillSettings, type PosBillSettings } from "@/lib/posBillSettings";

type Db = Pick<PoolClient, "query">;

export async function ensurePosBillSettingsTable(db: Db, schema: string) {
  const exists = await db.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'pos_bill_settings' LIMIT 1`,
    [schema]
  );
  if (exists.rowCount) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS "${schema}".pos_bill_settings (
      id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_by VARCHAR(150),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
}

export async function loadPosBillSettings(db: Db, schema: string): Promise<PosBillSettings> {
  try {
    const res = await db.query(`SELECT settings FROM "${schema}".pos_bill_settings WHERE id = 1`);
    return normalizePosBillSettings(res.rows[0]?.settings);
  } catch {
    return normalizePosBillSettings(null);
  }
}

export async function savePosBillSettings(db: Db, schema: string, settings: PosBillSettings, user: string) {
  await ensurePosBillSettingsTable(db, schema);
  await db.query(
    `INSERT INTO "${schema}".pos_bill_settings (id, settings, updated_by, updated_at)
     VALUES (1, $1::jsonb, $2, NOW())
     ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(normalizePosBillSettings(settings)), user]
  );
}
