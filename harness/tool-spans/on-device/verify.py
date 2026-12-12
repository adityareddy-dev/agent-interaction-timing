#!/usr/bin/env python3
"""Verify the archived browser captures with the Python standard library."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import product
import json
import math
from pathlib import Path
import re
from statistics import median


CASES = ('lookup_flight', 'lookup_hotel', 'lookup_hotel', 'lookup_flight')
KINDS = ('native', 'constrained', 'direct', 'unknown')
CATALOG = CASES[:2]
META = {
    'chrome': '158.0.8127.108', 'node': 'v24.22.3',
    'manifest': '1.20261108.2', 'component': '2025.8.8.1141', 'bodyMs': 40,
    'features': [
        'OptimizationHints', 'OnDeviceAiDefaultEnabled', 'WebMCP', 'WebMCPTesting',
        'WebMCPWaitForToolsUntil', 'DevToolsWebMCPSupport', 'AIPromptAPIToolUse',
        'OnDeviceModelConversationBackend',
    ],
    'versions': {
        'revision': 'dc376608724c917729e59f872a1741e51fd284df', 'core': '0.1.0',
        'promptApi': '0.1.0', 'otelApi': '1.10.0', 'otelTrace': '3.1.0',
    },
}
CAPTURES = (
    ('observations.json', 'first.mjs', 'original-bridge.mjs', 2,
     'd255182f552424a6150ebfced6f581902cc07baf65d225876256210674763045'),
    ('repeat.json', 'second.mjs', 'bridge.mjs', 2,
     '229c1ec0ab077981f575e7a7d676b0fd05809289eb2bb820d81988daa5f19941'),
    ('native.json', 'native.mjs', 'bridge.mjs', 4,
     'ecc1902d64415261d02ca7d3eef4618990701a1dad0fb1c1f330feedd5e337d7'),
    ('cold.json', 'native.mjs', 'bridge.mjs', 4,
     'a34c9c05f8b594948e66f31a77869aa988c1e57338ed215fddde79d4da26866f'),
    ('activated.json', 'native.mjs', 'bridge.mjs', 4,
     '411450dc99245a58fc9fc6ecd4ea0eb829f347c8fb8c351b1dd05e8e2ef7c692'),
)
SOURCE_DIGESTS = {
    'first.mjs': 'b93464dd2c551b8cf49b07020be0c582550b3fead1f79913e5f073fc02e3f644',
    'second.mjs': 'd8e23e242722af41c657cda602214fb2856a9fa89d7d376054dc1a4fe67a91e1',
    'native.mjs': 'cbb1da8216e9f45a840d4531971683d03f8fff6f7fcc33142ce787d023785dff',
    'original-bridge.mjs': '5ca6e2f2d65605ca0151d49e1370dff4773ef280464225105349868d4df0b786',
    'bridge.mjs': '660a0b3f6dd6d5440d6e63260da3821f20d1b830c37b8a3ccdbf58112837e14e',
}
ROW_FIELDS = 'turn round index expected kind catalog selection'
CALLBACK_FIELDS = 'completed callbackRows consumeAtMs pendingTurns exportedSpans privacyPass spans'
SPAN_FIELDS = 'startMs endMs durationMs hasFixtureParent sameFixtureTrace ok actualName id turnIndex'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def exact_fields(record, fields):
    expected = set(fields.split())
    require(isinstance(record, dict), 'expected an object')
    require(record.keys() == expected, f'differing fields: {sorted(record.keys() ^ expected)}')


def ordered(*times):
    require(all(type(t) in (int, float) and math.isfinite(t) and t >= 0 for t in times),
            f'invalid timestamp or duration: {times}')
    require(list(times) == sorted(times), f'out-of-order timestamps: {times}')


def close(actual, expected, label):
    require(abs(actual - expected) <= 0.001, f'{label}: {actual} != {expected} ms')


def verify_selection(selection, kind, catalog, stage, previous_end, counts):
    if kind not in ('native', 'constrained'):
        require(selection is None, 'a control unexpectedly used the model')
        return None, previous_end

    fields = 'availability startMs promptAtMs endMs selected'
    if kind == 'native':
        fields += ' typedCalls hasId'
        if stage > 0:
            fields += ' outputKinds'
        if stage >= 2:
            fields += ' argCount id'
    exact_fields(selection, fields)
    require(selection['availability'] == 'available', 'Prompt API unavailable in measured row')
    end = selection['endMs']
    ordered(previous_end, selection['startMs'], selection['promptAtMs'], end)
    selected = selection['selected']
    if kind == 'native':
        typed = selection['typedCalls']
        require(type(typed) is int and typed in (0, 1), 'expected no call or one typed call')
        require(selection['hasId'] is bool(typed), 'wrong native ID presence')
        require((selected in catalog) if typed else (selected is None), 'invalid native selection')
        counts['native typed calls'] += typed
        if stage > 0:
            require(selection['outputKinds'] == ['tool-call' if typed else 'text'], 'unexpected native output kinds')
        if stage >= 2:
            call_id = selection['id']
            arg_count = selection['argCount']
            if typed:
                require(type(arg_count) is int and arg_count == 0, 'expected zero native arguments')
                require(isinstance(call_id, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,160}', call_id),
                        'invalid Chrome call ID')
            else:
                require(call_id is None and arg_count is None, 'noncall retained a call ID or arguments')
    else:
        require(selected in catalog, 'invalid constrained selection')
    return selected, end


def verify_row(row, turn, case, stage, previous_end, counts, timings, cdp_ids, chrome_ids):
    round_index, index, kind = case
    catalog = list(CATALOG if index % 2 == round_index % 2 else CATALOG[::-1])
    expected = CASES[index]
    require((row['turn'], row['round'], row['index'], row['kind'], row['expected'], row['catalog'])
            == (turn, round_index, index, kind, expected, catalog), 'wrong turn, case, or catalog order')
    counts[kind + ' trials'] += 1
    if kind in ('native', 'constrained') and stage >= 2:
        selection = row['selection']
        require(isinstance(selection, dict), 'missing selection record')
        if 'error' in selection:
            exact_fields(row, ROW_FIELDS)
            exact_fields(selection, 'error')
            require(isinstance(selection['error'], str) and selection['error'], 'missing error name')
            counts[kind + ' errors'] += 1
            return previous_end
        if selection.get('availability') in ('downloadable', 'downloading', 'unavailable', 'timeout'):
            exact_fields(row, ROW_FIELDS)
            exact_fields(selection, 'availability')
            counts[kind + ' unavailable'] += 1
            return previous_end
    selected, previous_end = verify_selection(row['selection'], kind, catalog, stage, previous_end, counts)
    if kind == 'native' and selected is None:
        exact_fields(row, ROW_FIELDS)
        counts['native noncalls'] += 1
        if stage > 0:
            timings['text']['prompt resolution'].append(previous_end - row['selection']['promptAtMs'])
        return previous_end
    if kind in ('native', 'constrained'):
        timings[kind]['prompt resolution'].append(previous_end - row['selection']['promptAtMs'])
        counts[kind + ' correct'] += selected == expected
        require(selected == expected, 'model chose the wrong fixture tool')

    direct = kind == 'direct'
    registered = kind in ('native', 'constrained')
    fields = ROW_FIELDS + ' ' + CALLBACK_FIELDS
    if registered:
        fields += ' runnableMs'
    if not direct and stage > 0:
        fields += ' invocationId responseId'
    if not direct and stage >= 2:
        fields += ' idSource'
    exact_fields(row, fields)
    require(row['completed'] == int(not direct), 'incorrect completed CDP event count')
    require(row['exportedSpans'] == (0 if direct else 2), 'wrong total exported span count')
    require(row['pendingTurns'] == [] and row['privacyPass'] is True, 'pending SDK call or failed fixture privacy check')
    require(len(row['callbackRows']) == 1, 'expected one callback')
    callback = row['callbackRows'][0]
    exact_fields(callback, 'slot actual startedAtMs endedAtMs')
    require((callback['slot'], callback['actual']) == ('a', selected or expected), 'wrong callback')
    start = callback['startedAtMs']
    end = callback['endedAtMs']
    ordered(previous_end, start, end)
    require(end - start >= META['bodyMs'] - 1, 'callback interval shorter than fixture delay')
    timings[kind]['callback'].append(end - start)
    if direct:
        require(row['consumeAtMs'] is None and row['spans'] == [], 'direct control produced SDK traffic')
        return end

    consume = row['consumeAtMs']
    ordered(end, consume)
    require(len(row['spans']) == 1, 'expected one SDK tool span')
    span = row['spans'][0]
    exact_fields(span, SPAN_FIELDS)
    require(all(span[field] is True for field in ('hasFixtureParent', 'sameFixtureTrace', 'ok')),
            'wrong fixture parent, trace, or span status')
    require(span['actualName'] == callback['actual'], 'SDK tool name differs from callback')
    ordered(span['startMs'], span['endMs'])
    ordered(span['durationMs'])
    close(span['durationMs'], span['endMs'] - span['startMs'], 'SDK span duration')
    close(span['endMs'], consume, 'SDK span end vs host consume')

    chrome_call = kind == 'native' and stage >= 2
    expected_id = row['selection']['id'] if chrome_call else f'host-{turn}'
    require(span['id'] == expected_id, 'SDK span did not retain the expected call ID')
    if stage >= 2:
        require(row['idSource'] == ('LanguageModelToolCall.callId' if chrome_call else 'host'),
                'wrong SDK call ID source')
    if stage > 0:
        cdp_id = row['invocationId']
        require(isinstance(cdp_id, str) and re.fullmatch(r'[A-F0-9]{32}', cdp_id), 'invalid CDP invocation ID')
        require(cdp_id == row['responseId'] != span['id'], 'CDP invocation/response ID mismatch or SDK ID conflation')
        require(cdp_id not in cdp_ids, 'CDP reused an invocation ID within a series')
        cdp_ids.add(cdp_id)
    if chrome_call:
        require(expected_id not in chrome_ids, 'Chrome reused a native call ID in the measured series')
        chrome_ids.add(expected_id)

    if registered:
        runnable = row['runnableMs']
        ordered(previous_end, runnable, start)
        close(span['startMs'], runnable, 'SDK span start vs host registration')
        require(span['durationMs'] > end - start and span['turnIndex'] == turn, 'SDK span interval or matched turn is incorrect')
        timings[kind]['before callback'].append(start - runnable)
        timings[kind]['after callback'].append(consume - end)
        timings[kind]['paired excess'].append(span['durationMs'] - (end - start))
    else:
        require(span['durationMs'] == 0 and span['turnIndex'] is None,
                'unregistered SDK response unexpectedly matched a call or gained a duration')
        close(span['startMs'], consume, 'fallback span start vs host consume')
    timings[kind]['SDK span'].append(span['durationMs'])
    counts['Chrome SDK joins' if chrome_call else 'host SDK spans'] += 1
    return consume


def verify_capture(directory, stage, spec):
    filename, runner, bridge, rounds, digest = spec
    raw = (directory / filename).read_bytes()
    capture = json.loads(raw)
    expected_meta = dict(META)
    if digest is None:
        require(capture.get('warmup') in ('available', 'downloadable', 'downloading', 'unavailable', 'timeout'),
                'unknown warmup state')
        expected_meta['warmup'] = capture['warmup']
    elif stage > 0:
        expected_meta['warmup'] = {3: 'downloadable', 4: 'available'}.get(stage, 'timeout')
    if stage >= 2:
        expected_meta['protocol'] = 'chrome-call-id'
    require({key: val for key, val in capture.items() if key != 'rows'} == expected_meta, 'incorrect capture metadata')
    rows = capture['rows']
    require(len(rows) == rounds * len(CASES) * len(KINDS), 'wrong number of rows')
    cases = product(range(rounds), range(len(CASES)), KINDS)
    counts = Counter()
    timings = defaultdict(lambda: defaultdict(list))
    cdp_ids = set()
    chrome_ids = set()
    previous_end = 0
    for turn, (row, case) in enumerate(zip(rows, cases), 1):
        try:
            previous_end = verify_row(row, turn, case, stage, previous_end, counts, timings, cdp_ids, chrome_ids)
        except (ValueError, KeyError, TypeError, IndexError) as error:
            raise ValueError(f'turn {turn}: {error}') from error
    require(not cdp_ids.intersection(chrome_ids), 'CDP IDs overlap the Chrome Call ID set')
    if digest is not None:
        require(stage not in (2, 4) or chrome_ids, 'Chrome call-ID series contains no successful native calls')
        require(sha256(raw).hexdigest() == digest, 'SHA-256 differs from the archived capture')
    print(f'{filename}  SHA-256 {sha256(raw).hexdigest()}')
    print(f'  {runner} with {bridge} | Chrome {capture["chrome"]} | Node {capture["node"]}')
    print(f'  {len(rows)} rows | {counts["native trials"]} native slots: {counts["native correct"]} correct calls, '
          f'{counts["native noncalls"]} noncalls, {counts["native errors"]} errors, {counts["native unavailable"]} unavailable')
    print(f'  {counts["constrained trials"]} constrained slots: {counts["constrained correct"]} correct, '
          f'{counts["constrained errors"]} errors, {counts["constrained unavailable"]} unavailable')
    print(f'  {counts["direct trials"]} direct callbacks without spans | '
          f'{counts["unknown trials"]} unregistered SDK responses without matched turns')
    print(f'  {counts["Chrome SDK joins"]} Chrome call-ID SDK joins | {counts["host SDK spans"]} SDK spans with host IDs | '
          + (f'{len(cdp_ids)} separately matched CDP replies' if stage else 'CDP ID pairs absent from capture'))
    for kind in KINDS:
        if timings[kind]:
            samples = ', '.join(f'{name} {median(values):.1f}' for name, values in timings[kind].items())
            print(f'  {kind} median ms (n={len(timings[kind]["callback"])}): {samples}')
    text = timings['text']['prompt resolution']
    if text:
        print(f'  native text-only prompt resolution median ms (n={len(text)}): {median(text):.1f}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fresh', type=Path, help='check one new native-protocol file on the pinned versions')
    parser.add_argument('directory', type=Path, nargs='?', default=Path(__file__).resolve().parent,
                        help='directory containing the archived data and sources')
    args = parser.parse_args()
    if args.fresh:
        verify_capture(args.fresh.parent, 2, (args.fresh.name, 'native.mjs', 'bridge.mjs', 4, None))
        return
    verified_sources = []
    for name, expected in SOURCE_DIGESTS.items():
        path = args.directory / name
        # The scripts on the measurement host had one extra empty line at EOF.
        require(sha256(path.read_bytes() + b'\n').hexdigest() == expected,
                f'{name}: SHA-256 differs from the archived source')
        verified_sources.append(name)
    print(f'Adjacent runner and bridge source files verified: {len(verified_sources)}/{len(SOURCE_DIGESTS)}')
    for stage, spec in enumerate(CAPTURES):
        try:
            verify_capture(args.directory, stage, spec)
        except (ValueError, KeyError, TypeError, IndexError, OSError) as error:
            raise ValueError(f'{spec[0]}: {error}') from error


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, IndexError, OSError) as error:
        raise SystemExit(f'Verification failed: {error}') from error
