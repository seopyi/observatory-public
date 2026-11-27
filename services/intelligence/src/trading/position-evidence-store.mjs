export async function archivePositionEvidence(client, state) {
  const run = state.brokerPaper?.positionStrategies;
  if (!run) return;
  const decisions = Object.values(run.sleeves).flatMap(
    (s) => s.decisionEvents ?? [],
  );
  const unseen = decisions.filter(
    (d) => !state.positionDecisionBefore?.has(d.id),
  );
  if (unseen.length)
    await client.query(
      `INSERT INTO broker_position_decisions(id,horizon,policy_version,session_date,payload,known_at)
    SELECT x.id,x.horizon,x.policy,x.day::date,x.payload,x.at::timestamptz FROM jsonb_to_recordset($1::jsonb)
    AS x(id text,horizon text,policy text,day text,payload jsonb,at text) ON CONFLICT(id) DO NOTHING`,
      [
        JSON.stringify(
          unseen.map((d) => ({
            id: d.id,
            horizon: d.horizon,
            policy: d.policyVersion,
            day: d.day,
            payload: d,
            at: d.at,
          })),
        ),
      ],
    );
  const studies = (run.studies ?? []).filter(
    (o) => state.positionStudyBefore?.get(o.id) !== JSON.stringify(o),
  );
  if (studies.length)
    await client.query(
      `INSERT INTO broker_position_studies(id,payload)
    SELECT x.id,x.payload FROM jsonb_to_recordset($1::jsonb) AS x(id text,payload jsonb)
    ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW() WHERE broker_position_studies.payload IS DISTINCT FROM EXCLUDED.payload`,
      [JSON.stringify(studies.map((o) => ({ id: o.id, payload: o })))],
    );
}
