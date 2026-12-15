// Simulator for tests launched in the app. Nothing here talks to a real testing tool.
//
// What a real launch does          What the simulator does
//   create a feature flag            makes up a flag key and an experiment id, stores them on the test
//   create the experiment            (same)
//   visitors hit the funnel          writes batches of visitors, conversions and revenue into Lakebase
//   results are computed             the same statistics as the data job, on the batches so far
//
// Time runs fast: one batch is three hours of traffic and one batch lands every 1.5 seconds, so a day takes 12 seconds.
// Batches are written when someone looks (no timer): a read fills in every batch that is due since the launch.
import { PG, type Db } from './registry';

export const BATCH_HOURS = 3;
export const BATCH_SECONDS = 1.5;
const MAX_NEW_BATCHES = 400; // per read, so a test nobody watched for a while catches up in a few reads

export const SIMULATOR_SQL = `
  ALTER TABLE ${PG}.tests ADD COLUMN IF NOT EXISTS simulated BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE ${PG}.tests ADD COLUMN IF NOT EXISTS flag_key TEXT;
  ALTER TABLE ${PG}.tests ADD COLUMN IF NOT EXISTS experiment_id TEXT;
  ALTER TABLE ${PG}.tests ADD COLUMN IF NOT EXISTS sim_started_at TIMESTAMPTZ;
  ALTER TABLE ${PG}.tests ADD COLUMN IF NOT EXISTS sim_stopped_at TIMESTAMPTZ;
  CREATE TABLE IF NOT EXISTS ${PG}.live_batches (
    test_key TEXT NOT NULL REFERENCES ${PG}.tests(test_key) ON DELETE CASCADE,
    batch INT NOT NULL,
    variant TEXT NOT NULL,
    visitors INT NOT NULL,
    conversions INT NOT NULL,
    revenue NUMERIC NOT NULL,
    PRIMARY KEY (test_key, batch, variant)
  );
`;

/** A stable number from a text, so a test always gets the same simulated outcome. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gauss = (rnd: () => number) => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());

/** Standard normal cumulative distribution (Abramowitz and Stegun 7.1.26). */
function phi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** The effect each variant really has. Mostly clear results, so a launched test reaches one in a minute or two. */
const TRUE_LIFTS = [0.17, 0.14, -0.15, 0.19, 0.12];
const trueLift = (key: string, variantIndex: number) =>
  variantIndex === 0 ? 0 : TRUE_LIFTS[(hash(key) + variantIndex * 3) % TRUE_LIFTS.length] * (variantIndex === 1 ? 1 : 0.4);

export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Marks a test as launched in the (simulated) testing tool and starts its clock. */
export async function startSimulation(db: Db, key: string, name: string) {
  const flag = `${key.toLowerCase()}-${slug(name)}`;
  const experiment = `exp_${(hash(key + name) % 900000) + 100000}`;
  await db(
    `UPDATE ${PG}.tests SET simulated = true, flag_key = $2, experiment_id = $3, sim_started_at = NOW(), sim_stopped_at = NULL
     WHERE test_key = $1`, [key, flag, experiment]);
}

export const stopSimulation = (db: Db, key: string) =>
  db(`UPDATE ${PG}.tests SET sim_stopped_at = NOW() WHERE test_key = $1 AND simulated AND sim_stopped_at IS NULL`, [key]);

type SimTest = {
  test_key: string; variants: string; baseline_cr: number; required_sample: number; days: number; elapsed: number;
  flag_key: string; experiment_id: string; tool: string; traffic_pct: number; status: string;
};

async function simTests(db: Db, key?: string): Promise<SimTest[]> {
  const { rows } = await db(
    `SELECT test_key, variants, baseline_cr::float8 AS baseline_cr, required_sample::float8 AS required_sample,
            GREATEST(7, COALESCE(end_date - start_date, 21))::int AS days, tool, traffic_pct, status, flag_key, experiment_id,
            EXTRACT(EPOCH FROM (COALESCE(sim_stopped_at, NOW()) - sim_started_at))::float8 AS elapsed
     FROM ${PG}.tests WHERE simulated AND sim_started_at IS NOT NULL ${key ? 'AND test_key = $1' : ''}`, key ? [key] : []);
  return rows.map((r) => ({
    test_key: String(r.test_key), variants: String(r.variants), baseline_cr: Number(r.baseline_cr),
    required_sample: Number(r.required_sample), days: Number(r.days), elapsed: Number(r.elapsed),
    flag_key: String(r.flag_key), experiment_id: String(r.experiment_id), tool: String(r.tool),
    traffic_pct: Number(r.traffic_pct), status: String(r.status),
  }));
}

