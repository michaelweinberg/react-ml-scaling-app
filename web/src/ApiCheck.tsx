import { useEffect, useState } from 'react';

type Result = { state: 'loading' } | { state: 'ok'; text: string } | { state: 'error'; text: string };

/**
 * Scaffold only: calls an API once and shows what came back, to prove the
 * page can reach it. The real form and ops page replace these.
 */
export function ApiCheck({
  title,
  check,
}: {
  title: string;
  check: (signal: AbortSignal) => Promise<string>;
}) {
  const [result, setResult] = useState<Result>({ state: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    check(controller.signal).then(
      (text) => setResult({ state: 'ok', text }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ state: 'error', text: error instanceof Error ? error.message : String(error) });
        }
      },
    );
    return () => controller.abort();
    // `check` is fixed for the life of each placeholder page.
  }, []);

  return (
    <section className="card">
      <h2>{title}</h2>
      <p className="status" data-state={result.state} role="status">
        {result.state === 'loading' ? 'Checking…' : result.text}
      </p>
    </section>
  );
}
