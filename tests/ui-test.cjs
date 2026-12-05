'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { parseHTML } = require('../.qa/node_modules/linkedom');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'app/assets/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'app/assets/app.js'), 'utf8');
let checks = 0;
const check = (value, label) => { checks++; assert.ok(value, label); };

function harness(native = false, initial = {}, immediate = true) {
  const { window, document } = parseHTML(html);
  const byId = id => document.getElementById(id);
  // Existing scenarios deliberately retain immediate launch; default-delay coverage opts out.
  if (immediate) byId('start-delay').value = '0';
  for (const input of document.querySelectorAll('input[type=checkbox]')) input.checked = input.hasAttribute('checked');
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };
  }
  let time = 0, timerId = 0;
  const timers = new Map(), intervals = [], memory = new Map(), calls = [], blobs = [], fileInputs = [];
  const originalCreateElement = document.createElement.bind(document);
  document.createElement = (...args) => {
    const element = originalCreateElement(...args);
    if (String(args[0]).toLowerCase() === 'input') { fileInputs.push(element); element.click = () => {}; }
    return element;
  };
  const current = Object.assign({ mockAllowed: false, running: false, paused: false, runId: 0, savedPlan: null, error: '', notice: '' }, initial);
  if (!native && initial.savedPlan) memory.set('route-lab-plan', JSON.stringify(initial.savedPlan));
  if (!native && initial.savedFixedPosition) memory.set('route-lab-fixed', JSON.stringify(initial.savedFixedPosition));
  if (initial.savedDraft) memory.set('route-lab-draft', JSON.stringify(initial.savedDraft));
  const epoch = Date.now();
  const clock = class extends Date { static now() { return epoch + time; } };
  let randomSeed = 123456789;
  const seededMath = Object.create(Math);
  let geometryMathCalls = 0;
  for (const name of ['sin', 'cos', 'atan2', 'asin']) {
    seededMath[name] = (...args) => { geometryMathCalls++; return Math[name](...args); };
  }
  seededMath.random = () => { randomSeed = (1664525 * randomSeed + 1013904223) >>> 0; return randomSeed / 4294967296; };
  window.Android = undefined;
  if (native) window.Android = {
    getState: () => JSON.stringify(current),
    savePlan: json => { calls.push(['save', JSON.parse(json)]); return ''; },
    start: json => { calls.push(['start', JSON.parse(json)]); },
    saveFixedPosition: json => { calls.push(['saveFixed', JSON.parse(json)]); return ''; },
    setFixedPosition: json => { calls.push(['fixed', JSON.parse(json)]); },
    pauseResume: () => { calls.push(['pause']); }, stop: () => { calls.push(['stop']); },
    requestLocation: () => { calls.push(['locate']); }, startLocationProbe: () => { calls.push(['probeStart']); }, stopLocationProbe: () => { calls.push(['probeStop']); }, importGpx: () => { calls.push(['import']); },
    exportGpx: json => { calls.push(['export', JSON.parse(json)]); },
    openMockSettings: () => { calls.push(['settings']); }, openLocationSettings: () => { calls.push(['locationSettings']); }
  };
  const map = {
    center: { lat: 39.9928, lng: 116.389 }, events: {},
    setView(p) { this.center = { lat:p[0], lng:p[1] }; return this; },
    on(name, cb) { this.events[name] = cb; return this; },
    getCenter() { return this.center; }, fitBounds() { return this; }, removeLayer() { return this; }
  };
  const tileLayers = [], markers = [], polylinePaths = [];
  const latLng = (lat, lng) => ({lat, lng, wrap() { return {lat, lng: ((lng + 540) % 360) - 180}; }});
  const layer = { clearLayers() {}, addTo() { return this; } };
  const L = { map: () => map, control: { zoom: () => ({ addTo(){} }) },
    tileLayer: url => {
      const tile = {url,events:{},addTo(){return this;},on(name,cb){this.events[name]=cb;return this;}};
      tileLayers.push(tile);return tile;
    },
    layerGroup: () => layer, polyline: path => { polylinePaths.push(path); return {addTo(){return this;}}; },
    marker: (p, options) => {
      const marker = {p, options, events: {}, enabled: true,
        addTo(){return this;}, setLatLng(value){this.p=value;return this;}, bindTooltip(){return this;},
        on(name, cb){this.events[name]=cb;return this;}, getLatLng(){return latLng(this.p[0],this.p[1]);}
      };
      marker.dragging = {enable(){marker.enabled=true;},disable(){marker.enabled=false;}};
      markers.push(marker); return marker;
    },
    circle: () => ({addTo(){return this;},setLatLng(){return this;},setRadius(){return this;}}),
    divIcon: x => x, latLngBounds: x => x };
  window.L = L;
  const context = {
    window, document, L, console, Date: clock, Math: seededMath,
    localStorage: { getItem: k => memory.get(k) || null, setItem: (k,v) => memory.set(k,v), removeItem: k => memory.delete(k) },
    performance: { now: () => time },
    setTimeout: cb => { timers.set(++timerId, cb); return timerId; }, clearTimeout: id => timers.delete(id),
    setInterval: cb => { intervals.push(cb); return intervals.length; },
    DOMParser: window.DOMParser, Blob, URL: { createObjectURL: blob => { blobs.push(blob); return 'blob:route-lab-test'; }, revokeObjectURL() {} }
  };
  vm.runInNewContext(js, context, { filename: 'app.js' });
  const click = id => { if (!byId(id).disabled) byId(id).dispatchEvent(new window.Event('click')); };
  const input = (id,value) => { byId(id).value = String(value); byId(id).dispatchEvent(new window.Event('input')); };
  const tick = ms => { time += ms; intervals.forEach(cb => cb()); };
  const flush = () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(cb => cb()); };
  const event = data => window.onNativeEvent(data);
  const pick = (lat, lng) => map.events.click({latlng: latLng(lat, lng)});
  const importFile = async (text, size = Buffer.byteLength(text)) => {
    click('import'); const element = fileInputs.at(-1);
    Object.defineProperty(element, 'files', { value:[{ size, text:async () => text }], configurable:true });
    element.dispatchEvent(new window.Event('change'));
    await Promise.resolve(); await Promise.resolve();
  };
  return { window, document, byId, click, input, tick, flush, event, current, calls, memory, map, tileLayers, markers, polylinePaths, pick, blobs, importFile, now: () => clock.now(), geometryMathCalls: () => geometryMathCalls };
}

const a = harness();
check(!a.byId('preview-note').hidden, 'browser preview label visible');
check(a.byId('start').disabled, 'empty route cannot start');
check(a.map.center.lat === 39.9928, 'default center is documented example');
a.click('sample');
check(a.byId('point-count').textContent.includes('24'), 'explicit sample route creates 24 points');
check(!a.byId('start').disabled, 'valid sample route can start');
check(a.byId('map-label').textContent.includes('示例'), 'sample route remains labeled');
check(a.byId('route-offset').value === '2', 'route offset defaults to two meters');
check(a.polylinePaths.at(-1).length > 24, 'rounded sample route draws smoothed corner geometry');
const mapPathDefault = a.polylinePaths.at(-1).map(p => p.slice());
a.flush();
check(JSON.parse(a.memory.get('route-lab-plan')).routeOffsetMeters === 2, 'route offset stored in local plan');
a.input('route-offset', '5');
const mapPathFive = a.polylinePaths.at(-1).map(p => p.slice());
check(JSON.stringify(mapPathFive) !== JSON.stringify(mapPathDefault), 'map polyline changes when slider changes from two to five meters');
a.input('route-offset', '0');
const mapPathZero = a.polylinePaths.at(-1).map(p => p.slice());
check(JSON.stringify(mapPathZero) !== JSON.stringify(mapPathFive), 'map polyline changes when slider disables lateral offset');
check(JSON.stringify(mapPathZero[0]) === JSON.stringify(mapPathDefault[0]) && JSON.stringify(mapPathZero.at(-1)) === JSON.stringify(mapPathDefault.at(-1)), 'map path retains exact closed endpoints for every offset');
a.input('route-offset', '5'); a.flush();
check(JSON.parse(a.memory.get('route-lab-plan')).routeOffsetMeters === 5, 'route offset slider persists maximum setting');
a.input('route-offset', '2'); a.flush();
check(a.memory.has('route-lab-plan'), 'valid plan saved locally');

