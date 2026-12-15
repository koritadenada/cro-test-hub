// CRO test hub (AppKit). Plugins:
//   analytics  test results from Unity Catalog through the SQL warehouse (config/queries/*.sql)
//   lakebase   what the CRO team writes: the test registry, the roadmap and the activity log
import { analytics, createApp, genie, lakebase, server } from '@databricks/appkit';
import type { Request } from 'express';
import { z } from 'zod';
import { PG, SETUP_SQL, firstCell, seedRegistry, type Db } from './registry';
import { SIMULATOR_SQL, liveState, liveSummaries, startSimulation, stopSimulation } from './simulator';

const SCHEMA = process.env.CRO_SCHEMA ?? '';
if (!/^[\w-]+\.[\w-]+$/.test(SCHEMA)) throw new Error('CRO_SCHEMA must be set to <catalog>.<schema>');

const emailOf = (req: Request) => String(req.headers['x-forwarded-email'] ?? req.headers['x-forwarded-user'] ?? 'local.developer@example.com');
/** The person's name as people write it, from the sign-in email: first.last@company becomes First Last. */
const userOf = (req: Request) => emailOf(req).split('@')[0].split(/[._-]+/).filter(Boolean)
  .map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');

const STATUSES = ['idea', 'planned', 'running', 'completed'] as const;
const DECISIONS = ['Shipped', 'Rejected', 'Inconclusive'] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const NewTest = z.object({
  project_id: z.string().min(1).max(80),
  project_name: z.string().min(1).max(120),
  area: z.string().max(80).default(''),
  tool: z.string().max(80).default(''),
  name: z.string().min(3).max(160),
  hypothesis: z.string().max(1000).default(''),
  funnel_step: z.string().min(1).max(80),
  primary_metric: z.string().min(1).max(80),
  owner: z.string().max(120).default(''),
  status: z.enum(['idea', 'planned', 'running']),
  start_date: day.nullable().default(null),
  end_date: day.nullable().default(null),
  variants: z.array(z.string().min(1).max(60)).min(2).max(4),
  traffic_pct: z.number().int().min(1).max(100),
  mde_pct: z.number().min(0.5).max(50),
  baseline_cr: z.number().min(0).max(1),
  required_sample: z.number().int().nonnegative(),
});

const Change = z.object({
  status: z.enum(STATUSES).optional(),
  decision: z.enum(DECISIONS).optional(),
  note: z.string().max(1000).optional(),
  start_date: day.nullable().optional(),
  end_date: day.nullable().optional(),
});

const COLUMNS = `test_key, project_id, project_name, area, tool, name, hypothesis, funnel_step, primary_metric, owner,
  status, decision, decision_note, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
  variants, traffic_pct, mde_pct::float8 AS mde_pct, baseline_cr::float8 AS baseline_cr, required_sample::float8 AS required_sample,
  created_by, created_at, updated_at, simulated`;

