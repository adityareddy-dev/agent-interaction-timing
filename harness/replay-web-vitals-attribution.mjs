/**
 * Replay harness comparing GoogleChrome/web-vitals v6.2.3 (400d0196) vs main (94b3b4b)
 * INP LoAF attribution calculations on identical interaction inputs.
 *
 * Covers the five post-6.2.3 fixes merged to web-vitals main:
 *   #810 - Ignore non-rendering LoAF entries (styleAndLayoutStart === 0)
 *   #815 - Clamp totalPaintDuration at 0 when 8 ms rounding places nextPaintTime before LoAF end
 *   #816 - Count style and layout time only after interactionTime
 *   #817 - Clip script duration at nextPaintTime (e.g. alert() modal ending INP early)
 *   #822 - Clip style and layout end time at nextPaintTime
 *
 * Usage:
 *   npm run replay:inp                                 # Runs built-in 5-fix control verification
 *   node harness/replay-web-vitals-attribution.mjs --input traces.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

function computeLoafAttribution(input, flags) {
  const {
    interactionTime,
    nextPaintTime,
    inputDelay = 0,
    processingDuration = 0,
    longAnimationFrameEntries = [],
  } = input;

  if (!longAnimationFrameEntries.length || !interactionTime || !nextPaintTime) {
    return null;
  }

  let totalScriptDuration = 0;
  let totalStyleAndLayoutDuration = 0;
  let totalPaintDuration = 0;
  let longestScriptDuration = 0;
  let longestScriptEntry = null;
  let longestScriptSubpart = null;

  for (const loafEntry of longAnimationFrameEntries) {
    if (flags.fix810SkipZeroStyleStart) {
      if (loafEntry.styleAndLayoutStart) {
        const loafEnd = flags.fix822ClipStyleEnd
          ? Math.min(loafEntry.startTime + loafEntry.duration, nextPaintTime)
          : loafEntry.startTime + loafEntry.duration;
        const styleAndLayoutStart = flags.fix816ClampStyleStart
          ? Math.max(loafEntry.styleAndLayoutStart, interactionTime)
          : loafEntry.styleAndLayoutStart;
        const styleAndLayoutDuration = loafEnd - styleAndLayoutStart;
        if (styleAndLayoutDuration > 0) {
          totalStyleAndLayoutDuration += styleAndLayoutDuration;
        }
      }
    } else {
      // Verbatim web-vitals v6.2.3 behavior before #810 / #816 / #822
      totalStyleAndLayoutDuration =
        totalStyleAndLayoutDuration +
        loafEntry.startTime +
        loafEntry.duration -
        loafEntry.styleAndLayoutStart;
    }

    for (const script of loafEntry.scripts || []) {
      let intersectingScriptDuration;
      if (flags.fix817ClipScriptEnd) {
        intersectingScriptDuration =
          Math.min(script.startTime + script.duration, nextPaintTime) -
          Math.max(interactionTime, script.startTime);
        if (intersectingScriptDuration <= 0) continue;
      } else {
        const scriptEndTime = script.startTime + script.duration;
        if (scriptEndTime < interactionTime) continue;
        intersectingScriptDuration =
          scriptEndTime - Math.max(interactionTime, script.startTime);
      }

      const forced = script.forcedStyleAndLayoutDuration || 0;
      const intersectingForceStyleAndLayoutDuration = script.duration
        ? (intersectingScriptDuration / script.duration) * forced
        : 0;

      totalScriptDuration +=
        intersectingScriptDuration - intersectingForceStyleAndLayoutDuration;
      totalStyleAndLayoutDuration += intersectingForceStyleAndLayoutDuration;

      if (intersectingScriptDuration > longestScriptDuration) {
        longestScriptSubpart =
          script.startTime < interactionTime + inputDelay
            ? 'input-delay'
            : script.startTime >= interactionTime + inputDelay + processingDuration
              ? 'presentation-delay'
              : 'processing-duration';
        longestScriptEntry = script;
        longestScriptDuration = intersectingScriptDuration;
      }
    }
  }

  const lastLoAF = longAnimationFrameEntries.at(-1);
  const lastLoAFEndTime = lastLoAF ? lastLoAF.startTime + lastLoAF.duration : 0;
  if (lastLoAFEndTime >= interactionTime + inputDelay + processingDuration) {
    totalPaintDuration = flags.fix815ClampPaint
      ? Math.max(0, nextPaintTime - lastLoAFEndTime)
      : nextPaintTime - lastLoAFEndTime;
  }

  const totalUnattributedDuration =
    nextPaintTime -
    interactionTime -
    totalScriptDuration -
    totalStyleAndLayoutDuration -
    totalPaintDuration;

  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    totalScriptDuration: round2(totalScriptDuration),
    totalStyleAndLayoutDuration: round2(totalStyleAndLayoutDuration),
    totalPaintDuration: round2(totalPaintDuration),
    totalUnattributedDuration: round2(totalUnattributedDuration),
    longestScriptInvoker: longestScriptEntry?.invoker ?? null,
    longestScriptSubpart,
    longestScriptIntersectingDuration: round2(longestScriptDuration),
  };
}

export const V623_FLAGS = Object.freeze({
  fix810SkipZeroStyleStart: false,
  fix815ClampPaint: false,
  fix816ClampStyleStart: false,
  fix817ClipScriptEnd: false,
  fix822ClipStyleEnd: false,
});

export const MAIN_FLAGS = Object.freeze({
  fix810SkipZeroStyleStart: true,
  fix815ClampPaint: true,
  fix816ClampStyleStart: true,
  fix817ClipScriptEnd: true,
  fix822ClipStyleEnd: true,
});

function dominantSubpart(r) {
  const parts = [
    ['script', r.totalScriptDuration],
    ['styleAndLayout', r.totalStyleAndLayoutDuration],
    ['paint', r.totalPaintDuration],
    ['unattributed', r.totalUnattributedDuration],
  ];
  parts.sort((a, b) => b[1] - a[1]);
  return parts[0][0];
}

function ratingBucket(inpMs) {
  if (inpMs <= 200) return 'good_le_200';
  if (inpMs <= 500) return 'needs_improvement_200_500';
  return 'poor_gt_500';
}

function percentileStats(vals) {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const pick = (p) => s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))];
  const r = (n) => Math.round(n * 100) / 100;
  return { n: s.length, median: r(pick(50)), p75: r(pick(75)), p95: r(pick(95)), max: r(s.at(-1)) };
}

export function replayRecords(records) {
  let eligibleCount = 0;
  let excludedNoLoafCount = 0;
  let affectedCount = 0;
  let negativeUnattributedBefore = 0;
  let negativeUnattributedFixed = 0;
  let longestScriptChanged = 0;
  let dominantSubpartChanged = 0;
  const maxFieldDeltas = [];
  const ratingBuckets = {
    good_le_200: { eligible: 0, affected: 0 },
    needs_improvement_200_500: { eligible: 0, affected: 0 },
    poor_gt_500: { eligible: 0, affected: 0 },
  };
  const perFixAffected = { '#810': 0, '#815': 0, '#816': 0, '#817': 0, '#822': 0 };
  const details = [];

  for (const rec of records) {
    const attr = rec.attribution || rec;
    const before = computeLoafAttribution(attr, V623_FLAGS);
    const after = computeLoafAttribution(attr, MAIN_FLAGS);
    if (!before || !after) {
      excludedNoLoafCount += 1;
      continue;
    }
    eligibleCount += 1;
    const inpValue = rec.value ?? (attr.nextPaintTime - attr.interactionTime);
    const bucket = ratingBucket(inpValue);
    ratingBuckets[bucket].eligible += 1;

    const diffs = [
      Math.abs(after.totalScriptDuration - before.totalScriptDuration),
      Math.abs(after.totalStyleAndLayoutDuration - before.totalStyleAndLayoutDuration),
      Math.abs(after.totalPaintDuration - before.totalPaintDuration),
      Math.abs(after.totalUnattributedDuration - before.totalUnattributedDuration),
    ];
    const maxDelta = Math.max(...diffs);
    const affected = maxDelta >= 1;
    if (affected) {
      affectedCount += 1;
      ratingBuckets[bucket].affected += 1;
      maxFieldDeltas.push(maxDelta);
    }
    if (before.totalUnattributedDuration < 0) {
      negativeUnattributedBefore += 1;
      if (after.totalUnattributedDuration >= 0) negativeUnattributedFixed += 1;
    }
    if (
      before.longestScriptInvoker !== after.longestScriptInvoker ||
      before.longestScriptSubpart !== after.longestScriptSubpart
    ) {
      longestScriptChanged += 1;
    }
    if (dominantSubpart(before) !== dominantSubpart(after)) {
      dominantSubpartChanged += 1;
    }

    // Per-fix isolation checks
    const fixMap = [
      ['#810', { ...V623_FLAGS, fix810SkipZeroStyleStart: true }],
      ['#815', { ...V623_FLAGS, fix815ClampPaint: true }],
      ['#816', { ...V623_FLAGS, fix810SkipZeroStyleStart: true, fix816ClampStyleStart: true }],
      ['#817', { ...V623_FLAGS, fix817ClipScriptEnd: true }],
      ['#822', { ...V623_FLAGS, fix810SkipZeroStyleStart: true, fix822ClipStyleEnd: true }],
    ];
    for (const [label, f] of fixMap) {
      const iso = computeLoafAttribution(attr, f);
      const base = label === '#816' || label === '#822'
        ? computeLoafAttribution(attr, { ...V623_FLAGS, fix810SkipZeroStyleStart: true })
        : before;
      const changed =
        Math.abs(iso.totalScriptDuration - base.totalScriptDuration) >= 1 ||
        Math.abs(iso.totalStyleAndLayoutDuration - base.totalStyleAndLayoutDuration) >= 1 ||
        Math.abs(iso.totalPaintDuration - base.totalPaintDuration) >= 1 ||
        Math.abs(iso.totalUnattributedDuration - base.totalUnattributedDuration) >= 1;
      if (changed) perFixAffected[label] += 1;
    }

    details.push({ id: rec.id || `record_${eligibleCount}`, inpValue, affected, maxDelta, before, after });
  }

  return {
    versions: { before: 'web-vitals@6.2.3 (400d0196)', after: 'web-vitals@main (94b3b4b)' },
    eligibleCount,
    excludedNoLoafCount,
    affectedCount,
    affectedPct: eligibleCount ? Math.round((affectedCount / eligibleCount) * 1000) / 10 : 0,
    negativeUnattributedBefore,
    negativeUnattributedFixed,
    longestScriptChanged,
    dominantSubpartChanged,
    maxFieldDeltaStatsMs: percentileStats(maxFieldDeltas),
    perFixAffected,
    ratingBuckets,
    details,
  };
}

// Built-in 5-fix deterministic verification suite matching upstream web-vitals PRs
export const CONTROL_RECORDS = [
  {
    id: 'control_815_negative_paint_clamp',
    value: 96,
    attribution: {
      interactionTime: 1000,
      nextPaintTime: 1096,
      inputDelay: 10,
      processingDuration: 50,
      longAnimationFrameEntries: [
        {
          startTime: 1005,
          duration: 93,
          styleAndLayoutStart: 1068,
          scripts: [
            { invoker: 'BUTTON#ok.onclick', startTime: 1010, duration: 50, forcedStyleAndLayoutDuration: 0 },
          ],
        },
      ],
    },
  },
  {
    id: 'control_816_pre_interaction_layout_120_to_40',
    value: 60,
    attribution: {
      interactionTime: 1080,
      nextPaintTime: 1140,
      inputDelay: 25,
      processingDuration: 25,
      longAnimationFrameEntries: [
        {
          startTime: 980,
          duration: 140,
          styleAndLayoutStart: 1000,
          scripts: [],
        },
      ],
    },
  },
  {
    id: 'control_817_alert_dialog_script_clip_1992_to_94',
    value: 104,
    attribution: {
      interactionTime: 1000,
      nextPaintTime: 1104,
      inputDelay: 10,
      processingDuration: 94,
      longAnimationFrameEntries: [
        {
          startTime: 1000,
          duration: 2010,
          styleAndLayoutStart: 2990,
          scripts: [
            { invoker: 'BUTTON#alert.onclick', startTime: 1010, duration: 1992, forcedStyleAndLayoutDuration: 0 },
          ],
        },
      ],
    },
  },
  {
    id: 'control_822_post_paint_style_layout_clip',
    value: 120,
    attribution: {
      interactionTime: 2000,
      nextPaintTime: 2120,
      inputDelay: 20,
      processingDuration: 40,
      longAnimationFrameEntries: [
        {
          startTime: 2000,
          duration: 300,
          styleAndLayoutStart: 2080,
          scripts: [
            { invoker: 'BUTTON#modal.onclick', startTime: 2020, duration: 40, forcedStyleAndLayoutDuration: 0 },
          ],
        },
      ],
    },
  },
  {
    id: 'control_810_non_rendering_loaf_zero_style_start',
    value: 160,
    attribution: {
      interactionTime: 3000,
      nextPaintTime: 3160,
      inputDelay: 10,
      processingDuration: 110,
      longAnimationFrameEntries: [
        {
          startTime: 3000,
          duration: 120,
          styleAndLayoutStart: 0,
          scripts: [
            { invoker: 'BUTTON#bg.onclick', startTime: 3010, duration: 110, forcedStyleAndLayoutDuration: 0 },
          ],
        },
      ],
    },
  },
];

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inputIdx = process.argv.indexOf('--input');
  let records = CONTROL_RECORDS;
  let mode = 'control_self_test';
  if (inputIdx !== -1 && process.argv[inputIdx + 1]) {
    const p = process.argv[inputIdx + 1];
    const raw = fs.readFileSync(p, 'utf8').trim();
    records = raw.startsWith('[')
      ? JSON.parse(raw)
      : raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    mode = `file:${p}`;
  }

  const report = {
    measuredAtUtc: new Date().toISOString(),
    mode,
    ...replayRecords(records),
  };

  if (mode === 'control_self_test') {
    const c815 = report.details.find((d) => d.id === 'control_815_negative_paint_clamp');
    const c816 = report.details.find((d) => d.id === 'control_816_pre_interaction_layout_120_to_40');
    const c817 = report.details.find((d) => d.id === 'control_817_alert_dialog_script_clip_1992_to_94');
    if (c815.before.totalPaintDuration !== -2 || c815.after.totalPaintDuration !== 0) {
      throw new Error('Control #815 assertion failed');
    }
    if (
      c816.before.totalStyleAndLayoutDuration !== 120 ||
      c816.after.totalStyleAndLayoutDuration !== 40 ||
      c816.before.totalUnattributedDuration !== -60 ||
      c816.after.totalUnattributedDuration !== 20
    ) {
      throw new Error('Control #816 assertion failed');
    }
    if (c817.before.totalScriptDuration !== 1992 || c817.after.totalScriptDuration !== 94) {
      throw new Error('Control #817 assertion failed');
    }
    const outPath = path.join(RESULTS_DIR, 'web_vitals_replay_verification.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  }

  console.log(JSON.stringify(report, null, 2));
}
