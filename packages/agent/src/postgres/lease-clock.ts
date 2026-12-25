/**
 * Call `ended` when a lease may have ended, by this process's own clock. A database that cannot be reached may send no answer for minutes,
 * while another node may take the run over as soon as the lease has ended. The database starts or extends a lease after it was asked to, so
 * the lease lasts at least `leaseMs` from the moment of asking (a `performance.now()` value).
 */
export function watchLease(asked: number, leaseMs: number, ended: () => void): { renewed(asked: number): void; stop(): void } {
  let until = asked + leaseMs,
    watching = true;
  const start = () =>
    setTimeout(() => {
      watching = false;
      ended();
    }, until - performance.now());
  let timer = start();
  return {
    /** A renewal that was asked for at `asked` was confirmed. Too late once the lease has ended or `stop` was called. */
    renewed(asked) {
      if (!watching) return;
      until = Math.max(until, asked + leaseMs);
      clearTimeout(timer);
      timer = start();
    },
    stop() {
      watching = false;
      clearTimeout(timer);
    }
  };
}
