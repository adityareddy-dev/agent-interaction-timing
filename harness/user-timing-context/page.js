import { ROOT_CONTEXT, trace, SpanKind } from '@opentelemetry/api';
import { startBrowserSdk } from '@opentelemetry/browser-sdk';
import { LongAnimationFrameInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/long-animation-frame';

const bridge = new URL(location.href).searchParams.get('bridge') !== '0';
const initiator = document.querySelector('#run');
const status = document.querySelector('#status');
const rawFrames = [];
const supported = PerformanceObserver.supportedEntryTypes;
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    const json = entry.toJSON();
    if (entry.entryType === 'long-animation-frame') {
      json.scripts = Array.from(entry.scripts, script => script.toJSON());
      rawFrames.push({ receivedAt: performance.now(), entry: json,
        scriptWindows: Array.from(entry.scripts, script => script.window === window ? 'self' : script.window == null ? null : 'other'),
      });
    }
  }
});
if (supported.includes('long-animation-frame')) {
  observer.observe({ type: 'long-animation-frame', buffered: true });
}
const sdk = startBrowserSdk({
  logLevel: 'ERROR',
  serviceName: 'user-timing-loopback',
  batchProcessorConfig: { scheduledDelayMillis: 50 },
  logs: { exportConfig: { url: new URL('/v1/logs', location.href).href } },
  traces: { exportConfig: { url: new URL('/v1/traces', location.href).href } },
  instrumentations: [new LongAnimationFrameInstrumentation()],
});
const tracer = trace.getTracer('user-timing-bridge', '1.0.0');

function burnFor(milliseconds) {
  const deadline = performance.now() + milliseconds;
  while (performance.now() < deadline) {
    // Deliberately occupy this one main-thread task for the fixture.
  }
}

function measurement(name, start, end, intent) {
  return performance.measure(name, { start, end, detail: { intent } });
}

function asOtelTime(offset) {
  const milliseconds = performance.timeOrigin + offset;
  const seconds = Math.floor(milliseconds / 1000);
  return [seconds, Math.round((milliseconds - seconds * 1000) * 1e6)];
}

function beginSpan(entry, context, links = [], mapping = 'explicit') {
  return tracer.startSpan(entry.name, {
    startTime: asOtelTime(entry.startTime), kind: SpanKind.INTERNAL, links,
    attributes: { 'fixture.source': entry.entryType, 'fixture.clock': 'performance.timeOrigin', 'fixture.mapping': mapping },
  }, context);
}

function mapMeasures(measures) {
  // Project the same entries twice. The first pass receives no context.
  for (const entry of measures) {
    const span = beginSpan(entry, ROOT_CONTEXT, [], 'standalone');
    span.end(asOtelTime(entry.startTime + entry.duration));
  }
  const byName = Object.fromEntries(measures.map(entry => [entry.name, entry]));
  const parent = beginSpan(byName.checkout, ROOT_CONTEXT);
  // The caller retains the operation context and explicitly identifies its child.
  const child = beginSpan(byName['price-render'], trace.setSpan(ROOT_CONTEXT, parent));
  // This independent observer explicitly receives a checkout reference from the fixture.
  const linked = beginSpan(byName['diagnostic-window'], ROOT_CONTEXT, [
    { context: parent.spanContext(), attributes: { 'fixture.relationship': 'explicit reference' } },
  ]);
  const independent = [
    beginSpan(byName['coincident-window'], ROOT_CONTEXT),
    beginSpan(byName['cache-sample'], ROOT_CONTEXT),
  ];
  for (const [span, entry] of [
    [child, byName['price-render']], [linked, byName['diagnostic-window']],
    [independent[0], byName['coincident-window']], [independent[1], byName['cache-sample']],
    [parent, byName.checkout],
  ]) {
    span.end(asOtelTime(entry.startTime + entry.duration));
  }
}

