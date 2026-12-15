// Genie as a chat bubble in the corner of every page, in the style of the AI in SDP agent: an entry screen with
// suggestions, a live "Thinking" trace built from Genie's status updates, a collapsible "Thought process" with the
// generated SQL, plain answers with the result as chart or table, and an action bar.
//
// Genie answers as the signed-in user, so the answers only cover the products of that person's teams. The panel stays mounted while closed, so a conversation survives navigation.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useGenieChat, type GenieMessageItem, type GenieStatementResponse } from '@databricks/appkit-ui/react';
import { useLocation } from 'react-router';
import { ArrowUp, Check, ChevronRight, Copy, Download, FlaskConical, Lamp, SquarePen, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { api, useConfig } from '../lib/api';

// the same set AppKit's Genie hook treats as finished (it isn't exported at runtime)
const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);

const TEST_SUGGESTIONS = [
  'How is this test doing?',
  'Should we ship it, keep it running, or stop it?',
  'How does it compare with other tests on the same product?',
  'What did earlier tests on this product show?',
];
const SUGGESTIONS = [
  'Which running tests need a decision today?',
  'What is the win rate of completed tests per area?',
  'Which shipped winners bring the most monthly revenue?',
  'Which running tests have a traffic split problem?',
];

// Genie's statuses, in the words of the trace, in the order Genie goes through them
const ORDER = ['FETCHING_METADATA', 'FILTERING_CONTEXT', 'ASKING_AI', 'PENDING_WAREHOUSE', 'EXECUTING_QUERY'];
const STEP: Record<string, string> = {
  SUBMITTED: 'Reading your question',
  FETCHING_METADATA: 'Looking up the test tables in Unity Catalog',
  FILTERING_CONTEXT: 'Picking the tables and columns that matter',
  ASKING_AI: 'Writing the SQL',
  PENDING_WAREHOUSE: 'Waking up the SQL warehouse',
  EXECUTING_QUERY: 'Running the query with your access',
};
/** The test the page is about, so questions asked there are about that test. */
type PageTest = { key: string; name: string; product: string };
function usePageTest(): PageTest | null {
  const { pathname } = useLocation();
  const key = /^\/tests\/([\w-]+)/.exec(pathname)?.[1] ?? null;
  const [test, setTest] = useState<PageTest | null>(null);
  useEffect(() => {
    if (!key) { setTest(null); return; }
    setTest({ key, name: '', product: '' });
    api.tests().then((all) => {
      const t = all.find((x) => x.test_key === key);
      if (t) setTest({ key, name: t.name, product: t.project_name });
    }).catch(() => undefined);
  }, [key]);
  return test;
}
// The context travels with the question as one first line, and is shown as a chip instead of text.
const CONTEXT = /^\[Context: test ([\w-]+)[^\]]*\]\n/;
const withContext = (q: string, t: PageTest | null) => (t
  ? `[Context: test ${t.key}${t.name ? ` "${t.name}"` : ''}${t.product ? ` on ${t.product}` : ''}. The user is looking at this test: answer about it unless they ask otherwise.]\n${q}`
  : q);

/** A suggested question for the page: pressing Space first in an empty input types it out. */
function preparedPrompt(pathname: string, test: PageTest | null) {
  if (test) return `Should we ship ${test.key}${test.name ? ` (${test.name})` : ''}, keep it running, or stop it? And why?`;
  if (pathname.startsWith('/roadmap')) return 'Which tests start in the next four weeks, and on which products?';
  if (pathname.startsWith('/launch')) return 'Which products have the most daily visitors for a new test, and how long would a test run there?';
  if (pathname.startsWith('/tests')) return 'Which completed tests shipped a winner, and how much monthly revenue do they bring?';
  return 'Which running tests need a decision today, and why?';
}

const INTRO = "I'll find the right tables, write the SQL and run it with your access, then answer from the result.";

