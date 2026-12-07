import { ApiCheck } from '../ApiCheck';
import { getAutoscaler, getLoadRun } from '../api';

/** Placeholder for the ops page (load controls, autoscaler toggle, live charts). */
export function OpsPage() {
  return (
    <>
      <h1>Operations</h1>
      <p className="lede">Load controls, the autoscaler toggle and live charts go here.</p>
      <ApiCheck
        title="Ops service"
        check={async (signal) => {
          const [run, autoscaler] = await Promise.all([getLoadRun(signal), getAutoscaler(signal)]);
          const load = run.running ? `a ${run.profile} run is in progress` : 'no load run in progress';
          const mode =
            autoscaler.mode === 'pinned'
              ? 'pinned to 1 replica'
              : `free to use ${autoscaler.minReplicas} to ${autoscaler.maxReplicas} replicas`;
          return `Reachable. Autoscaler ${mode}; ${load}.`;
        }}
      />
    </>
  );
}