a.input('pace','1:59'); check(a.byId('start').disabled, 'pace below minimum rejected');
a.input('pace','30:01'); check(a.byId('start').disabled, 'pace above maximum rejected');
a.input('pace','6:00'); a.input('laps','2.5'); check(a.byId('start').disabled, 'fractional laps rejected');
a.input('laps','2'); a.byId('closed').checked = false; a.byId('closed').dispatchEvent(new a.window.Event('input'));
check(a.byId('start').disabled, 'open route cannot repeat');
a.byId('closed').checked = true; a.byId('closed').dispatchEvent(new a.window.Event('input'));
a.click('start');
check(a.byId('start').hidden && !a.byId('run-actions').hidden, 'running panel appears');
check(a.byId('sample').disabled && a.byId('pace').disabled && a.byId('route-offset').disabled, 'route controls locked while running');
a.tick(3000);
check(Number(a.byId('run-distance').textContent) > 0, 'preview advances along route');
a.click('pause'); const pausedTime = a.byId('run-time').textContent;
a.tick(6000); check(a.byId('run-time').textContent === pausedTime, 'pause holds elapsed time');
check(a.byId('pause').textContent === '继续', 'pause action changes to resume');
a.click('pause'); a.tick(1000); check(a.byId('run-time').textContent !== pausedTime, 'resume advances time');
a.click('stop');
check(!a.byId('start').hidden && !a.byId('sample').disabled, 'stop restores editable plan');
a.click('clear'); a.flush();
check(a.byId('start').disabled, 'clear removes route');
check(!a.memory.has('route-lab-plan'), 'clear removes persisted plan');
a.event({type:'routeImported',points:[[0,0],[0,.001]]});
check(!a.byId('start').disabled, 'valid imported route accepted');
const before = a.byId('planned-distance').textContent;
a.event({type:'routeImported',points:[[null,0],[0,.001]]});
check(a.byId('message').textContent.includes('纬度'), 'missing GPX coordinate rejected');
check(a.byId('planned-distance').textContent === before, 'invalid import preserves original route');
a.click('coordinates'); a.byId('coordinate-input').value = '39,116\n39.001,116'; a.click('apply-coordinates');
check(!a.byId('coordinates-dialog').open, 'coordinate modal closes after valid route');
check(a.byId('point-count').textContent.includes('2'), 'manual coordinate route applied');
a.event({type:'error',message:'<img src=x onerror=alert(1)>'});
check(!a.byId('message').querySelector('img'), 'native error treated as text');
a.event({type:'location',latitude:30,longitude:120});
check(a.map.center.lat===30 && a.map.center.lng===120, 'real location event centers map');

const b = harness(true);
check(b.byId('preview-note').hidden, 'Android hides browser preview note');
b.click('sample'); b.click('start');
check(!b.calls.some(call=>call[0]==='start'), 'missing mock authorization prevents native start');
check(b.byId('setup-dialog').open, 'missing authorization opens instructions');
b.current.mockAllowed=true; b.tick(1000); b.click('start');
check(b.calls.some(call=>call[0]==='start' && call[1].points.length===24 && call[1].routeOffsetMeters===2), 'authorized start sends route and offset plan');
Object.assign(b.current,{running:true,runId:1,latitude:39,longitude:116,totalMeters:500,distanceMeters:100,elapsedSeconds:36}); b.tick(1000);
check(b.byId('run-distance').textContent==='0.10', 'native progress rendered in kilometers');
check(b.byId('progress').value===0.2, 'native progress ratio rendered');
check(b.byId('clear').disabled, 'native run locks destructive editing');
b.event({type:'routeImported',points:[[0,0],[0,.001]]});
check(b.byId('point-count').textContent.includes('24'), 'route import blocked during native run');
b.click('pause'); b.click('stop');
check(b.calls.some(call=>call[0]==='pause') && b.calls.some(call=>call[0]==='stop'), 'native pause and stop delegated');
Object.assign(b.current,{running:false,runId:1}); b.tick(1000); b.click('clear');
check(b.calls.some(call=>call[0]==='save' && call[1].points.length===0), 'native clear removes saved plan');
b.click('locate'); check(b.calls.some(call=>call[0]==='locate'), 'locate delegates native permission flow');

const maps = harness(true);
check(maps.tileLayers[0].url.includes('/tiles/hot/'), 'native map uses same HTTPS origin tile loader');
maps.tileLayers[0].events.tileerror(); maps.tileLayers[0].events.tileerror();
check(maps.tileLayers.length === 2 && maps.tileLayers[1].url.includes('/osmde/'), 'failed primary map falls back to secondary');
maps.tileLayers[1].events.tileload();
check(maps.byId('tile-status').textContent.includes('已加载'), 'successful map reports real tile load');
maps.tileLayers[0].events.tileerror();
check(maps.tileLayers.length === 2, 'late previous-source errors do not switch successful map');
maps.click('switch-map');
check(maps.tileLayers[2].url.includes('/osm/'), 'manual map source switch works');
maps.click('retry-map');
check(maps.tileLayers.length === 4, 'retry creates a fresh tile layer');
maps.event({ type: 'location', latitude: 30.123456, longitude: 120.654321, accuracy: 8.4, timestamp: Date.now() });
check(maps.byId('real-coordinates').textContent.includes('30.123456') && maps.byId('real-coordinates').textContent.includes('120.654321'), 'real latitude and longitude always visible');
check(maps.byId('location-accuracy').textContent.includes('±8'), 'location accuracy shown');
check(!maps.byId('center-real').disabled, 'blue-dot recenter enabled after position');
maps.map.setView([31,121]); maps.tick(1000);
check(maps.map.center.lat === 31, 'polling does not drag map away from user');
maps.click('center-real');
check(maps.map.center.lat === 30.123456, 'recenter returns to real location');
maps.current.locating = true; maps.tick(1000);
check(maps.byId('locate').disabled && maps.byId('location-status').textContent.includes('更新'), 'location progress visible and duplicate taps disabled');
maps.current.locating = false;
maps.current.realLocation = { latitude: 32.123456, longitude: 118.123456, accuracy: 25, timestamp: Date.now() };
maps.tick(1000);
check(maps.byId('real-coordinates').textContent.includes('32.123456'), 'polled real position restores missed event');
Object.assign(maps.current,{running:true,runId:4,latitude:33,longitude:119,distanceMeters:1,totalMeters:100});maps.tick(1000);
check(maps.byId('real-coordinates').textContent.includes('32.123456'), 'mock coordinates never overwrite real position readout');
check(maps.byId('location-status').textContent.includes('上次真实'), 'real position age remains clearly labeled during simulation');
const offline = harness();
for (let i=0; i<3; i++) { const tile = offline.tileLayers[i]; tile.events.tileerror();tile.events.tileerror(); }
check(offline.byId('tile-status').textContent.includes('失败'), 'complete network failure shown explicitly');
check(offline.tileLayers.length === 3, 'automatic failure chain bounded');
const ids = [...a.document.querySelectorAll('[id]')].map(n=>n.id);
check(new Set(ids).size===ids.length, 'HTML IDs unique');
for (const node of a.document.querySelectorAll('script[src],link[href]')) {
  const ref = node.getAttribute('src') || node.getAttribute('href');
  check(fs.existsSync(path.join(root,'app/assets',ref)), 'bundled asset exists: '+ref);
}
check(!a.document.querySelector('script:not([src])'), 'no inline executable script');
// v1.0.2: first waypoint replacement and true pace variation.
const route = { points: [[30,120],[30.001,120],[30.001,120.002]], closed: true, paceSeconds: 360, laps: 1, startDelaySeconds: 0 };
const start = harness(true, {savedPlan: route, mockAllowed: true});
check(start.byId('pace-variation').value === '8', 'old saved plan defaults to eight percent');
check(start.byId('set-start-real').disabled, 'route without true position cannot replace start');
start.tick(1000);
check(start.byId('set-start-real').disabled, 'poll cannot reenable missing-location start action');
const originalDistance = start.byId('planned-distance').textContent;
start.event({type:'location',latitude:30.0004,longitude:120.0002,accuracy:9,timestamp:start.now()});
check(!start.byId('set-start-real').disabled, 'recent true position enables replacement');
start.click('set-start-real'); start.flush();
const replaced = start.calls.filter(call=>call[0]==='save').at(-1)[1];
check(JSON.stringify(replaced.points[0]) === JSON.stringify([30.0004,120.0002]), 'first waypoint becomes true position');
check(JSON.stringify(replaced.points.slice(1)) === JSON.stringify(route.points.slice(1)), 'every subsequent waypoint stays unchanged');
check(start.byId('planned-distance').textContent !== originalDistance, 'distance recomputed after replacing start');
check(start.byId('message').textContent.includes('仅路线首点'), 'replacement scope explained');
start.tick(120000);
check(start.byId('set-start-real').disabled, 'true position expires after two minutes');
const replacedText = JSON.stringify(replaced.points);
start.click('set-start-real'); start.flush();
check(JSON.stringify(start.calls.filter(call=>call[0]==='save').at(-1)[1].points) === replacedText, 'expired location cannot edit route');
start.event({type:'location',latitude:30.0005,longitude:120.0003,accuracy:10,timestamp:start.now()});
check(!start.byId('set-start-real').disabled, 'fresh fix reenables start replacement');
start.current.locating = true; start.tick(1000);
check(start.byId('set-start-real').disabled, 'replacement waits for ongoing location request');
start.current.locating = false; start.tick(1000);
start.input('pace-variation', '14'); start.flush();
check(start.calls.filter(call=>call[0]==='save').at(-1)[1].paceVariationPercent === 14, 'changed variation persisted natively');
start.click('start');
check(start.calls.filter(call=>call[0]==='start').at(-1)[1].paceVariationPercent === 14, 'native start includes variation');
check(start.byId('set-start-real').disabled && start.byId('pace-variation').disabled, 'new controls locked while starting');
Object.assign(start.current, {running:true,runId:100,paceSeconds:360,paceVariationPercent:14,speedMps:1000/380,distanceMeters:100,elapsedSeconds:38,totalMeters:500}); start.tick(1000);
check(start.byId('run-pace').textContent.includes('6:20') && start.byId('run-pace').textContent.includes('6:00'), 'instant and target pace shown independently');
check(start.byId('run-average').textContent.includes('6:20') && start.byId('run-average').textContent.includes('14%'), 'distance-time average and variation shown');
check(start.byId('set-start-real').disabled, 'running locks replacement after poll');
start.byId('coordinate-input').value = '31,121\n31.001,121'; start.click('apply-coordinates');
check(start.byId('coordinate-error').textContent.includes('停止'), 'open coordinate dialog cannot edit running route');
start.current.paused = true; start.current.speedMps = 0; start.tick(1000);
check(start.byId('run-pace').textContent.includes('暂停') && start.byId('pace-variation').disabled, 'pause shows zero motion and keeps plan locked');
Object.assign(start.current,{running:false,paused:false}); start.tick(1000);
check(!start.byId('pace-variation').disabled, 'stop unlocks variation');