/** The logo of the AI in SDP agent: stacked bars and a sparkle. */
function Mark({ size = 19, still = false }: { size?: number; still?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={still ? 'still' : undefined} aria-hidden="true">
      <rect x="6" y="30" width="30" height="8" rx="4" fill="#F9D3CA" />
      <rect x="6" y="19" width="30" height="8" rx="4" fill="#F4A897" />
      <rect x="6" y="8" width="20" height="8" rx="4" fill="#EB5A46" />
      <path d="M37 3c.9 5.4 2.6 7.1 8 8-5.4.9-7.1 2.6-8 8-.9-5.4-2.6-7.1-8-8 5.4-.9 7.1-2.6 8-8z" fill="#FF3621" />
    </svg>
  );
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Minimal markdown: paragraphs, bullet and numbered lists, bold, italics, inline code (escaped first). */
function md(text: string) {
  const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const close = () => { if (list) out.push(`</${list}>`); list = null; };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const bullet = /^[-*•]\s+(.*)/.exec(line);
    const num = /^\d+[.)]\s+(.*)/.exec(line);
    if (bullet || num) {
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((bullet ?? num)![1])}</li>`);
    } else if (line) {
      close();
      out.push(`<p>${inline(line)}</p>`);
    } else close();
  }
  close();
  return out.join('');
}

function toCsv(m: GenieMessageItem) {
  const data = [...m.queryResults.values()][0];
  if (!data) return null;
  const cell = (v: string | null) => (v == null ? '' : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = data.manifest.schema.columns.map((c) => cell(c.name)).join(',');
  return [head, ...data.result.data_array.map((r) => r.map(cell).join(','))].join('\n');
}

/** A query result as a compact table: readable column names, rounded numbers, the first rows with "show all". */
function ResultTable({ data }: { data: GenieStatementResponse }) {
  const [all, setAll] = useState(false);
  const cols = data.manifest.schema.columns;
  const rows = data.result.data_array ?? [];
  if (!cols.length || !rows.length) return null;
  const label = (n: string) => n.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const numeric = cols.map((c) => /INT|LONG|DOUBLE|FLOAT|DECIMAL|SHORT|BYTE/i.test(c.type_name));
  const fmt = (v: string | null, i: number) => {
    if (v == null) return '';
    if (!numeric[i]) return v;
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    if (Number.isInteger(n)) return n.toLocaleString('en-GB');
    if (Math.abs(n) < 0.001 && n !== 0) return n < 0 ? '> -0.001' : '< 0.001';
    return n.toLocaleString('en-GB', { maximumFractionDigits: Math.abs(n) < 10 ? 3 : 1 });
  };
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <div className="g-table">
      <div className="g-table-scroll">
        <table>
          <thead><tr>{cols.map((c, i) => <th key={c.name} className={numeric[i] ? 'num' : ''}>{label(c.name)}</th>)}</tr></thead>
          <tbody>{shown.map((r, j) => <tr key={j}>{r.map((v, i) => <td key={i} className={numeric[i] ? 'num' : ''}>{fmt(v, i)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="g-table-foot">
        <span>{rows.length} {rows.length === 1 ? 'row' : 'rows'}</span>
        {rows.length > 6 && <button type="button" onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all'}</button>}
      </div>
    </div>
  );
}

function Steps({ steps, live }: { steps: string[]; live: boolean }) {
  return (
    <div className="g-tl">
      <div className="g-intro">{INTRO}</div>
      {steps.map((s, i) => (
        <div className="g-step" key={s}>
          {live && i === steps.length - 1 ? <span className="g-spin" /> : <Check className="g-ok" />}
          <span>{s}</span>
        </div>
      ))}
    </div>
  );
}

function Answer({ m, steps, onAsk }: { m: GenieMessageItem; steps: string[]; onAsk: (q: string) => void }) {
  const [vote, setVote] = useState<'up' | 'down' | null>(null);
  const [copied, setCopied] = useState(false);
  const done = TERMINAL_STATUSES.has(m.status);
  const queries = m.attachments.filter((a) => a.query);
  // Genie sends the answer as the message content and again as a text attachment: show each text once
  const texts = m.attachments.map((a) => a.text?.content?.trim()).filter(Boolean) as string[];
  const text = [...new Set(texts.length ? texts : [m.content?.trim() ?? ''])].filter(Boolean).join('\n\n');
  const follow = m.attachments.flatMap((a) => a.suggestedQuestions ?? []).slice(0, 2);
  const csv = done ? toCsv(m) : null;

  if (!done) {
    return (
      <div className="g-trace">
        <div className="g-think"><span className="g-mark"><Mark /></span><span className="g-shimmer">Thinking</span></div>
        <Steps steps={steps.length ? steps : [STEP.SUBMITTED]} live />
      </div>
    );
  }
  const copy = () => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  const download = () => {
    if (!csv) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'genie-result.csv';
    a.click();
  };
  return (
    <div className="g-bot">
      <details className="g-done">
        <summary><span className="g-mark"><Mark still /></span>Thought process<ChevronRight className="g-chev" /></summary>
        <Steps steps={steps.length ? steps : [STEP.ASKING_AI]} live={false} />
        {queries.map((a) => a.query?.query && (
          <div className="g-sql" key={a.attachmentId}>
            {a.query.description && <p>{a.query.description}</p>}
            <pre><code>{a.query.query}</code></pre>
          </div>
        ))}
      </details>
      {m.error ? <p className="g-error">{m.error}</p> : text && <div className="g-text" dangerouslySetInnerHTML={{ __html: md(text) }} />}
      {queries.map((a) => {
        const data = a.attachmentId ? m.queryResults.get(a.attachmentId) : undefined;
        return data ? <ResultTable key={a.attachmentId} data={data} /> : null;
      })}
      <div className="g-actions">
        <button type="button" title="Good response" className={vote === 'up' ? 'on' : ''} onClick={() => setVote(vote === 'up' ? null : 'up')}><ThumbsUp /></button>
        <button type="button" title="Bad response" className={vote === 'down' ? 'on' : ''} onClick={() => setVote(vote === 'down' ? null : 'down')}><ThumbsDown /></button>
        <button type="button" title="Copy" className={copied ? 'on' : ''} onClick={copy}><Copy /></button>
        {csv && <button type="button" title="Download the result as CSV" onClick={download}><Download /></button>}
      </div>
      {follow.length > 0 && (
        <div className="g-follow">{follow.map((q) => <button type="button" key={q} onClick={() => onAsk(q)}>{q}</button>)}</div>
      )}
    </div>
  );
}

function Chat({ onNewChat }: { onNewChat: { current: () => void } }) {
  const test = usePageTest();
  const { pathname } = useLocation();
  const typing = useRef<number | null>(null);
  useEffect(() => () => { if (typing.current) window.clearInterval(typing.current); }, []);
  // Space as the first key in an empty input types out the prepared question; any other key types normally
  const typeOut = (text: string) => {
    if (typing.current) window.clearInterval(typing.current);
    let i = 0;
    typing.current = window.setInterval(() => {
      i += 2;
      setDraft(text.slice(0, i));
      if (i >= text.length && typing.current) { window.clearInterval(typing.current); typing.current = null; }
    }, 18);
  };
  const suggestions = test ? TEST_SUGGESTIONS : SUGGESTIONS;
  const { messages, status, error, sendMessage, reset } = useGenieChat({ alias: 'default', persistInUrl: false });
  const [draft, setDraft] = useState('');
  const steps = useRef(new Map<string, string[]>());
  const end = useRef<HTMLDivElement>(null);
  const busy = status === 'streaming';

  // the trace lists every step up to the furthest status a message reached, in Genie's order; waking the warehouse
  // only shows when it actually happened
  const furthest = useRef(new Map<string, { max: number; warehouse: boolean }>());
  for (const m of messages) {
    if (m.role !== 'assistant' || TERMINAL_STATUSES.has(m.status)) continue;
    const at = ORDER.indexOf(m.status);
    if (at < 0) continue;
    const prev = furthest.current.get(m.id) ?? { max: -1, warehouse: false };
    const next = { max: Math.max(prev.max, at), warehouse: prev.warehouse || m.status === 'PENDING_WAREHOUSE' };
    furthest.current.set(m.id, next);
    steps.current.set(m.id, ORDER.slice(0, next.max + 1)
      .filter((st) => st !== 'PENDING_WAREHOUSE' || next.warehouse).map((st) => STEP[st]));
  }
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages]);

  const ask = (q: string) => {
    const text = q.trim();
    if (!text || busy) return;
    sendMessage(withContext(text, test));
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === ' ' && draft === '' && !typing.current && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      typeOut(preparedPrompt(pathname, test));
      return;
    }
    if (typing.current) { window.clearInterval(typing.current); typing.current = null; }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(draft); }
  };
  const newChat = () => { reset(); steps.current.clear(); furthest.current.clear(); };
  onNewChat.current = newChat;

  return (
    <>
      <div className="g-scroll">
        {messages.length === 0 ? (
          <div className="g-hero">
            <div className="g-logo"><Mark size={40} still /></div>
            <div className="g-title">Ask about your tests</div>
            <div className="g-sub">Your test data, answered in plain language.</div>
            {test && <span className="g-ctx"><FlaskConical size={12} />About {test.key}{test.name ? ` · ${test.name}` : ''}</span>}
            <div className="g-sugs">
              {suggestions.map((q) => (
                <button type="button" key={q} onClick={() => ask(q)}><span>{q}</span></button>
              ))}
            </div>
          </div>
        ) : (
          <div className="g-msgs">
            {messages.map((m) => {
              if (m.role !== 'user') return <Answer key={m.id} m={m} steps={steps.current.get(m.id) ?? []} onAsk={ask} />;
              const about = CONTEXT.exec(m.content);
              return (
                <div className="g-user" key={m.id}>
                  {about && <span className="g-ctx"><FlaskConical size={12} />About {about[1]}</span>}
                  <div>{m.content.replace(CONTEXT, '')}</div>
                </div>
              );
            })}
            {busy && messages[messages.length - 1]?.role === 'user' && (
              <div className="g-trace">
                <div className="g-think"><span className="g-mark"><Mark /></span><span className="g-shimmer">Thinking</span></div>
                <Steps steps={[STEP.SUBMITTED]} live />
              </div>
            )}
            {error && <p className="g-error">{error}</p>}
            <div ref={end} />
          </div>
        )}
      </div>
      {test && messages.length > 0 && (
        <div className="g-asking"><FlaskConical size={12} />Asking about {test.key}{test.name ? ` · ${test.name}` : ''}</div>
      )}
      <form className="g-input" onSubmit={(e) => { e.preventDefault(); ask(draft); }}>
        <textarea rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey}
          placeholder={messages.length ? 'Ask a follow-up…' : test ? `Ask about ${test.key}…` : SUGGESTIONS[0]} aria-label="Ask Genie" />
        <button type="submit" disabled={!draft.trim() || busy} aria-label="Send"><ArrowUp /></button>
      </form>
    </>
  );
}

export function GenieBubble() {
  const { genie, teams } = useConfig();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false);
  const newChat = useRef<() => void>(() => undefined);
  if (!genie) return null;
  const scope = teams.length ? `the ${teams.map((t) => t.label).join(' and ')}'s products` : 'every product you can see';
  return (
    <>
      {used && (
        <section className={`genie-pop${open ? ' open' : ''}`} aria-label="Ask Genie" aria-hidden={!open}>
          <header>
            <span className="genie-badge" aria-hidden="true"><Lamp /></span>
            <div><b>Ask Genie</b><small>Answers cover {scope}</small></div>
            <button type="button" onClick={() => newChat.current()} title="New chat" aria-label="New chat"><SquarePen /></button>
            <button type="button" onClick={() => setOpen(false)} title="Close" aria-label="Close Genie"><X /></button>
          </header>
          <div className="genie-body"><Chat onNewChat={newChat} /></div>
        </section>
      )}
      <button type="button" className={`genie-fab${open ? ' open' : ''}`} onClick={() => { setOpen(!open); setUsed(true); }}
        aria-label={open ? 'Close Genie' : 'Ask Genie'} aria-expanded={open}>
        {open ? <X /> : <Lamp />}
      </button>
    </>
  );
}
