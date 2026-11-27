// The dashboard shows twelve recent fills and the most recent decision. Older
// comparison rows already belong to the append-only order and event archives.
const RECENT_ROWS = 12;
const CHECK_BATCH = 16;

export async function compactArchivedComparisonHistory(client, state) {
  let changed = false;
  for (const child of Object.values(state.comparisons ?? {})) {
    if (child.retainFullLedger) continue;
    for (const [field, table] of [
      ['orders', 'paper_trading_orders'],
      ['events', 'paper_trading_events'],
    ]) {
      const history = child[field];
      if (!Array.isArray(history) || history.length <= RECENT_ROWS) continue;
      let archived = true;
      for (let i = RECENT_ROWS; i < history.length; i += CHECK_BATCH) {
        const batch = history.slice(i, i + CHECK_BATCH);
        const result = await client.query(
          `SELECT NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements($1::jsonb) AS candidate(entry)
            LEFT JOIN ${table} saved
              ON saved.id=candidate.entry->>'id' AND saved.session_id=$2
            WHERE saved.payload IS DISTINCT FROM candidate.entry
          ) AS archived`,
          [JSON.stringify(batch), state.id],
        );
        if (result.rows[0]?.archived !== true) {
          archived = false;
          break;
        }
      }
      // Do not remove an embedded copy if its archive is missing or different.
      if (archived) {
        child[field] = history.slice(0, RECENT_ROWS);
        changed = true;
      }
    }
  }
  return changed;
}