const rollback = harness(true, {savedPlan:route});
rollback.event({type:'location',latitude:0,longitude:0,timestamp:rollback.now()});
rollback.click('set-start-real');
check(rollback.byId('message').textContent.includes('有效起点'), 'oversized replacement route rejected');
rollback.click('export');
check(JSON.stringify(rollback.calls.filter(call=>call[0]==='export').at(-1)[1].points) === JSON.stringify(route.points), 'invalid replacement rolls back all points');
rollback.event({type:'location',latitude:31,longitude:121,timestamp:rollback.now()+60000});
check(rollback.byId('message').textContent.includes('时间无效'), 'future-dated real location rejected');
const stale = harness(true,{savedPlan:route});
stale.event({type:'location',latitude:30,longitude:120,timestamp:stale.now()-120001});
check(stale.byId('set-start-real').disabled && stale.byId('location-status').textContent.includes('上次'), 'already stale fix is visible but unavailable as current start');
const emptyStart = harness(true);
emptyStart.event({type:'location',latitude:30,longitude:120,timestamp:emptyStart.now()}); emptyStart.tick(1000);
check(emptyStart.byId('set-start-real').disabled, 'location alone never creates a route');
emptyStart.click('sample'); check(!emptyStart.byId('set-start-real').disabled, 'drawing route updates replacement availability');
emptyStart.click('clear'); check(emptyStart.byId('set-start-real').disabled, 'clearing route disables replacement');

const savedVariation = {...route,paceVariationPercent:12};
const restored = harness(true,{savedPlan:savedVariation});
check(restored.byId('pace-variation').value === '12' && restored.byId('variation-value').textContent.includes('12%'), 'saved variation restored to slider and label');
const restoredZero = harness(false,{savedPlan:{...route,paceVariationPercent:0}});
check(restoredZero.byId('pace-variation').value === '0' && restoredZero.byId('variation-value').textContent.includes('匀速'), 'zero variation restored without falling back to default');
const varying = harness(false,{savedPlan:{...route,paceVariationPercent:8}});
const planned = varying.byId('planned-duration').textContent;
varying.input('pace-variation',20); check(varying.byId('planned-duration').textContent === planned, 'variation does not change planned duration');
varying.input('pace-variation',8); varying.flush();
check(JSON.parse(varying.memory.get('route-lab-plan')).paceVariationPercent === 8, 'browser plan persists variation');
varying.click('start');
let minPace=Infinity,maxPace=0;
for(let i=0;i<40;i++) {
  varying.tick(1000);
  const match = /即时配速 (\d+):(\d+)/.exec(varying.byId('run-pace').textContent);
  check(!!match, 'moving preview has instantaneous pace');
  const pace = Number(match[1])*60+Number(match[2]); minPace=Math.min(minPace,pace);maxPace=Math.max(maxPace,pace);
}
check(minPace >= Math.floor(360*.92) && maxPace <= Math.ceil(360*1.08), 'preview pace stays inside selected pace bounds');
check(maxPace-minPace > 5, 'preview is visibly nonuniform');
varying.click('pause');
const pausedDistance = varying.byId('run-distance').textContent, pausedAverage = varying.byId('run-average').textContent, pausedClock = varying.byId('run-time').textContent;
varying.tick(10000);
check(varying.byId('run-distance').textContent===pausedDistance && varying.byId('run-time').textContent===pausedClock && varying.byId('run-average').textContent===pausedAverage, 'pause holds distance, effective clock and average');
check(varying.byId('run-pace').textContent.includes('暂停'), 'preview pause has no moving pace');
varying.click('pause'); varying.tick(1000);
check(varying.byId('run-time').textContent==='00:41', 'resume excludes pause duration');
varying.tick(1000000);
check(varying.byId('running-title').textContent.includes('完成'), 'variable preview finishes');
check(varying.byId('run-time').textContent===planned, 'finished preview clamps time exactly to plan');
check(varying.byId('run-average').textContent.includes('6:00') && varying.byId('progress').value===1, 'completed full-route average equals target');
restoredZero.click('start');restoredZero.tick(1000);
const constantPace=restoredZero.byId('run-pace').textContent;
restoredZero.tick(20000);
check(restoredZero.byId('run-pace').textContent===constantPace && constantPace.includes('6:00'), 'zero variation produces constant target pace');
// v1.0.3: fixed location selection, explicit application and mode isolation.
const fixed = harness(false, {savedPlan: savedVariation});
fixed.input('pace-variation', 16); // Switch before the 300 ms save timer fires.
fixed.click('mode-fixed');
check(fixed.byId('fixed-controls').hidden === false && fixed.byId('plan-card').hidden, 'fixed mode displays target controls');
check(fixed.byId('mode-fixed').getAttribute('aria-pressed') === 'true', 'fixed tab is accessible and selected');
check(fixed.byId('start').disabled, 'fixed mode never uses example map center as an implicit target');
check(JSON.parse(fixed.memory.get('route-lab-plan')).paceVariationPercent === 16, 'mode switch flushes recent valid route edits');
fixed.pick(31.123456, 121.654321);
check(fixed.byId('fixed-coordinates').textContent.includes('31.123456') && fixed.byId('point-count').textContent.includes('3'), 'map target selection does not add route points');
check(fixed.byId('fixed-status').textContent === '待应用' && !fixed.byId('start').disabled, 'selecting a target requires explicit application');
check(fixed.byId('running-card').hidden, 'selection alone does not start output');
check(JSON.parse(fixed.memory.get('route-lab-fixed')).latitude === 31.123456, 'fixed target saved separately from route');
const targetMarker = fixed.markers.find(m => m.options.icon.className === 'fixed-point');
check(!!targetMarker && targetMarker.options.draggable && targetMarker.enabled, 'target is a draggable distinct marker');
targetMarker.p = [32, 122]; targetMarker.events.dragend();
check(fixed.byId('fixed-latitude').value === '32' && fixed.byId('fixed-longitude').value === '122', 'drag updates target fields');
fixed.click('start');
check(fixed.byId('running-title').textContent.includes('保持') && fixed.byId('pause').hidden, 'fixed preview runs without route pause control');
check(!fixed.byId('run-actions').hidden && fixed.byId('start').disabled, 'fixed run offers stop and disables duplicate apply');
check(fixed.byId('progress').hidden && fixed.byId('distance-metric').hidden && fixed.byId('run-pace').hidden, 'fixed mode hides route distance and pace');
fixed.tick(10000);
const fixedOutput = fixed.byId('current-coordinates').textContent;
check(fixedOutput.includes('32.000000') && fixed.byId('run-average').textContent.includes('速度 0'), 'fixed preview remains at target with zero speed');
check(fixed.byId('run-time').textContent === '00:10', 'fixed holding time advances');
check(fixed.byId('mode-route').disabled && fixed.byId('locate').disabled, 'running prevents mode switch and new real GPS request');
fixed.event({type:'location',latitude:30,longitude:120,timestamp:fixed.now()});
check(fixed.byId('real-coordinates').textContent.includes('30.000000') && fixed.byId('current-coordinates').textContent === fixedOutput, 'real fix and stationary mock remain independent');
fixed.pick(33, 123);
check(fixed.byId('fixed-status').textContent === '待应用' && !fixed.byId('start').disabled, 'picking during fixed run stages an update');
check(fixed.byId('current-coordinates').textContent === fixedOutput, 'staged target does not change applied output');
fixed.click('start'); fixed.tick(5000);
check(fixed.byId('current-coordinates').textContent.includes('33.000000') && fixed.byId('run-time').textContent === '00:15', 'explicit update moves output and preserves holding time');
fixed.input('fixed-latitude', '34.25'); fixed.input('fixed-longitude', '-118.5');
fixed.click('start');
check(fixed.byId('current-coordinates').textContent.includes('34.250000') && fixed.byId('fixed-status').textContent === '正在模拟', 'apply commits directly typed coordinate fields');
fixed.input('fixed-latitude', '91'); fixed.click('start');
check(fixed.byId('message').textContent.includes('纬度需') && fixed.byId('current-coordinates').textContent.includes('34.250000'), 'out of range input preserves applied location');
fixed.input('fixed-latitude', ''); fixed.click('apply-fixed-coordinates');
check(fixed.byId('message').textContent.includes('纬度') && fixed.byId('start').disabled, 'blank coordinate rejected rather than becoming zero');
fixed.input('fixed-latitude', '0'); fixed.input('fixed-longitude', '0'); fixed.click('apply-fixed-coordinates');
check(fixed.map.center.lat === 0 && fixed.map.center.lng === 0, 'zero coordinates are valid explicit target');
fixed.click('start'); fixed.tick(1000);
check(fixed.byId('current-coordinates').textContent.includes('0.000000, 0.000000'), 'zero coordinates remain usable in running state');
fixed.click('stop');
check(!fixed.byId('mode-route').disabled && fixed.byId('start').textContent.includes('应用'), 'stopping unlocks mode changes and reapplication');
fixed.click('mode-route');
check(!fixed.byId('plan-card').hidden && fixed.byId('fixed-controls').hidden, 'route mode restored after stopping');
check(fixed.byId('point-count').textContent.includes('3') && fixed.byId('pace-variation').value === '16', 'route geometry and pace setting survive fixed session');
fixed.click('start'); fixed.tick(3000);
check(!fixed.byId('progress').hidden && !fixed.byId('pause').hidden && Number(fixed.byId('run-distance').textContent) > 0, 'route simulation still runs after fixed session');
fixed.click('stop'); fixed.click('mode-fixed');
check(fixed.byId('fixed-latitude').value === '0', 'selected target survives switching back');

