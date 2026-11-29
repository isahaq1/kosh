/**
 * Which tables a benchmark read whole (RFC 0039 step 5: "links searched without being a line's parent … want
 * measuring on real volumes"). With `KOSH_BENCH_SCANS=1`, `resetScans` after the seeding and `reportScans` at the
 * end print every table of at least `KOSH_BENCH_SCAN_ROWS` rows (default 10 000) that PostgreSQL scanned
 * sequentially meanwhile, with how many rows those scans read: a missing index shows as millions of rows read.
 */
import type { Driver } from '@kosh/server/orm';

const on = (): boolean => process.env['KOSH_BENCH_SCANS'] === '1';

/** The container's options that let `reportScans` list statements too (`pg_stat_statements`). */
export const SCAN_OPTIONS: readonly string[] = on()
  ? ['-c', 'shared_preload_libraries=pg_stat_statements', '-c', 'pg_stat_statements.track=all']
  : [];

/** Forgets what the seeding read. */
export async function resetScans(driver: Driver): Promise<void> {
  if (!on()) return;
  await driver.query({ text: 'SELECT pg_stat_reset()', params: [] });
  try {
    await driver.query({ text: 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements', params: [] });
    await driver.query({ text: 'SELECT pg_stat_statements_reset()', params: [] });
  } catch {
    // Not preloaded: tables only.
  }
}

/** Prints the large tables scanned whole since `resetScans`, the most rows read first. */
export async function reportScans(driver: Driver, title: string): Promise<void> {
  if (!on()) return;
  // The statistics collector writes on its own clock: ask for a fresh snapshot.
  await driver.query({ text: 'SELECT pg_stat_clear_snapshot()', params: [] });
  const rows = await driver.query<{
    table: string;
    rows: string;
    seq_scan: string;
    seq_read: string;
    idx_scan: string;
  }>({
    text: `SELECT relname AS table, n_live_tup::text AS rows, seq_scan::text, seq_tup_read::text AS seq_read,
                  coalesce(idx_scan, 0)::text AS idx_scan
             FROM pg_stat_user_tables
            WHERE seq_scan > 0 AND n_live_tup >= $1
            ORDER BY seq_tup_read DESC`,
    params: [Number(process.env['KOSH_BENCH_SCAN_ROWS'] ?? 10_000)],
  });
  try {
    const statements = await driver.query<{
      ms: string;
      calls: string;
      per: string;
      query: string;
    }>({
      text: `SELECT round(total_exec_time)::text AS ms, calls::text, round(mean_exec_time::numeric, 2)::text AS per,
                    left(regexp_replace(query, '\\s+', ' ', 'g'), 160) AS query
               FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 12`,
      params: [],
    });
    process.stdout.write(`\n${title}: statements that took the most time\n`);
    for (const s of statements)
      process.stdout.write(
        `  ${s.ms.padStart(8)} ms  ${s.calls.padStart(8)} calls  ${s.per.padStart(8)} ms each  ${s.query}\n`,
      );
  } catch {
    // pg_stat_statements is not loaded.
  }
  process.stdout.write(`\n${title}: tables read whole\n`);
  for (const r of rows)
    process.stdout.write(
      `  ${r.table.padEnd(40)} ${r.rows.padStart(9)} rows  ${r.seq_scan.padStart(6)} scans  ${r.seq_read.padStart(12)} read  ${r.idx_scan.padStart(8)} index scans\n`,
    );
}
