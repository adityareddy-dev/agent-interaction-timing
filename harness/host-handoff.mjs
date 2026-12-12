// Proposed delivery semantics for one interaction, independent of browser transport.
export function reconcileHandoff(records) {
  const bySequence = new Map();
  const conflicts = new Set();
  let duplicates = 0;
  for (const event of records) {
    const previous = bySequence.get(event.seq);
    if (!previous) {
      bySequence.set(event.seq, event);
    } else if (
      previous.interactionId === event.interactionId &&
      previous.context === event.context &&
      previous.type === event.type &&
      previous.elapsedMs === event.elapsedMs &&
      previous.action === event.action
    ) {
      duplicates++;
    } else {
      conflicts.add(event.seq);
    }
  }

  const events = [...bySequence.values()].sort((a, b) => a.seq - b.seq);
  const first = events[0];
  const last = events.at(-1);
  const startSeen = first?.seq === 0 && first.type === 'start';
  const endSeen = last?.type === 'end';
  const contiguous = events.every((event, index) => event.seq === index);
  const scoped = typeof first?.interactionId === 'string' && first.interactionId.length > 0 &&
    typeof first.context === 'string' && first.context.length > 0;
  const valid = events.every((event, index) => {
    if (event.interactionId !== first.interactionId || event.context !== first.context ||
        !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0) return false;
    if (index > 0 && event.elapsedMs < events[index - 1].elapsedMs) return false;

    switch (event.type) {
      case 'start': return index === 0 && event.elapsedMs === 0;
      case 'end': return index === events.length - 1;
      case 'browser-action': return typeof event.action === 'string' && event.action.length > 0;
      case 'processing': return true;
      default: return false;
    }
  });
  const complete = startSeen && endSeen && contiguous && scoped && valid && conflicts.size === 0;
  return {
    status: complete ? 'complete' : 'incomplete',
    durationMs: complete ? last.elapsedMs : null,
    startSeen,
    endSeen,
    contiguous,
    duplicates,
    conflictingSequences: [...conflicts].sort((a, b) => a - b),
    uniqueEvents: events.length,
  };
}
