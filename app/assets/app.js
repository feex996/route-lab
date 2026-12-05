(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const bridge = window.Android || null;
  const R = 6371008.8;
  const ROUTE_MAX_METERS = 200000;
  const ROUTE_POINT_EPSILON_METERS = 0.0001;
  const GPX_NAMESPACE = 'http://www.topografix.com/GPX/1/1';
  const ROUTELAB_GPX_NAMESPACE = 'urn:dev.dsh.routelab:gpx';
  let geometryMode = 'raw', sourceOffsetMeters = null;
  function clearEffectiveGeometry() { geometryMode = 'raw'; sourceOffsetMeters = null; }
  function effectiveMetadata(value) {
    if (!value || value.kind !== 'effective' || value.version !== 1 || typeof value.closed !== 'boolean'
      || !Number.isInteger(value.sourceOffsetMeters) || value.sourceOffsetMeters < 0 || value.sourceOffsetMeters > 5
      || (value.sampled !== undefined && typeof value.sampled !== 'boolean')
      || (value.sourcePointCount !== undefined && (!Number.isInteger(value.sourcePointCount) || value.sourcePointCount < 2 || value.sourcePointCount > 120000))) {
      throw new Error('不支持或无效的 RouteLab 路线标记');
    }
    return value;
  }
  const editIds = ['locate', 'sample', 'import', 'coordinates', 'closed', 'pace', 'laps', 'pace-variation', 'route-offset', 'start-delay', 'set-start-real', 'pace-faster', 'pace-slower'];
  let points = [], map = null, routeLayer = null, realMarker = null, movingMarker = null;
  let state = {}, saveTimer, starting = false, startTimeout, lastError = '', lastNotice = '';
  let realPosition = null, realSignature = '', requestCenter = false, accuracyCircle = null;
  let mapAttempt = 0, tileLayer = null, tileTimer = null, sourceIndex = 0, sourceLoads = 0, lastTileProgress = 0;
  let sourceFailures = 0, triedSources = new Set(), loadingLabel = '道路地图加载中…';
  const sources = [
    { id: 'hot', label: '中文道路', maxZoom: 19, url: 'https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Tiles © <a href="https://www.hotosm.org/">HOT</a>, hosted by <a href="https://www.openstreetmap.fr/">OSM France</a>' },
    { id: 'osmde', label: '备用道路', maxZoom: 18, url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Tiles <a href="https://www.openstreetmap.de/">OSM DE</a>' },
    { id: 'osm', label: '标准道路', maxZoom: 19, url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }
  ];
  let previewPlan = null, previewStart = 0, previewPausedAt = 0, previewPauseMs = 0, previewProfile = null;
  let previewState = { running: false, paused: false, finished: false, runId: 0, mode: 'route' };
  let uiMode = 'route', fixedTarget = null, fixedMarker = null, fixedInputDirty = false;
  let pendingMode = '', pendingFixedTarget = null, planningRoute = false, virtualStart = null;

  function persistDraft() {
    try {
      if (!points.length) { localStorage.removeItem('route-lab-draft'); return; }
      localStorage.setItem('route-lab-draft', JSON.stringify({ plan: readPlan(true), virtualStart, planningRoute }));
    } catch (_) { /* Keep the most recent valid settings and draft when an input is incomplete. */ }
  }
  function renderVirtualStart() {
    if (virtualStart && (!points.length || !samePosition(virtualStart, { latitude: points[0][0], longitude: points[0][1] }))) virtualStart = null;
    $('virtual-start-readout').hidden = uiMode !== 'route' || !virtualStart;
    if (virtualStart) $('virtual-start-coordinates').textContent = '纬度 ' + virtualStart.latitude.toFixed(6) + '　经度 ' + virtualStart.longitude.toFixed(6);
  }
  function newRouteFromFixed() {
    if (!fixedEditable() || !fixedTarget || fixedInputDirty) return;
    if (state.running && !samePosition(fixedTarget, state)) return notify('请先更新模拟位置，确认已输出此起点后再画路线。', true);
    clearEffectiveGeometry(); points = [[fixedTarget.latitude, fixedTarget.longitude]];
    virtualStart = { ...fixedTarget }; planningRoute = true; uiMode = 'route';
    clearTimeout(saveTimer); persistDraft(); renderMode(); updateState(state); drawRoute();
    if (map) map.setView(points[0], 17);
    $('map-label').textContent = '橙色起点：虚拟跑步起点 · WGS84';
    notify('原路线已清空，虚拟起点已设定。请点地图添加后续路线点；' + (state.running ? '定点服务继续保持此起点。' : '画好后再开始跑步。'));
  }

  function samePosition(a, b) {
    return !!a && !!b && Math.abs(a.latitude - b.latitude) < 1e-9 && Math.abs(a.longitude - b.longitude) < 1e-9;
  }
  function fixedEditable() { return uiMode === 'fixed' && !starting && (!state.running || state.mode === 'fixed'); }
  function persistFixedTarget() {
    if (!fixedTarget) return;
    if (bridge) {
      const error = call('saveFixedPosition', JSON.stringify(fixedTarget));
      if (error) notify(error, true);
    } else { try { localStorage.setItem('route-lab-fixed', JSON.stringify(fixedTarget)); } catch (_) {} }
  }
  function renderFixedTarget() {
    $('fixed-coordinates').textContent = fixedTarget
      ? '纬度 ' + fixedTarget.latitude.toFixed(6) + '　经度 ' + fixedTarget.longitude.toFixed(6)
      : '点按地图选择要模拟的位置';
    $('fixed-status').textContent = state.running && state.mode === 'fixed' && samePosition(fixedTarget, state) && !fixedInputDirty
      ? '正在模拟' : fixedInputDirty ? '坐标待应用' : fixedTarget ? '待应用' : '尚未选点';
    $('center-fixed').disabled = !map || !fixedTarget;
    const needsApply = !!state.running && !samePosition(fixedTarget, state);
    $('draw-from-fixed').disabled = !fixedEditable() || !fixedTarget || fixedInputDirty || needsApply;
    $('new-route-help').textContent = fixedInputDirty ? '请先点“定位此坐标”确认输入；运行中还需更新模拟位置，确认输出后再画路线。'
      : needsApply ? '此点尚未输出。请先点“更新模拟位置”，确认服务保持此起点后再画新路线。'
      : '将清空原路线，以此点新建跑步路线，再点地图添加后续点。仅画路线无需模拟定位授权；也可先应用模拟位置并保持起点。';
    if (!map) return;
    if (uiMode !== 'fixed' || !fixedTarget) {
      if (fixedMarker) { map.removeLayer(fixedMarker); fixedMarker = null; }
      return;
    }
    const p = [fixedTarget.latitude, fixedTarget.longitude];
    if (!fixedMarker) {
      fixedMarker = L.marker(p, { draggable: true, icon: L.divIcon({ className: 'fixed-point', iconSize: [27, 27], iconAnchor: [13, 13] }) })
        .bindTooltip('模拟目标 · 可拖动，选好后点应用／更新').addTo(map);
      fixedMarker.on('dragend', () => {
        if (!fixedEditable()) return renderFixedTarget();
        try {
          const value = fixedMarker.getLatLng();
          setFixedTarget({ latitude: value.lat, longitude: value.wrap().lng });
          notify('目标已移动，点“' + (state.running ? '更新' : '应用') + '模拟位置”后生效。');
        } catch (e) { renderFixedTarget(); notify(e.message, true); }
      });
    } else fixedMarker.setLatLng(p);
    if (fixedMarker.dragging) fixedMarker.dragging[fixedEditable() ? 'enable' : 'disable']();
  }
  function setFixedTarget(value, save = true, center = false) {
    const p = normalized([[value.latitude, value.longitude]])[0];
    fixedTarget = { latitude: p[0], longitude: p[1] }; fixedInputDirty = false;
    $('fixed-latitude').value = String(p[0]); $('fixed-longitude').value = String(p[1]);
    if (save) persistFixedTarget();
    if (center && map) map.setView(p, 17);
    if (uiMode === 'fixed') $('map-label').textContent = '橙色标记：模拟目标 · WGS84';
    renderFixedTarget(); updatePlan(false, false);
  }
  function commitFixedInputs(center = false) {
    setFixedTarget({ latitude: $('fixed-latitude').value, longitude: $('fixed-longitude').value }, true, center);
  }
  function renderMode() {
    const fixed = uiMode === 'fixed';
    $('mode-route').setAttribute('aria-pressed', String(!fixed)); $('mode-fixed').setAttribute('aria-pressed', String(fixed));
    $('mode-route').disabled = !!state.running || starting; $('mode-fixed').disabled = !!state.running || starting;
    $('fixed-controls').hidden = !fixed; $('plan-card').hidden = fixed; $('route-edit-row').hidden = fixed;
    $('set-start-real').hidden = fixed; $('point-count').hidden = fixed; $('route-start-tools').hidden = fixed;
    $('select-virtual-start').disabled = starting || (!!state.running && state.mode !== 'fixed');
    for (const id of ['sample', 'import', 'coordinates']) $(id).hidden = fixed;
    $('map-title').textContent = fixed ? '选择虚拟起点' : '规划跑步路线';
    $('map').setAttribute('aria-label', fixed ? '位置地图，点按选择虚拟起点，可拖动橙色标记' : '路线地图，点按添加后续途经点');
    $('map-hint').textContent = fixed
      ? '点地图、拖动橙色标记或输入 WGS84 坐标。选好后从此点画新路线；也可先应用并保持此点。蓝点始终表示上次真实 GPS 位置。'
      : virtualStart ? '首点为橙色虚拟起点，点地图添加后续点。新定位不会更改路线；蓝点仍是真实位置。'
      : '先到“选择虚拟起点”选任意位置，再点“从此点画跑步路线”新建路线；也可直接绘制或导入。';
    for (const id of ['fixed-latitude', 'fixed-longitude', 'apply-fixed-coordinates']) $(id).disabled = !fixedEditable();
    if (map && routeLayer) { if (fixed) map.removeLayer(routeLayer); else routeLayer.addTo(map); }
    renderFixedTarget(); renderVirtualStart();
  }
  function selectMode(mode) {
    if (starting || (state.running && (state.mode !== 'fixed' || mode !== 'fixed'))) return;
    if (uiMode === 'route' && mode === 'fixed') {
      clearTimeout(saveTimer);
      try {
        const plan = readPlan();
        if (bridge) call('savePlan', JSON.stringify(plan));
        else localStorage.setItem('route-lab-plan', JSON.stringify(plan));
      } catch (_) { /* An incomplete edit does not replace the last valid saved route. */ }
    }
    uiMode = mode;
    renderMode(); updateState(state);
    if (mode === 'fixed' && fixedTarget && map) map.setView([fixedTarget.latitude, fixedTarget.longitude], 17);
  }
  function markStarting(mode, target = null) {
    starting = true; pendingMode = mode; pendingFixedTarget = target;
    clearTimeout(saveTimer); clearTimeout(startTimeout);
    startTimeout = setTimeout(() => { starting = false; pendingMode = ''; pendingFixedTarget = null; updateState(state); notify('尚未确认定位输出，请检查权限和服务状态后重试。', true); }, 45000);
    updateState(state);
  }

  function distance(a, b) {
    const p = Math.PI / 180, dlat = (b[0] - a[0]) * p, dlon = (b[1] - a[1]) * p;
    const h = Math.sin(dlat / 2) ** 2 + Math.cos(a[0] * p) * Math.cos(b[0] * p) * Math.sin(dlon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));
  }
  let routeGeometryKey = '', routeGeometryCache = null, routeMetricsCache = null;
  function cacheRouteGeometry(signature, path) {
    const cumulative = [0];
    for (let i = 1; i < path.length; i++) cumulative.push(cumulative[i - 1] + distance(path[i - 1], path[i]));
    routeGeometryKey = signature; routeGeometryCache = path;
    routeMetricsCache = { path, cumulative, length: cumulative[cumulative.length - 1] };
    return path;
  }
  function coordinateAtDistance(path, cumulative, meters) {
    if (meters <= 0) return path[0];
    if (meters >= cumulative[cumulative.length - 1]) return path[path.length - 1];
    let low = 1, high = cumulative.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cumulative[middle] < meters) low = middle + 1; else high = middle;
    }
    if (cumulative[low] === meters) return path[low];
    const segment = cumulative[low] - cumulative[low - 1];
    return interpolateGeo(path[low - 1], path[low], (meters - cumulative[low - 1]) / segment);
  }
  function bearing(a, b) {
    const p = Math.PI / 180, lat1 = a[0] * p, lat2 = b[0] * p, dlon = (b[1] - a[1]) * p;
    const angle = Math.atan2(Math.sin(dlon) * Math.cos(lat2), Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dlon)) / p;
    return (angle % 360 + 360) % 360;
  }
  function interpolateGeo(a, b, fraction) {
    const d = distance(a, b), theta = bearing(a, b) * Math.PI / 180, angular = d * fraction / R, lat1 = a[0] * Math.PI / 180, lon1 = a[1] * Math.PI / 180;
    const lat = Math.asin(Math.max(-1, Math.min(1, Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta))));
    const lon = lon1 + Math.atan2(Math.sin(theta) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat));
    return [lat * 180 / Math.PI, ((lon * 180 / Math.PI + 540) % 360) - 180];
  }
  function offsetCoordinate(point, bearingDegrees, meters) {
    if (Math.abs(meters) < 1e-9) return point.slice();
    const p = Math.PI / 180, theta = bearingDegrees * p, angular = meters / R, lat1 = point[0] * p, lon1 = point[1] * p;
    const lat = Math.asin(Math.max(-1, Math.min(1, Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta))));
    const lon = lon1 + Math.atan2(Math.sin(theta) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat));
    return [lat / p, ((lon / p + 540) % 360) - 180];
  }
  function localMeters(origin, point) {
    const d = distance(origin, point), theta = bearing(origin, point) * Math.PI / 180;
    return [d * Math.sin(theta), d * Math.cos(theta)];
  }
  function fromLocalMeters(origin, east, north) {
    const d = Math.hypot(east, north);
    return d < 1e-9 ? origin.slice() : offsetCoordinate(origin, Math.atan2(east, north) * 180 / Math.PI, d);
  }
  function removeAdjacentDuplicates(source, preserveClosed = false) {
    const out = [];
    const hasClosingPoint = preserveClosed && source.length > 1 && distance(source[0], source[source.length - 1]) <= ROUTE_POINT_EPSILON_METERS;
    const end = hasClosingPoint ? source.length - 1 : source.length;
    for (let i = 0; i < end; i++) {
      const point = source[i];
      if (!out.length || distance(out[out.length - 1], point) > ROUTE_POINT_EPSILON_METERS) out.push(point.slice());
    }
    if (hasClosingPoint && out.length) {
      const first = out[0];
      while (out.length > 1 && distance(out[out.length - 1], first) <= ROUTE_POINT_EPSILON_METERS) out.pop();
      out.push(first.slice());
    }
    return out;
  }
  function routeLength(path) {
    let total = 0;
    for (let i = 1; i < path.length; i++) total += distance(path[i - 1], path[i]);
    return total;
  }
  function roundedPath(source, closed) {
    source = removeAdjacentDuplicates(source, closed);
    if (source.length < 3) return source.map(p => p.slice());
    const n = source.length, repeated = closed && distance(source[0], source[n - 1]) <= ROUTE_POINT_EPSILON_METERS, unique = repeated ? n - 1 : n;
    if (unique < 3) return source.map(p => p.slice());
    const corners = Array(unique).fill(null);
    for (let i = 0; i < unique; i++) {
      if (!closed && (i === 0 || i === unique - 1)) continue;
      const previous = i === 0 ? unique - 1 : i - 1, next = i === unique - 1 ? 0 : i + 1;
      const before = source[previous], vertex = source[i], after = source[next];
      const incoming = distance(before, vertex), outgoing = distance(vertex, after);
      if (incoming < 0.5 || outgoing < 0.5) continue;
      const turn = ((bearing(vertex, after) - bearing(before, vertex) + 540) % 360) - 180, absTurn = Math.abs(turn);
      if (absTurn < 7 || absTurn > 175) continue;
      const cut = Math.min(8 * Math.tan(absTurn * Math.PI / 360), Math.min(incoming, outgoing) * 0.45);
      if (!Number.isFinite(cut) || cut < 0.5) continue;
      corners[i] = { entry: interpolateGeo(before, vertex, (incoming - cut) / incoming), exit: interpolateGeo(vertex, after, cut / outgoing), cutIn: cut };
    }
    const out = [];
    if (closed) {
      out.push(source[0].slice());
      const seam = corners[0];
      if (!seam) {
        for (let i = 1; i < unique; i++) appendRoundedCorner(out, source[i], corners[i]);
        out.push(source[0].slice());
      } else {
        appendSeamCubic(out, source[0], seam, false);
        for (let i = 1; i < unique; i++) appendRoundedCorner(out, source[i], corners[i]);
        out.push(seam.entry.slice());
        appendSeamCubic(out, source[0], seam, true);
      }
    } else {
      out.push(source[0].slice());
      for (let i = 1; i < unique - 1; i++) appendRoundedCorner(out, source[i], corners[i]);
      out.push(source[unique - 1].slice());
    }
    return removeAdjacentDuplicates(out, closed);
  }
  function appendRoundedCorner(out, control, corner) {
    if (!corner) { out.push(control.slice()); return; }
    out.push(corner.entry.slice());
    const a = localMeters(control, corner.entry), b = localMeters(control, corner.exit);
    const entryLength = Math.hypot(a[0], a[1]), exitLength = Math.hypot(b[0], b[1]);
    if (entryLength < 1e-9 || exitLength < 1e-9) { out.push(corner.exit.slice()); return; }
    const inEast = -a[0] / entryLength, inNorth = -a[1] / entryLength;
    const outEast = b[0] / exitLength, outNorth = b[1] / exitLength;
    const turn = Math.acos(Math.max(-1, Math.min(1, inEast * outEast + inNorth * outNorth)));
    const tangentHalf = Math.tan(turn / 2);
    const radius = tangentHalf < 1e-9 ? Math.min(entryLength, exitLength) : Math.min(entryLength, exitLength) / tangentHalf;
    let handle = (4 / 3) * Math.tan(turn / 4) * radius;
    handle = Math.max(0.1, Math.min(handle, Math.min(entryLength, exitLength) * 0.60));
    const p0 = a, p1 = [a[0] + inEast * handle, a[1] + inNorth * handle];
    const p2 = [b[0] - outEast * handle, b[1] - outNorth * handle], p3 = b;
    appendCubicLocal(out, control, p0, p1, p2, p3, 1.0);
  }
  function appendSeamCubic(out, origin, seam, firstPiece) {
    const entry = localMeters(origin, seam.entry), exit = localMeters(origin, seam.exit);
    const entryLength = Math.hypot(entry[0], entry[1]), exitLength = Math.hypot(exit[0], exit[1]);
    const inEast = entryLength < 1e-9 ? 0 : -entry[0] / entryLength;
    const inNorth = entryLength < 1e-9 ? 1 : -entry[1] / entryLength;
    const outEast = exitLength < 1e-9 ? 0 : exit[0] / exitLength;
    const outNorth = exitLength < 1e-9 ? 1 : exit[1] / exitLength;
    let tangentEast = inEast + outEast, tangentNorth = inNorth + outNorth;
    let tangentLength = Math.hypot(tangentEast, tangentNorth);
    if (tangentLength < 1e-9) {
      tangentEast = outEast; tangentNorth = outNorth;
      tangentLength = Math.max(1e-9, Math.hypot(tangentEast, tangentNorth));
    }
    tangentEast /= tangentLength; tangentNorth /= tangentLength;
    const handle = Math.max(0.1, Math.min(seam.cutIn * 0.60, Math.min(entryLength, exitLength) * 0.60));
    const zero = [0, 0];
    if (firstPiece) {
      appendCubicLocal(out, origin, entry, [entry[0] + inEast * handle, entry[1] + inNorth * handle], [-tangentEast * handle, -tangentNorth * handle], zero, 0.5);
    } else {
      appendCubicLocal(out, origin, zero, [tangentEast * handle, tangentNorth * handle], [exit[0] - outEast * handle, exit[1] - outNorth * handle], exit, 0.5);
    }
  }
  function appendCubicLocal(out, origin, p0, p1, p2, p3, sampleMeters) {
    const span = Math.hypot(p0[0] - p1[0], p0[1] - p1[1])
      + Math.hypot(p1[0] - p2[0], p1[1] - p2[1])
      + Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
    const steps = Math.max(2, Math.min(128, Math.ceil(span / sampleMeters)));
    for (let i = 1; i <= steps; i++) {
      if (out.length >= 120000) throw new Error('平滑后的路线点过多');
      const t = i / steps, u = 1 - t;
      const east = u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0];
      const north = u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1];
      out.push(fromLocalMeters(origin, east, north));
    }
  }
  function applyRouteOffset(base, amplitude, closed) {
    if (amplitude <= 0 || base.length < 2) return base.map(p => p.slice());
    const cumulative = [0];
    for (let i = 1; i < base.length; i++) cumulative.push(cumulative[i - 1] + distance(base[i - 1], base[i]));
    const length = cumulative[cumulative.length - 1];
    if (!Number.isFinite(length) || length <= 0 || length > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    const steps = Math.max(1, Math.ceil(length / 5)), cycles = Math.max(1, Math.round(length / 75));
    function sample(along) {
      let low = 0, high = cumulative.length - 1;
      while (low < high) { const mid = (low + high) >>> 1; if (cumulative[mid] < along) low = mid + 1; else high = mid; }
      let end = low < cumulative.length && cumulative[low] === along ? low + 1 : low;
      end = Math.max(1, Math.min(base.length - 1, end));
      const segment = cumulative[end] - cumulative[end - 1], fraction = Math.max(0, Math.min(1, (along - cumulative[end - 1]) / segment));
      if (fraction <= 0) return { point: base[end - 1].slice(), bearing: bearing(base[end - 1], base[end]) };
      if (fraction >= 1) return { point: base[end].slice(), bearing: bearing(base[end - 1], base[end]) };
      const point = interpolateGeo(base[end - 1], base[end], fraction);
      return { point, bearing: bearing(point, base[end]) };
    }
    const out = [], capacity = steps + cumulative.length + 1;
    let uniformIndex = 0, vertexIndex = 0, alongPrevious = -Infinity, previous = null, total = 0;
    while (uniformIndex <= steps || vertexIndex < cumulative.length) {
      const uniform = uniformIndex <= steps ? length * uniformIndex / steps : Infinity;
      const vertex = vertexIndex < cumulative.length ? cumulative[vertexIndex] : Infinity;
      let along;
      if (Math.abs(uniform - vertex) <= ROUTE_POINT_EPSILON_METERS) {
        along = vertex; uniformIndex++; vertexIndex++;
      } else if (uniform < vertex) { along = uniform; uniformIndex++; }
      else { along = vertex; vertexIndex++; }
      if (along - alongPrevious <= ROUTE_POINT_EPSILON_METERS) continue;
      alongPrevious = along;
      const x = Math.max(0, Math.min(1, along / length)), center = sample(along);
      let wave = 0.65 * Math.sin(2 * Math.PI * cycles * x) + 0.25 * Math.sin(4 * Math.PI * cycles * x) + 0.10 * Math.sin(6 * Math.PI * cycles * x);
      if (!closed) wave *= Math.sin(Math.PI * x) ** 2;
      let point = (along <= ROUTE_POINT_EPSILON_METERS || length - along <= ROUTE_POINT_EPSILON_METERS)
        ? center.point.slice()
        : offsetCoordinate(center.point, center.bearing - 90, amplitude * wave);
      if (previous) {
        const segment = distance(previous, point);
        if (segment <= ROUTE_POINT_EPSILON_METERS) continue;
        total += segment;
        if (total > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
      }
      out.push(point); previous = point;
      if (out.length > capacity) throw new Error('路线几何采样无效');
    }
    return removeAdjacentDuplicates(out, closed);
  }
  function pathFor(plan) {
    const amplitude = Number(plan.routeOffsetMeters === undefined ? 2 : plan.routeOffsetMeters);
    const signature = JSON.stringify([plan.points, plan.closed, amplitude, plan.geometryMode || 'raw']);
    if (signature === routeGeometryKey && routeGeometryCache) return routeGeometryCache;
    let path = removeAdjacentDuplicates(plan.points.map(p => p.slice()), false);
    if (path.length < 2) return cacheRouteGeometry(signature, path);
    if (plan.closed && distance(path[0], path[path.length - 1]) > ROUTE_POINT_EPSILON_METERS) path.push(path[0].slice());
    const rawLength = routeLength(path);
    if (!Number.isFinite(rawLength) || rawLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    if (plan.geometryMode === 'effective') return cacheRouteGeometry(signature, path);
    const rounded = roundedPath(path, !!plan.closed), roundedLength = routeLength(rounded);
    if (!Number.isFinite(roundedLength) || roundedLength <= 0 || roundedLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    const effective = applyRouteOffset(rounded, amplitude, !!plan.closed), effectiveLength = routeLength(effective);
    if (!Number.isFinite(effectiveLength) || effectiveLength <= 0 || effectiveLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    return cacheRouteGeometry(signature, effective);
  }
  function pathLength(plan) { pathFor(plan); return routeMetricsCache.length; }
  function normalized(input) {
    if (!Array.isArray(input) || input.length > 5000) throw new Error('路线最多支持 5000 个点');
    return input.map(p => {
      if (!Array.isArray(p) || p.length !== 2 || p.some(v => v === null || v === undefined || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === ''))) throw new Error('每个点应为“纬度,经度”');
      const lat = Number(p[0]), lon = Number(p[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) throw new Error('纬度需在 -85 至 85，经度需在 -180 至 180 之间');
      return [lat, lon];
    });
  }
  function readPlan(allowDraft = false) {
    const match = /^(\d{1,2}):([0-5]\d)$/.exec($('pace').value.trim());
    if (!match) throw new Error('配速请使用“分:秒”，例如 6:00');
    const paceSeconds = Number(match[1]) * 60 + Number(match[2]), laps = Number($('laps').value);
    const paceVariationPercent = Number($('pace-variation').value);
    const routeOffsetMeters = Number($('route-offset').value);
    const delayInput = $('start-delay').value.trim(), startDelaySeconds = Number(delayInput);
    if (!delayInput || !Number.isInteger(startDelaySeconds) || startDelaySeconds < 0 || startDelaySeconds > 300) throw new Error('起跑延迟需为 0–300 的整数秒');
    if (paceSeconds < 120 || paceSeconds > 1800) throw new Error('配速范围为 2:00–30:00 / 公里');
    if (!Number.isInteger(laps) || laps < 1 || laps > 100) throw new Error('圈数范围为 1–100');
    if (!Number.isInteger(paceVariationPercent) || paceVariationPercent < 0 || paceVariationPercent > 20) throw new Error('配速波动范围为 0%–20%');
    if (!Number.isInteger(routeOffsetMeters) || routeOffsetMeters < 0 || routeOffsetMeters > 5) throw new Error('路线偏移范围为 0–5 米');
    const plan = { points: normalized(points), closed: $('closed').checked, paceSeconds, laps, paceVariationPercent, startDelaySeconds, routeOffsetMeters, geometryMode };
    if (geometryMode === 'effective') plan.sourceOffsetMeters = sourceOffsetMeters;
    if (!plan.closed && laps !== 1) throw new Error('多圈运行需要开启闭合路线');
    if (allowDraft) return plan;
    if (plan.points.length < 2) throw new Error('请在地图上添加至少两个路线点');
    const length = pathLength(plan);
    if (length < 20 || length > 200000) throw new Error('单圈路线需在 20 米至 200 公里之间');
    return plan;
  }
  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(value / 3600), minutes = Math.floor(value / 60) % 60, secs = value % 60;
    return (hours ? hours + ':' : '') + String(minutes).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }
  function paceText(seconds) {
    const value = Math.max(0, Math.round(seconds));
    return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');
  }
  function notify(text, error = false) {
    $('message').textContent = String(text || '');
    $('message').classList.toggle('info', !error);
    $('message').hidden = !text;
  }
  function openDialog(id) {
    const dialog = $(id);
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  }
  function closeDialog(id) { if (typeof $(id).close === 'function') $(id).close(); else $(id).removeAttribute('open'); }
  function call(name, ...args) {
    if (!bridge || typeof bridge[name] !== 'function') { notify('此操作需在安卓 App 中使用。', true); return; }
    try { return bridge[name](...args); } catch (e) { notify(e.message || '操作未完成', true); }
  }
  function editable() { return uiMode === 'route' && (!state.running || state.mode === 'fixed') && !starting; }
  function paintTileStatus(text, failed = false) {
    $('tile-status').textContent = text;
    $('tile-status').classList.toggle('failed', failed);
  }
  function nextMapSource() {
    if (triedSources.size >= sources.length) {
      clearTimeout(tileTimer);
      paintTileStatus('道路加载失败 · 请检查网络后重试／换地图', true);
      return;
    }
    for (let n = 1; n <= sources.length; n++) {
      const next = (sourceIndex + n) % sources.length;
      if (!triedSources.has(next)) { selectMapSource(next); return; }
    }
  }
  function checkTileTimeout(attempt) {
    if (attempt !== mapAttempt) return;
    if (sourceLoads === 0) nextMapSource();
  }
  function selectMapSource(index, reset = false) {
    if (!map) return;
    if (reset) triedSources = new Set();
    sourceIndex = index; triedSources.add(index);
    const source = sources[index], attempt = ++mapAttempt;
    sourceLoads = 0; sourceFailures = 0;
    clearTimeout(tileTimer);
    if (tileLayer) map.removeLayer(tileLayer);
    const url = bridge ? 'https://appassets.androidplatform.net/tiles/' + source.id + '/{z}/{x}/{y}.png' : source.url;
    tileLayer = L.tileLayer(url, { maxZoom: 19, maxNativeZoom: source.maxZoom, minZoom: 3, updateWhenIdle: true, keepBuffer: 1, attribution: source.attribution });
    loadingLabel = source.label + '加载中…';
    paintTileStatus(loadingLabel);
    tileLayer.on('loading', () => {
      if (attempt !== mapAttempt) return;
      sourceLoads = 0; sourceFailures = 0;
      paintTileStatus(source.label + '加载中…');
      clearTimeout(tileTimer);
      tileTimer = setTimeout(() => checkTileTimeout(attempt), 12000);
    });
    tileLayer.on('tileload', () => {
      if (attempt !== mapAttempt) return;
      sourceLoads++; lastTileProgress = Date.now();
      clearTimeout(tileTimer);
      paintTileStatus(source.label + '已加载 · WGS84');
    });
    tileLayer.on('tileerror', () => {
      if (attempt !== mapAttempt) return;
      sourceFailures++;
      if (!sourceLoads && sourceFailures >= 2) nextMapSource();
      else if (sourceLoads) paintTileStatus(source.label + '部分区域未加载 · 可点重试', true);
    });
    tileLayer.addTo(map);
    if (attempt === mapAttempt) tileTimer = setTimeout(() => checkTileTimeout(attempt), 12000);
  }
  function realPositionFresh() {
    if (!realPosition) return false;
    const age = Date.now() - realPosition.timestamp;
    return age >= -1000 && age < 120000;
  }
  function updateStartPositionButton() {
    $('set-start-real').disabled = !editable() || !!state.running || points.length < 2 || !realPositionFresh() || !!state.locating;
    $('set-start-real').title = !realPositionFresh() ? '请先定位，使用两分钟内取得的真实位置' : '只替换第一个路线点，其余点保持原坐标';
  }
  function renderRealPosition(recenter = false) {
    updateStartPositionButton();
    if (!realPosition) {
      $('location-status').textContent = state.locating ? '定位中…' : '尚未定位';
      $('location-accuracy').textContent = state.locating ? '正在请求精确定位，最长约 30 秒' : '点击“定位”获取当前位置';
      return;
    }
    const p = [realPosition.latitude, realPosition.longitude];
    const age = Math.max(0, (Date.now() - (realPosition.timestamp || Date.now())) / 1000);
    const ageText = age < 10 ? '刚刚更新' : age < 60 ? Math.floor(age) + ' 秒前' : Math.floor(age / 60) + ' 分钟前';
    $('real-coordinates').textContent = '纬度 ' + p[0].toFixed(6) + '　经度 ' + p[1].toFixed(6);
    $('location-status').textContent = state.locating ? '正在更新…' : state.running ? '上次真实位置' : age >= 120 ? '上次定位' : '已定位';
    const precision = Number.isFinite(realPosition.accuracy) ? '精度 ±' + Math.round(realPosition.accuracy) + ' 米' : '精度未知';
    $('location-accuracy').textContent = precision + ' · ' + ageText + ' · WGS84';
    $('center-real').disabled = !map;
    if (map) {
      if (!realMarker) realMarker = L.marker(p, { icon: L.divIcon({ className: 'real-point', iconSize: [13, 13], iconAnchor: [6, 6] }) }).bindTooltip('真实位置 · 点击“回到蓝点”居中').addTo(map);
      else realMarker.setLatLng(p);
      if (Number.isFinite(realPosition.accuracy) && realPosition.accuracy > 0) {
        if (!accuracyCircle) accuracyCircle = L.circle(p, { radius: Math.min(5000, realPosition.accuracy), color: '#377ee7', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
        else accuracyCircle.setLatLng(p).setRadius(Math.min(5000, realPosition.accuracy));
      }
      if (recenter) {
        map.setView(p, 17);
        $('map-label').textContent = '蓝点：真实位置 · WGS84';
      }
    }
  }
  function acceptRealPosition(value, recenter = false) {
    const p = normalized([[value.latitude, value.longitude]])[0];
    const timestamp = value.timestamp === undefined ? Date.now() : Number(value.timestamp);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > Date.now() + 1000) throw new Error('真实位置的时间无效，请重新定位');
    if (realPosition && timestamp < realPosition.timestamp) return;
    realPosition = { latitude: p[0], longitude: p[1], accuracy: Number.isFinite(value.accuracy) && value.accuracy >= 0 ? value.accuracy : null, timestamp };
    renderRealPosition(recenter);
  }

  function setRouteStartToReal() {
    if (!editable() || state.running) return;
    if (!realPosition) return notify('请先点“定位”取得真实位置。', true);
    if (!realPositionFresh() || state.locating) return notify('请等待定位完成，使用两分钟内取得的真实位置。', true);
    if (points.length < 2) return notify('请先绘制或导入一条至少两个点的路线。', true);
    const previous = points, previousMode = geometryMode, previousSource = sourceOffsetMeters;
    clearEffectiveGeometry(); points = points.map(p => p.slice());
    points[0] = [realPosition.latitude, realPosition.longitude];
    try { readPlan(); }
    catch (e) { points = previous; geometryMode = previousMode; sourceOffsetMeters = previousSource; return notify('真实位置不能作为有效起点：' + e.message, true); }
    updatePlan(true, false); drawRoute(true);
    $('map-label').textContent = '路线首点已设为真实位置';
    notify('仅路线首点已替换为真实位置，其余路线点未移动；请检查路线后再开始。');
  }

  function drawRoute(fit = false) {
    if (!map || !routeLayer) return;
    routeLayer.clearLayers();
    let path = [];
    try { path = pathFor({ points, closed: $('closed').checked, routeOffsetMeters: Number($('route-offset').value), geometryMode }); }
    catch (_) { /* updatePlan reports invalid/oversized geometry; keep the map responsive. */ }
    if (path.length > 1) L.polyline(path, { color: '#087f75', weight: 4, opacity: 0.95 }).addTo(routeLayer);
    // Large GPX files stay fast: the line retains all points, labels are sampled.
    const every = Math.max(1, Math.ceil(points.length / 70));
    points.forEach((p, i) => {
      if (i % every !== 0 && i !== points.length - 1) return;
      const label = document.createElement('span');
      const start = i === 0 && !!virtualStart;
      label.className = start ? 'waypoint virtual-waypoint' : 'waypoint'; label.textContent = start ? '起' : String(i + 1);
      L.marker(p, { icon: L.divIcon({ html: label, className: '', iconSize: [23, 23], iconAnchor: [11, 11] }), keyboard: false }).addTo(routeLayer);
    });
    if (fit && points.length > 1) map.fitBounds(L.latLngBounds(points), { padding: [32, 32], maxZoom: 17 });
  }
  function updatePlan(save = true, redraw = true) {
    if (starting) for (const id of editIds) $(id).disabled = true;
    if (save) { clearTimeout(saveTimer); persistDraft(); }
    renderVirtualStart();
    const delay = $('start-delay').value.trim();
    const validDelay = delay !== '' && Number.isInteger(Number(delay)) && Number(delay) >= 0 && Number(delay) <= 300;
    $('planned-delay').textContent = validDelay ? (Number(delay) === 0 ? '无起跑延迟，立即开始；跑动用时不含暂停。' : '另加起跑延迟 ' + Number(delay) + ' 秒，不计入跑动用时。') : '起跑延迟需为 0–300 的整数秒。';
    if (!starting && uiMode === 'route') $('start').textContent = '开始跑步（延迟' + (validDelay ? Number(delay) : '—') + '秒）';
    $('point-count').textContent = points.length + ' 个途经点';
    const variation = Number($('pace-variation').value);
    $('variation-value').textContent = variation === 0 ? '匀速 · 按目标平均配速' : '±' + variation + '% · 平滑波动，平均配速不变';
    const routeOffset = Number($('route-offset').value);
    $('route-offset').disabled = !editable() || geometryMode === 'effective';
    $('route-offset-value').textContent = geometryMode === 'effective'
      ? '已导入有效轨迹 · 原偏移 ±' + sourceOffsetMeters + ' 米；修改路线后可重新设置'
      : routeOffset === 0 ? '自动圆角转弯 · 不增加侧向偏移' : '自动圆角转弯 · 最大偏移约 ±' + routeOffset + ' 米';
    let valid = false;
    try {
      const plan = readPlan(), total = pathLength(plan) * plan.laps;
      $('planned-distance').replaceChildren(document.createTextNode((total / 1000).toFixed(2) + ' '), Object.assign(document.createElement('small'), { textContent: 'km' }));
      $('planned-duration').textContent = formatTime(total * plan.paceSeconds / 1000);
      if (!state.running) $('action-hint').textContent = '停止或完成路线后，移除模拟定位。';
      valid = true;
      if (save) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          if (!state.running || state.mode === 'fixed') {
            if (bridge) call('savePlan', JSON.stringify(plan));
            else { try { localStorage.setItem('route-lab-plan', JSON.stringify(plan)); } catch (_) {} }
          }
        }, 300);
      }
    } catch (e) {
      $('planned-distance').replaceChildren(document.createTextNode('—'));
      $('planned-duration').textContent = '—';
      if (editable()) $('action-hint').textContent = e.message;
      if (save && points.length < 2 && (!state.running || state.mode === 'fixed')) {
        if (bridge) call('savePlan', JSON.stringify({ points: [] }));
        else { try { localStorage.removeItem('route-lab-plan'); } catch (_) {} }
      }
    }
    const fixed = uiMode === 'fixed';
    const hasFixedInputs = $('fixed-latitude').value.trim() !== '' && $('fixed-longitude').value.trim() !== '';
    $('start').disabled = fixed
      ? !hasFixedInputs || !fixedEditable() || (!!state.running && !fixedInputDirty && samePosition(fixedTarget, state))
      : !valid || !editable();
    if (fixed && !state.running) $('action-hint').textContent = starting ? '正在请求定位输出，请完成系统权限提示。' : '选好目标后应用；点停止可移除模拟定位。';
    $('undo').disabled = !editable() || !points.length;
    $('clear').disabled = !editable() || !points.length;
    updateStartPositionButton();
    $('export').disabled = !valid;
    if (redraw) drawRoute();
  }
  function storedInteger(value, fallback, minimum, maximum, label) {
    if (value === undefined) return fallback;
    if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) throw new Error('保存的' + label + '无效');
    const number = Number(value);
    if (!Number.isInteger(number) || number < minimum || number > maximum) throw new Error('保存的' + label + '无效');
    return number;
  }
  function applyPlan(plan, fit = true, draft = null) {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('保存的路线无效');
    const variation = storedInteger(plan.paceVariationPercent, 8, 0, 20, '配速波动幅度');
    const delay = storedInteger(plan.startDelaySeconds, 6, 0, 300, '起跑延迟');
    const routeOffset = storedInteger(plan.routeOffsetMeters, 2, 0, 5, '路线偏移');
    const pace = storedInteger(plan.paceSeconds, 360, 120, 1800, '配速');
    const laps = storedInteger(plan.laps, 1, 1, 100, '圈数');
    if (plan.closed !== undefined && typeof plan.closed !== 'boolean') throw new Error('保存的闭合路线设置无效');
    const closed = plan.closed !== false;
    if (!closed && laps !== 1) throw new Error('多圈运行需要开启闭合路线');
    const nextMode = plan.geometryMode === undefined ? 'raw' : plan.geometryMode;
    if (nextMode !== 'raw' && nextMode !== 'effective') throw new Error('保存的路线几何类型无效');
    const nextSourceOffset = nextMode === 'effective' ? (plan.sourceOffsetMeters === undefined ? routeOffset : plan.sourceOffsetMeters) : null;
    if (nextMode === 'effective') effectiveMetadata({ kind:'effective', version:1, closed, sourceOffsetMeters:nextSourceOffset });
    const nextPoints = normalized(plan.points === undefined ? [] : plan.points);
    if (nextMode === 'effective' && closed && (nextPoints.length < 2 || distance(nextPoints[0], nextPoints[nextPoints.length - 1]) > ROUTE_POINT_EPSILON_METERS)) throw new Error('闭合有效轨迹缺少闭合点');
    let nextVirtualStart = null;
    if (draft) {
      if (draft.planningRoute !== undefined && typeof draft.planningRoute !== 'boolean') throw new Error('保存的路线草稿状态无效');
      if (draft.virtualStart !== undefined && draft.virtualStart !== null) {
        const p = normalized([[draft.virtualStart.latitude, draft.virtualStart.longitude]])[0];
        nextVirtualStart = { latitude:p[0], longitude:p[1] };
        if (!nextPoints.length || !samePosition(nextVirtualStart, { latitude:nextPoints[0][0], longitude:nextPoints[0][1] })) throw new Error('保存的虚拟起点与路线不一致');
      }
    }
    // Commit only after the complete plan and draft metadata have passed validation.
    points = nextPoints; geometryMode = nextMode; sourceOffsetMeters = nextSourceOffset;
    virtualStart = nextVirtualStart; planningRoute = !!(draft && draft.planningRoute);
    $('closed').checked = closed;
    $('pace').value = paceText(pace);
    $('laps').value = String(laps);
    $('pace-variation').value = String(variation);
    $('route-offset').value = String(routeOffset);
    $('start-delay').value = String(delay);
    updatePlan(false);
    if (fit) drawRoute(true);
  }
  function renderProbe() {
    const active = !!state.probeActive, running = !!state.running;
    $('probe-status').textContent = active ? '监听中 · ' + (Number(state.probeCount) || 0) + ' 次回调' : running ? '模拟运行中 · 未监听' : '模拟未运行';
    $('probe-start').disabled = !running || active || starting;
    $('probe-stop').disabled = !active;
    const value = state.probeLocation;
    if (!value) {
      $('probe-result').textContent = active ? '监听已启动，等待 GPS／网络位置回调…' : '启动模拟后开始回读；这里只观察 Android 回调，不改变定位输出。';
      return;
    }
    const accuracy = value.accuracy === null || value.accuracy === undefined || !Number.isFinite(Number(value.accuracy)) ? '精度未知' : '精度 ±' + Math.round(Number(value.accuracy)) + ' 米';
    const speed = value.speedMps === null || value.speedMps === undefined || !Number.isFinite(Number(value.speedMps)) ? '速度未知' : '速度 ' + Number(value.speedMps).toFixed(2) + ' 米/秒';
    $('probe-result').textContent = '提供者 ' + String(value.provider || 'unknown') + ' · 系统标记：' + (value.mock === true ? '模拟位置' : value.mock === false ? '非模拟位置' : '未知') + '\n纬度 ' + Number(value.latitude).toFixed(6) + '　经度 ' + Number(value.longitude).toFixed(6) + '\n' + accuracy + ' · ' + speed;
  }

  function updateState(next) {
    state = next || {};
    const active = !!state.running, fixedRun = state.mode === 'fixed';
    if (active && fixedRun) {
      if (!planningRoute) uiMode = 'fixed';
      if (!fixedTarget && Number.isFinite(state.latitude) && Number.isFinite(state.longitude)) setFixedTarget(state, false);
    }
    if (state.realLocation) {
      const signature = JSON.stringify(state.realLocation);
      if (signature !== realSignature) {
        realSignature = signature;
        acceptRealPosition(state.realLocation, requestCenter || (!realPosition && !fixedTarget));
        requestCenter = false;
      }
    }
    if (starting && active && (state.mode || 'route') === pendingMode && (!pendingFixedTarget || samePosition(pendingFixedTarget, state))) {
      starting = false; pendingMode = ''; pendingFixedTarget = null; clearTimeout(startTimeout);
    }
    if (state.error && state.error !== lastError) {
      starting = false; pendingMode = ''; pendingFixedTarget = null; clearTimeout(startTimeout);
      notify(state.error, true); lastError = state.error;
    }
    if (!state.error) lastError = '';
    renderRealPosition();
    const fixed = uiMode === 'fixed';
    const waiting = active && !fixedRun && !!state.waiting;
    const countdown = Math.max(0, Number(state.countdownSeconds) || 0);
    $('start').hidden = active && !fixedRun;
    $('start').textContent = starting ? (pendingMode === 'route' ? '正在开始跑步…' : '正在应用…') : fixed ? (active ? '更新模拟位置' : '应用模拟位置') : '开始跑步（延迟' + $('start-delay').value + '秒）';
    $('run-actions').hidden = !active;
    $('run-actions').classList.toggle('fixed-actions', fixedRun);
    $('pause').hidden = fixedRun;
    $('pause').textContent = state.paused ? '继续' : '暂停';
    $('authorization').classList.toggle('ready', !!state.mockAllowed);
    $('auth-text').textContent = bridge ? (state.mockAllowed ? '模拟定位已授权 · 可选择位置或路线' : '尚未选择模拟定位应用 · 点击设置') : '浏览器预览 · 安卓端可输出系统定位';
    for (const id of editIds) $(id).disabled = !editable();
    if (fixed) for (const id of ['sample', 'import', 'coordinates', 'closed', 'pace', 'laps', 'pace-variation', 'route-offset', 'start-delay', 'set-start-real', 'pace-faster', 'pace-slower']) $(id).disabled = true;
    $('locate').disabled = active || starting || !!state.locating;
    $('locate').textContent = state.locating ? '定位中…' : '◎ 定位';
    if ((!active || fixedRun) && movingMarker && map) { map.removeLayer(movingMarker); movingMarker = null; }
    $('running-card').hidden = !state.runId;
    $('distance-metric').hidden = fixedRun; $('progress').hidden = fixedRun; $('run-pace').hidden = fixedRun;
    $('run-time-label').textContent = fixedRun ? '定点保持时间' : '有效跑动时间';
    $('run-countdown').hidden = !waiting;
    $('run-countdown').textContent = waiting ? (state.paused ? '起跑倒计时已暂停 · 剩余 ' : '起跑倒计时 ') + Math.ceil(countdown) + ' 秒 · 保持起点' : '';
    if (state.runId) {
      $('running-title').textContent = active ? (fixedRun ? '正在保持模拟位置' : waiting ? (state.paused ? '起跑等待已暂停' : '等待起跑') : state.paused ? '定位输出已暂停' : '正在模拟定位') : (state.finished ? '路线已完成' : '定位输出已停止');
      $('run-badge').textContent = active ? (fixedRun ? '定点模拟' : waiting ? (state.paused ? '倒计时暂停' : '等待起跑') : state.paused ? '保持位置' : '运行中') : '已结束';
      $('run-badge').classList.toggle('live', active);
      $('run-distance').textContent = ((waiting ? 0 : state.distanceMeters || 0) / 1000).toFixed(2);
      $('run-time').textContent = formatTime(waiting ? 0 : state.elapsedSeconds);
      const target = Number(state.paceSeconds) || 360;
      const instant = waiting ? (state.paused ? '等待起跑（已暂停）' : '等待起跑') : active && !state.paused && Number(state.speedMps) > 0 ? paceText(1000 / state.speedMps) + ' / 公里' : active && state.paused ? '暂停' : active ? '准备跑动' : '已停止';
      $('run-pace').textContent = '即时配速 ' + instant + ' · 目标 ' + paceText(target) + ' / 公里';
      $('run-average').textContent = waiting ? '保持虚拟起点 · 起跑延迟不计入时间、距离或平均配速' : fixedRun ? (active ? '速度 0 米/秒 · 保持位置，约每秒输出一次' : '定点输出已停止') : state.distanceMeters > 0 && state.elapsedSeconds > 0
        ? '已跑平均 ' + paceText(state.elapsedSeconds * 1000 / state.distanceMeters) + ' / 公里 · 波动 ±' + (Number(state.paceVariationPercent) || 0) + '%'
        : '等待运行数据 · 波动 ±' + (Number(state.paceVariationPercent) || 0) + '%';
      $('progress').value = !waiting && state.totalMeters > 0 ? Math.min(1, state.distanceMeters / state.totalMeters) : 0;
      if (Number.isFinite(state.latitude) && Number.isFinite(state.longitude)) {
        const p = [state.latitude, state.longitude];
        $('current-coordinates').textContent = (fixedRun ? '已输出 WGS84  ' : 'WGS84  ') + p[0].toFixed(6) + ', ' + p[1].toFixed(6);
        if (map && active && !fixedRun) {
          if (!movingMarker) movingMarker = L.marker(p, { icon: L.divIcon({ className: 'moving-point', iconSize: [19, 19], iconAnchor: [9, 9] }), keyboard: false }).addTo(map);
          else movingMarker.setLatLng(p);
        }
      }
    }
    if (state.notice && state.notice !== lastNotice) {
      if (!state.error) notify(state.notice);
      lastNotice = state.notice;
    }
    if (active) $('action-hint').textContent = fixedRun ? (uiMode === 'route' ? '正在保持虚拟起点，可继续画路线并调整配速与延迟；点开始跑步后交接。' : '换点后点更新才生效；点停止可移除模拟定位。') : waiting ? '倒计时期间保持起点；暂停会冻结倒计时，停止可取消。' : state.paused ? '暂停保持当前位置；点停止才能结束。' : '切换应用后继续运行，可在通知栏停止。';
    renderMode(); updatePlan(false, false); renderProbe();
  }
  function makePreviewProfile(plan) {
    const totalMeters = pathLength(plan) * plan.laps, averageSpeed = 1000 / plan.paceSeconds;
    const totalSeconds = totalMeters / averageSpeed, amplitude = plan.paceVariationPercent / 100;
    const cycles = Math.max(1, Math.round(totalSeconds / 90));
    const weights = [0.55, 0.30, 0.15];
    const phases = weights.map(() => Math.random() * Math.PI * 2);
    function paceRatio(x) {
      let wave = 0;
      for (let i = 0; i < weights.length; i++) wave += weights[i] * Math.sin(Math.PI * 2 * (cycles + i) * x + phases[i]);
      return 1 + amplitude * wave;
    }
    function timeFractionAt(x) {
      let integral = 0;
      for (let i = 0; i < weights.length; i++) {
        const omega = Math.PI * 2 * (cycles + i);
        integral += weights[i] * (Math.cos(phases[i]) - Math.cos(omega * x + phases[i])) / omega;
      }
      return x + amplitude * integral;
    }
    return {
      totalSeconds,
      distanceAt(seconds) {
        const t = Math.max(0, Math.min(totalSeconds, seconds));
        if (t === 0) return 0;
        if (t >= totalSeconds) return totalMeters;
        if (amplitude === 0) return averageSpeed * t;
        let low = 0, high = 1;
        const fraction = t / totalSeconds;
        for (let n = 0; n < 44; n++) {
          const middle = (low + high) / 2;
          if (timeFractionAt(middle) < fraction) low = middle; else high = middle;
        }
        return totalMeters * (low + high) / 2;
      },
      speedAt(seconds) { return averageSpeed / paceRatio(this.distanceAt(seconds) / totalMeters); }
    };
  }

  function previewTick() {
    if (previewState.running && previewState.mode === 'fixed') {
      previewState.elapsedSeconds = Math.max(0, (performance.now() - previewStart) / 1000);
      return previewState;
    }
    if (!previewState.running || !previewPlan || !previewProfile) return previewState;
    const now = previewState.paused ? previewPausedAt : performance.now();
    const effectiveSeconds = Math.max(0, (now - previewStart - previewPauseMs) / 1000);
    const delay = previewPlan.startDelaySeconds;
    const countdownSeconds = Math.max(0, delay - effectiveSeconds), waiting = effectiveSeconds < delay;
    const seconds = Math.max(0, effectiveSeconds - delay);
    pathFor(previewPlan);
    const { path, cumulative, length } = routeMetricsCache, total = length * previewPlan.laps;
    const meters = previewProfile.distanceAt(seconds);
    const remaining = meters >= total ? length : meters % length;
    const coordinate = coordinateAtDistance(path, cumulative, remaining);
    const complete = seconds >= previewProfile.totalSeconds;
    Object.assign(previewState, { waiting, countdownSeconds, distanceMeters: meters, elapsedSeconds: Math.min(seconds, previewProfile.totalSeconds), totalMeters: total, latitude: coordinate[0], longitude: coordinate[1], speedMps: waiting || previewState.paused || complete || seconds === 0 ? 0 : previewProfile.speedAt(seconds) });
    if (complete) Object.assign(previewState, { running: false, paused: false, finished: true, notice: '浏览器路线预览已完成，没有输出系统定位' });
    return previewState;
  }
  function poll() {
    try { updateState(bridge ? JSON.parse(bridge.getState()) : previewTick()); }
    catch (e) { notify('暂未取得定位服务状态：' + e.message, true); }
  }

  if (window.L) {
    map = L.map('map', { zoomControl: false, attributionControl: true }).setView([39.9928, 116.389], 16);
    L.control.zoom({ position: 'topright' }).addTo(map);
    $('retry-map').addEventListener('click', () => selectMapSource(sourceIndex, true));
    $('switch-map').addEventListener('click', () => selectMapSource((sourceIndex + 1) % sources.length, true));
    selectMapSource(0, true);
    routeLayer = L.layerGroup().addTo(map);
    map.on('click', event => {
      if (uiMode === 'fixed') {
        if (!fixedEditable()) return;
        try { setFixedTarget({ latitude: event.latlng.lat, longitude: event.latlng.wrap().lng }); }
        catch (e) { notify(e.message, true); }
        return;
      }
      if (!editable()) return;
      if (points.length >= 5000) return notify('路线最多支持 5000 个点', true);
      try { const next = normalized([[event.latlng.lat, event.latlng.wrap().lng]])[0]; clearEffectiveGeometry(); points.push(next); updatePlan(); }
      catch (e) { notify(e.message, true); }
    });
    map.on('dragend', () => { $('map-label').textContent = 'WGS84 · 手动选点'; });
  } else {
    $('map-hint').textContent = '地图控件未加载，请使用坐标输入或 GPX 导入。';
  }
  $('preview-note').hidden = !!bridge;
  try {
    const initial = bridge ? JSON.parse(bridge.getState()) : {};
    const saved = bridge ? initial.savedPlan : JSON.parse(localStorage.getItem('route-lab-plan') || 'null');
    if (saved) { applyPlan(saved); $('map-label').textContent = 'WGS84 · 已保存路线'; }
    try {
      const draft = JSON.parse(localStorage.getItem('route-lab-draft') || 'null');
      if (draft && draft.plan && (!initial.running || initial.mode === 'fixed')) {
        applyPlan(draft.plan, true, draft);
        if (points.length === 1 && map) map.setView(points[0], 17);
        $('map-label').textContent = 'WGS84 · 已恢复路线草稿';
      }
    } catch (_) { /* Ignore invalid local drafts; keep the saved route available. */ }
    try {
      const fixed = bridge ? initial.savedFixedPosition : JSON.parse(localStorage.getItem('route-lab-fixed') || 'null');
      if (fixed) setFixedTarget(fixed, false);
    } catch (_) { notify('上次保存的定点坐标无效，请重新选点。', true); }
    updateState(initial);
  } catch (e) { notify('未能恢复路线，可重新选点。', true); }

  $('mode-route').addEventListener('click', () => selectMode('route'));
  $('mode-fixed').addEventListener('click', () => selectMode('fixed'));
  $('select-virtual-start').addEventListener('click', () => selectMode('fixed'));
  $('draw-from-fixed').addEventListener('click', newRouteFromFixed);
  $('center-virtual').addEventListener('click', () => { if (virtualStart && map) map.setView([virtualStart.latitude, virtualStart.longitude], 17); });
  for (const id of ['fixed-latitude', 'fixed-longitude']) $(id).addEventListener('input', () => {
    if (!fixedEditable()) return;
    fixedInputDirty = true; renderFixedTarget(); updatePlan(false, false);
  });
  $('apply-fixed-coordinates').addEventListener('click', () => {
    if (!fixedEditable()) return;
    try { commitFixedInputs(true); notify('已选中此坐标，点应用／更新模拟位置后生效。'); }
    catch (e) { notify(e.message, true); }
  });
  $('center-fixed').addEventListener('click', () => {
    if (fixedTarget && map) map.setView([fixedTarget.latitude, fixedTarget.longitude], 17);
  });
  $('setup').addEventListener('click', () => openDialog('setup-dialog'));
  $('authorization').addEventListener('click', () => openDialog('setup-dialog'));
  $('close-setup').addEventListener('click', () => closeDialog('setup-dialog'));
  $('developer-settings').addEventListener('click', () => call('openMockSettings'));
  $('location-settings').addEventListener('click', () => call('openLocationSettings'));
  $('locate').addEventListener('click', () => { if (state.running || starting || state.locating) return; requestCenter = true; call('requestLocation'); });
  $('probe-start').addEventListener('click', () => {
    if (!state.running) return notify('请先在本 App 启动定点或路线模拟。', true);
    if (!bridge) return notify('系统定位回读只在 Android App 内可用。', true);
    call('startLocationProbe');
  });
  $('probe-stop').addEventListener('click', () => { if (bridge) call('stopLocationProbe'); });
  $('center-real').addEventListener('click', () => renderRealPosition(true));
  $('set-start-real').addEventListener('click', setRouteStartToReal);
  $('undo').addEventListener('click', () => { if (editable()) { clearEffectiveGeometry(); points.pop(); updatePlan(); } });
  $('clear').addEventListener('click', () => { if (editable()) { clearEffectiveGeometry(); points = []; updatePlan(); notify('路线已清空'); } });
  $('sample').addEventListener('click', () => {
    if (!editable()) return;
    const center = map ? map.getCenter() : { lat: 39.9928, lng: 116.389 };
    clearEffectiveGeometry(); points = Array.from({ length: 24 }, (_, i) => {
      const angle = i * Math.PI * 2 / 24;
      return [center.lat + Math.sin(angle) * 0.0012, center.lng + Math.cos(angle) * 0.0018];
    });
    $('closed').checked = true;
    $('map-label').textContent = '示例环线 · 请检查位置';
    updatePlan(); drawRoute(true); notify('已在当前地图中心生成示例环线，请检查位置后再开始。');
  });
  for (const id of ['closed', 'pace', 'laps', 'pace-variation', 'route-offset', 'start-delay']) $(id).addEventListener('input', () => {
    if (!editable() || (id === 'route-offset' && geometryMode === 'effective')) return;
    if (id === 'closed' || id === 'route-offset') clearEffectiveGeometry();
    updatePlan(true, id === 'closed' || id === 'route-offset');
  });
  function changePace(delta) {
    const match = /^(\d{1,2}):([0-5]\d)$/.exec($('pace').value.trim());
    const current = match ? Number(match[1]) * 60 + Number(match[2]) : 360;
    $('pace').value = paceText(Math.max(120, Math.min(1800, current + delta)));
    updatePlan(true, false);
  }
  $('pace-faster').addEventListener('click', () => changePace(-15));
  $('pace-slower').addEventListener('click', () => changePace(15));
  $('coordinates').addEventListener('click', () => {
    $('coordinate-input').value = points.map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join('\n');
    $('coordinate-error').textContent = ''; openDialog('coordinates-dialog');
  });
  $('close-coordinates').addEventListener('click', () => closeDialog('coordinates-dialog'));
  $('apply-coordinates').addEventListener('click', () => {
    if (!editable()) { $('coordinate-error').textContent = '请停止运行后再修改路线'; return; }
    try {
      const rows = $('coordinate-input').value.trim().split(/\r?\n/).filter(row => row.trim());
      if (rows.length < 2) throw new Error('请至少输入两个点');
      const next = normalized(rows.map(row => row.trim().split(/[,，\s]+/)));
      const previous = points, previousMode = geometryMode, previousSource = sourceOffsetMeters;
      clearEffectiveGeometry(); points = next;
      try { readPlan(); } catch (e) { points = previous; geometryMode = previousMode; sourceOffsetMeters = previousSource; throw e; }
      updatePlan(); drawRoute(true); $('map-label').textContent = 'WGS84 · 手动坐标路线'; closeDialog('coordinates-dialog');
    } catch (e) { $('coordinate-error').textContent = e.message; }
  });
  $('start').addEventListener('click', () => {
    if (uiMode === 'fixed') {
      if (!fixedEditable()) return;
      try {
        commitFixedInputs(); notify('');
        if (bridge) {
          if (!state.mockAllowed) { openDialog('setup-dialog'); notify('请先在开发者选项中选择“轨迹模拟器”。', true); return; }
          if (typeof bridge.setFixedPosition !== 'function') throw new Error('请安装支持定点模拟的新版本');
          markStarting('fixed', { ...fixedTarget }); call('setFixedPosition', JSON.stringify(fixedTarget));
        } else {
          const continuing = previewState.running && previewState.mode === 'fixed';
          if (!continuing) previewStart = performance.now();
          previewState = { running: true, paused: false, finished: false, runId: continuing ? previewState.runId : Date.now(), mode: 'fixed',
            latitude: fixedTarget.latitude, longitude: fixedTarget.longitude, distanceMeters: 0, totalMeters: 0, speedMps: 0, elapsedSeconds: 0,
            notice: '仅显示浏览器定点预览，没有输出系统定位' };
          poll();
        }
      } catch (e) { notify(e.message, true); }
      return;
    }
    if (!editable()) return;
    try {
      const plan = readPlan();
      if (state.running && state.mode === 'fixed' && !samePosition({ latitude: plan.points[0][0], longitude: plan.points[0][1] }, state)) throw new Error('路线起点与当前输出不一致，请重新选择当前虚拟起点后画新路线，或停止后再开始。');
      notify('');
      if (bridge) {
        if (!state.mockAllowed) { openDialog('setup-dialog'); notify('请先在开发者选项中选择“轨迹模拟器”。', true); return; }
        markStarting('route'); call('start', JSON.stringify(plan));
      } else {
        previewPlan = plan; previewProfile = makePreviewProfile(plan); previewStart = performance.now(); previewPauseMs = 0;
        previewState = { running: true, paused: false, finished: false, runId: Date.now(), mode: 'route', paceSeconds: plan.paceSeconds, paceVariationPercent: plan.paceVariationPercent, startDelaySeconds: plan.startDelaySeconds, countdownSeconds: plan.startDelaySeconds, waiting: plan.startDelaySeconds > 0, notice: '仅显示浏览器动画，没有输出系统定位' };
        poll();
      }
    } catch (e) { notify(e.message, true); }
  });
  $('pause').addEventListener('click', () => {
    if (bridge) return call('pauseResume');
    if (!previewState.running || previewState.mode === 'fixed') return;
    if (!previewState.paused) { previewPausedAt = performance.now(); previewState.paused = true; }
    else { previewPauseMs += performance.now() - previewPausedAt; previewState.paused = false; }
    poll();
  });
  $('stop').addEventListener('click', () => {
    starting = false; pendingMode = ''; pendingFixedTarget = null; clearTimeout(startTimeout);
    if (bridge) { call('stop'); updateState(state); return; }
    previewTick();
    Object.assign(previewState, { running: false, paused: false, finished: false, waiting: false, countdownSeconds: 0, speedMps: 0, notice: '浏览器预览已停止' }); poll();
  });
  function xmlLocalName(node) { return String(node.localName || node.nodeName || '').split(':').pop(); }
  function xmlNamespace(node) {
    const name = String(node.nodeName || ''), prefix = name.includes(':') ? name.split(':')[0] : null;
    if (typeof node.lookupNamespaceURI === 'function') return node.lookupNamespaceURI(prefix) || '';
    // Resolve namespace declarations through DOM ancestors for small XML DOM hosts.
    const attribute = prefix ? 'xmlns:' + prefix : 'xmlns';
    for (let current = node; current && current.nodeType === 1; current = current.parentNode) {
      if (current.hasAttribute(attribute)) return current.getAttribute(attribute);
    }
    return '';
  }
  function parseGpxDocument(text) {
    if (/<!DOCTYPE/i.test(text)) throw new Error('不支持含 DOCTYPE 的 GPX');
    const xml = new DOMParser().parseFromString(text, 'text/xml');
    if (xml.querySelector('parsererror')) throw new Error('GPX 不是有效的 XML 文件');
    const elements = Array.from(xml.querySelectorAll('*'));
    const gpxElements = elements.filter(node => xmlNamespace(node) === GPX_NAMESPACE || xmlNamespace(node) === '');
    const byName = name => gpxElements.filter(node => xmlLocalName(node) === name);
    const tracks = byName('trk'), trackPoints = byName('trkpt'), routePoints = byName('rtept'), waypoints = byName('wpt');
    if (trackPoints.length + routePoints.length + waypoints.length > 5000) throw new Error('GPX 最多支持 5000 个路线点');
    const selected = trackPoints.length ? trackPoints : routePoints.length ? routePoints : waypoints;
    const imported = { type:'routeImported', points:selected.map(node => [node.getAttribute('lat'), node.getAttribute('lon')]) };
    const markers = elements.filter(node => xmlNamespace(node) === ROUTELAB_GPX_NAMESPACE);
    if (markers.length) {
      const marker = markers[0], extensions = marker.parentNode, track = extensions && extensions.parentNode;
      const root = track && track.parentNode;
      if (markers.length !== 1 || xmlLocalName(marker) !== 'effective-track' || marker.children.length
        || !extensions || xmlLocalName(extensions) !== 'extensions' || !gpxElements.includes(extensions)
        || tracks.length !== 1 || tracks[0] !== track || !root || xmlLocalName(root) !== 'gpx'
        || root !== xml.documentElement || !gpxElements.includes(root) || !trackPoints.length
        || trackPoints.some(node => { let parent = node.parentNode; while (parent && parent !== track && parent !== root) parent = parent.parentNode; return parent !== track; })) {
        throw new Error('不支持或无效的 RouteLab 路线标记');
      }
      const closedText = marker.getAttribute('closed'), offsetText = marker.getAttribute('source-offset-meters');
      const sampledText = marker.getAttribute('sampled'), countText = marker.getAttribute('source-point-count');
      if (!['true','false'].includes(closedText) || !/^\d+$/.test(offsetText || '')
        || (sampledText !== null && !['true','false'].includes(sampledText))
        || (countText !== null && !/^\d+$/.test(countText))) throw new Error('不支持或无效的 RouteLab 路线标记');
      imported.geometry = effectiveMetadata({ kind:marker.getAttribute('kind'), version:marker.getAttribute('version') === '1' ? 1 : 0,
        closed:closedText === 'true', sourceOffsetMeters:Number(offsetText), sampled:sampledText === 'true',
        sourcePointCount:countText === null ? selected.length : Number(countText) });
      if (imported.geometry.sourcePointCount < selected.length) throw new Error('RouteLab 原始点数标记无效');
    }
    return imported;
  }
  function limitGpxPoints(source, limit = 5000) {
    if (source.length <= limit) return source.map(point => point.slice());
    // Distance-spaced existing samples retain exact first/last coordinates.
    const cumulative = [0];
    for (let i = 1; i < source.length; i++) cumulative.push(cumulative[i - 1] + distance(source[i - 1], source[i]));
    const result = [source[0].slice()]; let previous = 0;
    for (let i = 1; i < limit - 1; i++) {
      const wanted = cumulative[cumulative.length - 1] * i / (limit - 1), latest = source.length - 1 - (limit - 1 - i);
      let index = previous + 1;
      while (index < latest && cumulative[index + 1] <= wanted) index++;
      result.push(source[index].slice()); previous = index;
    }
    result.push(source[source.length - 1].slice()); return result;
  }
  function exportGpxText(plan) {
    const effective = pathFor(plan), exported = limitGpxPoints(effective), sourceOffset = plan.geometryMode === 'effective' ? plan.sourceOffsetMeters : plan.routeOffsetMeters;
    return '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="RouteLab" xmlns="' + GPX_NAMESPACE + '" xmlns:routeLab="' + ROUTELAB_GPX_NAMESPACE + '"><trk><name>轨迹模拟器路线</name><extensions><routeLab:effective-track kind="effective" version="1" closed="' + plan.closed + '" source-offset-meters="' + sourceOffset + '" sampled="' + (exported.length < effective.length) + '" source-point-count="' + effective.length + '"/></extensions><trkseg>'
      + exported.map(p => '<trkpt lat="' + p[0] + '" lon="' + p[1] + '"/>').join('') + '</trkseg></trk></gpx>';
  }
  $('import').addEventListener('click', () => {
    if (bridge) return call('importGpx');
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.gpx,application/gpx+xml,text/xml';
    input.addEventListener('change', async () => {
      try {
        const file = input.files[0]; if (!file) return;
        if (file.size > 2 * 1024 * 1024) throw new Error('GPX 文件请小于 2 MB');
        const text = await file.text();
        window.onNativeEvent(parseGpxDocument(text));
      } catch (e) { notify(e.message, true); }
    }); input.click();
  });
  $('export').addEventListener('click', () => {
    try {
      const plan = readPlan(); if (bridge) return call('exportGpx', JSON.stringify(plan));
      const xml = exportGpxText(plan), blob = new Blob([xml], { type: 'application/gpx+xml' });
      if (blob.size > 2 * 1024 * 1024) throw new Error('导出的 GPX 文件超过 2 MB');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = 'route-lab.gpx'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { notify(e.message, true); }
  });
  window.onNativeEvent = event => {
    try {
      if (event.type === 'location') {
        acceptRealPosition(event, requestCenter || !realPosition);
        requestCenter = false;
        notify('已定位，地图下方可查看坐标与精度。');
      } else if (event.type === 'probeStatus') {
        state.probeActive = !!event.active; state.probeCount = 0; state.probeLocation = null;
        renderProbe(); notify(event.message || '回读监听已启动。');
      } else if (event.type === 'probeLocation') {
        state.probeActive = true; state.probeCount = (Number(state.probeCount) || 0) + 1; state.probeLocation = event;
        renderProbe();
      } else if (event.type === 'probeStopped') {
        state.probeActive = false; state.probeCount = 0; state.probeLocation = null;
        renderProbe(); if (event.message) notify(event.message);
      } else if (event.type === 'probeError') {
        renderProbe(); notify(event.message || '回读启动失败', true);
      } else if (event.type === 'routeImported') {
        if (!editable()) throw new Error('请停止运行后再导入路线');
        const next = normalized(event.points); if (next.length < 2) throw new Error('GPX 中至少需要两个路线点');
        const metadata = event.geometry === undefined ? null : effectiveMetadata(event.geometry);
        if (metadata && metadata.closed && distance(next[0], next[next.length - 1]) > ROUTE_POINT_EPSILON_METERS) throw new Error('闭合有效轨迹缺少闭合点');
        if (metadata && metadata.sourcePointCount !== undefined && metadata.sourcePointCount < next.length) throw new Error('RouteLab 原始点数标记无效');
        const previous = { points, geometryMode, sourceOffsetMeters, closed:$('closed').checked, laps:$('laps').value, offset:$('route-offset').value };
        points = next; clearEffectiveGeometry();
        if (metadata) {
          geometryMode = 'effective'; sourceOffsetMeters = metadata.sourceOffsetMeters;
          $('closed').checked = metadata.closed; $('route-offset').value = String(metadata.sourceOffsetMeters);
          if (!metadata.closed) $('laps').value = '1';
        }
        try { readPlan(); } catch (e) {
          points = previous.points; geometryMode = previous.geometryMode; sourceOffsetMeters = previous.sourceOffsetMeters;
          $('closed').checked = previous.closed; $('laps').value = previous.laps; $('route-offset').value = previous.offset; throw e;
        }
        updatePlan(); drawRoute(true); $('map-label').textContent = 'WGS84 · 已导入 GPX';
        notify('已导入 ' + points.length + ' 个路线点' + (metadata ? '，保留有效轨迹，不再圆角或增加偏移。' : '，将按当前设置圆角并增加偏移，请检查连接线。'));
      } else if (event.type === 'error') {
        starting = false; pendingMode = ''; pendingFixedTarget = null; clearTimeout(startTimeout);
        updateState(state); notify(event.message, true);
      }
      else if (event.type === 'notice') notify(event.message);
    } catch (e) { notify(e.message, true); }
  };
  updatePlan(false);
  setInterval(poll, 1000);
})();
