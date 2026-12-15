// The registry (tests, roadmap, activity) from the app's own API, and the app configuration.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { sql } from '@databricks/appkit-ui/js';
import { Skeleton } from '@databricks/appkit-ui/react';

export type Status = 'idea' | 'planned' | 'running' | 'completed';
export type Decision = 'Shipped' | 'Rejected' | 'Inconclusive';

export type Test = {
  test_key: string; project_id: string; project_name: string; area: string; tool: string; name: string;
  hypothesis: string; funnel_step: string; primary_metric: string; owner: string; status: Status;
  decision: Decision | null; decision_note: string | null; start_date: string | null; end_date: string | null;
  variants: string; traffic_pct: number; mde_pct: number; baseline_cr: number; required_sample: number;
  created_by: string; created_at: string; updated_at: string; simulated: boolean;
};
export type Activity = { actor: string; action: string; detail: string; at: string };
/** A team the signed-in user belongs to (a team group); `products` is null for a team that sees every product. */
export type Team = { team: string; label: string; products: number | null };
/** `teams` are the user's team groups (empty: no team, the user's own grants apply); `actingAs` is who Unity Catalog sees. */
export type AppConfig = { schema: string; user: string; email: string; actingAs: string; genie: boolean; teams: Team[] };

/** A row of results: from the result tables for existing tests, from the live simulation for tests launched here. */
export type Summary = {
  test_key: string; best_variant: string; control_rate: number; best_rate: number; lift: number; lift_ci_low: number;
  lift_ci_high: number; p_value: number; chance_to_beat: number; split_p_value: number; visitors: number; conversions: number;
  revenue: number; sample_progress: number; days_running: number; verdict: string; monthly_revenue_impact: number;
  data_through: string;
};
export type Variant = {
  variant: string; is_control: boolean; visitors: number; conversions: number; conversion_rate: number; revenue: number;
  revenue_per_visitor: number; lift: number | null; lift_ci_low: number | null; lift_ci_high: number | null;
  p_value: number | null; chance_to_beat: number | null;
};
export type Live = {
  tool: string; flag_key: string; experiment_id: string; elapsed: number; running: boolean; simulated_hours: number;
  planned_days: number; finished: boolean; variants: Variant[]; trend: { hours: number; variant: string; rate: number }[];
  summary: Summary | null;
};

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body: unknown = res.status === 204 ? null : await res.json();
  if (!res.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String(body.error) : `Request failed (${res.status})`;
    throw new Error(message);
  }
  return body as T;
}

export const api = {
  tests: () => call<Test[]>('/api/tests'),
  activity: (key: string) => call<Activity[]>(`/api/tests/${encodeURIComponent(key)}/activity`),
  live: () => call<Summary[]>('/api/live'),
  liveTest: (key: string) => call<Live>(`/api/tests/${encodeURIComponent(key)}/live`),
  create: (test: Record<string, unknown>) => call<{ test_key: string }>('/api/tests', { method: 'POST', body: JSON.stringify(test) }),
  change: (key: string, change: Record<string, unknown>) =>
    call<{ saved: boolean }>(`/api/tests/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(change) }),
};

const Ctx = createContext<AppConfig | null>(null);

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<AppConfig>('/api/config').then(setConfig).catch((e: Error) => setError(e.message));
  }, []);
  if (error) return <div className="wrap"><div className="notice bad">Could not load the app configuration: {error}</div></div>;
  if (!config) return <div className="wrap"><Skeleton className="h-40 w-full" /></div>;
  return <Ctx.Provider value={config}>{children}</Ctx.Provider>;
}

export function useConfig(): AppConfig {
  const c = useContext(Ctx);
  if (!c) throw new Error('useConfig outside ConfigProvider');
  return c;
}

/** The schema parameter every results query takes. */
export function useSchema() {
  const c = useConfig();
  return { schema: sql.string(c.schema) };
}

/** The registry, with a reload after a change. */
export function useTests() {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api.tests().then((t) => { setTests(t); setError(null); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(reload, [reload]);
  return { tests, error, reload };
}