const fixedNative = harness(true, {savedPlan: savedVariation, mockAllowed:true});
fixedNative.click('mode-fixed'); fixedNative.pick(30, 120); fixedNative.click('start');
check(fixedNative.calls.filter(c=>c[0]==='fixed').length === 1 && fixedNative.calls.find(c=>c[0]==='fixed')[1].latitude === 30, 'fixed bridge sends a single validated coordinate, not a route');
check(fixedNative.byId('fixed-latitude').disabled && fixedNative.byId('mode-route').disabled, 'starting locks coordinate edits and mode selection');
fixedNative.pick(31, 121);
check(fixedNative.byId('fixed-latitude').value === '30', 'map edits are blocked during fixed start');
Object.assign(fixedNative.current,{running:true,mode:'fixed',runId:500,latitude:30,longitude:120,elapsedSeconds:1}); fixedNative.tick(1000);
check(!fixedNative.byId('fixed-latitude').disabled && fixedNative.byId('fixed-status').textContent === '正在模拟', 'matching native output acknowledges fixed start');
fixedNative.pick(31, 121); fixedNative.click('start'); fixedNative.tick(1000);
check(fixedNative.byId('fixed-latitude').disabled, 'previous native coordinates do not falsely acknowledge pending update');
check(fixedNative.byId('current-coordinates').textContent.includes('30.000000'), 'native output readout remains old until confirmation');
Object.assign(fixedNative.current,{latitude:31,longitude:121,elapsedSeconds:3}); fixedNative.tick(1000);
check(!fixedNative.byId('fixed-latitude').disabled && fixedNative.byId('fixed-status').textContent === '正在模拟', 'updated native coordinates acknowledge update');
fixedNative.pick(32, 122); fixedNative.click('start');
fixedNative.event({type:'error',message:'定位权限不可用'});
check(!fixedNative.byId('fixed-latitude').disabled && fixedNative.byId('message').textContent.includes('权限'), 'native update error releases edit lock without overwriting output');
fixedNative.click('stop');
check(fixedNative.calls.some(c=>c[0]==='stop'), 'fixed native stop uses shared cleanup command');
Object.assign(fixedNative.current,{running:false,mode:'fixed'}); fixedNative.tick(1000);
check(!fixedNative.byId('mode-route').disabled, 'native stop unlocks mode selector');
fixedNative.click('mode-route'); fixedNative.click('export');
check(JSON.stringify(fixedNative.calls.filter(c=>c[0]==='export').at(-1)[1].points) === JSON.stringify(route.points), 'native fixed session preserves every saved route point');

