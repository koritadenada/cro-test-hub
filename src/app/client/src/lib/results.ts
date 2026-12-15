// Results for every test in one map: the result tables (existing tests) plus the live simulation (tests launched here).
import { useEffect, useMemo, useState } from 'react';
import { api, useSchema, type Summary, type Test } from './api';
import { useQuery } from './query';

/** What to do about a running test, when its result is already clear or its data cannot be trusted. */
export const ACTION: Record<string, string> = {
  Winner: 'Ready to ship',
  Loser: 'Stop the test',
  'Check traffic split': 'Fix the traffic split before reading the result',
};
export const needsDecision = (t: Test, s: Summary | undefined) => t.status === 'running' && !!ACTION[s?.verdict ?? ''];

export function useSummaries(pollMs = 4000) {
  const results = useQuery('results_summary', useSchema());
  const [live, setLive] = useState<Summary[]>([]);
  useEffect(() => {
    let on = true;
    const load = () => { api.live().then((rows) => { if (on) setLive(rows); }).catch(() => undefined); };
    load();
    const timer = setInterval(load, pollMs);
    return () => { on = false; clearInterval(timer); };
  }, [pollMs]);
  const summaries = useMemo(() => {
    const map = new Map<string, Summary>((results.data ?? []).map((r) => [r.test_key, r as Summary]));
    for (const s of live) map.set(s.test_key, s);
    return map;
  }, [results.data, live]);
  return { summaries, loading: results.loading, error: results.error };
}
