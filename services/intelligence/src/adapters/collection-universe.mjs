// Provider collectors need identity fields, not the full research ledger.
// Decode the root once in PostgreSQL; never send its histories to Node.
export async function readCollectionUniverse(pool) {
  const result = await pool.query(`
    WITH root AS MATERIALIZED (
      SELECT v.* FROM paper_trading_sessions s
      CROSS JOIN LATERAL jsonb_to_record(s.payload) AS v(
        instruments jsonb, positions jsonb, pending jsonb, comparisons jsonb)
      WHERE s.id='market-v1'
    ), accounts AS (
      SELECT 0::bigint AS n,positions,pending FROM root
      UNION ALL
      SELECT a.n,a.value->'positions',a.value->'pending' FROM root
      CROSS JOIN LATERAL jsonb_each(COALESCE(comparisons,'{}'::jsonb))
        WITH ORDINALITY AS a(key,value,n)
    ), held AS (
      SELECT a.n,i.n AS ordinal,i.value FROM accounts a
      CROSS JOIN LATERAL jsonb_array_elements(
        COALESCE(NULLIF(positions,'null'::jsonb),'[]'::jsonb)
        || COALESCE(NULLIF(pending,'null'::jsonb),'[]'::jsonb))
        WITH ORDINALITY AS i(value,n)
    )
    SELECT jsonb_build_object(
      'instruments',COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'symbol',i.value->'symbol','currency',i.value->'currency',
        'stockCode',i.value->'stockCode') ORDER BY i.n)
        FROM root CROSS JOIN LATERAL jsonb_array_elements(
          COALESCE(instruments,'[]'::jsonb)) WITH ORDINALITY AS i(value,n)), '[]'::jsonb),
      'positions',COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'symbol',value->'symbol','currency',value->'currency') ORDER BY n,ordinal)
        FROM held),'[]'::jsonb)) AS payload`);
  return result.rows[0]?.payload ?? {};
}
