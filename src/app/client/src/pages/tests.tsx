// Tests: every test across products, with its stage and what the data says so far.
// Stage and result filters live in the URL (?stage=running, ?result=Shipped), so the overview tiles link straight
// to a filtered list.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Rocket, Search } from 'lucide-react';
import { useTests, type Status, type Summary, type Test } from '../lib/api';
import { needsDecision, useSummaries } from '../lib/results';
import { compact, day, plural, usd } from '../lib/format';
import { DecisionChip, EmptyState, Lift, Loading, Problem, StatusChip, VerdictChip } from '../components/ui';

const STAGES: [string, Status | 'all'][] = [
  ['All', 'all'], ['Running', 'running'], ['Planned', 'planned'], ['Completed', 'completed'], ['Ideas', 'idea'],
];

type Result = { label: string; title: string; keep: (t: Test, s: Summary | undefined) => boolean };
const running = (verdict: string) => (t: Test, s: Summary | undefined) => t.status === 'running' && s?.verdict === verdict;

// what was decided (completed tests) and what the data says so far (running tests)
const RESULTS: Record<string, Result> = {
  decision: { label: 'Need a decision', title: 'Tests that need a decision', keep: needsDecision },
  Shipped: { label: 'Shipped', title: 'Shipped winners', keep: (t) => t.decision === 'Shipped' },
  Rejected: { label: 'Rejected', title: 'Rejected variants', keep: (t) => t.decision === 'Rejected' },
  Inconclusive: { label: 'Inconclusive', title: 'Inconclusive tests', keep: (t) => t.decision === 'Inconclusive' },
  winning: { label: 'Winning so far', title: 'Running tests with a winning variant', keep: running('Winner') },
  losing: { label: 'Losing so far', title: 'Running tests with a losing variant', keep: running('Loser') },
  collecting: { label: 'Collecting data', title: 'Running tests still collecting data', keep: running('Collecting data') },
  split: { label: 'Traffic split issue', title: 'Tests with a traffic split issue', keep: running('Check traffic split') },
};
const STAGE_ORDER = { running: 0, planned: 1, completed: 2, idea: 3 };
const STAGE_TITLE = { all: 'All tests, all products', running: 'Running tests', planned: 'Planned tests', completed: 'Completed tests', idea: 'Ideas backlog' };

