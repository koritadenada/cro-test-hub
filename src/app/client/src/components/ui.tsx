// Small building blocks shared by the screens: stat tile, status and verdict chips, the lift interval, states.
import type { ReactNode } from 'react';
import { Skeleton } from '@databricks/appkit-ui/react';
import { AlertTriangle, CheckCircle2, ChevronRight, CircleDashed, CircleDot, Clock, Lightbulb, MinusCircle, XCircle } from 'lucide-react';
import { Link } from 'react-router';
import type { Decision, Status, Summary } from '../lib/api';
import { signedPct } from '../lib/format';


/** A stat tile that opens the tests behind its number. */
export function Kpi({ label, value, note, tone = 'blue', icon, to }: {
  label: string; value: ReactNode; note: ReactNode; tone?: 'blue' | 'green' | 'orange' | 'lava'; icon: ReactNode; to: string;
}) {
  return (
    <Link to={to} className={`panel kpi go tone-${tone}`}>
      <div className="label"><i>{icon}</i>{label}<ChevronRight className="more" /></div>
      <div className="value num">{value}</div>
      <div className="note">{note}</div>
    </Link>
  );
}

const STATUS: Record<Status, [string, string, ReactNode]> = {
  idea: ['Idea', '', <Lightbulb key="i" />],
  planned: ['Planned', 'tone-blue', <Clock key="p" />],
  running: ['Running', 'tone-green', <CircleDot key="r" />],
  completed: ['Completed', '', <CheckCircle2 key="c" />],
};

export function StatusChip({ status }: { status: Status }) {
  const [label, tone, icon] = STATUS[status];
  return <span className={`chip ${tone}`}>{icon}{label}</span>;
}

const DECISION: Record<Decision, [string, ReactNode]> = {
  Shipped: ['tone-green', <CheckCircle2 key="s" />],
  Rejected: ['tone-lava', <XCircle key="x" />],
  Inconclusive: ['', <MinusCircle key="m" />],
};

export function DecisionChip({ decision }: { decision: Decision }) {
  const [tone, icon] = DECISION[decision];
  return <span className={`chip ${tone}`}>{icon}{decision}</span>;
}

/** What the data says about a test, in the words the CRO team uses. */
export function verdictOf(s: Summary | undefined): { label: string; tone: string; icon: ReactNode } {
  if (!s) return { label: 'No data yet', tone: '', icon: <CircleDashed /> };
  if (s.verdict === 'Check traffic split') return { label: 'Check traffic split', tone: 'tone-orange', icon: <AlertTriangle /> };
  if (s.verdict === 'Winner') return { label: `${s.best_variant} wins`, tone: 'tone-green', icon: <CheckCircle2 /> };
  if (s.verdict === 'Loser') return { label: 'Variant loses', tone: 'tone-lava', icon: <XCircle /> };
  if (s.verdict === 'No clear difference') return { label: 'No clear difference', tone: '', icon: <MinusCircle /> };
  return { label: 'Collecting data', tone: 'tone-blue', icon: <CircleDashed /> };
}

export function VerdictChip({ summary }: { summary: Summary | undefined }) {
  const v = verdictOf(summary);
  return <span className={`chip ${v.tone}`}>{v.icon}{v.label}</span>;
}

/** Relative lift against control with its 95% interval, on a fixed scale of -25% to +25% so rows compare. */
export function Lift({ lift, low, high }: { lift: number | null; low: number | null; high: number | null }) {
  if (lift == null || low == null || high == null) return <span className="sub">baseline</span>;
  const x = (v: number) => Math.max(0, Math.min(100, 50 + (v / 0.25) * 50));
  const tone = low > 0 ? 'tone-green' : high < 0 ? 'tone-lava' : '';
  const title = `${signedPct(lift)} (95% interval ${signedPct(low)} to ${signedPct(high)})`;
  return (
    <div className={`lift ${tone}`} title={title} aria-label={title}>
      <div className="track">
        <div className="band" style={{ left: `${x(low)}%`, width: `${Math.max(1, x(high) - x(low))}%` }} />
        <div className="dot" style={{ left: `${x(lift)}%` }} />
      </div>
      <span className="val num">{signedPct(lift)}</span>
    </div>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return <div className="stack">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>;
}

export function Problem({ message }: { message: string }) {
  return <div className="notice bad"><AlertTriangle /><div><b>Could not load this</b>{message}</div></div>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><b>{title}</b>{children}</div>;
}
