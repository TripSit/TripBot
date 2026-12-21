import { EventEmitter } from 'node:events';

// Signals contain no message content. A stream always rechecks access before returning a snapshot.
const changes = new EventEmitter().setMaxListeners(200);
export function notifyGuestChange(threadId?: string): void {
  changes.emit(threadId ?? '*');
}
export function subscribeGuestChanges(threadId: string, listener: () => void): () => void {
  changes.on(threadId, listener);
  changes.on('*', listener);
  return () => { changes.off(threadId, listener); changes.off('*', listener); };
}
