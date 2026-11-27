'use client';

import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ObservatoryViewProps } from './observatory-views';

/** Link only records with an explicit shared theme; never infer causality. */
export function ObservationLinks({
  themeId,
  props,
}: {
  themeId: string;
  props: ObservatoryViewProps;
}) {
  const theme = props.data.themes.find((item) => item.id === themeId);
  const signals = props.data.signals.filter((item) => item.themeId === themeId);
  const events = props.data.events.filter((item) => item.themeId === themeId);
  const theses = props.workspace.userTheses.filter(
    (item) => item.themeId === themeId,
  );
  if (!theme) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => props.onNavigate('world', themeId)}
      >
        {theme.name} <ArrowRight className="size-3" />
      </Button>
      {signals.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => props.onOpenSignal(signals[0].id)}
        >
          관련 신호 {signals.length}
        </Button>
      )}
      {events.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => props.onNavigate('field', events[0].id)}
        >
          현장 {events.length}
        </Button>
      )}
      {theses.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => props.onNavigate('journal', theses[0].id)}
        >
          내 가설 {theses.length}
        </Button>
      )}
    </div>
  );
}
