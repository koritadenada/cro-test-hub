// A test launched in the app: the launch steps in the testing tool, then traffic and results arriving live.
// The tool calls and the traffic are simulated (server/simulator.ts); the statistics are the real ones.
import { useEffect, useMemo, useState } from 'react';
import { LineChart } from '@databricks/appkit-ui/react';
import { CheckCircle2, LoaderCircle } from 'lucide-react';
import { api, type Live, type Summary, type Test } from '../lib/api';
import { chance, int, pct, token } from '../lib/format';
import { EmptyState, Lift, Loading, Problem } from '../components/ui';
import { SERIES, Verdict } from './test';

const clock = (hours: number) => `day ${Math.floor(hours / 24) + 1}, ${String(hours % 24).padStart(2, '0')}:00`;

export function LiveTest({ test, onSummary }: { test: Test; onSummary: (s: Summary | null) => void }) {
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = test.test_key;
  const watching = test.status === 'running';

  useEffect(() => {
    let on = true;
    const load = () => {
      api.liveTest(key).then((l) => { if (on) { setLive(l); setError(null); onSummary(l.summary); } })
        .catch((e: Error) => { if (on) setError(e.message); });
    };
    load();
    const timer = watching ? setInterval(load, 1500) : undefined;
    return () => { on = false; clearInterval(timer); };
  }, [key, watching, onSummary]);

  const chart = useMemo(() => {
    const rows = new Map<number, Record<string, string | number>>();
    const names: string[] = [];
    for (const p of live?.trend ?? []) {
      if (!names.includes(p.variant)) names.push(p.variant);
      const row = rows.get(p.hours) ?? { Elapsed: `${Math.floor(p.hours / 24)}d ${p.hours % 24}h` };
      row[p.variant] = Number((p.rate * 100).toFixed(3));
      rows.set(p.hours, row);
    }
    names.sort((a, b) => (a === 'Control' ? -1 : b === 'Control' ? 1 : a.localeCompare(b)));
    return { data: [...rows.values()], names };
  }, [live?.trend]);

  if (error && !live) return <Problem message={error} />;
  if (!live) return <div className="panel"><Loading rows={3} /></div>;

  const visitors = live.variants.reduce((sum, v) => sum + v.visitors, 0);
  const steps: [boolean, React.ReactNode][] = [
    [true, <>Test registered as <b>{key}</b></>],
    [live.elapsed > 1.5, <>Feature flag <code>{live.flag_key}</code> created in {live.tool}, {test.traffic_pct}% of visitors, {test.variants.split(', ').length} variants</>],
    [live.elapsed > 3.5, <>Experiment <code>{live.experiment_id}</code> created in {live.tool}, primary metric {test.primary_metric.toLowerCase()}</>],
    [visitors > 0 && live.elapsed > 5, <>First visitors assigned, events arriving</>],
  ];

  return (
    <>
      <section className="panel">
        <div className="livehead">
          <h2 style={{ margin: 0 }}>Launch</h2>
          <span className="tag">Simulated traffic</span>
        </div>
        <p className="sub">The steps the app runs in {live.tool} when a test is launched. Time runs fast here: one day every 12 seconds.</p>
        <ul className="steps">
          {steps.map(([done, text], i) => (
            <li key={i} className={done ? '' : 'wait'}>{done ? <CheckCircle2 /> : <LoaderCircle />}<span>{text}</span></li>
          ))}
        </ul>
      </section>

      {live.summary ? <Verdict test={test} summary={live.summary} /> : null}

      <section className="panel scroll">
        <div className="livehead">
          <h2 style={{ margin: 0 }}>Result per variant</h2>
          {live.running && !live.finished && <span className="chip tone-green"><span className="pulse" />Live, {clock(live.simulated_hours)}</span>}
          {live.finished && live.running && <span className="chip">Planned run complete</span>}
        </div>
        <p className="sub">{test.primary_metric}, lift against control with its 95% interval. {int(visitors)} visitors so far.</p>
        {visitors === 0 ? <EmptyState title="Waiting for the first visitors" /> : (
          <table className="table">
            <thead><tr><th>Variant</th><th className="r">Visitors</th><th className="r">Conversions</th><th className="r">Rate</th>
              <th className="r">Rev / visitor</th><th>Lift vs control</th><th className="r">Chance to win</th></tr></thead>
            <tbody>
              {live.variants.map((r, i) => (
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

      {chart.data.length > 2 && (
        <section className="panel">
          <h2>How the result is developing</h2>
          <p className="sub">Cumulative {test.primary_metric.toLowerCase()} per variant, in percent. Early days swing; the lines settle as the sample grows.</p>
          <LineChart key={chart.data.length} data={chart.data} xKey="Elapsed" yKey={chart.names} colors={SERIES.map(token)} smooth={false} height={280} showLegend
            valueFormatter={(v) => `${Number(v).toFixed(2)}%`} options={{ yAxis: { scale: true }, animation: false }}
            ariaLabel={`Cumulative ${test.primary_metric} per variant over the run`} />
        </section>
      )}
    </>
  );
}