export function TestsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { tests, error } = useTests();
  const { summaries, loading, error: resultsError } = useSummaries();
  const [text, setText] = useState('');
  const [product, setProduct] = useState('all');

  if (error) return <Problem message={error} />;
  if (!tests) return <Loading rows={8} />;

  const stage = STAGES.find(([, value]) => value === params.get('stage'))?.[1] ?? 'all';
  const resultKey = RESULTS[params.get('result') ?? ''] ? String(params.get('result')) : '';
  const result = resultKey ? RESULTS[resultKey] : null;
  const byRevenue = params.get('sort') === 'revenue';
  const set = (next: { stage?: string; result?: string }) => {
    const merged = { stage, result: resultKey, ...next };
    const out: Record<string, string> = {};
    if (merged.stage !== 'all') out.stage = merged.stage;
    if (merged.result) out.result = merged.result;
    if (byRevenue && merged.result === 'Shipped') out.sort = 'revenue';
    setParams(out);
  };

  const worth = (t: Test) => summaries.get(t.test_key)?.monthly_revenue_impact ?? 0;
  const products = [...new Set(tests.map((t) => t.project_name))].sort();
  const needle = text.trim().toLowerCase();
  const shown = tests
    .filter((t) => (stage === 'all' || t.status === stage) && (!result || result.keep(t, summaries.get(t.test_key))) &&
      (product === 'all' || t.project_name === product) &&
      (!needle || `${t.test_key} ${t.name} ${t.project_name} ${t.owner} ${t.funnel_step}`.toLowerCase().includes(needle)))
    .sort((a, b) => (byRevenue ? worth(b) - worth(a) : STAGE_ORDER[a.status] - STAGE_ORDER[b.status]));
  const showWorth = resultKey === 'Shipped';
  const total = shown.reduce((sum, t) => sum + worth(t), 0);
  const go = (key: string) => { void navigate(`/tests/${key}`); };
  // filters that read live results wait for them instead of flashing an empty list
  const waiting = loading && !!result && !['Shipped', 'Rejected', 'Inconclusive'].includes(resultKey);

  return (
    <>
      <div className="head">
        <div>
          <p className="eyebrow">Tests</p>
          <h1>{result ? result.title : STAGE_TITLE[stage]}</h1>
          <p className="lede">
            {showWorth ? 'Revenue per month is what each winner is worth at full traffic. ' : ''}
            Lift is the best variant against control, with its 95% interval.
          </p>
        </div>
        <Link to="/launch" className="btn" style={{ marginBottom: 22 }}><Rocket />Launch a test</Link>
      </div>

      <div className="bar">
        <label className="search"><Search /><input placeholder="Search tests, products, owners" value={text}
          onChange={(e) => setText(e.target.value)} aria-label="Search tests" /></label>
        <div className="seg" role="group" aria-label="Stage">
          {STAGES.map(([label, value]) => (
            <button key={value} className={stage === value ? 'on' : ''} aria-pressed={stage === value}
              onClick={() => set({ stage: value })}>{label}</button>
          ))}
        </div>
        <div className="field">
          <select value={resultKey} onChange={(e) => set({ result: e.target.value })} aria-label="Result">
            <option value="">All results</option>
            <optgroup label="Decided">
              {['Shipped', 'Rejected', 'Inconclusive'].map((k) => <option key={k} value={k}>{RESULTS[k].label}</option>)}
            </optgroup>
            <optgroup label="Running">
              {['decision', 'winning', 'losing', 'collecting', 'split'].map((k) => <option key={k} value={k}>{RESULTS[k].label}</option>)}
            </optgroup>
          </select>
        </div>
        <div className="field">
          <select value={product} onChange={(e) => setProduct(e.target.value)} aria-label="Product">
            <option value="all">All products</option>
            {products.map((p) => <option key={p}>{p}</option>)}
          </select>
        </div>
        <span className="count">{plural(shown.length, 'test')}{showWorth && !loading ? `, ${usd(total)} a month` : ''}</span>
      </div>

      <section className="panel scroll">
        {resultsError && <Problem message={`Results are not available: ${resultsError}`} />}
        {waiting ? <Loading rows={4} />
          : shown.length === 0 ? <EmptyState title="No tests match">Change the filters or launch a new test.</EmptyState> : (
            <table className="table">
              <thead>
                <tr><th>Test</th><th>Step</th><th>Stage</th><th>Dates</th><th className="r">Visitors</th><th>Lift vs control</th>
                  {showWorth && <th className="r">Revenue / month</th>}<th>Result</th><th>Owner</th></tr>
              </thead>
              <tbody>
                {shown.map((t) => {
                  const s = summaries.get(t.test_key);
                  return (
                    <tr key={t.test_key} className="link" tabIndex={0} onClick={() => go(t.test_key)}
                      onKeyDown={(e) => { if (e.key === 'Enter') go(t.test_key); }}>
                      <td className="name"><b>{t.name}</b><span>{t.test_key} · {t.project_name}</span></td>
                      <td>{t.funnel_step}</td>
                      <td><StatusChip status={t.status} /></td>
                      <td className="num nowrap">{t.start_date ? `${day(t.start_date)} to ${day(t.end_date)}` : ''}</td>
                      <td className="r num">{s ? compact(s.visitors) : ''}</td>
                      <td>{s ? <Lift lift={s.lift} low={s.lift_ci_low} high={s.lift_ci_high} /> : null}</td>
                      {showWorth && <td className="r num">{s ? usd(s.monthly_revenue_impact) : ''}</td>}
                      <td>{t.decision ? <DecisionChip decision={t.decision} />
                        : t.status === 'running' ? (loading ? null : <VerdictChip summary={s} />) : null}</td>
                      <td>{t.owner}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
      </section>
    </>
  );
}