const fixedNoAuth = harness(true);
fixedNoAuth.click('mode-fixed'); fixedNoAuth.pick(30, 120); fixedNoAuth.click('start');
check(fixedNoAuth.byId('setup-dialog').open && !fixedNoAuth.calls.some(c=>c[0]==='fixed'), 'fixed start requires same mock authorization');
const fixedRestored = harness(true,{running:true,mode:'fixed',runId:600,latitude:40,longitude:116,elapsedSeconds:40});
check(!fixedRestored.byId('fixed-controls').hidden && fixedRestored.byId('fixed-latitude').value === '40', 'reopened UI recovers active fixed mode and position');
check(fixedRestored.byId('fixed-status').textContent === '正在模拟' && fixedRestored.byId('run-time').textContent === '00:40', 'reopened active fixed state is correctly labeled');
const savedFixed = harness(false,{savedFixedPosition:{latitude:1,longitude:2}});
savedFixed.click('mode-fixed');
check(savedFixed.byId('fixed-latitude').value === '1' && savedFixed.byId('fixed-status').textContent === '待应用', 'saved fixed target restores without automatically starting');
savedFixed.pick(0,181);
check(savedFixed.byId('fixed-longitude').value === '-179', 'map picks wrap across the date line');
const badFixed = harness(true,{savedFixedPosition:{latitude:null,longitude:0}}); badFixed.click('mode-fixed');
check(badFixed.byId('start').disabled, 'invalid saved target never starts at a fabricated coordinate');
// New virtual-start workflow: deliberate route reset, real/mock separation and recovery.
const virtual = harness(true, {savedPlan: route});
virtual.event({type:'location',latitude:10,longitude:20,timestamp:virtual.now()});
const trueReadout = virtual.byId('real-coordinates').textContent;
const blueMarker = virtual.markers.find(m=>m.options.icon.className==='real-point');
virtual.click('select-virtual-start');
check(!virtual.byId('fixed-controls').hidden && virtual.byId('mode-fixed').textContent.includes('虚拟起点'), 'route panel leads directly to virtual-start selection');
check(virtual.byId('draw-from-fixed').disabled, 'new route needs an explicitly selected target');
virtual.pick(31.5,121.5);
check(!virtual.byId('draw-from-fixed').disabled && virtual.byId('new-route-help').textContent.includes('清空原路线'), 'selected target offers prominently explained route reset');
virtual.click('draw-from-fixed');
check(virtual.byId('point-count').textContent==='1 个途经点' && !virtual.byId('plan-card').hidden, 'new route resets previous geometry to exactly one selected start');
check(!virtual.calls.some(c=>c[0]==='start'||c[0]==='fixed') && !virtual.byId('setup-dialog').open, 'creating a route draft needs no output authorization');
check(virtual.byId('real-coordinates').textContent===trueReadout && blueMarker.p[0]===10 && blueMarker.p[1]===20, 'virtual selection never moves or relabels measured blue dot');
check(!virtual.byId('virtual-start-readout').hidden && virtual.byId('virtual-start-coordinates').textContent.includes('31.500000'), 'virtual start has its own coordinate readout');
check(virtual.markers.some(m=>m.options.icon.html?.className==='waypoint virtual-waypoint' && m.options.icon.html.textContent==='起'), 'virtual route start uses a distinct orange start marker');
const onePointDraft = JSON.parse(virtual.memory.get('route-lab-draft'));
check(JSON.stringify(onePointDraft.plan.points)===JSON.stringify([[31.5,121.5]]), 'one-point draft preserves selected start without true-fix injection');
const draftReload = harness(true,{savedPlan:route,savedDraft:onePointDraft});
check(draftReload.byId('point-count').textContent==='1 个途经点' && draftReload.byId('virtual-start-coordinates').textContent.includes('31.500000'), 'reload recovers one-point new route instead of the old route');
virtual.pick(31.501,121.5); virtual.pick(31.502,121.501); virtual.flush();
const virtualPlan = virtual.calls.filter(c=>c[0]==='save').at(-1)[1];
check(virtualPlan.points.length===3 && virtualPlan.points[0][0]===31.5 && virtualPlan.points[1][0]===31.501 && virtualPlan.points[2][0]===31.502, 'subsequent map points append after the selected virtual start');
virtual.event({type:'location',latitude:11,longitude:21,timestamp:virtual.now()+1}); virtual.click('export');
check(virtual.calls.filter(c=>c[0]==='export').at(-1)[1].points[0][0]===31.5, 'later measured location never replaces virtual anchor');
virtual.click('clear');
check(!virtual.memory.has('route-lab-draft') && virtual.byId('virtual-start-readout').hidden && virtual.byId('start').disabled, 'clearing cancels draft and removes its virtual readout');
const typedAnchor = harness(); typedAnchor.click('mode-fixed');
typedAnchor.input('fixed-latitude','0'); typedAnchor.input('fixed-longitude','0');
check(typedAnchor.byId('draw-from-fixed').disabled, 'typed target must be confirmed before drawing');
typedAnchor.click('apply-fixed-coordinates'); typedAnchor.click('draw-from-fixed');
check(JSON.stringify(JSON.parse(typedAnchor.memory.get('route-lab-draft')).plan.points)===JSON.stringify([[0,0]]), 'confirmed typed zero target becomes exact new route anchor');

// Active fixed output continues while editing, including failed or pending native handoffs.
const holding = harness(true,{mockAllowed:true,running:true,mode:'fixed',runId:700,latitude:30,longitude:120,elapsedSeconds:50,savedPlan:route});
holding.pick(31,121);
check(holding.byId('draw-from-fixed').disabled && holding.byId('new-route-help').textContent.includes('先点'), 'staged target differing from output requires apply first');
holding.click('start');
check(holding.byId('draw-from-fixed').disabled, 'pending fixed update cannot become an unconfirmed route start');
Object.assign(holding.current,{latitude:31,longitude:121}); holding.tick(1000);
check(!holding.byId('draw-from-fixed').disabled, 'native output confirmation enables drawing from held target');
holding.click('draw-from-fixed'); holding.tick(1000);
check(!holding.byId('plan-card').hidden && holding.byId('mode-route').getAttribute('aria-pressed')==='true', 'fixed polling preserves intentional route planning mode');
check(!holding.byId('pace').disabled && !holding.byId('start-delay').disabled && !holding.byId('coordinates').disabled, 'holding fixed output permits route, pace and delay editing');
check(holding.byId('locate').disabled && holding.byId('set-start-real').disabled && !holding.byId('run-actions').hidden, 'fixed planning blocks new true locate and keeps stop available');
check(!holding.byId('start').hidden && holding.byId('start').disabled, 'one-point draft shows disabled route start while fixed output continues');
holding.pick(31.001,121); holding.input('start-delay','9'); holding.input('pace','5:30'); holding.flush();
const holdingSaved = holding.calls.filter(c=>c[0]==='save').at(-1)[1];
check(holdingSaved.points[0][0]===31 && holdingSaved.startDelaySeconds===9 && holdingSaved.paceSeconds===330, 'plan settings save during active fixed holding');
check(!holding.byId('start').disabled && holding.byId('start').textContent==='开始跑步（延迟9秒）', 'fixed planning keeps a visible route handoff action with selected delay');
holding.click('start');
check(holding.calls.filter(c=>c[0]==='start').length===1 && holding.calls.filter(c=>c[0]==='start')[0][1].points[0][0]===31, 'handoff calls existing route bridge with held start');
holding.tick(1000);
check(holding.byId('pace').disabled && holding.byId('start').textContent.includes('正在开始'), 'old fixed state does not falsely acknowledge pending route handoff');
check(!holding.calls.some(c=>c[0]==='stop'), 'route handoff never sends stop or removes fixed output first');
holding.event({type:'error',message:'路线启动未完成'});
check(!holding.byId('pace').disabled && !holding.byId('start-delay').disabled && !holding.byId('plan-card').hidden, 'failed handoff preserves fixed output and editable route');
holding.click('start');
Object.assign(holding.current,{mode:'route',waiting:true,countdownSeconds:8.25,startDelaySeconds:9,distanceMeters:0,elapsedSeconds:0,totalMeters:222,speedMps:0}); holding.tick(1000);
check(!holding.byId('run-countdown').hidden && holding.byId('run-countdown').textContent.includes('9 秒'), 'service countdown uses waiting and fractional remaining seconds');
check(holding.byId('run-time').textContent==='00:00' && holding.byId('run-distance').textContent==='0.00' && holding.byId('run-pace').textContent.includes('等待起跑'), 'service wait renders zero movement and waiting pace');
check(!holding.byId('pause').hidden && holding.byId('start').hidden && holding.byId('pace').disabled, 'confirmed route wait exposes pause and stop with locked plan');
check(holding.byId('current-coordinates').textContent.includes('31.000000, 121.000000'), 'service wait displays the held virtual start coordinates');
holding.current.paused=true; holding.tick(1000);
check(holding.byId('run-countdown').textContent.includes('已暂停') && holding.byId('pause').textContent==='继续', 'service paused countdown is clearly labeled');
holding.click('pause'); holding.click('stop');
check(holding.calls.some(c=>c[0]==='pause') && holding.calls.some(c=>c[0]==='stop'), 'native countdown pause and cancellation delegate existing bridge actions');
Object.assign(holding.current,{running:false,waiting:false,paused:false}); holding.tick(1000);
check(holding.byId('run-countdown').hidden && !holding.byId('pace').disabled, 'stopped countdown restores route editing');
const pendingCancel = harness(true,{mockAllowed:true,running:true,mode:'fixed',runId:701,latitude:30,longitude:120});
pendingCancel.click('draw-from-fixed'); pendingCancel.pick(30.001,120); pendingCancel.click('start'); pendingCancel.click('stop');
Object.assign(pendingCancel.current,{running:false}); pendingCancel.tick(1000);
check(!pendingCancel.byId('pace').disabled && pendingCancel.calls.some(c=>c[0]==='stop'), 'stop cancels a pending handoff and releases its edit lock');
const mismatch = harness(true,{mockAllowed:true,running:true,mode:'fixed',runId:702,latitude:30,longitude:120});
mismatch.click('draw-from-fixed'); mismatch.pick(30.001,120);
Object.assign(mismatch.current,{latitude:30.1}); mismatch.tick(1000); mismatch.click('start');
check(!mismatch.calls.some(c=>c[0]==='start') && mismatch.byId('message').textContent.includes('不一致') && !mismatch.byId('pace').disabled, 'changed fixed output rejects a gap-producing start without locking the draft');
const browserHandoff = harness(); browserHandoff.click('mode-fixed'); browserHandoff.pick(30,120); browserHandoff.click('start'); browserHandoff.click('draw-from-fixed'); browserHandoff.pick(30.001,120); browserHandoff.input('start-delay',6); browserHandoff.click('start');
check(!browserHandoff.byId('run-countdown').hidden && browserHandoff.byId('current-coordinates').textContent.includes('30.000000, 120.000000'), 'browser fixed-to-route handoff starts waiting at the exact selected point');
browserHandoff.click('stop');
check(browserHandoff.byId('run-countdown').hidden && !browserHandoff.byId('pace').disabled, 'browser stop cancels countdown and preserves editable route');

