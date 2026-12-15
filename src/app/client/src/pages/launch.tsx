// Launch a test: one form for every product, with the sample size and duration worked out from the product's traffic.
import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Lightbulb, Rocket } from 'lucide-react';
import { api, useConfig, useSchema } from '../lib/api';
import { useQuery } from '../lib/query';
import { addDays, dayYear, int, pct, requiredSample, today } from '../lib/format';
import { Loading, Problem } from '../components/ui';

const STEPS = ['Landing page', 'Quiz', 'Paywall', 'Checkout', 'Onboarding', 'Pricing', 'Retention'];
const METRICS = ['Purchase conversion', 'Start rate', 'Completion rate', 'Activation rate', 'Retention rate'];

export function LaunchPage() {
  const navigate = useNavigate();
  const { user } = useConfig();
  const projects = useQuery('projects', useSchema());
  const [projectId, setProjectId] = useState('');
  const [name, setName] = useState('');
  const [hypothesis, setHypothesis] = useState('');
  const [step, setStep] = useState('Paywall');
  const [metric, setMetric] = useState(METRICS[0]);
  const [variants, setVariants] = useState(2);
  const [traffic, setTraffic] = useState(50);
  const [mde, setMde] = useState(8);
  const [start, setStart] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const project = (projects.data ?? []).find((p) => p.project_id === projectId) ?? projects.data?.[0];
  const plan = useMemo(() => {
    if (!project) return null;
    const sample = requiredSample(Number(project.baseline_cr), mde / 100);
    const perDay = (Number(project.daily_visitors) * (traffic / 100)) / variants;
    const days = Math.max(7, Math.ceil(sample / perDay / 7) * 7); // whole weeks, so every weekday counts equally
    return { sample, perDay, days, end: addDays(start, days) };
  }, [project, mde, traffic, variants, start]);

  if (projects.error) return <Problem message={projects.error} />;
  if (projects.loading || !project || !plan) return <Loading rows={6} />;

  const submit = (status: 'running' | 'planned' | 'idea') => (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 3) { setError('Give the test a name.'); return; }
    setBusy(true);
    setError(null);
    api.create({
      project_id: project.project_id, project_name: project.project_name, area: project.area, tool: project.tool,
      name: name.trim(), hypothesis: hypothesis.trim(), funnel_step: step, primary_metric: metric, owner: user, status,
      start_date: status === 'idea' ? null : start, end_date: status === 'idea' ? null : plan.end,
      variants: ['Control', 'Variant B', 'Variant C'].slice(0, variants), traffic_pct: traffic, mde_pct: mde,
      baseline_cr: Number(project.baseline_cr), required_sample: plan.sample,
    }).then((r) => navigate(`/tests/${r.test_key}`)).catch((err: Error) => { setError(err.message); setBusy(false); });
  };
  const starts = start <= today() ? 'running' : 'planned';

  return (
    <>
      <p className="eyebrow">Launch a test</p>
      <h1>Set up a test on any product</h1>
      <p className="lede">Pick the product and what you want to change. The planner tells you how long the test needs to run before you can trust the result.</p>

      <div className="grid g32">
        <form className="panel" onSubmit={submit(starts)}>
          <div className="form">
            <div className="field"><label htmlFor="project">Product</label>
              <select id="project" value={project.project_id} onChange={(e) => setProjectId(e.target.value)}>
                {(projects.data ?? []).map((p) => <option key={p.project_id} value={p.project_id}>{p.project_name} ({p.area})</option>)}
              </select>
              <small>{project.funnel}. Runs in {project.tool}.</small></div>
            <div className="field"><label htmlFor="step">Funnel step</label>
              <select id="step" value={step} onChange={(e) => setStep(e.target.value)}>{STEPS.map((s) => <option key={s}>{s}</option>)}</select></div>
            <div className="field full"><label htmlFor="name">Test name</label>
              <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Annual plan preselected on the paywall" /></div>
            <div className="field full"><label htmlFor="hypothesis">Hypothesis</label>
              <textarea id="hypothesis" value={hypothesis} onChange={(e) => setHypothesis(e.target.value)}
                placeholder="If we ..., then ... because ..." /></div>
            <div className="field"><label htmlFor="metric">Primary metric</label>
              <select id="metric" value={metric} onChange={(e) => setMetric(e.target.value)}>{METRICS.map((m) => <option key={m}>{m}</option>)}</select></div>
            <div className="field"><label htmlFor="variants">Variants</label>
              <select id="variants" value={variants} onChange={(e) => setVariants(Number(e.target.value))}>
                <option value={2}>Control and one variant</option><option value={3}>Control and two variants</option></select></div>
            <div className="field"><label htmlFor="traffic">Traffic in the test: {traffic}%</label>
              <input id="traffic" type="range" min={10} max={100} step={10} value={traffic} onChange={(e) => setTraffic(Number(e.target.value))} /></div>
            <div className="field"><label htmlFor="mde">Smallest lift worth detecting: {mde}%</label>
              <input id="mde" type="range" min={2} max={20} step={1} value={mde} onChange={(e) => setMde(Number(e.target.value))} /></div>
            <div className="field"><label htmlFor="start">Start date</label>
              <input id="start" type="date" value={start} min={today()} onChange={(e) => setStart(e.target.value || today())} /></div>
          </div>
          <div className="rule" />
          <div className="actions">
            <button className="btn" type="submit" disabled={busy}><Rocket />{starts === 'running' ? 'Launch test' : 'Schedule test'}</button>
            <button className="btn ghost" type="button" disabled={busy} onClick={submit('idea')}><Lightbulb />Save as idea</button>
            {error && <span role="alert" style={{ color: 'var(--destructive)', fontSize: 13 }}>{error}</span>}
          </div>
        </form>

        <aside className="panel kpi tone-blue top-align" aria-live="polite">
          <h2>Planner</h2>
          <p className="sub">Based on {project.project_name}: {int(Number(project.daily_visitors))} visitors a day, {pct(Number(project.baseline_cr))} converting today.</p>
          <div className="facts">
            <div><span>Run for</span><b className="num">{plan.days} days</b></div>
            <div><span>Read the result on</span><b className="num">{dayYear(plan.end)}</b></div>
            <div><span>Visitors needed per variant</span><b className="num">{int(plan.sample)}</b></div>
            <div><span>Visitors per variant a day</span><b className="num">{int(plan.perDay)}</b></div>
          </div>
          <div className="rule" />
          <p className="sub" style={{ margin: 0 }}>
            Enough visitors to detect a {mde}% lift with 80% power at 5% significance. A smaller lift or less traffic means a longer test.
            Tests run in whole weeks so weekdays and weekends count equally.
          </p>
        </aside>
      </div>
    </>
  );
}
