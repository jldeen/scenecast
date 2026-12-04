// The gate's jobs and its queue (gate.mjs): one job per window size and light or dark, the quiet rounds shared out
// over the Chromes, N at a time.

// Side by side: the cores less two (a rehearsal on the same computer stays smooth), at most 4.
export const defaultJobs = cores => Math.max(1, Math.min(4, cores - 2));

// R rounds over N Chromes, as even as they go: 20 over 4 is 5 each.
export function shardRounds(rounds, jobs) {
  const n = Math.min(rounds, jobs);
  return Array.from({ length: n }, (_, i) => Math.floor(rounds / n) + (i < rounds % n ? 1 : 0));
}

// The jobs in the order they start: the presenter's size (sizes[0]) in each mode first, then the quiet rounds at
// her size, then every other size.
export function gateJobs(sizes, modes, rounds, jobs) {
  const at = (size, first) => modes.map(mode => ({ kind: 'size', size, mode, first }));
  return [
    ...at(sizes[0], true),
    ...shardRounds(rounds, jobs).map((n, shard) => ({ kind: 'rounds', size: sizes[0], mode: modes[0], rounds: n, shard })),
    ...sizes.slice(1).flatMap(s => at(s, false)),
  ];
}

// Runs each job with run(job, i), `jobs` at a time. A failed job at the presenter's size ({ first: true }, result
// { pass: false }) stops the jobs not yet started: they come back as { ...job, skipped: true }. Results in list order.
export async function runQueue(list, jobs, run) {
  const out = new Array(list.length);
  let next = 0, stop = false;
  const worker = async () => {
    while (next < list.length && !stop) {
      const i = next++;
      out[i] = await run(list[i], i);
      if (list[i].first && !out[i].pass) stop = true;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, list.length)) }, worker));
  return list.map((j, i) => out[i] || { ...j, skipped: true });
}
