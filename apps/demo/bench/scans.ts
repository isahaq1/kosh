/**
 * Which tables a benchmark read whole (RFC 0039 step 5: "links searched without being a line's parent … want
 * measuring on real volumes"). With `KOSH_BENCH_SCANS=1`, `resetScans` after the seeding and `reportScans` at the
 * end print every table of at least `KOSH_BENCH_SCAN_ROWS` rows (default 10 000) that PostgreSQL scanned
 * sequentially meanwhile, with how many rows those scans read: a missing index shows as millions of rows read.
 */
import type { Driver } from '@kosh/server/orm';

const on = (): boolean => process.env['KOSH_BENCH_SCANS'] === '1';

/** Forgets what the seeding read. */
export async function resetScans(driver: Driver): Promise<void> {
  if (!on()) return;
  await driver.query({ text: 'SELECT pg_stat_reset()', params: [] });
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
  process.stdout.write(`\n${title}: tables read whole\n`);
  for (const r of rows)
    process.stdout.write(
      `  ${r.table.padEnd(40)} ${r.rows.padStart(9)} rows  ${r.seq_scan.padStart(6)} scans  ${r.seq_read.padStart(12)} read  ${r.idx_scan.padStart(8)} index scans\n`,
    );
}
