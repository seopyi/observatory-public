'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  initialWorkspace,
  LEGACY_STORAGE_KEY,
  restoreWorkspace,
  STORAGE_KEY,
  type ActionPayload,
  type QueuedAction,
  type WorkspaceState,
} from '@/components/observatory/observatory-model';

type CommitOptions = {
  message: string;
  action: ActionPayload;
};

async function sendAction(payload: ActionPayload) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const result = (await response.json().catch(() => null)) as {
      accepted?: boolean;
    } | null;
    return result?.accepted !== false;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

function queuedAction(payload: ActionPayload): QueuedAction {
  return {
    ...payload,
    queueId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
}

export function useObservatoryWorkspace() {
  const [workspace, setWorkspace] = useState<WorkspaceState>(initialWorkspace);
  const workspaceRef = useRef(workspace);
  const [hydrated, setHydrated] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  useEffect(() => {
    const hydrationTask = window.setTimeout(() => {
      try {
        const current = window.localStorage.getItem(STORAGE_KEY);
        const legacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
        if (current) {
          setWorkspace(restoreWorkspace(JSON.parse(current)));
        } else if (legacy) {
          const migrated = restoreWorkspace(JSON.parse(legacy));
          setWorkspace(migrated);
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        }
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
      }
      setHydrated(true);
    }, 0);
    return () => window.clearTimeout(hydrationTask);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
  }, [hydrated, workspace]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 4_500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const commit = useCallback(
    (
      update: (current: WorkspaceState) => WorkspaceState,
      options: CommitOptions,
    ) => {
      setWorkspace((current) => update(current));
      setNotice(options.message);
      void sendAction(options.action).then((sent) => {
        if (sent) return;
        const queued = queuedAction(options.action);
        setWorkspace((current) => ({
          ...current,
          pendingActions: [...current.pendingActions, queued],
        }));
        setNotice('로컬에는 저장했습니다. 서버 연결 시 자동으로 동기화합니다.');
      });
    },
    [],
  );

  const flushPending = useCallback(async () => {
    const pending = workspaceRef.current.pendingActions;
    if (!pending.length) return 0;

    const delivered: string[] = [];
    for (const item of pending) {
      const { queueId: _queueId, createdAt: _createdAt, ...payload } = item;
      if (await sendAction(payload)) delivered.push(item.queueId);
    }

    if (delivered.length) {
      const deliveredSet = new Set(delivered);
      setWorkspace((current) => ({
        ...current,
        pendingActions: current.pendingActions.filter(
          (item) => !deliveredSet.has(item.queueId),
        ),
      }));
      setNotice(`${delivered.length}개의 대기 기록을 서버와 동기화했습니다.`);
    }
    return delivered.length;
  }, []);

  return {
    workspace,
    hydrated,
    notice,
    setNotice,
    setWorkspace,
    commit,
    flushPending,
  };
}