function display(entries, frame) {
  const relations = {
    'price-render': ['child', 'Child of checkout'],
    'diagnostic-window': ['link', 'Link to checkout'],
  };
  const metrics = [
    ...entries.map(entry => ({name: entry.name, start: entry.startTime, duration: entry.duration})),
    {name: 'Long frame', start: frame.startTime, duration: frame.duration, frame: true},
  ];
  initiator.textContent = 'Captured';
  if (!bridge) {
    document.querySelector('h1').textContent = 'Stock long-frame instrumentation';
    document.querySelector('.labels').replaceChildren(...['Browser entry', 'Time from page origin (ms)', 'Spans', 'Logs'].map(text => {
      const label = document.createElement('span');
      label.textContent = text;
      return label;
    }));
  }
  const start = Math.min(...metrics.map(row => row.start));
  const end = Math.max(...metrics.map(row => row.start + row.duration));
  for (const value of metrics) {
    const row = document.createElement('div');
    const [kind, labelText] = value.frame ? ['long', 'Log'] : relations[value.name] ?? ['root', 'Root'];
    row.className = 'row ' + (bridge || value.frame ? kind : 'root');
    const label = document.createElement('strong');
    label.textContent = value.name;
    const track = document.createElement('div');
    track.className = 'track';
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.left = `${100 * (value.start - start) / (end - start)}%`;
    bar.style.width = `${100 * value.duration / (end - start)}%`;
    track.append(bar);
    const timing = document.createElement('output');
    timing.textContent = `${value.start.toFixed(1)}–${(value.start + value.duration).toFixed(1)} ms · ${value.duration.toFixed(1)} ms`;
    const plot = document.createElement('div');
    plot.className = 'plot';
    plot.append(track, timing);
    const plain = document.createElement('span');
    plain.className = 'plain';
    plain.textContent = bridge ? (value.frame ? 'Log' : 'Root') : '0';
    const relation = document.createElement('span');
    relation.className = 'relation';
    relation.textContent = bridge ? labelText : value.frame ? '1 log' : '0 logs';
    row.append(label, plot, plain, relation);
    document.querySelector('#timeline').append(row);
  }
}

window.prepare = () => performance.mark('diagnostic:start');
const doubleFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

initiator.addEventListener('click', async () => {
  initiator.disabled = true;
  const marks = new Map();
  const mark = name => marks.set(name, performance.mark(name).startTime);
  try {
    if (!supported.includes('long-animation-frame')) throw new Error('LoAF is unavailable');
    mark('checkout:start');
    burnFor(16);
    mark('price:start');
    burnFor(18);
    mark('coincident:start');
    burnFor(15);
    mark('diagnostic:end');
    burnFor(14);
    mark('coincident:end');
    burnFor(15);
    mark('price:end');
    burnFor(30);
    mark('checkout:end');
    document.querySelector('#paint').style.width = '100%';
    const measures = [
      measurement('checkout', 'checkout:start', 'checkout:end', 'explicit parent operation'),
      measurement('price-render', 'price:start', 'price:end', 'explicit child operation'),
      measurement('diagnostic-window', 'diagnostic:start', 'diagnostic:end', 'independent operation with an explicit checkout reference'),
      measurement('coincident-window', 'coincident:start', 'coincident:end', 'independent operation with coincident timing only'),
    ];
    await doubleFrame();
    await new Promise(resolve => setTimeout(resolve, 35));
    mark('cache:start');
    burnFor(4);
    mark('cache:end');
    measures.push(measurement('cache-sample', 'cache:start', 'cache:end', 'unrelated later operation'));
    const coversPrice = ({entry}) => entry.startTime <= marks.get('price:start') &&
      entry.startTime + entry.duration >= marks.get('price:end');
    for (let i = 0; i < 30 && !rawFrames.some(coversPrice); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const found = rawFrames.find(coversPrice);
    if (!found) throw new Error('No browser frame covered the nested price work');
    if (bridge) mapMeasures(measures);
    display(measures, found.entry);
    observer.disconnect();
    await sdk.shutdown();
    status.textContent = bridge
      ? 'Same five measures, two mappings. Five roots with timing alone. Four roots, one child and one link with explicit context.'
      : 'Stock instrumentation exported the long-frame event. No User Timing bridge was enabled.';
    window.result = {
      bridge, timeOrigin: performance.timeOrigin, supportedEntryTypes: supported,
      api: { mark: typeof performance.mark, measure: typeof performance.measure,
        span: typeof performance.span, withMeasure: typeof performance.withMeasure },
      marks: performance.getEntriesByType('mark').map(entry => entry.toJSON()),
      measures: measures.map(entry => entry.toJSON()),
      measureDetailGetters: measures.map(entry => ({ name: entry.name, detail: entry.detail })),
      observedFrames: rawFrames, selectedFrame: found,
    };
  } catch (error) {
    observer.disconnect();
    await sdk.shutdown().catch(() => {});
    window.result = { error: String(error), observedFrames: rawFrames };
    status.textContent = String(error);
  }
});
