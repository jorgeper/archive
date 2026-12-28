import { type EventType, EventTypeSchema } from '@ando/protocol';

/** Events too chatty for a cross-session ticker: streaming text, tool plumbing, progress and lease churn. */
export const HIDDEN_IN_TICKER: ReadonlySet<EventType> = new Set<EventType>([
  'message.delta',
  'message.completed',
  'tool.started',
  'tool.completed',
  'progress.updated',
  'controller.acquired',
  'controller.released',
]);

/** Every event type worth a line in a ticker. */
export const NOTABLE_TYPES: EventType[] = EventTypeSchema.options.filter((t) => !HIDDEN_IN_TICKER.has(t));

export const shortId = (id: string): string => id.slice(0, 12);
