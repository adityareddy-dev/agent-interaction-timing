// Inject as a classic script. Set globalThis.adi122Run to the proposed runner's run export.
globalThis.adi122Measure = async function (
  { cases, modes = ['balanced'], reps = 1, timeoutMs },
  run = globalThis.adi122Run,
  LanguageModel = globalThis.LanguageModel,
) {
  const availabilityStates = ['available', 'unavailable', 'downloadable', 'downloading'];
  const errorNames = [
    'AbortError', 'InvalidStateError', 'NotAllowedError', 'NotSupportedError',
    'OperationError', 'QuotaExceededError', 'TimeoutError', 'TypeError', 'UnknownError',
  ];
  const rows = [];
  let caseAvailability;
  let sample;
  const clock = () => performance.now();
  const elapsed = (at) => at == null ? null : at - sample.promptAt;
  const availabilityState = (value) => availabilityStates.includes(value) ? value : 'error';

  const instrumented = {
    async availability(options) {
      const isCase = options.expectedInputs !== undefined;
      try {
        const status = await LanguageModel.availability(options);
        if (!isCase) return status;
        caseAvailability = availabilityState(status);
        // Only enter create() for an installed, available component.
        return status === 'available' ? status : 'unavailable';
      } catch (error) {
        if (isCase) caseAvailability = 'error';
        throw error;
      }
    },

    async create(options) {
      sample = { chunks: [] };
      const signal = timeoutMs === undefined ? options.signal : AbortSignal.timeout(timeoutMs);
      const session = await LanguageModel.create({ ...options, signal });
      sample.sessionReadyAt = clock();
      return {
        promptStreaming(input, promptOptions) {
          sample.promptAt = clock();
          const stream = session.promptStreaming(input, { ...promptOptions, signal });
          const iterator = stream[Symbol.asyncIterator]();
          return {
            [Symbol.asyncIterator]() { return this; },
            async next() {
              const previous = sample.chunks.at(-1);
              if (previous) previous.nextAt = clock();
              const result = await iterator.next();
              const at = clock();
              if (result.done) sample.closedAt = at;
              else sample.chunks.push({ at, codeUnits: result.value.length });
              return result;
            },
            async return() {
              sample.cancelAt = clock();
              sample.chunks.at(-1).nextAt = sample.cancelAt;
              const result = await iterator.return();
              sample.cancelledAt = clock();
              return result;
            },
          };
        },
        get samplingMode() {
          // The proposed runner reads this immediately after taking totalMs.
          sample.afterTotalAt = clock();
          return session.samplingMode;
        },
        get contextUsage() { return session.contextUsage; },
        destroy() { session.destroy(); },
      };
    },
  };

  // The runner's start lies between sessionReadyAt and promptAt. Its event
  // clock lies between our iterator observation and its next interaction.
  function compareTime(reportedMs, at, afterAt) {
    if (reportedMs == null && at == null) return { matches: true, deltaMs: null, boundsMs: null };
    if (reportedMs == null || at == null || afterAt == null) {
      return { matches: false, deltaMs: null, boundsMs: null };
    }
    const lower = elapsed(at);
    const upper = afterAt - sample.sessionReadyAt;
    return {
      matches: reportedMs >= lower && reportedMs <= upper,
      deltaMs: reportedMs - lower,
      boundsMs: [lower, upper],
    };
  }

  function onResponse(r, c) {
    sample ??= { chunks: [] };
    const chunks = sample.chunks;
    const textChunks = chunks.filter(chunk => chunk.codeUnits > 0);
    const first = textChunks[0];
    const last = textChunks.at(-1);
    const firstChunkMs = elapsed(chunks[0]?.at);
    const firstTextMs = elapsed(first?.at);
    const lastTextMs = elapsed(last?.at);
    const textGapMs = first ? last.at - first.at : null;
    const totalCodeUnits = chunks.reduce((sum, chunk) => sum + chunk.codeUnits, 0);
    const laterCodeUnits = totalCodeUnits - (first?.codeUnits ?? 0);
    const status = r.unsupported ? 'unsupported' : r.error ? 'error' : r.truncated ? 'truncated' : 'completed';
    const delivery = !first ? 'empty' : textChunks.length === 1 ? 'one-chunk'
      : textGapMs === 0 ? 'zero-gap' : 'multiple-chunks';
    const eligible = status === 'completed' && delivery === 'multiple-chunks';
    const success = status === 'completed' || status === 'truncated';
    const endAt = sample.closedAt ?? sample.cancelledAt;
    const outputCodeUnits = typeof r.output === 'string' ? r.output.length : null;
    const patchedGapMs = r.lastTextMs - r.ttftMs;
    const errorName = r.error?.split(':', 1)[0];
    rows.push({
      caseIndex: cases.indexOf(c),
      caseId: r.caseId,
      samplingMode: r.samplingMode,
      rep: r.rep,
      availability: caseAvailability,
      status,
      errorName: r.error ? (errorNames.includes(errorName) ? errorName : 'Error') : null,
      observed: {
        delivery,
        chunks: chunks.map(chunk => ({ atMs: elapsed(chunk.at), codeUnits: chunk.codeUnits })),
        sessionReadyMs: elapsed(sample.sessionReadyAt),
        afterTotalMs: elapsed(sample.afterTotalAt),
        firstNextMs: elapsed(first?.nextAt),
        lastNextMs: elapsed(last?.nextAt),
        chunkCount: chunks.length,
        emptyChunkCount: chunks.length - textChunks.length,
        textChunkCount: textChunks.length,
        firstChunkMs,
        lastChunkMs: elapsed(chunks.at(-1)?.at),
        firstTextMs,
        lastTextMs,
        textGapMs,
        closeMs: elapsed(sample.closedAt),
        cancelMs: elapsed(sample.cancelAt),
        cancelDoneMs: elapsed(sample.cancelledAt),
        firstChunkCodeUnits: first?.codeUnits ?? null,
        totalCodeUnits,
        laterCodeUnits,
        unitsPerSecond: eligible ? 1000 * laterCodeUnits / textGapMs : null,
      },
      patched: {
        createMs: r.createMs ?? null,
        ttftMs: r.ttftMs ?? null,
        lastTextMs: r.lastTextMs ?? null,
        totalMs: r.totalMs ?? null,
        firstChunkCodeUnits: r.firstChunkCodeUnits ?? null,
        outputCodeUnits,
        truncated: r.truncated === true,
        resolvedMode: r.resolvedMode ?? null,
        contextUsage: r.contextUsage ?? null,
        unitsPerSecond: status === 'completed' && patchedGapMs > 0
          ? 1000 * (outputCodeUnits - r.firstChunkCodeUnits) / patchedGapMs : null,
      },
      comparison: {
        ttft: compareTime(r.ttftMs, success ? first?.at : null, first?.nextAt),
        lastText: compareTime(r.lastTextMs, success ? last?.at : null, last?.nextAt),
        total: compareTime(r.totalMs, success ? endAt : null, sample.afterTotalAt),
        firstChunkCodeUnitsMatch: (r.firstChunkCodeUnits ?? null) === (success ? first?.codeUnits ?? null : null),
        outputCodeUnitsMatch: outputCodeUnits === (success ? totalCodeUnits : null),
      },
      // The original runner rounds its first delivery and end times. These
      // projections use the same observed boundaries and the adapter's origin.
      originalProjection: {
        ttftMs: firstChunkMs === null ? null : Math.round(firstChunkMs),
        totalMs: success && endAt != null ? Math.round(elapsed(endAt)) : null,
        outputCodeUnits: success ? totalCodeUnits : null,
      },
    });
    sample = undefined;
  }

  const { availability } = await run({ LanguageModel: instrumented, cases, modes, reps, onResponse });
  return {
    availability: Object.fromEntries(Object.entries(availability).map(([mode, value]) => [mode, availabilityState(value)])),
    rows,
  };
};
