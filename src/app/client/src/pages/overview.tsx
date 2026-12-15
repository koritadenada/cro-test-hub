// Overview: what is running, what needs a decision today, and how the programme has done.
import { useMemo } from 'react';
import { Link } from 'react-router';
import { BarChart } from '@databricks/appkit-ui/react';
import { AlertTriangle, ChevronRight, CircleDot, DollarSign, Trophy } from 'lucide-react';
import { useTests, type Summary, type Test } from '../lib/api';
import { ACTION, needsDecision, useSummaries } from '../lib/results';
import { dayYear, plural, signedPct, token, usd } from '../lib/format';
import { EmptyState, Kpi, Loading, Problem, VerdictChip } from '../components/ui';

export function OverviewPage() {
  const { tests, error } = useTests();
  const results = useSummaries();
  const { summaries } = results;

  if (error) return <Problem message={error} />;
  if (!tests) return <Loading rows={6} />;

  const running = tests.filter((t) => t.status === 'running');
  const attention = running.filter((t) => needsDecision(t, summaries.get(t.test_key)));
  const completed = tests.filter((t) => t.status === 'completed');
  const shipped = completed.filter((t) => t.decision === 'Shipped');
  const impact = shipped.reduce((sum, t) => sum + (summaries.get(t.test_key)?.monthly_revenue_impact ?? 0), 0);
  const products = new Set(running.map((t) => t.project_name)).size;
  const through = [...summaries.values()].map((s) => s.data_through).sort().at(-1);
  const fresh = through ? `Data through ${dayYear(through)}` : 'Waiting for results';

  return (
    <>
      <p className="eyebrow">Overview</p>
      <h1>
        {plural(running.length, 'test')} running on {plural(products, 'product')}
        {attention.length > 0 ? `, ${attention.length} ${attention.length === 1 ? 'needs' : 'need'} a decision` : ''}
      </h1>
      <p className="lede">Every A/B test across the product portfolio in one place: what is live, what the data says, and what comes next.</p>

      <div className="grid g4">
        <Kpi to="/tests?stage=running" tone="green" icon={<CircleDot />} label="Running tests" value={running.length}
          note={`${plural(tests.filter((t) => t.status === 'planned').length, 'test')} planned next`} />
        <Kpi to="/tests?result=decision" tone="orange" icon={<AlertTriangle />} label="Need a decision" value={results.loading ? '...' : attention.length}
          note="Running tests with a clear result or a data issue" />
        <Kpi to="/tests?result=Shipped" tone="blue" icon={<Trophy />} label="Win rate" value={completed.length ? `${Math.round((shipped.length / completed.length) * 100)}%` : '-'}
          note={`${shipped.length} shipped of ${plural(completed.length, 'completed test')}`} />
        <Kpi to="/tests?result=Shipped&sort=revenue" tone="lava" icon={<DollarSign />} label="Revenue from shipped winners" value={results.loading ? '...' : `${usd(impact)} / mo`}
          note={`Estimated at full traffic. ${fresh}`} />
      </div>

      <div className="grid g32" style={{ marginTop: 16 }}>
        <section className="panel">
          <h2>Needs a decision</h2>
          <p className="sub">Running tests where the result is already clear, or the data cannot be trusted yet.</p>
          {results.error ? <Problem message={results.error} />
            : results.loading ? <Loading rows={3} />
            : attention.length === 0 ? <EmptyState title="Nothing to decide today">Running tests are still collecting data.</EmptyState>
            : attention.map((t) => <Todo key={t.test_key} test={t} summary={summaries.get(t.test_key)} />)}
        </section>
        <section className="panel">
          <h2>Tests by product</h2>
          <p className="sub">Where the team is testing, by stage.</p>
          <ByProduct tests={tests} />
        </section>
      </div>

      <section className="panel" style={{ marginTop: 16 }}>
        <h2>Outcomes of completed tests</h2>
        <p className="sub">Tests concluded per month and what was decided. {fresh}.</p>
        <Outcomes tests={completed} />
      </section>
    </>
  );
}

function Todo({ test, summary }: { test: Test; summary: Summary | undefined }) {
  return (
    <Link to={`/tests/${test.test_key}`} className="todo">
      <div className="what">
        <b>{test.name}</b>
        <span>{test.test_key} · {test.project_name} · {ACTION[summary?.verdict ?? '']}</span>
      </div>
      {summary && summary.verdict !== 'Check traffic split' && <span className="num">{signedPct(summary.lift)}</span>}
      <VerdictChip summary={summary} />
      <ChevronRight size={16} />
    </Link>
  );
}

const STAGES = ['Idea', 'Planned', 'Running', 'Completed'] as const;

function ByProduct({ tests }: { tests: Test[] }) {
  const data = useMemo(() => {
    const rows = new Map<string, Record<string, string | number>>();
    for (const t of tests) {
      const row = rows.get(t.project_name) ?? { product: t.project_name, Idea: 0, Planned: 0, Running: 0, Completed: 0 };
      const stage = STAGES.find((s) => s.toLowerCase() === t.status);
      if (stage) row[stage] = Number(row[stage]) + 1;
      rows.set(t.project_name, row);
    }
    return [...rows.values()].sort((a, b) => String(b.product).localeCompare(String(a.product)));
  }, [tests]);
  const colors = [token('--stage-1'), token('--stage-2'), token('--stage-3'), token('--stage-4')];
  return (
    <BarChart data={data} xKey="product" yKey={[...STAGES]} stacked orientation="horizontal" colors={colors} height={380}
      showLegend ariaLabel="Number of tests per product, by stage" />
  );
}

function Outcomes({ tests }: { tests: Test[] }) {
  const data = useMemo(() => {
    const rows = new Map<string, Record<string, string | number>>();
    for (const t of tests) {
      if (!t.end_date) continue;
      const month = t.end_date.slice(0, 7);
      const row = rows.get(month) ?? { month, Shipped: 0, Inconclusive: 0, Rejected: 0 };
      const decision = t.decision ?? 'Inconclusive';
      row[decision] = Number(row[decision]) + 1;
      rows.set(month, row);
    }
    return [...rows.values()].sort((a, b) => String(a.month).localeCompare(String(b.month))).map((r) => ({
      ...r, month: new Date(`${r.month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }),
    }));
  }, [tests]);
  if (data.length === 0) return <EmptyState title="No completed tests yet" />;
  const colors = [token('--green'), token('--ink2'), token('--lava')];
  return (
    <BarChart data={data} xKey="month" yKey={['Shipped', 'Inconclusive', 'Rejected']} stacked orientation="vertical" colors={colors} height={280}
      showLegend ariaLabel="Completed tests per month by decision" />
  );
}
