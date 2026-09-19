const allowedActions = new Set([
  'signal_marked',
  'signal_saved',
  'theme_tracking_changed',
  'event_stage_changed',
  'field_note_added',
  'thesis_revision_added',
  'morning_completed',
  'observation_captured',
  'economic_consensus_saved',
  'weekly_macro_review_saved',
]);

export async function POST(request: Request) {
  // Same-origin only, and only a real JSON request: `request.json()` parses any
  // body, so without these a page elsewhere could write records through the
  // reader's own browser.
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return Response.json(
      { accepted: false, error: '허용되지 않은 요청입니다.' },
      { status: 403 },
    );
  }
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return Response.json(
      { accepted: false, error: 'JSON 요청이 필요합니다.' },
      { status: 415 },
    );
  }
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

  const collectorUrl =
    process.env.INTELLIGENCE_API_URL?.replace(/\/$/, '') ??
    'http://127.0.0.1:4010';

  try {
    const response = await fetch(`${collectorUrl}/v1/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4_000),
    });
    const payload = await response.json().catch(() => null);
    return Response.json(payload ?? { accepted: false }, {
      status: response.status,
    });
  } catch {
    return Response.json(
      {
        accepted: false,
        error: '기록 서버에 연결할 수 없습니다. 화면의 로컬 기록은 유지됩니다.',
      },
      { status: 503 },
    );
  }
}