// Launch-delay defaults, persistence, validation and independent movement estimates.
const defaultDelay = harness(false,{},false);
check(defaultDelay.byId('start-delay').value==='6', 'new UI defaults to six second delay');
check(defaultDelay.byId('start-delay').getAttribute('min')==='0' && defaultDelay.byId('start-delay').getAttribute('max')==='300' && defaultDelay.byId('start-delay').getAttribute('step')==='1', 'delay input declares integer range zero through three hundred');
defaultDelay.click('sample'); defaultDelay.flush();
check(JSON.parse(defaultDelay.memory.get('route-lab-plan')).startDelaySeconds===6 && defaultDelay.byId('start').textContent.includes('延迟6秒'), 'default six is persisted and shown before start');
const {startDelaySeconds: ignoredDelay,...legacyRoute} = route;
const legacyDelay = harness(true,{savedPlan:legacyRoute},false);
check(legacyDelay.byId('start-delay').value==='6', 'old saved plans missing delay restore six');
const savedDelay = harness(true,{savedPlan:{...route,startDelaySeconds:17}});
check(savedDelay.byId('start-delay').value==='17', 'saved delay restored exactly');
savedDelay.click('start');
check(savedDelay.byId('setup-dialog').open, 'delay does not bypass existing route authorization');
const savedZeroDelay = harness(false,{savedPlan:{...route,startDelaySeconds:0}},false);
check(savedZeroDelay.byId('start-delay').value==='0', 'saved zero remains immediate without default fallback');
const estimate = savedZeroDelay.byId('planned-duration').textContent;
savedZeroDelay.input('start-delay',300); savedZeroDelay.flush();
check(savedZeroDelay.byId('planned-duration').textContent===estimate && savedZeroDelay.byId('planned-delay').textContent.includes('300 秒'), 'launch delay shown separately without inflating moving duration');
check(JSON.parse(savedZeroDelay.memory.get('route-lab-plan')).startDelaySeconds===300, 'upper bound launch delay saves');
for (const value of ['',-1,301,1.5,'text']) {
  savedZeroDelay.input('start-delay',value);
  check(savedZeroDelay.byId('start').disabled && savedZeroDelay.byId('planned-delay').textContent.includes('整数'), 'invalid delay rejected: '+JSON.stringify(value));
}
savedZeroDelay.input('start-delay',0); savedZeroDelay.flush();
check(!savedZeroDelay.byId('start').disabled && JSON.parse(savedZeroDelay.memory.get('route-lab-plan')).startDelaySeconds===0, 'valid zero recovers after invalid input');
for (const value of [null,-1,301,1.5,true,'']) {
  const invalidSaved = harness(true,{savedPlan:{...route,startDelaySeconds:value}},false);
  check(invalidSaved.byId('start').disabled && invalidSaved.byId('message').textContent.includes('恢复'), 'invalid saved launch delay rejects route restoration: '+JSON.stringify(value));
}

// Browser wait excludes delay and pauses from distance, elapsed and average pace.
const countdown = harness(false,{savedPlan:{...route,paceVariationPercent:0,startDelaySeconds:6}},false);
const countdownDuration = countdown.byId('planned-duration').textContent;
countdown.click('start');
const startCoordinates = countdown.byId('current-coordinates').textContent;
check(!countdown.byId('run-countdown').hidden && countdown.byId('run-countdown').textContent.includes('6 秒'), 'browser preview starts with visible six second countdown');
check(countdown.byId('run-time').textContent==='00:00' && countdown.byId('run-distance').textContent==='0.00', 'browser launch starts with zero moving metrics');
countdown.tick(2500);
check(countdown.byId('run-countdown').textContent.includes('4 秒') && countdown.byId('current-coordinates').textContent===startCoordinates && countdown.byId('progress').value===0, 'fractional countdown holds exact start with zero progress');
countdown.click('pause'); const frozenCountdown=countdown.byId('run-countdown').textContent;
countdown.tick(20000);
check(countdown.byId('run-countdown').textContent===frozenCountdown && countdown.byId('run-time').textContent==='00:00', 'pausing freezes countdown and all movement clocks');
check(countdown.byId('run-pace').textContent.includes('等待起跑') && countdown.byId('pause').textContent==='继续', 'paused launch keeps waiting pace and resume action');
countdown.click('pause'); countdown.tick(3499);
check(!countdown.byId('run-countdown').hidden && countdown.byId('run-countdown').textContent.includes('1 秒') && countdown.byId('current-coordinates').textContent===startCoordinates, 'resume excludes pause duration through final prestart millisecond');
countdown.tick(1);
check(countdown.byId('run-countdown').hidden && countdown.byId('run-time').textContent==='00:00' && countdown.byId('current-coordinates').textContent===startCoordinates, 'exact countdown boundary keeps distance and moving elapsed at zero');
countdown.tick(1000);
check(countdown.byId('run-time').textContent==='00:01' && countdown.byId('current-coordinates').textContent!==startCoordinates && countdown.byId('run-pace').textContent.includes('6:00'), 'movement begins after boundary with delay and pause excluded');
countdown.tick(10000000);
check(countdown.byId('running-title').textContent.includes('完成') && countdown.byId('run-time').textContent===countdownDuration, 'completed elapsed equals moving plan duration despite launch wait');
check(countdown.byId('run-average').textContent.includes('6:00') && countdown.byId('progress').value===1, 'completed delayed route retains target full-route average and full progress');
const noCountdown = harness(false,{savedPlan:{...route,startDelaySeconds:0,paceVariationPercent:0}},false);
noCountdown.click('start');
check(noCountdown.byId('run-countdown').hidden, 'zero delay has no waiting state');
noCountdown.tick(1000);
check(noCountdown.byId('run-time').textContent==='00:01' && noCountdown.byId('run-pace').textContent.includes('6:00'), 'zero delay starts moving immediately');

