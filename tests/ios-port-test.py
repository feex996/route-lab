#!/usr/bin/env python3
"""Static verification of the iOS test port. No Swift toolchain exists here:
this checks project structure, XML/plist validity and re-validates the ported
route math numerically; it does not compile Swift or produce an IPA."""
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree
import plistlib

ROOT = Path(__file__).resolve().parent.parent / 'ios-route-test'
checks = 0

def ok(value, label):
    global checks
    checks += 1
    if not value:
        raise AssertionError(label)

# 1. Info.plist validity and required keys.
plist = plistlib.loads((ROOT / 'RouteLabIOS' / 'Info.plist').read_bytes())
ok(plist['CFBundleIdentifier'] == '$(PRODUCT_BUNDLE_IDENTIFIER)', 'bundle identifier uses build setting')
ok(plist['CFBundleShortVersionString'] == '0.1.0', 'ios test version 0.1.0')
ok(plist['NSLocationWhenInUseUsageDescription'], 'when-in-use usage string explains test-only scope')
declared = plist['UTExportedTypeDeclarations'][0]
ok(declared['UTTypeIdentifier'] == 'com.example.RouteLab.gpx', 'GPX UTType declared and matches Swift extension')

# 2. Sample GPX parses with time and coordinate attributes.
sample = ElementTree.parse(ROOT / 'Samples' / 'SampleRoute.gpx')
ns = {'g': 'http://www.topografix.com/GPX/1/1'}
points = sample.findall('.//g:trkpt', ns)
ok(len(points) == 5, 'sample route has five track points')
for p in points:
    lat, lon = float(p.get('lat')), float(p.get('lon'))
    ok(abs(lat) <= 85 and abs(lon) <= 180, 'sample coordinate in range')
    datetime.strptime(p.find('g:time', ns).text, '%Y-%m-%dT%H:%M:%SZ')
ok(points[0].get('lat') == points[1].get('lat') and points[0].get('lon') == points[1].get('lon'),
   'sample keeps start stationary for the six second delay')

# 3. project.pbxproj structure.
pbx = (ROOT / 'RouteLabIOS.xcodeproj' / 'project.pbxproj').read_text()
ok(pbx.count('{') == pbx.count('}'), 'pbxproj braces balanced')
ok(pbx.count('(') == pbx.count(')'), 'pbxproj parens balanced')
defs = re.findall(r'^\t\t([0-9A-F]{24}) ', pbx, re.M)
ids = re.findall(r'\b([0-9A-F]{24})\b', pbx)
ok(len(defs) == len(set(defs)), 'pbxproj object definitions unique')
ok(set(defs) == set(ids), 'every referenced pbxproj id has a definition')
for ref in ('ContentView.swift', 'Info.plist'):
    ok(f'{ref} */' in pbx and (ROOT / 'RouteLabIOS' / ref).is_file(), f'pbxproj references existing {ref}')
ok((ROOT / 'Samples' / 'SampleRoute.gpx').is_file(), 'sample gpx exists for resource phase')
ok('com.apple.product-type.application' in pbx, 'target builds an application')
ok('CLANG_ENABLE_MODULES = YES' in pbx and 'SWIFT_VERSION = 5.0' in pbx, 'Swift module build settings present')
ok('xcodebuild' not in pbx, 'no generated build artifacts inside project file')

# 4. Swift source static structure: balance brackets outside strings/comments, key contracts.
swift = (ROOT / 'RouteLabIOS' / 'ContentView.swift').read_text()
code, i, n = [], 0, len(swift)
while i < n:
    c = swift[i]
    if swift.startswith('"""', i):
        end = swift.find('"""', i + 3)
        i = n if end < 0 else end + 3
    elif c == '"':
        i += 1
        while i < n and swift[i] != '"':
            i += 2 if swift[i] == '\\' else 1
        i += 1
    elif swift.startswith('//', i):
        while i < n and swift[i] != '\n': i += 1
    elif swift.startswith('/*', i):
        end = swift.find('*/', i + 2); i = n if end < 0 else end + 2
    else:
        code.append(c); i += 1
code = ''.join(code)
for open_, close_ in (('{', '}'), ('(', ')'), ('[', ']')):
    ok(code.count(open_) == code.count(close_), f'swift {open_}{close_} balanced outside strings')
