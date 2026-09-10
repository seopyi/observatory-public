const allowedActions = new Set([
  'signal_marked',
  'signal_saved',
  'theme_tracking_changed',
  'event_stage_changed',
  'field_note_added',
  'thesis_revision_added',
  'morning_completed',
  'observation_captured',
]);

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    entityId?: unknown;
    payload?: unknown;
  } | null;

  if (
    !body ||
    typeof body.action !== 'string' ||
    !allowedActions.has(body.action)
  ) {
    return Response.json(
      { accepted: false, error: '지원하지 않는 기록 유형입니다.' },
      { status: 400 },
    );
  }

  if (body.entityId !== undefined && typeof body.entityId !== 'string') {
    return Response.json(
      { accepted: false, error: '대상 식별자가 올바르지 않습니다.' },
      { status: 400 },
    );
  }

  return Response.json({
    accepted: true,
    receiptId: crypto.randomUUID(),
    action: body.action,
    entityId: body.entityId ?? null,
    acceptedAt: new Date().toISOString(),
    persistence: 'device-local-prototype',
  });
}
