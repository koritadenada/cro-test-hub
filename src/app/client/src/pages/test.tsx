// One test: the result per variant, how it developed, and the decision.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { LineChart } from '@databricks/appkit-ui/react';
import { sql } from '@databricks/appkit-ui/js';
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleDashed, MinusCircle, Play, XCircle } from 'lucide-react';
import { api, useSchema, useTests, type Activity, type Decision, type Summary, type Test, type Variant } from '../lib/api';
import { LiveTest } from './live';
import { useQuery } from '../lib/query';
import { addDays, chance, compact, dayYear, int, pct, signedPct, today, token, usd, when } from '../lib/format';
import { DecisionChip, EmptyState, Lift, Loading, Problem, StatusChip } from '../components/ui';

export const SERIES = ['--series-1', '--series-2', '--series-3'];

export function TestPage() {
  const { key = '' } = useParams();
  const { tests, error, reload } = useTests();
  const schema = useSchema();
  const summaryQuery = useQuery('results_summary', schema);
  const stored = (summaryQuery.data ?? []).find((r) => r.test_key === key) as Summary | undefined;
  const [liveSummary, setLiveSummary] = useState<Summary | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const loadActivity = useCallback(() => { api.activity(key).then(setActivity).catch(() => setActivity([])); }, [key]);
  useEffect(loadActivity, [loadActivity]);

  if (error) return <Problem message={error} />;
  if (!tests) return <Loading rows={6} />;
  const test = tests.find((t) => t.test_key === key);
  if (!test) return <EmptyState title="Test not found"><Link to="/tests">Back to all tests</Link></EmptyState>;
  const hasData = (test.status === 'running' || test.status === 'completed') && !test.simulated;
  // a test launched here reads its results from the live simulation, every other test from the result tables
  const summary = test.simulated ? liveSummary ?? undefined : stored;
  const saved = () => { reload(); loadActivity(); };

  return (
    <>
      <Link to="/tests" className="sub" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><ArrowLeft size={14} />All tests</Link>
      <div className="head">
        <div>
          <p className="eyebrow">{test.test_key} · {test.project_name} · {test.funnel_step}</p>
          <h1>{test.name}</h1>
          <p className="lede">{test.hypothesis}</p>
        </div>
        <div className="actions" style={{ marginBottom: 22 }}>
          <span className="tag">{test.tool}</span>
          <StatusChip status={test.status} />
          {test.decision && <DecisionChip decision={test.decision} />}
        </div>
      </div>

      <div className="grid g32">
        <div className="stack">
          {hasData && (summaryQuery.error ? <Problem message={summaryQuery.error} />
            : summaryQuery.loading ? <div className="panel"><Loading rows={2} /></div>
            : <Verdict test={test} summary={summary} />)}
          {hasData && summary && <Variants testKey={key} metric={test.primary_metric} />}
          {hasData && summary && <Trend testKey={key} metric={test.primary_metric} />}
          {test.simulated && <LiveTest test={test} onSummary={setLiveSummary} />}
          {!hasData && !test.simulated && (
            <section className="panel">
              <EmptyState title={test.status === 'planned' ? 'This test has not started' : 'This is an idea on the backlog'}>
                Results appear here once the test is running.
              </EmptyState>
            </section>
          )}
        </div>

        <div className="stack">
          <section className="panel">
            <h2>Setup</h2>
            <div className="rule" />
            <div className="facts">
              <div><span>Primary metric</span><b style={{ fontSize: 15 }}>{test.primary_metric}</b></div>
              <div><span>Owner</span><b style={{ fontSize: 15 }}>{test.owner}</b></div>
              <div><span>Variants</span><b style={{ fontSize: 15 }}>{test.variants}</b></div>
              <div><span>Traffic in the test</span><b style={{ fontSize: 15 }}>{test.traffic_pct}%</b></div>
              <div><span>Dates</span><b style={{ fontSize: 15 }}>{test.start_date ? `${dayYear(test.start_date)} to ${dayYear(test.end_date)}` : 'Not scheduled'}</b></div>
              <div><span>Smallest lift to detect</span><b style={{ fontSize: 15 }}>{test.mde_pct}%</b></div>
            </div>
            {summary && (
              <>
                <div className="rule" />
                <div className="sub" style={{ marginBottom: 6 }}>
                  Sample collected: {pct(summary.sample_progress, 0)} of {int(test.required_sample)} visitors per variant
                </div>
                <div className="meter" role="progressbar" aria-valuenow={Math.round(summary.sample_progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <i style={{ width: `${summary.sample_progress * 100}%` }} />
                </div>
              </>
            )}
          </section>
          <Decide test={test} summary={summary} onSaved={saved} />
          <section className="panel">
            <h2>Activity</h2>
            {activity.length === 0 ? <p className="sub">No changes recorded yet.</p> : (
              <ul className="log">
                {activity.map((a) => (
                  <li key={`${a.at}${a.action}`}><b>{a.action}</b> {a.detail}<br /><span>{a.actor} · {when(a.at)}</span></li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

export function Verdict({ test, summary }: { test: Test; summary: Summary | undefined }) {
  if (!summary) {
    return (
      <div className="notice tone-blue"><CircleDashed /><div><b>Collecting data</b>
        The first results appear after the next data refresh.</div></div>
    );
  }
  const lift = `${(Math.abs(summary.lift) * 100).toFixed(1)}%`;
  const facts = `${compact(summary.visitors)} visitors over ${summary.days_running} days, data through ${dayYear(summary.data_through)}.`;
  if (summary.verdict === 'Check traffic split') {
    return (
      <div className="notice tone-orange"><AlertTriangle /><div><b>The traffic split is off, do not read the result yet</b>
        Visitors are not divided evenly between the variants, which usually means a targeting or tracking problem. {facts}</div></div>
    );
  }
  if (summary.verdict === 'Winner') {
    return (
      <div className="notice tone-green"><CheckCircle2 /><div><b>{summary.best_variant} wins: {test.primary_metric.toLowerCase()} is {lift} higher than control</b>
        {chance(summary.chance_to_beat)} chance to beat control
        {summary.monthly_revenue_impact > 0 ? `, worth about ${usd(summary.monthly_revenue_impact)} a month at full traffic` : ''}. {facts}</div></div>
    );
  }
  if (summary.verdict === 'Loser') {
    return (
      <div className="notice bad"><XCircle /><div><b>The variant loses: {test.primary_metric.toLowerCase()} is {lift} lower than control</b>
        Stopping now avoids losing more conversions. {facts}</div></div>
    );
  }
  // not conclusive: say which way it leans, show the interval and how far it is from the threshold
  const interval = `the 95% interval runs from ${signedPct(summary.lift_ci_low)} to ${signedPct(summary.lift_ci_high)} and still includes zero`;
  const sample = `${pct(summary.sample_progress, 0)} of the planned sample is in.`;
  if (test.status === 'running' && (summary.chance_to_beat >= 0.9 || summary.chance_to_beat <= 0.1)) {
    const ahead = summary.chance_to_beat >= 0.9;
    return (
      <div className="notice tone-blue"><CircleDashed /><div>
        <b>{summary.best_variant} is {ahead ? 'ahead' : 'behind'} at {signedPct(summary.lift)}, but it is not conclusive yet</b>
        {ahead
          ? `${chance(summary.chance_to_beat)} chance to beat control; a winner is called at 97.5%. `
          : `${chance(summary.chance_to_beat)} chance to beat control; a loser is called at 2.5%. `}
        So far {interval}. {sample} {facts}</div></div>
    );
  }
  return (
    <div className="notice"><MinusCircle /><div><b>{test.status === 'running' ? 'No clear difference yet' : 'No clear difference'}</b>
      The estimate is {signedPct(summary.lift)}, but {interval}. {test.status === 'running' ? `${sample} ` : ''}{facts}</div></div>
  );
}

function Variants({ testKey, metric }: { testKey: string; metric: string }) {
  const schema = useSchema();
  const q = useQuery('test_results', { ...schema, test_key: sql.string(testKey) });
  const rows = (q.data ?? []) as Variant[];
  return (
    <section className="panel scroll">
      <h2>Result per variant</h2>
      <p className="sub">{metric}, lift against control with its 95% interval.</p>
      {q.error ? <Problem message={q.error} /> : q.loading ? <Loading rows={3} /> : (
        <table className="table">
          <thead><tr><th>Variant</th><th className="r">Visitors</th><th className="r">Conversions</th><th className="r">Rate</th>
            <th className="r">Rev / visitor</th><th>Lift vs control</th><th className="r">Chance to win</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.variant}>
                <td><span className="legend" style={{ margin: 0 }}><span><i style={{ '--c': `var(${SERIES[i % 3]})` } as React.CSSProperties} /><b className="nowrap">{r.variant}</b></span></span></td>
                <td className="r num">{int(r.visitors)}</td>
                <td className="r num">{int(r.conversions)}</td>
                <td className="r num">{pct(r.conversion_rate, 2)}</td>
                <td className="r num">${r.revenue_per_visitor.toFixed(3)}</td>
                <td><Lift lift={r.lift} low={r.lift_ci_low} high={r.lift_ci_high} /></td>
                <td className="r num">{r.chance_to_beat == null ? '' : chance(r.chance_to_beat)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Trend({ testKey, metric }: { testKey: string; metric: string }) {
  const schema = useSchema();
  const q = useQuery('test_daily', { ...schema, test_key: sql.string(testKey) });
  const { data, variants } = useMemo(() => {
    const byDay = new Map<string, Record<string, string | number>>();
    const names: string[] = [];
    for (const r of q.data ?? []) {
      if (!names.includes(r.variant)) names.push(r.variant);
      const row = byDay.get(r.day) ?? { day: new Date(`${r.day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) };
      row[r.variant] = Number((Number(r.cumulative_rate) * 100).toFixed(3));
      byDay.set(r.day, row);
    }
    names.sort((a, b) => (a === 'Control' ? -1 : b === 'Control' ? 1 : a.localeCompare(b)));
    return { data: [...byDay.values()], variants: names };
  }, [q.data]);
  return (
    <section className="panel">
      <h2>How the result developed</h2>
      <p className="sub">Cumulative {metric.toLowerCase()} per variant, in percent. Early days swing; the lines settle as the sample grows.</p>
      {q.error ? <Problem message={q.error} /> : q.loading ? <Loading rows={4} />
        : data.length === 0 ? <EmptyState title="No daily data yet" /> : (
          <LineChart data={data} xKey="day" yKey={variants} colors={SERIES.map(token)} smooth={false} height={300} showLegend
            valueFormatter={(v) => `${Number(v).toFixed(2)}%`} options={{ yAxis: { scale: true } }}
            ariaLabel={`Cumulative ${metric} per variant by day`} />
        )}
    </section>
  );
}

function Decide({ test, summary, onSaved }: { test: Test; summary: Summary | undefined; onSaved: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (change: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    api.change(test.test_key, change).then(() => { setNote(''); onSaved(); }).catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const decide = (decision: Decision) => save({ status: 'completed', decision, note: note || undefined, end_date: today() });

  if (test.status === 'completed') {
    return (
      <section className="panel">
        <h2>Decision</h2>
        <p className="sub">{test.decision ?? 'Completed'}{test.decision_note ? `: ${test.decision_note}` : ''}</p>
      </section>
    );
  }
  return (
    <section className="panel">
      <h2>{test.status === 'running' ? 'Decide' : 'Next step'}</h2>
      {test.status === 'running' ? (
        <>
          <p className="sub">Closing the test records the decision for the whole team.</p>
          <div className="field"><label htmlFor="note">Note (optional)</label>
            <textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What we learned, what ships next" /></div>
          <div className="actions" style={{ marginTop: 12 }}>
            <button className="btn good" disabled={busy} onClick={() => decide('Shipped')}>
              <CheckCircle2 />Ship {summary?.verdict === 'Winner' ? summary.best_variant : 'the variant'}</button>
            <button className="btn ghost" disabled={busy} onClick={() => decide('Rejected')}><XCircle />Stop and keep control</button>
            <button className="btn ghost" disabled={busy} onClick={() => decide('Inconclusive')}><MinusCircle />Close as inconclusive</button>
          </div>
        </>
      ) : (
        <>
          <p className="sub">{test.status === 'planned' ? 'Start the test now instead of waiting for its planned date.' : 'Put this idea on the roadmap.'}</p>
          <div className="actions">
            {test.status === 'planned'
              ? <button className="btn" disabled={busy} onClick={() => save({ status: 'running', start_date: today(), end_date: addDays(today(), 21) })}><Play />Start now</button>
              : <button className="btn" disabled={busy} onClick={() => save({ status: 'planned', start_date: addDays(today(), 14), end_date: addDays(today(), 35) })}>Plan in two weeks</button>}
          </div>
        </>
      )}
      {error && <p className="sub" role="alert" style={{ color: 'var(--destructive)', marginTop: 10 }}>{error}</p>}
    </section>
  );
}