createApp({
  // no query cache: a refresh of the test data shows on the next read
  cache: { enabled: false },
  // genie: the Genie bubble, answered as the signed-in user over DATABRICKS_GENIE_SPACE_ID
  // without a Genie space configured the app runs without the Ask tab
  plugins: [analytics(), lakebase(), ...(process.env.DATABRICKS_GENIE_SPACE_ID ? [genie()] : []), server()],
  async onPluginsReady(appkit) {
    const db: Db = (text, params) => appkit.lakebase.query(text, params);
    await db(SETUP_SQL);
    await db(SIMULATOR_SQL);
    // owners and actors are shown by name; rows saved with a sign-in email before that are renamed once
    await db(`UPDATE ${PG}.tests SET owner = initcap(regexp_replace(split_part(owner, '@', 1), '[._-]+', ' ', 'g')) WHERE owner LIKE '%@%'`);
    await db(`UPDATE ${PG}.activity SET actor = initcap(regexp_replace(split_part(actor, '@', 1), '[._-]+', ' ', 'g')) WHERE actor LIKE '%@%'`);
    // the registry starts from the tests that already exist in the test data; retried until the data is there
    const seeded = () => seedRegistry(db, (statement) => appkit.analytics.query(statement, undefined, { format: 'JSON_ARRAY', disposition: 'INLINE' }), SCHEMA);
    await seeded().catch((e: Error) => console.warn('[registry] not seeded yet:', e.message));

    // The products the signed-in user may see. Read as the user, so the Unity Catalog policy decides; in an App Space
    // with a role, that is the role's products. The registry lives in Lakebase, outside Unity Catalog, so the app
    // applies the same list to it.
    const visibleProjects = async (req: Request) => {
      const result = await appkit.analytics.asUser(req).query(
        `SELECT to_json(collect_list(project_id)) AS ids FROM ${SCHEMA}.projects`, undefined, { format: 'JSON_ARRAY', disposition: 'INLINE' });
      return new Set(z.array(z.string()).parse(firstCell(result)));
    };
    const visibleTest = async (req: Request, key: string) => {
      const { rows } = await db(`SELECT project_id FROM ${PG}.tests WHERE test_key = $1`, [key]);
      return rows.length > 0 && (await visibleProjects(req)).has(String(rows[0].project_id));
    };

    const json = { format: 'JSON_ARRAY', disposition: 'INLINE' } as const;

    appkit.server.extend((app) => {
      // Who the user is to Unity Catalog, and the teams they belong to (team groups, src/governance/teams.json). Everything
      // runs as the signed-in user, so the row filter policy shows each person the products of their teams; someone in no
      // team group sees every product their own grants allow.
      app.get('/api/config', async (req, res) => {
        const Teams = z.array(z.object({ team: z.string(), label: z.string(), products: z.number().nullish() }));
        const [actingAs, teams] = await Promise.all([
          appkit.analytics.asUser(req).query("SELECT to_json(named_struct('who', session_user())) AS who", undefined, json)
            .then((r: unknown) => z.object({ who: z.string() }).parse(firstCell(r)).who)
            .catch((e: Error) => { console.warn('[config] session_user failed:', e.message); return ''; }),
          appkit.analytics.asUser(req).query(`SELECT to_json(collect_list(struct(team, label, products))) AS teams
            FROM ${SCHEMA}.teams WHERE is_account_group_member(role)`, undefined, json)
            .then((r: unknown) => Teams.parse(firstCell(r)))
            .catch((e: Error) => { console.warn('[config] teams failed:', e.message); return []; }),
        ]);
        res.json({ schema: SCHEMA, user: userOf(req), email: emailOf(req), actingAs, genie: Boolean(process.env.DATABRICKS_GENIE_SPACE_ID), teams });
      });

      app.get('/api/tests', async (req, res) => {
        try {
          await seeded();
          const visible = await visibleProjects(req);
          const { rows } = await db(`SELECT ${COLUMNS} FROM ${PG}.tests ORDER BY test_key DESC`);
          res.json(rows.filter((r) => visible.has(String(r.project_id))));
        } catch (e) {
          console.error('list tests', e);
          res.status(500).json({ error: 'Could not load the tests' });
        }
      });

      app.get('/api/tests/:key/activity', async (req, res) => {
        try {
          if (!(await visibleTest(req, req.params.key))) {
            res.status(404).json({ error: 'Test not found' });
            return;
          }
          const { rows } = await db(
            `SELECT actor, action, detail, at FROM ${PG}.activity WHERE test_key = $1 ORDER BY at DESC LIMIT 50`, [req.params.key]);
          res.json(rows);
        } catch (e) {
          console.error('activity', e);
          res.status(500).json({ error: 'Could not load the activity' });
        }
      });

      // tests launched in the app: simulated traffic and results (see simulator.ts)
      app.get('/api/live', async (req, res) => {
        try {
          const visible = await visibleProjects(req);
          const { rows } = await db(`SELECT test_key, project_id FROM ${PG}.tests`);
          const keys = new Set(rows.filter((r) => visible.has(String(r.project_id))).map((r) => String(r.test_key)));
          res.json((await liveSummaries(db)).filter((s) => keys.has(s.test_key)));
        } catch (e) {
          console.error('live summaries', e);
          res.status(500).json({ error: 'Could not load the live results' });
        }
      });

      app.get('/api/tests/:key/live', async (req, res) => {
        try {
          if (!(await visibleTest(req, req.params.key))) {
            res.status(404).json({ error: 'No live data for this test' });
            return;
          }
          const state = await liveState(db, req.params.key);
          if (!state) {
            res.status(404).json({ error: 'No live data for this test' });
            return;
          }
          res.json(state);
        } catch (e) {
          console.error('live state', e);
          res.status(500).json({ error: 'Could not load the live results' });
        }
      });

      app.post('/api/tests', async (req, res) => {
        const parsed = NewTest.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
          return;
        }
        const t = parsed.data;
        const user = userOf(req);
        try {
          if (!(await visibleProjects(req)).has(t.project_id)) {
            res.status(403).json({ error: 'You cannot launch tests on this product' });
            return;
          }
          const { rows } = await db(
            `INSERT INTO ${PG}.tests (test_key, project_id, project_name, area, tool, name, hypothesis, funnel_step, primary_metric,
               owner, status, start_date, end_date, variants, traffic_pct, mde_pct, baseline_cr, required_sample, created_by)
             VALUES ('CRO-' || nextval('${PG}.test_number'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
             RETURNING test_key`,
            [t.project_id, t.project_name, t.area, t.tool, t.name, t.hypothesis, t.funnel_step, t.primary_metric,
              t.owner || user, t.status, t.start_date, t.end_date, t.variants.join(', '), t.traffic_pct, t.mde_pct,
              t.baseline_cr, t.required_sample, user]);
          const key = String(rows[0].test_key);
          if (t.status === 'running') await startSimulation(db, key, t.name);
          const action = t.status === 'running' ? 'Launched' : t.status === 'planned' ? 'Planned' : 'Added as idea';
          await db(`INSERT INTO ${PG}.activity (test_key, actor, action, detail) VALUES ($1, $2, $3, $4)`,
            [key, user, action, `${t.variants.length} variants, ${t.traffic_pct}% of traffic`]);
          res.status(201).json({ test_key: key });
        } catch (e) {
          console.error('create test', e);
          res.status(500).json({ error: 'Could not save the test' });
        }
      });

      app.patch('/api/tests/:key', async (req, res) => {
        const parsed = Change.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid change' });
          return;
        }
        const c = parsed.data;
        const user = userOf(req);
        try {
          if (!(await visibleTest(req, req.params.key))) {
            res.status(404).json({ error: 'Test not found' });
            return;
          }
          const { rows } = await db(
            `UPDATE ${PG}.tests SET
               status = COALESCE($2, status),
               decision = COALESCE($3, decision),
               decision_note = COALESCE($4, decision_note),
               start_date = CASE WHEN $5 THEN $6::date ELSE start_date END,
               end_date = CASE WHEN $7 THEN $8::date ELSE end_date END,
               updated_at = NOW()
             WHERE test_key = $1 RETURNING test_key, name, simulated`,
            [req.params.key, c.status ?? null, c.decision ?? null, c.note ?? null,
              c.start_date !== undefined, c.start_date ?? null, c.end_date !== undefined, c.end_date ?? null]);
          if (rows.length === 0) {
            res.status(404).json({ error: 'Test not found' });
            return;
          }
          // a test started from the roadmap gets simulated traffic like one launched from the form; a decision stops it
          if (c.status === 'running' && rows[0].simulated !== true) await startSimulation(db, req.params.key, String(rows[0].name));
          if (c.status === 'completed') await stopSimulation(db, req.params.key);
          const action = c.decision ? `Decision: ${c.decision}` : c.status ? `Moved to ${c.status}` : 'Rescheduled';
          const detail = c.note ?? (c.start_date ? `${c.start_date} to ${c.end_date ?? ''}` : '');
          await db(`INSERT INTO ${PG}.activity (test_key, actor, action, detail) VALUES ($1, $2, $3, $4)`,
            [req.params.key, user, action, detail]);
          res.json({ saved: true });
        } catch (e) {
          console.error('update test', e);
          res.status(500).json({ error: 'Could not save the change' });
        }
      });
    });
  },
}).catch(console.error);