// Read-only Android LocationManager echo probe; never writes into the true-location blue marker.
const probe = harness(true,{running:true,mode:'route',runId:900,latitude:30,longitude:120,probeActive:false,probeCount:0});
check(!probe.byId('probe-start').disabled && probe.byId('probe-stop').disabled, 'probe can only start while Android simulation is running');
probe.event({type:'location',latitude:10,longitude:20,timestamp:probe.now()});
const blueBeforeProbe = probe.byId('real-coordinates').textContent;
probe.click('probe-start');
check(probe.calls.some(c=>c[0]==='probeStart'), 'read-only probe start delegates to native LocationManager listener');
probe.event({type:'probeStatus',active:true,message:'正在监听 GPS／网络回调'});
probe.event({type:'probeLocation',provider:'gps',latitude:30.0001,longitude:120.0002,mock:true,accuracy:5,speedMps:2.1});
check(probe.byId('probe-result').textContent.includes('提供者 gps') && probe.byId('probe-result').textContent.includes('系统标记：模拟位置'), 'probe exposes provider and Android mock flag');
check(probe.byId('probe-result').textContent.includes('30.000100') && probe.byId('probe-result').textContent.includes('120.000200'), 'probe shows coordinates delivered by system callback');
check(probe.byId('real-coordinates').textContent===blueBeforeProbe, 'probe never overwrites real GPS readout');
check(probe.byId('probe-stop').disabled===false && probe.byId('probe-start').disabled, 'active probe offers explicit stop and prevents duplicate subscription');
probe.click('probe-stop');
check(probe.calls.some(c=>c[0]==='probeStop'), 'probe stop removes native subscriptions through bridge');
probe.event({type:'probeStopped',message:'回读已停止'});
check(probe.byId('probe-stop').disabled && probe.byId('probe-result').textContent.includes('启动模拟后'), 'probe stop clears stale callback data');
Object.assign(probe.current,{running:false,probeActive:false}); probe.tick(1000);
check(probe.byId('probe-start').disabled, 'probe start locks as soon as simulation ends');
// Browser geometry edge cases: native-compatible duplicate cleanup, reversals and bounded work.
const geometrySettings = { closed:false, paceSeconds:360, laps:1, paceVariationPercent:0, startDelaySeconds:0, routeOffsetMeters:2 };
const duplicates = [[30,120],[30,120],[30.001,120],[30.001,120],[30.001,120.001]];
const duplicatePlan = harness(false,{savedPlan:{...geometrySettings,points:duplicates}});
const cleanPlan = harness(false,{savedPlan:{...geometrySettings,points:[[30,120],[30.001,120],[30.001,120.001]]}});
check(JSON.stringify(duplicatePlan.polylinePaths.at(-1))===JSON.stringify(cleanPlan.polylinePaths.at(-1)), 'adjacent duplicate control coordinates are removed before smoothing and offset');
const reversal = harness(false,{savedPlan:{...geometrySettings,routeOffsetMeters:2,points:[[30,120],[30.001,120],[30,120]]}});
const reversalPath = reversal.polylinePaths.at(-1);
check(reversalPath.some(p=>p[0]===30.001 && p[1]===120), '180-degree out-and-back reversal vertex is preserved');
check(reversalPath.slice(1).every((p,i)=>Math.hypot(p[0]-reversalPath[i][0],p[1]-reversalPath[i][1])>0), 'out-and-back geometry has no adjacent floating-point duplicate coordinates');
const closedSeam = harness(false,{savedPlan:{...geometrySettings,closed:true,routeOffsetMeters:0,points:[[0,0],[0,.001],[.001,.001],[0,0]]}});
const seamPath = closedSeam.polylinePaths.at(-1);
const localHeading = (a,b) => (Math.atan2((b[1]-a[1])*Math.cos((a[0]+b[0])*Math.PI/360),b[0]-a[0])*180/Math.PI+360)%360;
const seamHeadingDelta = Math.abs(((localHeading([0,0],seamPath[1])-localHeading(seamPath.at(-2),[0,0])+540)%360)-180);
check(JSON.stringify(seamPath[0])===JSON.stringify([0,0]) && JSON.stringify(seamPath.at(-1))===JSON.stringify([0,0]), 'rounded closed browser route retains exact requested seam point');
check(seamHeadingDelta<3, 'rounded closed browser seam has continuous incoming and outgoing tangent');
const closedOffset = harness(false,{savedPlan:{...geometrySettings,closed:true,routeOffsetMeters:2,points:[[0,0],[0,.001],[.001,.001],[0,0]]}}).polylinePaths.at(-1);
check(JSON.stringify(closedOffset[0])===JSON.stringify(closedOffset.at(-1)), 'closed offset sampling preserves exact first/last coordinate');
const oversized = harness(false,{savedPlan:{...geometrySettings,points:[[0,0],[0,2]]}});
check(oversized.byId('start').disabled && oversized.byId('planned-distance').textContent==='—', 'over-200-km raw route rejected before offset resampling');
check(oversized.polylinePaths.length===0, 'oversized route is not drawn from partially generated geometry');
const previewSettings = { closed:false, paceSeconds:360, laps:1, paceVariationPercent:0, startDelaySeconds:0 };
const previewRoute = [[30,120],[30.001,120],[30.001,120.001]];
const previewZero = harness(false,{savedPlan:{...previewSettings,routeOffsetMeters:0,points:previewRoute}});
const previewFive = harness(false,{savedPlan:{...previewSettings,routeOffsetMeters:5,points:previewRoute}});
previewZero.click('start'); previewFive.click('start');
previewZero.tick(10000); previewFive.tick(10000);
check(previewZero.byId('current-coordinates').textContent!==previewFive.byId('current-coordinates').textContent, 'browser movement preview uses selected lateral offset');
check(JSON.stringify(previewFive.polylinePaths.at(-1)[0])===JSON.stringify(previewRoute[0]) && JSON.stringify(previewFive.polylinePaths.at(-1).at(-1))===JSON.stringify(previewRoute.at(-1)), 'open offset path preserves exact requested endpoints');
const exportOffset = harness(true);
exportOffset.click('sample'); exportOffset.input('route-offset',5); exportOffset.click('export');
check(exportOffset.calls.some(c=>c[0]==='export' && c[1].routeOffsetMeters===5), 'native GPX export receives the selected offset plan');
// Route metrics and preview lookups must not rescan every effective sample on each poll.
const longPreview = harness(false,{savedPlan:{...geometrySettings,points:[[0,0],[0,1.6]]}});
check(longPreview.polylinePaths.at(-1).length > 30000, 'performance fixture contains over thirty thousand effective samples');
let mathBefore = longPreview.geometryMathCalls();
longPreview.tick(1000);
let pollMathCalls = longPreview.geometryMathCalls() - mathBefore;
const idleMathCalls = pollMathCalls, movingMathCalls = [];
check(pollMathCalls < 128, 'unchanged long-route poll reuses cached distance (' + pollMathCalls + ' geometry math calls)');
longPreview.click('start');
for (const advance of [1000, 100000, 500000]) {
  mathBefore = longPreview.geometryMathCalls(); longPreview.tick(advance);
  pollMathCalls = longPreview.geometryMathCalls() - mathBefore; movingMathCalls.push(pollMathCalls);
  check(pollMathCalls < 128, 'moving long-route preview uses indexed lookup (' + pollMathCalls + ' geometry math calls)');
}
console.log('PERF: ' + longPreview.polylinePaths.at(-1).length + ' effective samples; geometry math calls per poll: idle=' + idleMathCalls + ', moving=' + movingMathCalls.join('/'));
check(longPreview.byId('current-coordinates').textContent.includes('0.000000'), 'indexed equatorial preview stays on expected latitude');
longPreview.click('pause');
const longPausedCoordinates = longPreview.byId('current-coordinates').textContent;
longPreview.tick(10000);
check(longPreview.byId('current-coordinates').textContent === longPausedCoordinates, 'indexed long preview holds exact coordinate during pause');
longPreview.click('pause'); longPreview.tick(1000000000);
check(longPreview.byId('progress').value === 1 && longPreview.byId('current-coordinates').textContent.includes('1.600000'), 'indexed long preview completes at exact final point');
longPreview.click('stop');
longPreview.input('route-offset', 0);
check(longPreview.polylinePaths.at(-1).length === 2, 'geometry setting changes invalidate the distance index');
longPreview.click('start'); longPreview.tick(1000);
check(longPreview.byId('current-coordinates').textContent.includes('0.000000'), 'new preview uses replacement geometry after cache invalidation');
const indexedPreview = harness(false,{savedPlan:{...geometrySettings,geometryMode:'effective',sourceOffsetMeters:0,routeOffsetMeters:0,points:[[0,0],[0,.001],[0,.002],[0,.003]]}});
indexedPreview.click('start');
const segmentMs = 6371008.8 * Math.PI / 180 * .001 * 360;
let previousFraction = 0;
for (const fraction of [.5, 1, 1.5, 2, 2.999, 3]) {
  indexedPreview.tick(segmentMs * (fraction - previousFraction)); previousFraction = fraction;
  check(indexedPreview.byId('current-coordinates').textContent === 'WGS84  0.000000, ' + (.001 * fraction).toFixed(6), 'indexed lookup interpolates exact equatorial segment or endpoint: ' + fraction);
}
const indexedLoop = harness(false,{savedPlan:{...geometrySettings,closed:true,laps:2,geometryMode:'effective',sourceOffsetMeters:0,routeOffsetMeters:0,points:[[0,0],[0,.001],[0,.002],[0,0]]}});
indexedLoop.click('start'); indexedLoop.tick(segmentMs * 4);
check(indexedLoop.byId('current-coordinates').textContent === 'WGS84  0.000000, 0.000000' && indexedLoop.byId('progress').value > .49 && indexedLoop.byId('progress').value < .51, 'indexed loop crosses the lap boundary without completing early');
indexedLoop.tick(segmentMs * 4 + 1);
check(indexedLoop.byId('progress').value === 1 && indexedLoop.byId('current-coordinates').textContent === 'WGS84  0.000000, 0.000000', 'indexed loop completes at its exact closed endpoint');