/** Writes the batches that are due for a test and returns how many exist. */
async function advance(db: Db, t: SimTest): Promise<number> {
  const variants = t.variants.split(', ');
  const total = Math.round((t.days * 24) / BATCH_HOURS);
  const due = Math.min(total, Math.floor(t.elapsed / BATCH_SECONDS));
  const { rows } = await db(`SELECT COALESCE(MAX(batch), 0)::int AS n FROM ${PG}.live_batches WHERE test_key = $1`, [t.test_key]);
  const have = Number(rows[0].n);
  const upTo = Math.min(due, have + MAX_NEW_BATCHES);
  if (upTo <= have) return have;
  // paced so the planned run collects a little more than the sample the test needs
  const perBatch = (t.required_sample * 1.15) / total;
  const values: string[] = [];
  const params: unknown[] = [t.test_key];
  for (let batch = have + 1; batch <= upTo; batch++) {
    const night = [0.45, 0.6, 1.1, 1.35, 1.4, 1.1, 1.05, 0.95][(batch - 1) % 8]; // traffic over the day
    variants.forEach((variant, i) => {
      const rnd = random(hash(`${t.test_key}/${batch}/${i}`));
      const visitors = Math.max(1, Math.round(perBatch * night * (0.93 + rnd() * 0.14)));
      const p = t.baseline_cr * (1 + trueLift(t.test_key, i));
      const conversions = Math.max(0, Math.min(visitors, Math.round(visitors * p + gauss(rnd) * Math.sqrt(visitors * p * (1 - p)))));
      const revenue = Math.round(conversions * 19 * (0.95 + rnd() * 0.1) * 100) / 100;
      params.push(batch, variant, visitors, conversions, revenue);
      const n = params.length;
      values.push(`($1, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n})`);
    });
  }
  await db(
    `INSERT INTO ${PG}.live_batches (test_key, batch, variant, visitors, conversions, revenue) VALUES ${values.join(', ')}
     ON CONFLICT DO NOTHING`, params);
  return upTo;
}

export type LiveVariant = {
  variant: string; is_control: boolean; visitors: number; conversions: number; conversion_rate: number; revenue: number;
  revenue_per_visitor: number; lift: number | null; lift_ci_low: number | null; lift_ci_high: number | null;
  p_value: number | null; chance_to_beat: number | null;
};

function results(rows: { variant: string; visitors: number; conversions: number; revenue: number }[]): LiveVariant[] {
  const control = rows.find((r) => r.variant === 'Control');
  return rows.map((r) => {
    const rate = r.visitors ? r.conversions / r.visitors : 0;
    const base: LiveVariant = {
      variant: r.variant, is_control: r.variant === 'Control', visitors: r.visitors, conversions: r.conversions,
      conversion_rate: rate, revenue: r.revenue, revenue_per_visitor: r.visitors ? r.revenue / r.visitors : 0,
      lift: null, lift_ci_low: null, lift_ci_high: null, p_value: null, chance_to_beat: null,
    };
    if (base.is_control || !control || !control.visitors || !r.visitors || !control.conversions) return base;
    const pc = control.conversions / control.visitors;
    const pooled = (r.conversions + control.conversions) / (r.visitors + control.visitors);
    const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / r.visitors + 1 / control.visitors));
    const z = sePooled ? (rate - pc) / sePooled : 0;
    const se = Math.sqrt((rate * (1 - rate)) / r.visitors + (pc * (1 - pc)) / control.visitors);
    return {
      ...base, lift: (rate - pc) / pc, lift_ci_low: (rate - pc - 1.96 * se) / pc, lift_ci_high: (rate - pc + 1.96 * se) / pc,
      p_value: 2 * (1 - phi(Math.abs(z))), chance_to_beat: phi(z),
    };
  });
}

