import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const read = async name => JSON.parse(await readFile(name, 'utf8'));
const end = item => item.startTime + item.duration;
const close = (actual, expected, label, tolerance = 0.002) => {
  assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual} != ${expected}`);
};
const nanosAsOffset = (nanos, origin) => Number(BigInt(nanos)) / 1e6 - origin;
const toMap = values => Object.fromEntries(values.map(attribute => [attribute.key, attribute.value]));
const scalar = value => value?.intValue ?? value?.doubleValue ?? value?.stringValue;
function signals(records) {
  const logs = records.flatMap(x => x.payload.resourceLogs ?? [])
    .flatMap(x => x.scopeLogs).flatMap(x => x.logRecords);
  const spans = records.flatMap(x => x.payload.resourceSpans ?? [])
    .flatMap(x => x.scopeSpans).flatMap(x => x.spans);
  return { logs, spans };
}

const frameMap = {
  startTime: 'start_time', duration: 'duration', blockingDuration: 'blocking_duration',
  renderStart: 'render_start', styleAndLayoutStart: 'style_and_layout_start',
  firstUIEventTimestamp: 'first_ui_event_timestamp',
};
const optionalFrame = new Set(['renderStart', 'styleAndLayoutStart', 'firstUIEventTimestamp']);
const scriptMap = {
  startTime: 'start_time', duration: 'duration', executionStart: 'execution_start',
  invoker: 'invoker', invokerType: 'invoker_type', sourceURL: 'source_url',
  sourceFunctionName: 'source_function_name', sourceCharPosition: 'source_char_position',
  pauseDuration: 'pause_duration', forcedStyleAndLayoutDuration: 'forced_style_and_layout_duration',
  windowAttribution: 'window_attribution',
};

function verifyChronology(raw) {
  const { entry: frame } = raw.selectedFrame;
  assert.deepEqual(raw.diagnostics, []);
  assert.equal(raw.observedFrames.filter(item => item.entry.startTime === frame.startTime).length, 1);
  assert.deepEqual(raw.observedFrames.find(item => item.entry.startTime === frame.startTime), raw.selectedFrame);
  assert.equal(raw.marks.length, 10);
  const marks = new Map(raw.marks.map(item => [item.name, item.startTime]));
  assert.equal(marks.size, 10);
  const markNames = { checkout: 'checkout', 'price-render': 'price',
    'diagnostic-window': 'diagnostic', 'coincident-window': 'coincident', 'cache-sample': 'cache' };
  assert.deepEqual(raw.measures.map(m => m.name), Object.keys(markNames));
  for (const row of raw.measures) {
    close(row.startTime, marks.get(markNames[row.name] + ':start'), row.name + ' mark');
    close(end(row), marks.get(markNames[row.name] + ':end'), row.name + ' end mark');
  }
  assert.equal(raw.api.mark, 'function');
  assert.equal(raw.api.measure, 'function');
  assert.equal(raw.api.span, 'undefined');
  assert.equal(raw.api.withMeasure, 'undefined');
  assert.ok(raw.supportedEntryTypes.includes('long-animation-frame'));
  const rows = Object.fromEntries(raw.measures.map(entry => [entry.name, entry]));
  assert.equal(raw.measures.length, 5);
  for (const row of raw.measures) {
    assert.equal(row.entryType, 'measure');
    assert.ok(row.duration > 0);
    assert.equal(row.navigationId, frame.navigationId);
  }
  for (const entry of raw.measureDetailGetters) assert.equal(typeof entry.detail.intent, 'string');
  assert.ok(frame.duration > 50);
  assert.ok(frame.startTime <= rows.checkout.startTime && end(rows.checkout) <= end(frame));
  const price = rows['price-render'];
  const coincident = rows['coincident-window'];
  assert.ok(rows.checkout.startTime < price.startTime && end(price) < end(rows.checkout));
  assert.ok(price.startTime < coincident.startTime && end(coincident) < end(price));
  const overlap = rows['diagnostic-window'];
  assert.ok(overlap.startTime < rows.checkout.startTime && end(overlap) > rows.checkout.startTime && end(overlap) < end(rows.checkout));
  assert.ok(rows['cache-sample'].startTime > Math.max(end(frame), frame.presentationTime ?? 0));
  return rows;
}

function verifyFrame(raw, logs) {
  const frame = raw.selectedFrame.entry;
  const suffix = 'browser.long_animation_frame.';
  const records = logs.filter(record => record.eventName === 'browser.long_animation_frame' &&
    scalar(toMap(record.attributes)[`${suffix}start_time`]) === frame.startTime);
  assert.equal(records.length, 1, 'selected browser frame is logged once');
  const log = records[0];
  assert.equal(log.severityNumber, 9);
  assert.ok(!log.traceId && !log.spanId, 'native LoAF log has no attached trace context');
  assert.ok(BigInt(log.observedTimeUnixNano) >= BigInt(log.timeUnixNano));
  close(nanosAsOffset(log.timeUnixNano, raw.timeOrigin), frame.startTime, 'LoAF timestamp', 1);
  const attrs = toMap(log.attributes);
  for (const [field, key] of Object.entries(frameMap)) {
    if (optionalFrame.has(field) && frame[field] === 0) {
      assert.equal(attrs[`${suffix}${key}`], undefined);
    } else {
      close(scalar(attrs[`${suffix}${key}`]), frame[field], field);
    }
  }
  for (const omitted of ['navigation_id', 'paint_time', 'presentation_time', 'style_duration', 'layout_duration']) {
    assert.equal(attrs[`${suffix}${omitted}`], undefined);
  }
  const scripts = attrs[`${suffix}scripts`].arrayValue.values;
  assert.equal(scripts.length, frame.scripts.length);
  for (const [i, script] of frame.scripts.entries()) {
    const values = toMap(scripts[i].kvlistValue.values);
    for (const [field, key] of Object.entries(scriptMap)) {
      assert.equal(scalar(values[key]), script[field], field);
    }
    assert.equal(values.forced_style_duration, undefined);
    assert.equal(values.forced_layout_duration, undefined);
  }
  return log;
}

const mappingOf = s => scalar(toMap(s.attributes)['fixture.mapping']);
// Compare interval-only guesses with the actual contexts exported by this fixture.
function compareRelationships(entries, spans) {
  const linked = (a, b) => Boolean(a.links?.some(l => l.spanId === b.spanId && l.traceId === b.traceId));
  const childOf = (a, b) => a.traceId === b.traceId && a.parentSpanId === b.spanId;
  const relations = { overlap: [], containment: [], nearest: [] };
  for (const [i, measured] of entries.entries()) {
    const contained = entries.filter(outer =>
      outer.startTime < measured.startTime && end(measured) < end(outer)
    ).sort((a, b) => a.duration - b.duration);
    for (const [rank, parent] of contained.entries()) {
      const pair = { child: measured.name, parent: parent.name,
        correct: childOf(spans[measured.name], spans[parent.name]) };
      relations.containment.push(pair);
      if (rank === 0) relations.nearest.push(pair);
    }
    for (const other of entries.slice(i + 1)) {
      if (measured.startTime >= end(other) || other.startTime >= end(measured)) continue;
      const a = spans[measured.name], b = spans[other.name];
      relations.overlap.push({ left: a.name, right: b.name,
        correct: childOf(a, b) || childOf(b, a) || linked(a, b) || linked(b, a) });
    }
  }
  const report = {};
  for (const [method, pairs] of Object.entries(relations)) {
    const correct = pairs.filter(pair => pair.correct).length;
    report[method] = { guesses: pairs.length, correct, falsePositives: pairs.length - correct, pairs };
  }
  assert.deepEqual([report.overlap.guesses, report.overlap.correct], [6, 2]);
  assert.deepEqual([report.containment.guesses, report.containment.correct], [3, 1]);
  assert.deepEqual([report.nearest.guesses, report.nearest.correct], [2, 1]);
  assert.deepEqual(report.nearest.pairs.filter(p => !p.correct), [
    { child: 'coincident-window', parent: 'price-render', correct: false },
  ]);
  return report;
}

function verifyBridgedSpans(raw, rows, all) {
  assert.equal(all.length, 10);
  const isolated = all.filter(s => mappingOf(s) === 'standalone');
  const spans = all.filter(s => mappingOf(s) === 'explicit');
  assert.equal(isolated.length, 5);
  assert.equal(new Set(all.map(s => s.spanId)).size, 10);
  assert.equal(new Set(all.map(s => s.traceId)).size, 9);
  for (const item of all) {
    assert.match(item.traceId, /^(?!0+$)[a-f0-9]{32}$/);
    assert.match(item.spanId, /^(?!0+$)[a-f0-9]{16}$/);
    assert.equal(scalar(toMap(item.attributes)['fixture.clock']), 'performance.timeOrigin');
    assert.equal(scalar(toMap(item.attributes)['fixture.source']), 'measure');
    assert.equal(item.kind, 1);
  }
  assert.equal(spans.length, 5);
  const span = Object.fromEntries(spans.map(item => [item.name, item]));
  for (const [name, entry] of Object.entries(rows)) {
    const row = span[name];
    const other = isolated.find(item => item.name === name);
    assert.ok(other && row, name);
    assert.equal(row.startTimeUnixNano, other.startTimeUnixNano);
    assert.equal(row.endTimeUnixNano, other.endTimeUnixNano);
    assert.ok(!other.parentSpanId);
    assert.equal(other.links?.length ?? 0, 0);
    assert.equal(toMap(other.attributes)['fixture.detail'], undefined);
    assert.equal(row.kind, 1);
    close(nanosAsOffset(row.startTimeUnixNano, raw.timeOrigin), entry.startTime, `${name} start`);
    close(nanosAsOffset(row.endTimeUnixNano, raw.timeOrigin), end(entry), `${name} end`);
    assert.equal(scalar(toMap(row.attributes)['fixture.source']), 'measure');
    assert.equal(toMap(row.attributes)['fixture.detail'], undefined);
  }
  const checkout = span.checkout;
  const price = span['price-render'];
  assert.equal(price.parentSpanId, checkout.spanId);
  assert.equal(price.traceId, checkout.traceId);
  assert.equal(price.links?.length ?? 0, 0);
  const diagnostic = span['diagnostic-window'];
  assert.equal(diagnostic.links.length, 1);
  assert.equal(diagnostic.links[0].spanId, checkout.spanId);
  assert.equal(diagnostic.links[0].traceId, checkout.traceId);
  assert.equal(scalar(toMap(diagnostic.links[0].attributes)['fixture.relationship']), 'explicit reference');
  for (const name of ['checkout', 'diagnostic-window', 'coincident-window', 'cache-sample']) {
    assert.ok(!span[name].parentSpanId, `${name} is a root`);
    if (name !== 'checkout') assert.notEqual(span[name].traceId, checkout.traceId);
    if (name !== 'diagnostic-window') assert.equal(span[name].links?.length ?? 0, 0);
  }
  return compareRelationships(raw.measures, span);
}

// Field coverage for the selected frame, its scripts and the five measured intervals.
// Build the table from the same wire keys and dictionaries verified above.
function fieldMap(raw, log) {
  const header = [
    '# User Timing and long animation frames',
    '',
    '| Browser | Instrumentation | SDK | Trace mapping |',
    '| --- | --- | --- | --- |',
    '| Chromium ' + raw.browser + ' | Browser 0.15.0 | 0.11.0 | page.js, after capture |',
    '',
    '| Web IDL member | Unit or type | Present / sampled | OTLP/JSON · with the bridge |',
    '| --- | --- | ---: | --- |',
  ];
  const code = value => '`' + value + '`';
  const rows = [];
  function add(object, entries, field, unit, dest) {
    const available = entries.filter(x => Object.hasOwn(x, field)).length;
    rows.push('| ' + code(object + '.' + field) + ' | ' + unit + ' | ' + available + '/' +
      entries.length + ' | ' + (dest ? code(dest) : '—') + ' |');
  }
  const rel = 'ms from timeOrigin';
  const duration = 'elapsed ms';
  const ns = 'epoch ns';
  add('Performance', [raw], 'timeOrigin', 'epoch ms', 'span and log timestamps (' + ns + ')');
  for (const [type, values] of [['PerformanceMark', raw.marks], ['PerformanceMeasure', raw.measures]]) {
    const measured = type === 'PerformanceMeasure';
    add(type, values, 'name', 'DOMString', measured && 'span.name');
    add(type, values, 'entryType', 'DOMString', measured && 'span.attributes[fixture.source]');
    add(type, values, 'startTime', rel, measured && 'span.startTimeUnixNano');
    add(type, values, 'duration', duration, measured && 'start + duration → span.endTimeUnixNano');
    add(type, values, 'navigationId', 'navigation identifier');
  }
  add('PerformanceMeasure', raw.measureDetailGetters, 'detail', 'any (getter)');
  const frame = raw.selectedFrame.entry;
  const prefix = 'browser.long_animation_frame.';
  const attrs = toMap(log.attributes);
  const frameType = 'PerformanceLongAnimationFrameTiming';
  const scriptType = 'PerformanceScriptTiming';
  const units = {
    name: 'DOMString', entryType: 'DOMString', navigationId: 'navigation identifier',
    startTime: rel, executionStart: rel, renderStart: rel, styleAndLayoutStart: rel,
    firstUIEventTimestamp: rel, paintTime: rel, presentationTime: rel,
    scripts: 'script array', invoker: 'DOMString', invokerType: 'enum',
    windowAttribution: 'enum', sourceURL: 'DOMString', sourceFunctionName: 'DOMString',
    sourceCharPosition: 'character offset',
  };
  const unit = key => units[key] ?? (/duration$/i.test(key) ? duration : 'other');
  for (const key of Object.keys(frame)) {
    const webType = ['paintTime', 'presentationTime'].includes(key) ? 'PaintTimingMixin' : frameType;
    const attr = prefix + (key === 'scripts' ? key : frameMap[key]);
    let dest = Object.hasOwn(attrs, attr) && attr;
    if (key === 'entryType') dest = 'log.eventName = ' + log.eventName;
    if (key === 'startTime') dest += ' + log.timeUnixNano';
    add(webType, [frame], key, unit(key), dest);
  }
  for (const key of new Set(frame.scripts.flatMap(x => Object.keys(x)))) {
    const dest = scriptMap[key] && prefix + 'scripts[].' + scriptMap[key];
    add(scriptType, frame.scripts, key, unit(key), dest);
  }
  add(scriptType, raw.selectedFrame.scriptWindows.map(window => ({window})), 'window', 'Window or null (getter)');
  return [...header, ...rows, '',
    '| Source of context | OTLP/JSON |',
    '| --- | --- |',
    '| checkout context passed to price-render | traceId, parentSpanId |',
    '| checkout reference passed to diagnostic-window | links[].traceId, links[].spanId |',
    '| coincident-window | independent trace, no link |',
    '| stock long-frame log | no traceId or spanId |',
    '',
    '[User Timing](https://www.w3.org/TR/user-timing/) · [Performance Timeline](https://www.w3.org/TR/performance-timeline/) · [Long Animation Frames](https://w3c.github.io/long-animation-frames/) · [Trace API](https://opentelemetry.io/docs/specs/otel/trace/api/) · [Browser log fields](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/long-animation-frame/instrumentation.ts)',
    '',
  ].join('\n');
}

const chronology = {};
let fields;
for (const filename of ['bridged', 'stock-only']) {
  const raw = await read(`${filename}-browser.json`);
  const payload = await read(`${filename}-otlp.json`);
  assert.equal(raw.bridge, filename === 'bridged');
  for (const request of payload) {
    assert.equal(request.contentType.split(';')[0], 'application/json');
    const isLog = request.path === '/v1/logs';
    assert.ok(isLog || request.path === '/v1/traces');
    assert.deepEqual(Object.keys(request.payload), [isLog ? 'resourceLogs' : 'resourceSpans']);
    for (const resource of request.payload[isLog ? 'resourceLogs' : 'resourceSpans']) {
      assert.equal(scalar(toMap(resource.resource.attributes)['service.name']), 'user-timing-loopback');
      for (const { scope } of resource[isLog ? 'scopeLogs' : 'scopeSpans']) {
        assert.equal(scope.name, isLog ? '@opentelemetry/browser-instrumentation/long-animation-frame' : 'user-timing-bridge');
        assert.equal(scope.version, isLog ? '0.15.0' : '1.0.0');
      }
    }
  }
  const rows = verifyChronology(raw);
  const {logs, spans} = signals(payload);
  const log = verifyFrame(raw, logs);
  let heuristics;
  if (filename === 'bridged') {
    heuristics = verifyBridgedSpans(raw, rows, spans);
    fields = fieldMap(raw, log);
  }
  else assert.equal(spans.length, 0, 'stock instrumentation maps no User Timing measures to spans');
  const frame = raw.selectedFrame.entry;
  chronology[filename] = {
    browser: raw.browser, timeOrigin: raw.timeOrigin, heuristics,
    timeline: [
      ...raw.marks.map(entry => ({what: entry.name, at: entry.startTime})),
      {what: 'frame:start', at: frame.startTime}, {what: 'frame:end', at: end(frame)},
      {what: 'frame:observer', at: raw.selectedFrame.receivedAt},
      ...(frame.presentationTime ? [{what: 'frame:present', at: frame.presentationTime}] : []),
    ].sort((a,b) => a.at - b.at),
    measurements: Object.fromEntries(Object.values(rows).map(entry => [entry.name, [entry.startTime, end(entry)]])),
    exportedLogCount: logs.length,
    logContext: { traceId: log.traceId ?? null, spanId: log.spanId ?? null },
    spans: spans.map(s => ({name: s.name, mapping: mappingOf(s), traceId: s.traceId, spanId: s.spanId,
      parentSpanId: s.parentSpanId ?? null,
      links: (s.links ?? []).map(l => ({traceId: l.traceId, spanId: l.spanId})),
    })),
  };
  console.log(`${filename}: ${raw.measures.length} measures, ${spans.length} spans, ${logs.length} logs. LoAF ${frame.duration.toFixed(1)} ms, blocking ${frame.blockingDuration.toFixed(1)} ms.`);
}
await writeFile('chronology.json', JSON.stringify(chronology, null, 2) + '\n');
await writeFile('field-map.md', fields);
