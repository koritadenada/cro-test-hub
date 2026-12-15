// Roadmap: what runs when, per product, and the ideas waiting for a slot.
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CalendarPlus } from 'lucide-react';
import { api, useTests, type Test } from '../lib/api';
import { addDays, day, daysBetween, plural, today } from '../lib/format';
import { EmptyState, Loading, Problem } from '../components/ui';

const WEEKS_BACK = 4;
const WEEKS = 16;

/** Tests of one product stacked into as few rows as possible without overlap. */
function lanes(tests: Test[]): Test[][] {
  const rows: Test[][] = [];
  for (const t of [...tests].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))) {
    const row = rows.find((r) => String(r[r.length - 1].end_date) < String(t.start_date));
    if (row) row.push(t); else rows.push([t]);
  }
  return rows;
}

export function RoadmapPage() {
  const { tests, error, reload } = useTests();
  const [busy, setBusy] = useState('');
  const from = useMemo(() => {
    const d = new Date(`${today()}T00:00:00`);
    const monday = addDays(today(), -((d.getDay() + 6) % 7));
    return addDays(monday, -7 * WEEKS_BACK);
  }, []);
  const span = WEEKS * 7;

  if (error) return <Problem message={error} />;
  if (!tests) return <Loading rows={8} />;

  const to = addDays(from, span);
  const scheduled = tests.filter((t) => t.start_date && t.end_date && t.status !== 'idea' && t.end_date >= from && t.start_date <= to);
  const byProduct = new Map<string, Test[]>();
  for (const t of scheduled) byProduct.set(t.project_name, [...(byProduct.get(t.project_name) ?? []), t]);
  const products = [...byProduct.keys()].sort();
  const ideas = tests.filter((t) => t.status === 'idea');
  const x = (date: string) => Math.max(0, Math.min(100, (daysBetween(from, date) / span) * 100));
  const plan = (t: Test) => {
    setBusy(t.test_key);
    api.change(t.test_key, { status: 'planned', start_date: addDays(today(), 14), end_date: addDays(today(), 35) })
      .then(reload).catch((e: Error) => console.error(e.message)).finally(() => setBusy(''));
  };

  return (
    <>
      <p className="eyebrow">Roadmap</p>
      <h1>{plural(scheduled.filter((t) => t.status === 'planned').length, 'test')} planned for the next {WEEKS - WEEKS_BACK} weeks</h1>
      <p className="lede">One row per product, so two tests never collide on the same funnel by accident.</p>

      <section className="panel scroll">
        <div className="legend">
          <span><i style={{ '--c': 'var(--stage-3)' } as React.CSSProperties} />Running</span>
          <span><i style={{ '--c': 'var(--card)', outline: '1.5px dashed var(--stage-3)' } as React.CSSProperties} />Planned</span>
          <span><i style={{ '--c': 'var(--secondary)' } as React.CSSProperties} />Completed</span>
          <span><i style={{ '--c': 'var(--lava)', width: 2 } as React.CSSProperties} />Today</span>
        </div>
        {products.length === 0 ? <EmptyState title="Nothing scheduled" /> : (
          <div className="gantt" style={{ '--weeks': WEEKS } as React.CSSProperties}>
            <div className="row">
              <div />
              <div className="axis">
                {Array.from({ length: WEEKS }, (_, w) => w).filter((w) => w % 2 === 0).map((w) => (
                  <span key={w} style={{ left: `${(w / WEEKS) * 100}%` }}>{day(addDays(from, w * 7))}</span>
                ))}
              </div>
            </div>
            {products.map((p) => {
              const list = byProduct.get(p) ?? [];
              return (
                <div className="row" key={p}>
                  <div className="who2"><b>{p}</b><span>{list[0].area}</span></div>
                  <div className="lane">
                    <div className="now" style={{ left: `${x(today())}%` }} />
                    {lanes(list).map((row) => (
                      <div className="slot" key={row[0].test_key}>
                        {row.map((t) => (
                          <Link key={t.test_key} to={`/tests/${t.test_key}`} className={`bar2 ${t.status}`}
                            title={`${t.test_key} ${t.name}, ${day(t.start_date)} to ${day(t.end_date)}`}
                            style={{ left: `${x(String(t.start_date))}%`, width: `${Math.max(1.5, x(String(t.end_date)) - x(String(t.start_date)))}%` }}>
                            {t.name}
                          </Link>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="head" style={{ marginTop: 28 }}>
        <div><h2>Ideas backlog</h2><p className="sub">{plural(ideas.length, 'idea')} waiting for a slot.</p></div>
      </div>
      {ideas.length === 0 ? <section className="panel"><EmptyState title="The backlog is empty">Save an idea from the launch form.</EmptyState></section> : (
        <div className="ideas">
          {ideas.map((t) => (
            <div className="idea" key={t.test_key}>
              <div className="actions"><span className="tag">{t.project_name}</span><span className="key">{t.test_key}</span></div>
              <Link to={`/tests/${t.test_key}`}><b>{t.name}</b></Link>
              <p>{t.hypothesis}</p>
              <div className="actions">
                <button className="btn ghost" disabled={busy === t.test_key} onClick={() => plan(t)}><CalendarPlus />Plan in two weeks</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