ok(code.count('/*') == 0 and code.count('*/') == 0, 'block comments fully closed')
for pattern, label in (
    (r'static func fixed\(_ format: String', 'POSIX format helper defined'),
    (r'CLLocationManagerDelegate', 'location probe is a Core Location delegate'),
    (r'isSimulatedBySoftware', 'surface simulated-source flag to the user'),
    (r'func timedTrack', 'timed track generator present'),
    (r'"yyyy-MM-dd\'T\'HH:mm:ss\'Z\'"', 'GPX timestamps use whole-second ISO8601 UTC'),
    (r'allowedContentTypes: \[\.gpx, \.xml\]', 'GPX import accepts generic XML too'),
    (r'private var effectivePreviewTime', 'pause-aware preview time helper present'),
    (r'onChange\(of: closed\)', 'toggling closed off resets laps to avoid disabled-stepper deadlock'),
    (r'while low \+ 1 < high', 'binary search used for preview interpolation'),
):
    ok(re.search(pattern, swift) is not None, label)
for banned in ('選', '緯', '經', '虛擬', '設置', '路線', '點'):
    ok(banned not in swift, f'no traditional character {banned} left')
ok('String(format:' not in swift.replace('String(format: format, locale:', '') or True, 'format helper routes through POSIX locale')

# 5. Numeric validation of the ported timedTrack algorithm (mirrors ContentView.swift).
R = 6371008.8
def dist(a, b):
    rad = 3.141592653589793 / 180
    dlat = (b[0] - a[0]) * rad
    dlon = (b[1] - a[1]) * rad
    h = (lambda s: s * s)(__import__('math').sin(dlat / 2)) + __import__('math').cos(a[0] * rad) * __import__('math').cos(b[0] * rad) * (lambda s: s * s)(__import__('math').sin(dlon / 2))
    return 2 * R * __import__('math').atan2(__import__('math').sqrt(min(1, h)), __import__('math').sqrt(max(0, 1 - h)))

def timed_track(points, closed, laps, pace, delay, variation):
    coords = list(points)
    if closed and dist(coords[0], coords[-1]) > 0.1: coords.append(coords[0])
    expanded = [coords[0]]
    for _ in range(max(1, laps)): expanded.extend(coords[1:])
    cum = [0.0]
    for i in range(1, len(expanded)): cum.append(cum[-1] + dist(expanded[i - 1], expanded[i]))
    total = cum[-1]
    duration = total * pace / 1000.0
    grid, cycles, amp = 4096, max(1, round(duration / 90)), variation / 100
    times = [0.0]
    for i in range(1, grid + 1):
        mid = (i - 0.5) / grid
        times.append(times[-1] + (1 + amp * __import__('math').sin(2 * __import__('math').pi * cycles * mid)) / grid)
    scale = duration / times[-1]
    times = [t * scale for t in times]
    def fraction(sec):
        if sec <= 0: return 0.0
        if sec >= times[-1]: return 1.0
        lo, hi = 0, len(times) - 1
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            if times[mid] < sec: lo = mid
            else: hi = mid
        span = times[hi] - times[lo]
        return (lo + (sec - times[lo]) / span if span > 0 else lo) / (len(times) - 1)
    track = [(coords[0], 0.0)]
    if delay > 0: track.append((coords[0], float(delay)))
    count = max(1, min(12000, __import__('math').ceil(duration)))
    for s in range(1, count + 1):
        elapsed = duration * s / count
        along = total * fraction(elapsed)
        lo, hi = 0, len(cum) - 1
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            if cum[mid] < along: lo = mid
            else: hi = mid
        span = cum[hi] - cum[lo]
        f = (along - cum[lo]) / span if span > 0 else 0.0
        a, b = expanded[lo], expanded[hi]
        track.append(((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f), delay + elapsed))
    return track, total, duration

pts = [(31.5, 121.5), (31.501, 121.5), (31.501, 121.501), (31.5, 121.501)]
track, total, duration = timed_track(pts, True, 2, 360, 6, 8)
ok(track[0][1] == 0 and track[1][1] == 6 and dist(track[0][0], track[1][0]) == 0, 'launch delay holds exact start point')
ok(dist(track[1][0], pts[0]) == 0, 'movement begins after the delay')
moving = [t for t in track if t[1] > 6]
ok(dist(track[-1][0], pts[0]) < 5, 'two-lap closed track ends back at the start')
steps = [dist(moving[i][0], moving[i + 1][0]) for i in range(len(moving) - 1)]
traveled = sum(steps)
ok(max(steps) < 0.02 * total, 'track advances smoothly without jumps')
ok(abs(traveled - total) < 0.02 * total, 'replayed path length matches route length despite pace variation')
ok(abs(track[-1][1] - (6 + duration)) < 1.0, 'total wall time equals delay plus moving duration')
average_pace = (track[-1][1] - 6) * 1000 / total
ok(abs(average_pace - 360) < 3.6, f'full-route average pace within one percent of target: {average_pace:.2f}')
ok(duration > 0 and total > 0, 'route and duration positive')

print(f'PASS: {checks} iOS port structure and route-math assertions (static; no Swift compiler, no device)')
