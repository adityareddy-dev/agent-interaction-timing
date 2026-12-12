// Keep the function self-contained so Playwright can serialize it for page.evaluate.
export async function measureShoppingContext({ catalog, steps }) {
  const method = 'LanguageModel.measureContextUsage';
  const model = globalThis.LanguageModel;
  if (typeof model?.availability !== 'function' || typeof model.create !== 'function') {
    return { status: 'unsupported', method };
  }

  const modes = ['zero', 'fixed', 'dynamic', 'host-deferred'];
  const definitions = catalog.map(entry => entry.definition);
  const byName = new Map(catalog.map(entry => [entry.definition.name, entry]));
  if (byName.size !== catalog.length || steps.length !== 4) {
    throw new TypeError('Expected unique definition names and four shopping reads');
  }

  const encoder = new TextEncoder();
  const byteLength = text => encoder.encode(text).byteLength;
  const scriptedHostDelivery = Object.fromEntries(modes.map(mode => [
    mode, { definitionCount: 0, definitionJsonBytes: 0 },
  ]));
  const turns = steps.map(({ group, name, input }, index) => {
    const match = byName.get(name);
    if (!match || match.group !== group) {
      throw new TypeError('Shopping read has no exact definition in its group');
    }

    const sets = {
      zero: [],
      fixed: definitions,
      dynamic: catalog.filter(entry => entry.group === group).map(entry => entry.definition),
      'host-deferred': [match.definition],
    };
    const request = JSON.stringify({ name, input });
    return Object.fromEntries(modes.map(mode => {
      const set = sets[mode];
      const json = JSON.stringify(set);
      const definitionJsonBytes = byteLength(json);

      // The published host supplies a fixed set once and a dynamic set on group changes.
      const delivered = mode === 'host-deferred' ||
        (mode === 'fixed' && index === 0) ||
        (mode === 'dynamic' && group !== steps[index - 1]?.group);
      if (delivered) {
        scriptedHostDelivery[mode].definitionCount += set.length;
        scriptedHostDelivery[mode].definitionJsonBytes += definitionJsonBytes;
      }

      // Definitions are untrusted JSON data in the same user message as the request.
      const prompt = '{"request":' + request + ',"definitions":' + json + '}';
      return [mode, {
        prompt,
        promptDefinitionCount: set.length,
        promptDefinitionJsonBytes: definitionJsonBytes,
        promptUtf8Bytes: byteLength(prompt),
      }];
    }));
  });

  let session;
  let phase = 'availability';
  try {
    const availability = await model.availability();
    if (availability !== 'available') {
      return { status: 'unavailable', method, availability };
    }

    phase = 'create';
    session = await model.create();
    if (typeof session.measureContextUsage !== 'function') {
      return { status: 'unsupported', method };
    }

    phase = 'measure';
    const contextUsageBefore = session.contextUsage;
    const contextWindow = session.contextWindow;
    if (!Number.isFinite(contextUsageBefore) || contextUsageBefore < 0) {
      return { status: 'failed', method, phase, reason: 'invalid-session-context' };
    }

    const rows = [];
    for (const [index, turn] of turns.entries()) {
      const samples = new Map();
      // Each mode goes first once. No operation appends to the shared session.
      for (const mode of [...modes.slice(index), ...modes.slice(0, index)]) {
        const { prompt, ...promptInput } = turn[mode];
        const measuredContextUsage = await session.measureContextUsage(prompt);
        if (!Number.isFinite(measuredContextUsage) || measuredContextUsage < 0) {
          return { status: 'failed', method, phase, reason: 'invalid-measurement', mode, turn: index + 1 };
        }
        if (session.contextUsage !== contextUsageBefore) {
          return { status: 'failed', method, phase, reason: 'session-context-changed', mode, turn: index + 1 };
        }
        samples.set(mode, { ...promptInput, measuredContextUsage });
      }

      const baseline = samples.get('zero').measuredContextUsage;
      for (const mode of modes) {
        const sample = samples.get(mode);
        rows.push({
          turn: index + 1,
          mode,
          ...sample,
          contextUsageDifferenceFromZero: sample.measuredContextUsage - baseline,
        });
      }
    }

    return {
      status: 'measured',
      method,
      session: {
        contextUsageBefore,
        contextUsageAfter: session.contextUsage,
        contextWindow: Number.isFinite(contextWindow) ? contextWindow : null,
      },
      scriptedHostDelivery,
      rows,
    };
  } catch (error) {
    return { status: 'failed', method, phase, errorName: error?.name ?? 'Error' };
  } finally {
    session?.destroy();
  }
}
