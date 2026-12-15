// The test registry in Lakebase: its tables, and the first fill from the tests that exist in the test data.
import { z } from 'zod';

export type Db = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

// Postgres schema of the registry. The deployed app's service principal creates it and so owns it; a local run uses
// its own (REGISTRY_SCHEMA in .env), because one role cannot use a schema another role owns.
export const PG = process.env.REGISTRY_SCHEMA ?? 'cro';
if (!/^[a-z_]+$/.test(PG)) throw new Error('REGISTRY_SCHEMA must be lowercase letters and underscores');

export const SETUP_SQL = `
  CREATE SCHEMA IF NOT EXISTS ${PG};
  CREATE SEQUENCE IF NOT EXISTS ${PG}.test_number START 500;
  CREATE TABLE IF NOT EXISTS ${PG}.tests (
    test_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    area TEXT NOT NULL DEFAULT '',
    tool TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    hypothesis TEXT NOT NULL DEFAULT '',
    funnel_step TEXT NOT NULL,
    primary_metric TEXT NOT NULL,
    owner TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('idea', 'planned', 'running', 'completed')),
    decision TEXT,
    decision_note TEXT,
    start_date DATE,
    end_date DATE,
    variants TEXT NOT NULL,
    traffic_pct INT NOT NULL,
    mde_pct NUMERIC NOT NULL,
    baseline_cr NUMERIC NOT NULL,
    required_sample BIGINT NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'import',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS ${PG}.activity (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    test_key TEXT NOT NULL REFERENCES ${PG}.tests(test_key) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS activity_test ON ${PG}.activity (test_key, at DESC);
`;

const Seed = z.array(z.object({
  test_key: z.string(), project_id: z.string(), project_name: z.string(), area: z.string(), tool: z.string(),
  name: z.string(), hypothesis: z.string(), funnel_step: z.string(), primary_metric: z.string(), owner: z.string(),
  status: z.string(), decision: z.string().nullish(), start_date: z.string().nullish(), end_date: z.string().nullish(),
  variants: z.string(), traffic_pct: z.coerce.number(), mde_pct: z.coerce.number(), baseline_cr: z.coerce.number(),
  required_sample: z.coerce.number(),
}));

/** The single JSON cell of a one-row, one-column statement result, whichever shape the result arrives in. */
export function firstCell(result: unknown): unknown {
  const rows: unknown = Array.isArray(result) ? result
    : result && typeof result === 'object' && 'data_array' in result ? result.data_array
    : result && typeof result === 'object' && 'data' in result ? result.data : [];
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  const cell: unknown = Array.isArray(first) ? first[0] : first && typeof first === 'object' ? Object.values(first)[0] : first;
  if (cell == null) throw new Error('the test data returned no rows');
  return typeof cell === 'string' ? JSON.parse(cell) : cell; // a JSON column can arrive as text or already parsed
}

const SYNC_MS = 5 * 60_000;
let lastSync = 0;
let running: Promise<void> | null = null;

/** Keeps the registry in step with <schema>.experiments, at most every 5 minutes: adds tests that are new there and
 * refreshes the ones imported from it (created_by 'import'), so the app shows the same tests as Unity Catalog and Genie
 * after the data job runs again. An imported test someone changed in the app keeps its status, decision and dates;
 * tests launched in the app are never touched. */
export async function seedRegistry(db: Db, warehouse: (statement: string) => Promise<unknown>, schema: string) {
  if (Date.now() - lastSync < SYNC_MS) return;
  if (running) return running;
  running = (async () => {
    const result = await warehouse(`SELECT to_json(collect_list(struct(*))) AS tests FROM ${schema}.experiments`);
    const tests = Seed.parse(firstCell(result));
    if (tests.length === 0) throw new Error('the test data is empty, run the mock data job');
    const untouched = `${PG}.tests.updated_at = ${PG}.tests.created_at`;
    const keep = (col: string) => `${col} = CASE WHEN ${untouched} THEN EXCLUDED.${col} ELSE ${PG}.tests.${col} END`;
    const { rows } = await db(
      `INSERT INTO ${PG}.tests (test_key, project_id, project_name, area, tool, name, hypothesis, funnel_step, primary_metric,
         owner, status, decision, start_date, end_date, variants, traffic_pct, mde_pct, baseline_cr, required_sample)
       SELECT test_key, project_id, project_name, area, tool, name, hypothesis, funnel_step, primary_metric,
         owner, status, decision, start_date, end_date, variants, traffic_pct, mde_pct, baseline_cr, required_sample
       FROM jsonb_to_recordset($1::jsonb) AS t(test_key text, project_id text, project_name text, area text, tool text,
         name text, hypothesis text, funnel_step text, primary_metric text, owner text, status text, decision text,
         start_date date, end_date date, variants text, traffic_pct int, mde_pct numeric, baseline_cr numeric,
         required_sample bigint)
       ON CONFLICT (test_key) DO UPDATE SET
         project_id = EXCLUDED.project_id, project_name = EXCLUDED.project_name, area = EXCLUDED.area, tool = EXCLUDED.tool,
         name = EXCLUDED.name, hypothesis = EXCLUDED.hypothesis, funnel_step = EXCLUDED.funnel_step,
         primary_metric = EXCLUDED.primary_metric, owner = EXCLUDED.owner, variants = EXCLUDED.variants,
         traffic_pct = EXCLUDED.traffic_pct, mde_pct = EXCLUDED.mde_pct, baseline_cr = EXCLUDED.baseline_cr,
         required_sample = EXCLUDED.required_sample,
         ${keep('status')}, ${keep('decision')}, ${keep('start_date')}, ${keep('end_date')}
       WHERE ${PG}.tests.created_by = 'import'
       RETURNING test_key`,
      [JSON.stringify(tests)]);
    console.log(`[registry] in step with ${schema}.experiments: ${rows.length} of ${tests.length} tests added or refreshed`);
    lastSync = Date.now();
  })().finally(() => { running = null; });
  return running;
}
