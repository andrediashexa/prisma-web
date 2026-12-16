/** The worker of a dynamic pool with the fewest blocks free (#114): it refuses first, since a
 *  subscriber draws blocks only from its own worker's slice. */
export type TightestWorker = { pool: string; thread: number; free: number; blocks: number; low: boolean }

/** What the blocks screen says about the worker that runs out first; undefined with no dynamic pool. */
export function tightestLabel(t: TightestWorker | null | undefined): string | undefined {
  if (!t) return undefined
  const pct = t.blocks > 0 ? Math.floor((t.free * 100) / t.blocks) : 0
  const head = `Pool ${t.pool}, thread ${t.thread} runs out first: ${t.free} of its ${t.blocks} blocks free (${pct}%).`
  return t.low ? `${head} Its subscribers are refused when it reaches 0, whatever the other workers hold.` : head
}

/** Whether a worker's row is the tightest one. */
export const isTightest = (t: TightestWorker | null | undefined, pool: string, thread: number) =>
  !!t && t.pool === pool && t.thread === thread