/** The same shape as a row of experiment_summary, so the screens treat simulated and real tests alike. */
function summary(t: SimTest, variants: LiveVariant[], batches: number) {
  const challengers = variants.filter((v) => !v.is_control && v.lift != null);
  if (challengers.length === 0) return null;
  const best = challengers.reduce((a, b) => (Number(b.lift) > Number(a.lift) ? b : a));
  const control = variants.find((v) => v.is_control);
  const visitors = variants.reduce((s, v) => s + v.visitors, 0);
  const progress = Math.min(1, Math.min(...variants.map((v) => v.visitors)) / Math.max(1, t.required_sample));
  // a result is only called once a tenth of the sample is in, so the first lucky hours do not decide a test
  const clear = Number(best.p_value) < 0.05 && progress >= 0.1;
  const days = (batches * BATCH_HOURS) / 24;
  return {
    test_key: t.test_key, best_variant: best.variant, control_rate: control?.conversion_rate ?? 0, best_rate: best.conversion_rate,
    lift: Number(best.lift), lift_ci_low: Number(best.lift_ci_low), lift_ci_high: Number(best.lift_ci_high),
    p_value: Number(best.p_value), chance_to_beat: Number(best.chance_to_beat), split_p_value: 1, visitors,
    conversions: variants.reduce((s, v) => s + v.conversions, 0), revenue: variants.reduce((s, v) => s + v.revenue, 0),
    sample_progress: progress, days_running: Math.max(1, Math.ceil(days)),
    verdict: clear ? (Number(best.lift) > 0 ? 'Winner' : 'Loser') : t.status === 'completed' ? 'No clear difference' : 'Collecting data',
    monthly_revenue_impact: clear && Number(best.lift) > 0 && control && days > 0
      ? ((best.revenue_per_visitor - control.revenue_per_visitor) * (visitors / days) * 30) / (t.traffic_pct / 100) : 0,
    data_through: new Date().toISOString().slice(0, 10),
  };
}

async function totals(db: Db, key: string) {
  const { rows } = await db(
    `SELECT variant, SUM(visitors)::float8 AS visitors, SUM(conversions)::float8 AS conversions, SUM(revenue)::float8 AS revenue
     FROM ${PG}.live_batches WHERE test_key = $1 GROUP BY variant ORDER BY (variant = 'Control') DESC, variant`, [key]);
  return rows.map((r) => ({ variant: String(r.variant), visitors: Number(r.visitors), conversions: Number(r.conversions), revenue: Number(r.revenue) }));
}

/** Summaries of every simulated test, for the overview and the tests list. */
export async function liveSummaries(db: Db) {
  const out = [];
  for (const t of await simTests(db)) {
    const batches = t.status === 'running' ? await advance(db, t) : -1;
    const s = summary(t, results(await totals(db, t.test_key)), batches < 0 ? Math.round((t.days * 24) / BATCH_HOURS) : batches);
    if (s) out.push(s);
  }
  return out;
}

/** Everything the test page shows for a simulated test: the launch steps, the variants so far and the trend. */
export async function liveState(db: Db, key: string) {
  const [t] = await simTests(db, key);
  if (!t) return null;
  const batches = t.status === 'running' ? await advance(db, t) : -1;
  const variants = results(await totals(db, key));
  const { rows } = await db(
    `SELECT batch, variant,
            SUM(conversions) OVER w::float8 / NULLIF(SUM(visitors) OVER w, 0)::float8 AS rate
     FROM ${PG}.live_batches WHERE test_key = $1
     WINDOW w AS (PARTITION BY variant ORDER BY batch) ORDER BY batch, variant`, [key]);
  const last = rows.length ? Number(rows[rows.length - 1].batch) : 0;
  const step = Math.max(1, Math.ceil(last / 80)); // at most about 80 points per line
  const trend = rows.filter((r) => Number(r.batch) % step === 0 || Number(r.batch) === last)
    .map((r) => ({ hours: Number(r.batch) * BATCH_HOURS, variant: String(r.variant), rate: Number(r.rate) }));
  const total = Math.round((t.days * 24) / BATCH_HOURS);
  return {
    tool: t.tool, flag_key: t.flag_key, experiment_id: t.experiment_id, elapsed: t.elapsed, running: t.status === 'running',
    simulated_hours: last * BATCH_HOURS, planned_days: t.days, finished: last >= total,
    variants, trend, summary: summary(t, variants, batches < 0 ? last : batches),
  };
}