// A rejected draft must leave the previously restored plan and settings intact.
for (const badDraft of [
  {virtualStart:{latitude:null,longitude:120},planningRoute:true},
  {virtualStart:{latitude:31,longitude:121},planningRoute:true},
  {virtualStart:{latitude:0,longitude:0},planningRoute:'false'},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,paceSeconds:null},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,laps:0},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,closed:'false'},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,paceVariationPercent:false},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,routeOffsetMeters:true},
  {virtualStart:{latitude:0,longitude:0},planningRoute:true,points:null}
]) {
  const {virtualStart, planningRoute, ...settings} = badDraft;
  const draftRecovery = harness(true,{savedPlan:route,savedDraft:{plan:{...route,points:[[0,0],[0,.001]],...settings},virtualStart,planningRoute}});
  draftRecovery.click('export');
  const recoveredPlan = draftRecovery.calls.filter(call => call[0] === 'export').at(-1)?.[1];
  check(!!recoveredPlan && JSON.stringify(recoveredPlan.points) === JSON.stringify(route.points), 'invalid draft preserves saved route: ' + JSON.stringify(badDraft));
  check(draftRecovery.byId('pace').value === '6:00' && draftRecovery.byId('laps').value === '1' && draftRecovery.byId('closed').checked, 'invalid draft preserves saved settings');
  check(draftRecovery.byId('virtual-start-readout').hidden, 'invalid draft does not install a virtual anchor');
}
async function gpxRoundtripTests() {
  const settings = { points:[[0,0],[0,.003]], closed:false, paceSeconds:360, laps:1, paceVariationPercent:0, routeOffsetMeters:2, startDelaySeconds:0 };
  const origin = harness(false,{savedPlan:settings});
  const effectivePath = JSON.stringify(origin.polylinePaths.at(-1));
  origin.click('export');
  check(origin.blobs.length === 1, 'browser GPX export creates one output');
  const exported = await origin.blobs[0].text();
  check(exported.includes('xmlns:routeLab="urn:dev.dsh.routelab:gpx"') && exported.includes('kind="effective" version="1" closed="false" source-offset-meters="2"'), 'browser GPX includes versioned namespaced effective-track metadata');
  const imported = harness();
  await imported.importFile(exported); imported.flush();
  check(JSON.stringify(imported.polylinePaths.at(-1)) === effectivePath, 'marked GPX import preserves effective coordinates without second rounding or offset');
  check(imported.byId('closed').checked === false && imported.byId('route-offset').disabled, 'effective import restores open flag and locks offset slider');
  check(imported.byId('route-offset-value').textContent.includes('有效轨迹') && imported.byId('route-offset-value').textContent.includes('2'), 'effective offset lock explains original offset');
  const saved = JSON.parse(imported.memory.get('route-lab-plan'));
  check(saved.geometryMode === 'effective' && saved.sourceOffsetMeters === 2, 'effective geometry mode and source offset persist to plan JSON');
  check(saved.closed === false && saved.points.length === origin.polylinePaths.at(-1).length, 'effective plan keeps closure and imported sample count');
  imported.input('pace','5:45'); imported.flush();
  check(JSON.parse(imported.memory.get('route-lab-plan')).geometryMode === 'effective' && imported.byId('route-offset').disabled, 'pace-only edits retain direct effective geometry');
  const restored = harness(false,{savedPlan:saved});
  check(JSON.stringify(restored.polylinePaths.at(-1)) === effectivePath && restored.byId('route-offset').disabled, 'restored effective plan uses direct geometry');
  imported.click('export');
  const reexported = await imported.blobs.at(-1).text();
  const second = harness(); await second.importFile(reexported); second.flush();
  check(JSON.stringify(second.polylinePaths.at(-1)) === effectivePath, 'effective GPX remains geometrically stable through repeated export/import');
  const nativeEffective = harness(true,{mockAllowed:true});
  nativeEffective.event({type:'routeImported',points:saved.points,geometry:{kind:'effective',version:1,closed:false,sourceOffsetMeters:2,sourcePointCount:saved.points.length,sampled:false}});
  nativeEffective.click('start');
  const payload = nativeEffective.calls.filter(call => call[0] === 'start').at(-1)[1];
  check(payload.geometryMode === 'effective' && payload.sourceOffsetMeters === 2 && payload.closed === false, 'native start receives persisted effective plan contract');
  check(JSON.stringify(nativeEffective.polylinePaths.at(-1)) === effectivePath, 'native-import event preview also skips second geometry processing');
  second.byId('closed').checked = true; second.byId('closed').dispatchEvent(new second.window.Event('input')); second.flush();
  check(!second.byId('route-offset').disabled && JSON.parse(second.memory.get('route-lab-plan')).geometryMode === 'raw', 'editing closed control clears effective mode and unlocks offset');
  const edited = harness(false,{savedPlan:saved}); edited.pick(.0001,.003); edited.flush();
  check(JSON.parse(edited.memory.get('route-lab-plan')).geometryMode === 'raw' && !edited.byId('route-offset').disabled, 'adding a route point clears effective mode');
  const external = '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon=".003"/></trkseg></trk></gpx>';
  const raw = harness(false,{savedPlan:settings}); await raw.importFile(external); raw.flush();
  check(raw.polylinePaths.at(-1).length > 2 && raw.polylinePaths.at(-1).some(point => point[0] !== 0), 'ordinary external GPX gets rounded/offset processing');
  check(JSON.parse(raw.memory.get('route-lab-plan')).geometryMode === 'raw' && !raw.byId('route-offset').disabled, 'ordinary GPX remains raw with editable offset');
  const foreign = exported.replace('urn:dev.dsh.routelab:gpx','urn:unrelated:route');
  await raw.importFile(foreign); raw.flush();
  check(JSON.parse(raw.memory.get('route-lab-plan')).geometryMode === 'raw', 'same local marker name in unrelated namespace is ordinary raw GPX');
  for (const invalid of [
    exported.replace('version="1" closed=', 'version="2" closed='),
    exported.replace('kind="effective"', 'kind="raw"'),
    exported.replace('closed="false"', 'closed="perhaps"'),
    exported.replace('source-offset-meters="2"', 'source-offset-meters="9"'),
    exported.replace('source-point-count="' + saved.points.length + '"', 'source-point-count="1"'),
    exported.replace('</gpx>', '<trk><trkseg><trkpt lat="0" lon="0"/></trkseg></trk></gpx>'),
    exported.replace('<routeLab:effective-track', '<routeLab:unknown-track')
  ]) {
    const before = JSON.stringify(restored.polylinePaths.at(-1));
    await restored.importFile(invalid); restored.flush();
    check(JSON.stringify(restored.polylinePaths.at(-1)) === before && restored.byId('message').classList.contains('info') === false, 'invalid/unsupported RouteLab metadata rejects import and preserves route');
  }
  await restored.importFile(external,2*1024*1024+1);
  check(restored.byId('message').textContent.includes('2 MB'), 'browser GPX import enforces 2 MiB bound');
  const long = harness(false,{savedPlan:{...settings,points:[[0,0],[0,.27]]}});
  check(long.polylinePaths.at(-1).length > 5000, 'long route fixture has more than 5000 effective samples');
  long.click('export'); const thinned = await long.blobs.at(-1).text();
  const count = (thinned.match(/<trkpt /g) || []).length;
  check(count <= 5000 && thinned.includes('sampled="true"'), 'long browser GPX is marked sampled and capped at 5000 points');
  const longImported = harness(); await longImported.importFile(thinned); longImported.flush();
  check(!longImported.byId('start').disabled && JSON.parse(longImported.memory.get('route-lab-plan')).geometryMode === 'effective', 'capped long GPX reimports as effective and is runnable');
  check(JSON.stringify(longImported.polylinePaths.at(-1)[0]) === JSON.stringify([0,0]) && JSON.stringify(longImported.polylinePaths.at(-1).at(-1)) === JSON.stringify([0,.27]), 'GPX point limiting retains exact open endpoints');
}
gpxRoundtripTests().then(() => console.log('PASS: ' + checks + ' UI/bridge assertions (DOM simulation; no device or visual rendering)')).catch(error => { console.error(error); process.exitCode = 1; });
