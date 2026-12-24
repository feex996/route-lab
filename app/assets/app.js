(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { sin, cos, atan2, asin, sqrt, tanh, floor, hypot, imul, PI } = Math;
  const DEG2RAD = PI / 180, RAD2DEG = 180 / PI;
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
      || !Number.isInteger(value.sourceOffsetMeters) || value.sourceOffsetMeters < 0 || value.sourceOffsetMeters > 10
      || (value.sampled !== undefined && typeof value.sampled !== 'boolean')
      || (value.sourcePointCount !== undefined && (!Number.isInteger(value.sourcePointCount) || value.sourcePointCount < 2 || value.sourcePointCount > 120000))) {
      throw new Error('不支持或无效的 RouteLab 路线标记');
    }
    return value;
  }
  const editIds = ['locate', 'sample', 'import', 'coordinates', 'closed', 'pace', 'laps', 'pace-variation', 'route-offset', 'start-delay', 'set-start-real', 'pace-faster', 'pace-slower'];
  let points = [], pointsVersion = 0, normalizedPointsVersion = -1, normalizedPointsCache = null;
  function bumpPoints() { pointsVersion++; normalizedPointsVersion = -1; normalizedPointsCache = null; }
  let map = null, routeLayer = null, realMarker = null, movingMarker = null;
  let state = {}, saveTimer, starting = false, startTimeout, lastError = '', lastNotice = '';
  let realPosition = null, realSignature = '', requestCenter = false, accuracyCircle = null;
  let probeObservation = '', probeObservationAt = 0;
  let mapAttempt = 0, tileLayer = null, overlayTileLayer = null, tileTimer = null, sourceIndex = 0, sourceLoads = 0, lastTileProgress = 0;
  let sourceFailures = 0, triedSources = new Set(), loadingLabel = '道路地图加载中…';
  const sources = [
    { id: 'amap', label: '高德道路', maxZoom: 19, gcj: true, url: 'https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', attribution: '© 高德地图 · GS(2024)0650号' },
    { id: 'amapst', label: '高德卫星', maxZoom: 18, gcj: true, url: 'https://webst01.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', attribution: '© 高德地图 · 影像 GS(2024)0650号', overlay: { id: 'amaprd', maxZoom: 18, url: 'https://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}' } },
    { id: 'hot', label: '中文道路', maxZoom: 19, url: 'https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Tiles © <a href="https://www.hotosm.org/">HOT</a>, hosted by <a href="https://www.openstreetmap.fr/">OSM France</a>' },
    { id: 'osmde', label: '备用道路', maxZoom: 18, url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Tiles <a href="https://www.openstreetmap.de/">OSM DE</a>' },
    { id: 'osm', label: '标准道路', maxZoom: 19, url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }
  ];
  // 显示层 GCJ-02 转换：高德影像按 GCJ-02 投影切片，地图上的标记/路线/蓝点
  // 一律画在 GCJ 坐标才能与影像对齐；存储、桥接与系统输出仍全程 WGS-84。
  // 公式逐式对照 eviltransform 官方实现（earthR 6378137、lat 第二项 sin(y/3·π)）；
  // 注意流传较广的 coordtransform 版本在这两处与其不同。境外偏移恒为零。
  const GCJ_EARTH_R = 6378137, GCJ_EE = 0.00669342162296594323;
  function outOfChina(lat, lng) { return !(lng >= 72.004 && lng <= 137.8347 && lat >= 0.8293 && lat <= 55.8271); }
  function gcjTrigSum(x, y) {
    const xPi = x * Math.PI, yPi = y * Math.PI;
    const shared = 20 * Math.sin(6 * xPi) + 20 * Math.sin(2 * xPi);
    const lat = shared + 20 * Math.sin(yPi) + 40 * Math.sin(yPi / 3) + 160 * Math.sin(yPi / 12) + 320 * Math.sin(yPi / 30);
    const lng = shared + 20 * Math.sin(xPi) + 40 * Math.sin(xPi / 3) + 150 * Math.sin(xPi / 12) + 300 * Math.sin(xPi / 30);
    return [lat * 2 / 3, lng * 2 / 3];
  }
  function gcjOffset(lat, lng) {
    const x = lng - 105, y = lat - 35, trig = gcjTrigSum(x, y), xy = x * y, absX = Math.sqrt(Math.abs(x));
    const rawLat = trig[0] - 100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * xy + 0.2 * absX;
    const rawLng = trig[1] + 300 + x + 2 * y + 0.1 * x * x + 0.1 * xy + 0.1 * absX;
    const radLat = lat * Math.PI / 180;
    let magic = Math.sin(radLat); magic = 1 - GCJ_EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    const dLat = (rawLat * 180) / ((GCJ_EARTH_R * (1 - GCJ_EE)) / (magic * sqrtMagic) * Math.PI);
    const dLng = (rawLng * 180) / (GCJ_EARTH_R / sqrtMagic * Math.cos(radLat) * Math.PI);
    return [dLat, dLng];
  }
  function wgsToGcj(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || outOfChina(lat, lng)) return [lat, lng];
    const offset = gcjOffset(lat, lng);
    return [lat + offset[0], lng + offset[1]];
  }
  function gcjToWgs(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || outOfChina(lat, lng)) return [lat, lng];
    let wgsLat = lat, wgsLng = lng;
    for (let i = 0; i < 4; i++) {
      const offset = gcjOffset(wgsLat, wgsLng);
      wgsLat = lat - offset[0]; wgsLng = lng - offset[1];
    }
    return [wgsLat, wgsLng];
  }
  function currentSource() { return sources[sourceIndex] || sources[0]; }
  function displayIsGcj() { return !!currentSource().gcj; }
  function toDisplay(lat, lng) { return displayIsGcj() ? wgsToGcj(lat, lng) : [lat, lng]; }
  function toData(lat, lng) { return displayIsGcj() ? gcjToWgs(lat, lng) : [lat, lng]; }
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
    aligningStart = false;
    clearEffectiveGeometry(); points = [[fixedTarget.latitude, fixedTarget.longitude]]; bumpPoints();
    virtualStart = { ...fixedTarget }; planningRoute = true; uiMode = 'route';
    clearTimeout(saveTimer); persistDraft(); renderMode(); updateState(state); drawRoute();
    if (map) map.setView(toDisplay(points[0][0], points[0][1]), 17);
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
    const p = toDisplay(fixedTarget.latitude, fixedTarget.longitude);
    if (!fixedMarker) {
      fixedMarker = L.marker(p, { draggable: true, icon: L.divIcon({ className: 'fixed-point', iconSize: [27, 27], iconAnchor: [13, 13] }) })
        .bindTooltip('模拟目标 · 可拖动，选好后点应用／更新').addTo(map);
      fixedMarker.on('dragend', () => {
        if (!fixedEditable()) return renderFixedTarget();
        try {
          const value = fixedMarker.getLatLng(), data = toData(value.lat, value.wrap().lng);
          setFixedTarget({ latitude: data[0], longitude: data[1] });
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
    if (center && map) map.setView(toDisplay(p[0], p[1]), 17);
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
    aligningStart = false;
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
    if (mode === 'fixed' && fixedTarget && map) map.setView(toDisplay(fixedTarget.latitude, fixedTarget.longitude), 17);
  }
  function markStarting(mode, target = null) {
    starting = true; pendingMode = mode; pendingFixedTarget = target;
    clearTimeout(saveTimer); clearTimeout(startTimeout);
    startTimeout = setTimeout(() => { starting = false; pendingMode = ''; pendingFixedTarget = null; updateState(state); notify('尚未确认定位输出，请检查权限和服务状态后重试。', true); }, 45000);
    updateState(state);
  }

  function distance(a, b) {
    const dlat = (b[0] - a[0]) * DEG2RAD, dlon = (b[1] - a[1]) * DEG2RAD;
    const sLat = sin(dlat * 0.5), sLon = sin(dlon * 0.5);
    const h = sLat * sLat + cos(a[0] * DEG2RAD) * cos(b[0] * DEG2RAD) * sLon * sLon;
    const clamped = h < 0 ? 0 : h > 1 ? 1 : h;
    return 2 * R * atan2(sqrt(clamped), sqrt(1 - clamped));
  }
  let routeGeometryKey = '', routeGeometryCache = null, routeMetricsCache = null;
  function cacheRouteGeometry(signature, path, closed, precomputedCumulative = null) {
    let cumulative = precomputedCumulative;
    if (!cumulative) {
      cumulative = [0];
      for (let i = 1; i < path.length; i++) cumulative.push(cumulative[i - 1] + distance(path[i - 1], path[i]));
    }
    const length = cumulative[cumulative.length - 1];
    routeGeometryKey = signature; routeGeometryCache = path; lateralProfiles.clear(); lengthFactorKey = '';
    routeMetricsCache = {
      path, cumulative, length, closed: !!closed,
      cumTurn: null, seamTurn: 0,
      seed: path.length >= 2 ? routeSeed(path, !!closed, length) : 0,
      slowCycles: Math.max(1, Math.round(length / 240)),
      midCycles: Math.max(1, Math.round(length / 90)),
      fineCycles: Math.max(1, Math.round(length / 70)),
      jitterLattices: Math.max(2, Math.round(length / 40)),
      wanderBlend: closed ? Math.min(0.10, 15.0 / Math.max(1.0, length)) : 1
    };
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
    const lat1 = a[0] * DEG2RAD, lat2 = b[0] * DEG2RAD, dlon = (b[1] - a[1]) * DEG2RAD;
    const cosLat2 = cos(lat2);
    const angle = atan2(sin(dlon) * cosLat2, cos(lat1) * sin(lat2) - sin(lat1) * cosLat2 * cos(dlon)) * RAD2DEG;
    return (angle % 360 + 360) % 360;
  }
  function interpolateGeo(a, b, fraction, knownDistance = -1) {
    const d = knownDistance >= 0 ? knownDistance : distance(a, b);
    const theta = bearing(a, b) * DEG2RAD, angular = d * fraction / R, lat1 = a[0] * DEG2RAD, lon1 = a[1] * DEG2RAD;
    const sinLat1 = sin(lat1), cosLat1 = cos(lat1), sinAng = sin(angular), cosAng = cos(angular);
    const sinLat = sinLat1 * cosAng + cosLat1 * sinAng * cos(theta);
    const lat = asin(sinLat < -1 ? -1 : sinLat > 1 ? 1 : sinLat);
    const lon = lon1 + atan2(sin(theta) * sinAng * cosLat1, cosAng - sinLat1 * sin(lat));
    return [lat * RAD2DEG, ((lon * RAD2DEG + 540) % 360) - 180];
  }
  function offsetCoordinate(point, bearingDegrees, meters) {
    if (meters > -1e-9 && meters < 1e-9) return point.slice();
    const theta = bearingDegrees * DEG2RAD, angular = meters / R, lat1 = point[0] * DEG2RAD, lon1 = point[1] * DEG2RAD;
    const sinLat1 = sin(lat1), cosLat1 = cos(lat1), sinAng = sin(angular), cosAng = cos(angular);
    const sinLat = sinLat1 * cosAng + cosLat1 * sinAng * cos(theta);
    const lat = asin(sinLat < -1 ? -1 : sinLat > 1 ? 1 : sinLat);
    const lon = lon1 + atan2(sin(theta) * sinAng * cosLat1, cosAng - sinLat1 * sin(lat));
    return [lat * RAD2DEG, ((lon * RAD2DEG + 540) % 360) - 180];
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
  function routeSeed(points, closed, baseLength) {
    let h = 0x811C9DC5 | 0;
    h = mixSeed(h, Math.round(points[0][0] * 100000) | 0);
    h = mixSeed(h, Math.round(points[0][1] * 100000) | 0);
    h = mixSeed(h, Math.round(points[points.length - 1][0] * 100000) | 0);
    h = mixSeed(h, Math.round(points[points.length - 1][1] * 100000) | 0);
    h = mixSeed(h, Math.round(baseLength * 100) | 0);
    h = mixSeed(h, closed ? 1 : 0);
    h = mixSeed(h, points.length | 0);
    return h | 0;
  }
  function mixSeed(h, value) { return Math.imul(h ^ value, 0x01000193) | 0; }
  // Deterministic 32-bit integer lattice noise in [-1, 1]; mirrors RouteEngine.latticeNoise.
  function latticeNoise(index, seed) {
    let v = (imul(index | 0, 0x9E3779B1) ^ seed) | 0;
    v = (v ^ (v >>> 16)) | 0;
    v = imul(v, 0x85EBCA6B) | 0;
    v = (v ^ (v >>> 13)) | 0;
    v = imul(v, 0xC2B2AE35) | 0;
    v = (v ^ (v >>> 16)) | 0;
    return ((v & 0x7FFFFFFF) / 0x7FFFFFFF) * 2 - 1;
  }
  // Run-time human-like deviation; mirrors RouteEngine.sampleDeviated exactly.
  // Human paths never change direction at a point. The route arrives as waypoints,
  // so the centreline is smoothed and resampled before it is drawn or simulated.
  function smoothPath(path, closed) {
    if (path.length < 3) return path.map(p => p.slice());
    const loops = closed && distance(path[0], path[path.length - 1]) <= ROUTE_POINT_EPSILON_METERS;
    const n = loops ? path.length - 1 : path.length;
    if (n < 3) return path.map(p => p.slice());
    let current = new Array(n);
    for (let i = 0; i < n; i++) current[i] = path[i].slice();
    for (let pass = 0; pass < 2; pass++) {
      const next = new Array(n);
      const spacing = loops ? (distance(current[0], current[1]) || 1) : 0;
      for (let i = 0; i < n; i++) {
        const point = current[i];
        if (!loops && (i === 0 || i === n - 1)) { next[i] = point.slice(); continue; }
        const before = current[i === 0 ? (loops ? n - 1 : 0) : i - 1];
        const after = current[i === n - 1 ? (loops ? 0 : n - 1) : i + 1];
        const tLat = 0.25 * before[0] + 0.5 * point[0] + 0.25 * after[0];
        const tLng = 0.25 * before[1] + 0.5 * point[1] + 0.25 * after[1];
        const target = [tLat, tLng];
        // Limit how far a point may move so genuine features (a hairpin, a start
        // point) survive: only the small per-waypoint kinks are ironed out.
        const shift = distance(point, target);
        if (shift <= 1e-9) { next[i] = target; continue; }
        // Leave the seam untouched: the rounded seam already has a continuous
        // tangent, and averaging across it would fold the loop into a kink.
        let weight = 1;
        if (loops) {
          const edge = i < n - i ? i : n - i;
          const w = edge * spacing / 3;
          weight = w < 1 ? w : 1;
        }
        const move = (shift < 0.3 ? shift : 0.3) * weight;
        if (move <= 1e-9) { next[i] = point.slice(); continue; }
        const ratio = move / shift;
        const dLng = tLng - point[1];
        // For sub-meter shifts away from the antimeridian, linear interpolation matches great-circle to < 1e-11 m.
        next[i] = (dLng > -180 && dLng < 180)
          ? [point[0] + (tLat - point[0]) * ratio, point[1] + dLng * ratio]
          : interpolateGeo(point, target, ratio, shift);
      }
      current = next;
    }
    if (!loops) return current;
    // Keep the requested start exactly where the user put it without breaking the
    // seam tangent: translate the whole smoothed loop instead of pinning one point.
    const deltaLat = path[0][0] - current[0][0], deltaLng = path[0][1] - current[0][1];
    const result = new Array(n + 1);
    for (let i = 0; i < n; i++) result[i] = [current[i][0] + deltaLat, current[i][1] + deltaLng];
    result[n] = result[0].slice();
    return result;
  }
  function ensureTurnTable(cache) {
    if (cache.cumTurn) return;
    const path = cache.path, segCount = path.length - 1;
    const bearings = new Float64Array(segCount);
    for (let i = 0; i < segCount; i++) bearings[i] = bearing(path[i], path[i + 1]);
    const turns = new Float64Array(path.length);
    for (let i = 1; i < segCount; i++) {
      turns[i] = turns[i - 1] + (((bearings[i] - bearings[i - 1] + 540) % 360) - 180);
    }
    if (segCount > 0) turns[segCount] = turns[segCount - 1];
    cache.seamTurn = (cache.closed && segCount > 0) ? (((bearings[0] - bearings[segCount - 1] + 540) % 360) - 180) : 0;
    cache.cumTurn = turns;
  }
  function segmentAt(cache, dist, hint = -1) {
    const cum = cache.cumulative, maxSeg = cache.path.length - 2;
    if (maxSeg <= 0 || dist <= 0) return 0;
    if (dist >= cache.length) return maxSeg;
    if (hint >= 0) {
      let seg = hint > maxSeg ? maxSeg : hint;
      if (cum[seg] <= dist && dist < cum[seg + 1]) return seg;
      if (dist >= cum[seg + 1]) {
        while (seg < maxSeg && cum[seg + 1] <= dist) seg++;
        return seg;
      }
    }
    let low = 0, high = maxSeg;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (cum[mid] <= dist) low = mid; else high = mid - 1;
    }
    return low;
  }
  function turnDegrees(cache, seg1, seg2, wrapped) {
    const turns = cache.cumTurn;
    if (!wrapped) return turns[seg2] - turns[seg1];
    const lastSeg = cache.path.length - 2;
    return (turns[lastSeg] - turns[seg1]) + cache.seamTurn + turns[seg2];
  }
  function samplePointAt(meters, segHint = -1) {
    const cache = routeMetricsCache;
    const d = meters < 0 ? 0 : meters > cache.length ? cache.length : meters;
    const seg = segmentAt(cache, d, segHint);
    const a = cache.path[seg], b = cache.path[seg + 1];
    const segment = cache.cumulative[seg + 1] - cache.cumulative[seg];
    const rawFrac = segment <= 0 ? 0 : (d - cache.cumulative[seg]) / segment;
    const fraction = rawFrac < 0 ? 0 : rawFrac > 1 ? 1 : rawFrac;
    if (fraction <= 0) return a.slice();
    if (fraction >= 1) return b.slice();
    return interpolateGeo(a, b, fraction, segment);
  }
  function samplePathAt(meters) {
    const cache = routeMetricsCache;
    const d = meters < 0 ? 0 : meters > cache.length ? cache.length : meters;
    const seg = segmentAt(cache, d, -1);
    const a = cache.path[seg], b = cache.path[seg + 1];
    const segment = cache.cumulative[seg + 1] - cache.cumulative[seg];
    const rawFrac = segment <= 0 ? 0 : (d - cache.cumulative[seg]) / segment;
    const fraction = rawFrac < 0 ? 0 : rawFrac > 1 ? 1 : rawFrac;
    if (fraction <= 0) return { point: a.slice(), bearing: bearing(a, b) };
    if (fraction >= 1) return { point: b.slice(), bearing: bearing(a, b) };
    const p = interpolateGeo(a, b, fraction, segment);
    return { point: p, bearing: bearing(p, b) };
  }
  function cornerRatioFromTurn(turnDeg, windowMeters) {
    if (windowMeters < 1e-6) return 0;
    const turnRate = turnDeg / windowMeters;
    const raw = -turnRate * 0.30;
    const ratio = 0.65 * tanh(raw / 0.65);
    const magnitude = turnDeg < 0 ? -turnDeg : turnDeg;
    const softening = magnitude <= 90 ? 1 : magnitude >= 150 ? 0 : (150 - magnitude) / 60;
    return ratio * softening;
  }
  function wrapAlongCache(cache, along) {
    const len = cache.length;
    if (cache.closed) { const wrapped = along % len; return wrapped < 0 ? wrapped + len : wrapped; }
    return along < 0 ? 0 : along > len ? len : along;
  }
  // Lateral offset as a band-limited profile: the raw terms can swing sideways faster
  // than the runner moves forward, which turns into a cusp (a blunt corner or even a
  // hairpin in the trail). The profile is smoothed until its slope is below
  // MAX_LATERAL_SLOPE, so the walked line can never double back.
  const MAX_LATERAL_SLOPE = 0.15;
  const SMOOTH_PASSES = 64;
  const lateralProfiles = new Map();
  function lateralProfile(amplitude, lapIndex) {
    const cache = routeMetricsCache;
    const key = routeGeometryKey + '#' + amplitude + '#' + lapIndex;
    const cached = lateralProfiles.get(key);
    if (cached) return cached;
    ensureTurnTable(cache);
    const stepMeters = 0.5;
    const len = cache.length, isClosed = cache.closed;
    const count = Math.max(16, Math.round(len / stepMeters));
    const ds = len / count, invLen = len > 0 ? 1 / len : 0;
    const lap = lapIndex > 0 ? lapIndex : 0;
    const current = (cache.seed ^ imul((lap + 1) | 0, 0x9E3779B1)) | 0;
    const previous = (cache.seed ^ imul(lap | 0, 0x9E3779B1)) | 0;
    const seedJitter = (cache.seed ^ 0x68BC21EB) | 0;
    const pSlowCur = latticeNoise(11, current) * PI;
    const pMidCur = latticeNoise(23, current) * PI;
    const pFineCur = latticeNoise(37, current) * PI;
    const pSlowPrev = latticeNoise(11, previous) * PI;
    const pMidPrev = latticeNoise(23, previous) * PI;
    const pFinePrev = latticeNoise(37, previous) * PI;
    const blendLap = isClosed && lap > 0;
    const pad = blendLap ? (SMOOTH_PASSES < count ? SMOOTH_PASSES : count) : 0;
    let values = new Float64Array(count + 1 + 2 * pad);
    const cornerProbe = isClosed ? (20 < len * 0.49 ? 20 : len * 0.49) : 20;
    const curvProbe = isClosed ? (2 < len * 0.49 ? 2 : len * 0.49) : 2;
    const twoPiSlow = 2 * PI * cache.slowCycles;
    const twoPiMid = 2 * PI * cache.midCycles;
    const twoPiFine = 2 * PI * cache.fineCycles;
    const lattices = cache.jitterLattices, wanderBlend = cache.wanderBlend;
    const evalRaw = (along, corner, cap, jitter, envelope, useBlend, ps, pm, pf) => {
      let x = along * invLen;
      if (x < 0) x = 0; else if (x > 1) x = 1;
      let phaseSlow = ps, phaseMid = pm, phaseFine = pf;
      if (useBlend && x < wanderBlend) {
        const t = x / wanderBlend, smooth = t * t * (3 - 2 * t), oneMinus = 1 - smooth;
        phaseSlow = pSlowPrev * oneMinus + pSlowCur * smooth;
        phaseMid = pMidPrev * oneMinus + pMidCur * smooth;
        phaseFine = pFinePrev * oneMinus + pFineCur * smooth;
      }
      const wave = (0.50 * sin(twoPiSlow * x + phaseSlow)
        + 0.35 * sin(twoPiMid * x + phaseMid)
        + 0.15 * sin(twoPiFine * x + phaseFine)) * envelope;
      const raw = amplitude * wave + amplitude * corner + 0.06 * amplitude * jitter;
      return raw < -cap ? -cap : raw > cap ? cap : raw;
    };
    let cBackHint = 0, cAheadHint = 0, kBackHint = 0, kAheadHint = 0, worst = 0;
    const cum = cache.cumulative, maxSeg = cache.path.length - 2;
    for (let i = 0; i <= count; i++) {
      const along = ds * i;
      let x = along * invLen; if (x > 1) x = 1;
      let envelope = 1;
      if (!isClosed) { const sx = sin(PI * x); envelope = sx * sx; }

      let cBack = along - cornerProbe, cAhead = along + cornerProbe;
      const cWrapped = isClosed && (cBack < 0 || cAhead >= len);
      if (isClosed) {
        if (cBack < 0) cBack += len;
        if (cAhead >= len) cAhead -= len;
      } else {
        if (cBack < 0) cBack = 0;
        if (cAhead > len) cAhead = len;
      }
      if (cBackHint <= maxSeg && cum[cBackHint] <= cBack && cBack < cum[cBackHint + 1]) { /* hit */ }
      else cBackHint = segmentAt(cache, cBack, cBackHint);
      if (cAheadHint <= maxSeg && cum[cAheadHint] <= cAhead && cAhead < cum[cAheadHint + 1]) { /* hit */ }
      else cAheadHint = segmentAt(cache, cAhead, cAheadHint);
      const cSpan = isClosed ? 2 * cornerProbe : (cAhead - cBack > 1e-6 ? cAhead - cBack : 1e-6);
      const corner = cornerRatioFromTurn(turnDegrees(cache, cBackHint, cAheadHint, cWrapped), cSpan);

      let kBack = along - curvProbe, kAhead = along + curvProbe;
      const kWrapped = isClosed && (kBack < 0 || kAhead >= len);
      if (isClosed) {
        if (kBack < 0) kBack += len;
        if (kAhead >= len) kAhead -= len;
      } else {
        if (kBack < 0) kBack = 0;
        if (kAhead > len) kAhead = len;
      }
      if (kBackHint <= maxSeg && cum[kBackHint] <= kBack && kBack < cum[kBackHint + 1]) { /* hit */ }
      else kBackHint = segmentAt(cache, kBack, kBackHint);
      if (kAheadHint <= maxSeg && cum[kAheadHint] <= kAhead && kAhead < cum[kAheadHint + 1]) { /* hit */ }
      else kAheadHint = segmentAt(cache, kAhead, kAheadHint);
      const kSpan = isClosed ? 2 * curvProbe : (kAhead - kBack > 1e-6 ? kAhead - kBack : 1e-6);
      const kTurn = turnDegrees(cache, kBackHint, kAheadHint, kWrapped);
      const curvature = (kTurn < 0 ? -kTurn : kTurn) * DEG2RAD / kSpan;
      let cap = amplitude;
      if (curvature > 1e-4) { const cCap = 0.35 / curvature; if (cCap < cap) cap = cCap; }

      const js = x * lattices, k = floor(js), fraction = js - k;
      const latticeIndex = ((k % lattices) + lattices) % lattices;
      const noiseA = latticeNoise(latticeIndex, seedJitter), noiseB = latticeNoise((latticeIndex + 1) % lattices, seedJitter);
      const jitter = (noiseA + (noiseB - noiseA) * (fraction * fraction * (3 - 2 * fraction))) * envelope;

      const val = evalRaw(along, corner, cap, jitter, envelope, blendLap, pSlowCur, pMidCur, pFineCur);
      values[pad + i] = val;
      if (i > 0) {
        const diff = val - values[pad + i - 1];
        const ad = diff < 0 ? -diff : diff;
        if (ad > worst) worst = ad;
      }
    }
    if (blendLap) {
      for (let g = 1; g <= pad; g++) {
        const leftAlong = ds * (count - g), leftX = leftAlong * invLen;
        const lcBack = wrapAlongCache(cache, leftAlong - cornerProbe), lcAhead = wrapAlongCache(cache, leftAlong + cornerProbe);
        const lcWrap = leftAlong - cornerProbe < 0 || leftAlong + cornerProbe >= len;
        const lCorner = cornerRatioFromTurn(turnDegrees(cache, segmentAt(cache, lcBack, -1), segmentAt(cache, lcAhead, -1), lcWrap), 2 * cornerProbe);
        const lkBack = wrapAlongCache(cache, leftAlong - curvProbe), lkAhead = wrapAlongCache(cache, leftAlong + curvProbe);
        const lkWrap = leftAlong - curvProbe < 0 || leftAlong + curvProbe >= len;
        const lTurn = turnDegrees(cache, segmentAt(cache, lkBack, -1), segmentAt(cache, lkAhead, -1), lkWrap);
        const lCurv = (lTurn < 0 ? -lTurn : lTurn) * DEG2RAD / (2 * curvProbe);
        const lCap = lCurv > 1e-4 && (0.35 / lCurv) < amplitude ? 0.35 / lCurv : amplitude;
        const ljs = leftX * lattices, lk = floor(ljs), lfrac = ljs - lk;
        const lLat = ((lk % lattices) + lattices) % lattices;
        const lJitter = latticeNoise(lLat, seedJitter) + (latticeNoise((lLat + 1) % lattices, seedJitter) - latticeNoise(lLat, seedJitter)) * (lfrac * lfrac * (3 - 2 * lfrac));
        values[pad - g] = evalRaw(leftAlong, lCorner, lCap, lJitter, 1, false, pSlowPrev, pMidPrev, pFinePrev);

        const rightAlong = ds * g, rightX = rightAlong * invLen;
        const rcBack = wrapAlongCache(cache, rightAlong - cornerProbe), rcAhead = wrapAlongCache(cache, rightAlong + cornerProbe);
        const rcWrap = rightAlong - cornerProbe < 0 || rightAlong + cornerProbe >= len;
        const rCorner = cornerRatioFromTurn(turnDegrees(cache, segmentAt(cache, rcBack, -1), segmentAt(cache, rcAhead, -1), rcWrap), 2 * cornerProbe);
        const rkBack = wrapAlongCache(cache, rightAlong - curvProbe), rkAhead = wrapAlongCache(cache, rightAlong + curvProbe);
        const rkWrap = rightAlong - curvProbe < 0 || rightAlong + curvProbe >= len;
        const rTurn = turnDegrees(cache, segmentAt(cache, rkBack, -1), segmentAt(cache, rkAhead, -1), rkWrap);
        const rCurv = (rTurn < 0 ? -rTurn : rTurn) * DEG2RAD / (2 * curvProbe);
        const rCap = rCurv > 1e-4 && (0.35 / rCurv) < amplitude ? 0.35 / rCurv : amplitude;
        const rjs = rightX * lattices, rk = floor(rjs), rfrac = rjs - rk;
        const rLat = ((rk % lattices) + lattices) % lattices;
        const rJitter = latticeNoise(rLat, seedJitter) + (latticeNoise((rLat + 1) % lattices, seedJitter) - latticeNoise(rLat, seedJitter)) * (rfrac * rfrac * (3 - 2 * rfrac));
        values[pad + count + g] = evalRaw(rightAlong, rCorner, rCap, rJitter, 1, false, pSlowCur, pMidCur, pFineCur);
      }
      const d0 = values[pad] - values[pad - 1], d1 = values[pad + count + 1] - values[pad + count];
      const ad0 = d0 < 0 ? -d0 : d0, ad1 = d1 < 0 ? -d1 : d1;
      if (ad0 > worst) worst = ad0;
      if (ad1 > worst) worst = ad1;
    }
    const limit = MAX_LATERAL_SLOPE * ds;
    if (worst > limit) {
      const totalLen = values.length, endCheck = pad + count;
      let scratch = new Float64Array(totalLen);
      for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
        let nextWorst = 0;
        if (isClosed && !blendLap) {
          scratch[0] = 0.25 * values[count - 1] + 0.5 * values[0] + 0.25 * values[1];
          for (let i = 1; i < count; i++) {
            const s = 0.25 * values[i - 1] + 0.5 * values[i] + 0.25 * values[i + 1];
            scratch[i] = s;
            const d = s - scratch[i - 1];
            const ad = d < 0 ? -d : d;
            if (ad > nextWorst) nextWorst = ad;
          }
          scratch[count] = scratch[0];
          const dc = scratch[count] - scratch[count - 1];
          const adc = dc < 0 ? -dc : dc;
          if (adc > nextWorst) nextWorst = adc;
        } else {
          scratch[0] = values[0];
          scratch[totalLen - 1] = values[totalLen - 1];
          for (let i = 1; i < totalLen - 1; i++) {
            const s = 0.25 * values[i - 1] + 0.5 * values[i] + 0.25 * values[i + 1];
            scratch[i] = s;
            if (i >= pad && i <= endCheck) {
              const d = s - scratch[i - 1];
              const ad = d < 0 ? -d : d;
              if (ad > nextWorst) nextWorst = ad;
            }
          }
          if (pad === 0) {
            const dc = scratch[count] - scratch[count - 1];
            const adc = dc < 0 ? -dc : dc;
            if (adc > nextWorst) nextWorst = adc;
          }
        }
        const swap = values; values = scratch; scratch = swap;
        if (nextWorst <= limit) break;
      }
    }
    const result = pad === 0 ? values : values.slice(pad, pad + count + 1);
    lateralProfiles.set(key, result);
    // The route allows 100 laps and each half-meter Float64 profile may be
    // large. Retain only this lap and its neighbors instead of growing without
    // bound for the duration of a long session.
    for (const cachedKey of lateralProfiles.keys()) {
      const marker = cachedKey.lastIndexOf('#');
      const cachedLap = Number(cachedKey.slice(marker + 1));
      if (!cachedKey.startsWith(routeGeometryKey + '#' + amplitude + '#') || Math.abs(cachedLap - lap) > 1) lateralProfiles.delete(cachedKey);
    }
    return result;
  }
  function lateralAt(meters, lapIndex, amplitude) {
    const cache = routeMetricsCache;
    const values = lateralProfile(amplitude, lapIndex);
    const count = values.length - 1, ds = cache.length / count;
    const along = Math.max(0, Math.min(cache.length, meters));
    const position = Math.min(count - 1e-9, along / ds);
    const index = Math.floor(position);
    const fraction = position - index;
    return values[index] + (values[index + 1] - values[index]) * fraction;
  }
  function deviatedCoordinateAt(meters, lapIndex, amplitude) {
    const cache = routeMetricsCache;
    const center = samplePointAt(meters);
    if (!(amplitude > 0) || cache.path.length < 2) return center;
    const lateral = lateralAt(meters, lapIndex, amplitude);
    if (Math.abs(lateral) < 1e-9) return center;
    const tangent = bearing(samplePointAt(wrapAlongCache(cache, meters - 5)), samplePointAt(wrapAlongCache(cache, meters + 5)));
    return offsetCoordinate(center, tangent - 90, lateral);
  }
  let lengthFactorKey = '', lengthFactorValue = 1;
  function deviationLengthFactor(amplitude) {
    // Receivers measure distance from the positions they get; the human-like
    // deviation makes that traced path slightly longer than the drawn route.
    if (!(amplitude > 0) || !routeMetricsCache || routeMetricsCache.path.length < 2) return 1;
    const key = routeGeometryKey + '#' + amplitude;
    if (key === lengthFactorKey) return lengthFactorValue;
    const cache = routeMetricsCache;
    const values = lateralProfile(amplitude, 0);
    const count = values.length - 1, ds = cache.length / count;
    const steps = Math.max(32, Math.min(20000, Math.ceil(cache.length / 0.5)));
    let measured = 0, previous = null, centerHint = 0, backHint = 0, aheadHint = 0;
    for (let i = 0; i <= steps; i++) {
      const along = cache.length * i / steps;
      centerHint = segmentAt(cache, along, centerHint);
      let point = samplePointAt(along, centerHint);
      const pos = Math.min(count - 1e-9, along / ds);
      const idx = Math.floor(pos);
      const lateral = values[idx] + (values[idx + 1] - values[idx]) * (pos - idx);
      if (Math.abs(lateral) >= 1e-9) {
        const backDist = wrapAlongCache(cache, along - 5);
        const aheadDist = wrapAlongCache(cache, along + 5);
        backHint = segmentAt(cache, backDist, backHint);
        aheadHint = segmentAt(cache, aheadDist, aheadHint);
        const tangent = bearing(samplePointAt(backDist, backHint), samplePointAt(aheadDist, aheadHint));
        point = offsetCoordinate(point, tangent - 90, lateral);
      }
      if (previous) measured += distance(previous, point);
      previous = point;
    }
    const factor = measured > 0 ? measured / cache.length : 1;
    lengthFactorValue = Number.isFinite(factor) && factor >= 1 && factor <= 1.6 ? factor : 1;
    lengthFactorKey = key;
    return lengthFactorValue;
  }
  function pathFor(plan) {
    const mode = plan.geometryMode || 'raw';
    const isCurrent = plan.points === points || (normalizedPointsCache && plan.points === normalizedPointsCache);
    const signature = isCurrent
      ? 'v:' + pointsVersion + '|' + Boolean(plan.closed) + '|' + mode
      : (plan._geomKey || (plan._geomKey = JSON.stringify([plan.points, plan.closed, mode])));
    if (signature === routeGeometryKey && routeGeometryCache) return routeGeometryCache;
    let path = removeAdjacentDuplicates(plan.points.map(p => p.slice()), false);
    if (path.length < 2) return cacheRouteGeometry(signature, path, plan.closed);
    if (plan.closed && distance(path[0], path[path.length - 1]) > ROUTE_POINT_EPSILON_METERS) path.push(path[0].slice());
    const rawCum = [0];
    for (let i = 1; i < path.length; i++) rawCum.push(rawCum[i - 1] + distance(path[i - 1], path[i]));
    const rawLength = rawCum[rawCum.length - 1];
    if (!Number.isFinite(rawLength) || rawLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    if (mode === 'effective') return cacheRouteGeometry(signature, path, plan.closed, rawCum);
    const rounded = roundedPath(path, !!plan.closed), roundedLength = routeLength(rounded);
    if (!Number.isFinite(roundedLength) || roundedLength <= 0 || roundedLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    const smooth = smoothPath(rounded, !!plan.closed);
    const smoothCum = [0];
    for (let i = 1; i < smooth.length; i++) smoothCum.push(smoothCum[i - 1] + distance(smooth[i - 1], smooth[i]));
    const smoothLength = smoothCum[smoothCum.length - 1];
    if (!Number.isFinite(smoothLength) || smoothLength <= 0 || smoothLength > ROUTE_MAX_METERS) throw new Error('单圈路线需在 20 米至 200 公里之间');
    return cacheRouteGeometry(signature, smooth, plan.closed, smoothCum);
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
    if (!Number.isInteger(routeOffsetMeters) || routeOffsetMeters < 0 || routeOffsetMeters > 10) throw new Error('路线偏移范围为 0–10 米');
    if (normalizedPointsVersion !== pointsVersion || !normalizedPointsCache) {
      normalizedPointsCache = normalized(points);
      normalizedPointsVersion = pointsVersion;
    }
    const plan = { points: normalizedPointsCache, closed: $('closed').checked, paceSeconds, laps, paceVariationPercent, startDelaySeconds, routeOffsetMeters, geometryMode };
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
    const persistent = typeof state.error === 'string' ? state.error.trim() : '';
    if (persistent) {
      // A lifecycle/info event must not replace an unresolved service warning.
      if (!error || !text) text = persistent;
      else if (!String(text).includes(persistent)) text = persistent + '；' + String(text);
      error = true;
    }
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
    if (overlayTileLayer) { map.removeLayer(overlayTileLayer); overlayTileLayer = null; }
    const url = bridge ? 'https://appassets.androidplatform.net/tiles/' + source.id + '/{z}/{x}/{y}.' + (source.id === 'amapst' ? 'jpg' : 'png') : source.url;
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
      paintTileStatus(source.label + '已加载 · ' + (source.gcj ? '坐标已对齐' : 'WGS84'));
    });
    tileLayer.on('tileerror', () => {
      if (attempt !== mapAttempt) return;
      sourceFailures++;
      if (!sourceLoads && sourceFailures >= 2) nextMapSource();
      else if (sourceLoads) paintTileStatus(source.label + '部分区域未加载 · 可点重试', true);
    });
    tileLayer.addTo(map);
    if (source.overlay) {
      const road = source.overlay;
      const roadUrl = bridge ? 'https://appassets.androidplatform.net/tiles/' + road.id + '/{z}/{x}/{y}.png' : road.url;
      overlayTileLayer = L.tileLayer(roadUrl, { maxZoom: 19, maxNativeZoom: road.maxZoom, minZoom: 3, updateWhenIdle: true, keepBuffer: 1, interactive: false, attribution: '' });
      overlayTileLayer.addTo(map);
    }
    if (attempt === mapAttempt) tileTimer = setTimeout(() => checkTileTimeout(attempt), 12000);
    // 换源后按新坐标系重画已有标记与路线；存储坐标不变。
    rememberMapSource();
    drawRoute();
    renderFixedTarget();
    renderRealPosition();
    updateState(state);
  }
  function restoreMapSource() {
    try {
      const saved = localStorage.getItem('route-lab-mapsource');
      const index = sources.findIndex(source => source.id === saved);
      return index >= 0 ? index : 0;
    } catch (_) { return 0; }
  }
  function rememberMapSource() {
    try { localStorage.setItem('route-lab-mapsource', currentSource().id); } catch (_) { /* 地图源偏好不可持久化时保持默认。 */ }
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
      const screen = toDisplay(p[0], p[1]);
      if (!realMarker) realMarker = L.marker(screen, { icon: L.divIcon({ className: 'real-point', iconSize: [13, 13], iconAnchor: [6, 6] }) }).bindTooltip('真实位置 · 点击“回到蓝点”居中').addTo(map);
      else realMarker.setLatLng(screen);
      if (Number.isFinite(realPosition.accuracy) && realPosition.accuracy > 0) {
        if (!accuracyCircle) accuracyCircle = L.circle(screen, { radius: Math.min(5000, realPosition.accuracy), color: '#377ee7', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
        else accuracyCircle.setLatLng(screen).setRadius(Math.min(5000, realPosition.accuracy));
      }
      if (recenter) {
        map.setView(screen, 17);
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
    const beforeSnapshot = snapshotPoints();
    clearEffectiveGeometry(); points = points.map(p => p.slice());
    points[0] = [realPosition.latitude, realPosition.longitude];
    bumpPoints();
    try { readPlan(); }
    catch (e) { points = previous; geometryMode = previousMode; sourceOffsetMeters = previousSource; bumpPoints(); return notify('真实位置不能作为有效起点：' + e.message, true); }
    history.stack.push(beforeSnapshot);
    if (history.stack.length > history.limit) history.stack.shift();
    history.redo.length = 0;
    updatePlan(true, false); drawRoute(true);
    $('map-label').textContent = '路线首点已设为真实位置';
    notify('仅路线首点已替换为真实位置，其余路线点未移动；请检查路线后再开始。');
  }

  let routeLine = null, routeCasing = null, lastDrawnKey = null, draggingIndex = -1, livePaintPending = false, redrawPending = false, canvasRenderer = null;
  let aligningStart = false;
  let showWaypoints = false;
  const history = { stack: [], redo: [], limit: 100 };
  function snapshotPoints() {
    return {
      points: points.map(p => p.slice()),
      geometryMode,
      sourceOffsetMeters,
      virtualStart: virtualStart ? { ...virtualStart } : null
    };
  }
  function pushHistory() {
    history.stack.push(snapshotPoints());
    if (history.stack.length > history.limit) history.stack.shift();
    history.redo.length = 0;
  }
  function restorePoints(snapshot) {
    points = snapshot.points.map(p => p.slice());
    geometryMode = snapshot.geometryMode || 'raw';
    sourceOffsetMeters = snapshot.geometryMode === 'effective' ? snapshot.sourceOffsetMeters : null;
    virtualStart = snapshot.virtualStart ? { ...snapshot.virtualStart } : null;
    bumpPoints();
    updatePlan();
  }
  function scheduleRedraw() {
    if (redrawPending) return;
    redrawPending = true;
    const paint = () => { redrawPending = false; drawRoute(); };
    if (window.requestAnimationFrame) window.requestAnimationFrame(paint); else paint();
  }
  function routeCanvasRenderer() {
    if (!canvasRenderer && L.canvas) canvasRenderer = L.canvas({ padding: 0.3 });
    return canvasRenderer;
  }
  function segmentDistanceSquared(a, b, p) {
    const dx = b[0] - a[0], dy = b[1] - a[1], lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
    const px = a[0] + t * dx, py = a[1] + t * dy;
    return (p[0] - px) * (p[0] - px) + (p[1] - py) * (p[1] - py);
  }
  function onRouteLineClick(event) {
    if (L.DomEvent && L.DomEvent.stopPropagation) L.DomEvent.stopPropagation(event);
    if (uiMode !== 'route' || !editable() || !event || !event.latlng) return;
    if (points.length >= 5000) return notify('路线最多支持 5000 个点', true);
    let clicked;
    try {
      const data = toData(event.latlng.lat, event.latlng.wrap().lng);
      clicked = normalized([[data[0], data[1]]])[0];
    } catch (e) { return notify(e.message, true); }
    const screen = toDisplay(clicked[0], clicked[1]);
    let bestIndex = -1, bestDistance = Infinity;
    let prevDisplay = points.length ? toDisplay(points[0][0], points[0][1]) : null;
    for (let i = 0; i < points.length - 1; i++) {
      const nextDisplay = toDisplay(points[i + 1][0], points[i + 1][1]);
      const gap = segmentDistanceSquared(prevDisplay, nextDisplay, screen);
      if (gap < bestDistance) { bestDistance = gap; bestIndex = i; }
      prevDisplay = nextDisplay;
    }
    if (bestIndex < 0 || bestDistance > 0.0004) return;
    pushHistory();
    clearEffectiveGeometry(); points.splice(bestIndex + 1, 0, clicked); bumpPoints(); updatePlan();
    notify('已在路线中插入途经点 ' + (bestIndex + 2));
  }
  function deleteWaypoint(index) {
    if (!editable() || index < 0 || index >= points.length) return;
    pushHistory();
    clearEffectiveGeometry(); points.splice(index, 1); bumpPoints(); updatePlan();
    notify('已删除途经点 ' + (index + 1));
  }
  function paintLiveRouteLine() {
    if (livePaintPending) return;
    livePaintPending = true;
    const paint = () => {
      livePaintPending = false;
      if (!routeLine || !routeLine.setLatLngs) return;
      try {
        const path = pathFor({ points, closed: $('closed').checked, routeOffsetMeters: Number($('route-offset').value), geometryMode });
        if (path.length > 1) {
          const display = path.map(p => toDisplay(p[0], p[1]));
          if (routeCasing && routeCasing.setLatLngs) routeCasing.setLatLngs(display);
          routeLine.setLatLngs(display);
        }
      } catch (_) { /* keep the previous line while the dragged position is invalid. */ }
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(paint); else paint();
  }
  function drawRoute(fit = false) {
    if (!map || !routeLayer) return;
    let path = null, key = null, geometryError = null;
    try { path = pathFor({ points, closed: $('closed').checked, routeOffsetMeters: Number($('route-offset').value), geometryMode }); key = routeGeometryKey + (displayIsGcj() ? '#gcj' : '#wgs84') + (showWaypoints ? '#m1' : '#m0'); }
    catch (e) { geometryError = e.message; }
    if (path && !fit && key === lastDrawnKey && routeLine) return;
    lastDrawnKey = path ? key : null;
    routeLayer.clearLayers();
    routeLine = null;
    routeCasing = null;
    if (geometryError) {
      // Never leave markers on the map without their line: a "points but no
      // route" state makes base-map roads look like they cross the route.
      notify('路线未能绘制：' + geometryError, true);
      return;
    }
    if (path && path.length > 1) {
      let minLat = 90, maxLat = -90, minLng = 181, maxLng = -181;
      for (const p of path) {
        if (p[0] < minLat) minLat = p[0]; if (p[0] > maxLat) maxLat = p[0];
        if (p[1] < minLng) minLng = p[1]; if (p[1] > maxLng) maxLng = p[1];
      }
      const spanMeters = Math.max((maxLat - minLat) * 111195.08, (maxLng - minLng) * 111195.08 * Math.cos(((minLat + maxLat) / 2) * Math.PI / 180));
      if (spanMeters < 15) notify('路线所有点几乎重合（跨度不足 15 米），请检查路线数据是否被误改。', true);
      const display = path.map(p => toDisplay(p[0], p[1]));
      const options = { color: '#087f75', weight: 4, opacity: 0.95, interactive: true };
      if (path.length > 1500) { const renderer = routeCanvasRenderer(); if (renderer) options.renderer = renderer; }
      // White casing under the teal line keeps the route readable on busy base maps.
      const casing = { color: '#ffffff', weight: 8, opacity: 0.85, interactive: false };
      if (options.renderer) casing.renderer = options.renderer;
      routeCasing = L.polyline(display, casing).addTo(routeLayer);
      routeLine = L.polyline(display, options).addTo(routeLayer);
      if (routeLine.on) routeLine.on('click', onRouteLineClick);
    }
    const draggable = editable();
    // Large GPX files stay fast: the line retains all points, labels are sampled.
    // Numbered waypoint markers are hidden by default; only the virtual start
    // marker always shows, so imported tracks render as one complete line.
    const every = Math.max(1, Math.ceil(points.length / 70));
    points.forEach((p, i) => {
      const start = i === 0 && !!virtualStart;
      if (!start && !showWaypoints) return;
      if (!start && i % every !== 0 && i !== points.length - 1) return;
      const label = document.createElement('span');
      label.className = start ? 'waypoint virtual-waypoint' : 'waypoint'; label.textContent = start ? '起' : String(i + 1);
      const screen = toDisplay(p[0], p[1]);
      const marker = L.marker(screen, { icon: L.divIcon({ html: label, className: '', iconSize: [23, 23], iconAnchor: [11, 11] }), keyboard: false, draggable });
      marker.addTo(routeLayer);
      if (marker.on) {
        marker.on('dragstart', () => { if (!editable()) return; pushHistory(); draggingIndex = i; });
        marker.on('drag', () => {
          if (draggingIndex !== i || !editable()) return;
          const latlng = marker.getLatLng(); if (!latlng) return;
          try {
            const data = toData(latlng.lat, latlng.wrap().lng);
            points[i] = normalized([[data[0], data[1]]])[0];
            bumpPoints();
            paintLiveRouteLine();
          } catch (_) { /* keep the last valid position while dragging. */ }
        });
        marker.on('dragend', () => {
          if (draggingIndex !== i) return;
          draggingIndex = -1;
          clearEffectiveGeometry(); updatePlan();
        });
        marker.on('contextmenu', () => deleteWaypoint(i));
      }
    });
    if (fit && points.length > 1) map.fitBounds(L.latLngBounds(points.map(p => toDisplay(p[0], p[1]))), { padding: [32, 32], maxZoom: 17 });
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
    $('variation-value').textContent = variation === 0
      ? '匀速 · 固定按目标平均配速'
      : '±' + variation + '% · 平滑波动，平均配速随之浮动（不固定）';
    const routeOffset = Number($('route-offset').value);
    $('route-offset').disabled = !editable();
    $('route-offset-value').textContent = routeOffset === 0 ? '已关闭偏离 · 完全贴合路线' : '拟人偏离 · 每圈不同 · 峰值约 ±' + routeOffset + ' 米';
    let valid = false;
    try {
      const plan = readPlan(), baseTotal = routeMetricsCache.length * plan.laps;
      const total = baseTotal * deviationLengthFactor(plan.routeOffsetMeters);
      $('planned-distance').replaceChildren(document.createTextNode((total / 1000).toFixed(2) + ' '), Object.assign(document.createElement('small'), { textContent: 'km' }));
      $('planned-duration').textContent = (plan.paceVariationPercent > 0 ? '≈' : '') + formatTime(total * plan.paceSeconds / 1000);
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
    $('undo').disabled = !editable() || !history.stack.length;
    $('redo').disabled = !editable() || !history.redo.length;
    $('move-route').disabled = !editable() || !points.length;
    $('align-start').disabled = !editable() || !points.length;
    $('toggle-markers').disabled = !points.length;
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
    const routeOffset = storedInteger(plan.routeOffsetMeters, 2, 0, 10, '路线偏移');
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
    aligningStart = false;
    points = nextPoints; geometryMode = nextMode; sourceOffsetMeters = nextSourceOffset;
    virtualStart = nextVirtualStart; planningRoute = !!(draft && draft.planningRoute);
    bumpPoints();
    history.stack.length = 0; history.redo.length = 0;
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
    const disclaimer = '\n仅观察本机回调；输出请求成功不等于已生效，不代表第三方 App 接受。';
    if (!value) {
      probeObservation = '';
      $('probe-result').textContent = (active ? '等待回读 · 监听已启动，等待 GPS／网络位置回调…' : '启动模拟后开始回读；这里只观察 Android 回调，不改变定位输出。') + disclaimer;
      return;
    }
    const numeric = x => typeof x === 'number' && Number.isFinite(x);
    const signature = JSON.stringify(value), now = performance.now();
    if (signature !== probeObservation) { probeObservation = signature; probeObservationAt = now; }
    const age = numeric(value.ageMillis) && value.ageMillis >= 0 ? value.ageMillis + Math.max(0, now - probeObservationAt) : null;
    const sameRun = value.sameRun !== false && !(value.runId !== undefined && state.runId !== undefined && String(value.runId) !== String(state.runId));
    const fresh = age !== null && age <= 5000;
    const freshness = !sameRun ? '旧会话回读 · 等待本次回读' : age === null ? '回读年龄未知（旧版字段或时钟无效）' : (fresh ? '回读新鲜' : '回读过期') + ' · 单调时钟年龄 ' + (age / 1000).toFixed(1) + ' 秒';
    const validCoordinates = numeric(value.latitude) && numeric(value.longitude) && Math.abs(value.latitude) <= 90 && Math.abs(value.longitude) <= 180;
    const coordinates = validCoordinates ? '纬度 ' + value.latitude.toFixed(6) + '　经度 ' + value.longitude.toFixed(6) : '回读坐标无值';
    const accuracy = numeric(value.accuracy) && value.accuracy >= 0 ? '精度 ±' + Math.round(value.accuracy) + ' 米' : '精度未知';
    const speed = numeric(value.speedMps) && value.speedMps >= 0 ? '速度 ' + value.speedMps.toFixed(2) + ' 米/秒' : '速度未知';
    const comparable = sameRun && fresh && validCoordinates && numeric(value.distanceMeters) && value.distanceMeters >= 0
      && numeric(value.outputTimeDeltaMillis) && value.outputTimeDeltaMillis >= 0 && value.outputTimeDeltaMillis <= 1500
      && numeric(value.toleranceMeters) && value.toleranceMeters >= 0;
    let comparison = '坐标待核对 · 缺少同会话、相近单调时刻的输出样本';
    if (!sameRun) comparison = '坐标不作比较 · 旧会话不能判断当前输出';
    else if (age !== null && !fresh) comparison = '坐标不作当前判定 · 回读已过期';
    else if (comparable && (value.comparison === 'match' || value.comparison === 'mismatch')) {
      comparison = (value.comparison === 'match' ? '坐标相符' : '坐标不符') + ' · 与附近输出相差 ' + value.distanceMeters.toFixed(1) + ' 米'
        + ' · 时差 ' + value.outputTimeDeltaMillis + ' 毫秒 · 容差 ' + value.toleranceMeters.toFixed(1) + ' 米（含运动延迟）';
    }
    $('probe-result').textContent = freshness + '\n' + comparison + '\n提供者 ' + String(value.provider || 'unknown') + ' · 系统标记：' + (value.mock === true ? '模拟位置' : value.mock === false ? '非模拟位置' : '未知') + '\n' + coordinates + '\n' + accuracy + ' · ' + speed + disclaimer;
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
          const screen = toDisplay(p[0], p[1]);
          if (!movingMarker) movingMarker = L.marker(screen, { icon: L.divIcon({ className: 'moving-point', iconSize: [19, 19], iconAnchor: [9, 9] }), keyboard: false }).addTo(map);
          else movingMarker.setLatLng(screen);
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
    // Mirrors PaceProfile: each run draws a mean bias, so the average pace of a
    // varied run floats inside the band instead of being pinned to the nominal pace.
    const totalMeters = pathLength(plan) * plan.laps;
    const lengthFactor = deviationLengthFactor(plan.routeOffsetMeters);
    const averageSpeed = 1000 / plan.paceSeconds / lengthFactor;
    const nominalSeconds = totalMeters / (1000 / plan.paceSeconds) * lengthFactor, amplitude = plan.paceVariationPercent / 100;
    const cycles = Math.max(1, nominalSeconds / 90);
    const weights = [0.55, 0.30, 0.15];
    const phases = weights.map(() => Math.random() * Math.PI * 2);
    const bias = amplitude === 0 ? 0 : amplitude * (Math.random() * 2 - 1);
    function speedRatio(x) {
      let wave = 0;
      for (let i = 0; i < weights.length; i++) wave += weights[i] * Math.sin(Math.PI * 2 * (cycles + i) * x + phases[i]);
      return Math.max(0.25, 1 + bias + amplitude * wave);
    }
    const STEPS = 512, cost = [0];
    for (let i = 1; i <= STEPS; i++) {
      cost.push(cost[i - 1] + (1 / speedRatio((i - 1) / STEPS) + 1 / speedRatio(i / STEPS)) / 2 / STEPS);
    }
    const totalCost = cost[STEPS], totalSeconds = nominalSeconds * totalCost;
    function distanceFraction(t) {
      const target = totalSeconds <= 0 ? 0 : t / totalSeconds * totalCost;
      let low = 0, high = STEPS;
      while (low < high) { const middle = (low + high) >>> 1; if (cost[middle] < target) low = middle + 1; else high = middle; }
      if (low === 0) return 0;
      const span = cost[low] - cost[low - 1];
      const fraction = span <= 0 ? 0 : (target - cost[low - 1]) / span;
      return Math.min(1, (low - 1 + fraction) / STEPS);
    }
    return {
      totalSeconds,
      lengthFactor,
      distanceAt(seconds) {
        const t = Math.max(0, Math.min(totalSeconds, Number.isFinite(seconds) ? seconds : 0));
        if (t === 0) return 0;
        if (t >= totalSeconds) return totalMeters;
        return totalMeters * distanceFraction(t);
      },
      speedAt(seconds) {
        const t = Math.max(0, Math.min(totalSeconds, Number.isFinite(seconds) ? seconds : 0));
        return averageSpeed * speedRatio(distanceFraction(t)) * lengthFactor;
      }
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
    const { length } = routeMetricsCache, total = length * previewPlan.laps;
    const meters = previewProfile.distanceAt(seconds);
    const remaining = meters >= total ? length : meters % length;
    const lapIndex = Math.min(Math.max(0, previewPlan.laps - 1), Math.floor(meters / length));
    const coordinate = waiting || seconds === 0
      ? routeMetricsCache.path[0].slice()
      : deviatedCoordinateAt(remaining, lapIndex, previewPlan.routeOffsetMeters);
    const complete = seconds >= previewProfile.totalSeconds;
    const measuredTotal = total * previewProfile.lengthFactor, measuredMeters = meters * previewProfile.lengthFactor;
    Object.assign(previewState, { waiting, countdownSeconds, distanceMeters: measuredMeters, elapsedSeconds: Math.min(seconds, previewProfile.totalSeconds), totalMeters: measuredTotal, latitude: coordinate[0], longitude: coordinate[1], speedMps: waiting || previewState.paused || complete || seconds === 0 ? 0 : previewProfile.speedAt(seconds) });
    if (complete) Object.assign(previewState, { running: false, paused: false, finished: true, notice: '浏览器路线预览已完成，没有输出系统定位' });
    return previewState;
  }
  function poll() {
    try {
      const next = bridge
        ? JSON.parse(typeof bridge.getRuntimeState === 'function' ? bridge.getRuntimeState() : bridge.getState())
        : previewTick();
      updateState(next);
    } catch (e) { notify('暂未取得定位服务状态：' + e.message, true); }
  }

  if (window.L) {
    map = L.map('map', { zoomControl: false, attributionControl: true }).setView([39.9928, 116.389], 16);
    L.control.zoom({ position: 'topright' }).addTo(map);
    $('retry-map').addEventListener('click', () => selectMapSource(sourceIndex, true));
    $('switch-map').addEventListener('click', () => selectMapSource((sourceIndex + 1) % sources.length, true));
    selectMapSource(restoreMapSource(), true);
    routeLayer = L.layerGroup().addTo(map);
    map.on('click', event => {
      if (uiMode === 'fixed') {
        if (!fixedEditable()) return;
        try {
          const data = toData(event.latlng.lat, event.latlng.wrap().lng);
          setFixedTarget({ latitude: data[0], longitude: data[1] });
        } catch (e) { notify(e.message, true); }
        return;
      }
      if (!editable()) return;
      if (aligningStart) {
        aligningStart = false;
        try {
          const data = toData(event.latlng.lat, event.latlng.wrap().lng);
          alignRouteStart(normalized([[data[0], data[1]]])[0]);
        } catch (e) { notify(e.message, true); }
        return;
      }
      if (points.length >= 5000) return notify('路线最多支持 5000 个点', true);
      try {
        const data = toData(event.latlng.lat, event.latlng.wrap().lng);
        const next = normalized([[data[0], data[1]]])[0];
        pushHistory(); clearEffectiveGeometry(); points.push(next); bumpPoints(); updatePlan();
      } catch (e) { notify(e.message, true); }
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
        if (points.length === 1 && map) map.setView(toDisplay(points[0][0], points[0][1]), 17);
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
  $('center-virtual').addEventListener('click', () => { if (virtualStart && map) map.setView(toDisplay(virtualStart.latitude, virtualStart.longitude), 17); });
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
    if (fixedTarget && map) map.setView(toDisplay(fixedTarget.latitude, fixedTarget.longitude), 17);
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
  function trackOvalPoints(centerLat, centerLng) {
    // Standard 400 m track: two 84.39 m straights + two circular bends whose
    // radius is solved so the perimeter is exactly 400 m. Portrait layout
    // (straights run north–south), sampled every 5° so nothing re-rounds.
    const straight = 84.39, radius = (400 - 2 * straight) / (2 * Math.PI), half = straight / 2;
    const mPerDegLat = 6371008.8 * Math.PI / 180;
    const mPerDegLng = mPerDegLat * Math.cos(centerLat * Math.PI / 180);
    const local = (east, north) => [centerLat + north / mPerDegLat, centerLng + east / mPerDegLng];
    const points = [];
    for (let step = 0; step < 37; step++) {
      const angle = 5 * step * Math.PI / 180;
      points.push(local(radius * Math.cos(angle), half + radius * Math.sin(angle)));
    }
    points.push(local(-radius, -half));
    for (let step = 1; step < 37; step++) {
      const angle = (180 + 5 * step) * Math.PI / 180;
      points.push(local(radius * Math.cos(angle), -half + radius * Math.sin(angle)));
    }
    points.push(points[0].slice());
    return points;
  }
  $('undo').addEventListener('click', () => { if (!editable() || !history.stack.length) return; history.redo.push(snapshotPoints()); restorePoints(history.stack.pop()); });
  $('redo').addEventListener('click', () => { if (!editable() || !history.redo.length) return; history.stack.push(snapshotPoints()); restorePoints(history.redo.pop()); });
  $('clear').addEventListener('click', () => { if (editable()) { aligningStart = false; pushHistory(); clearEffectiveGeometry(); points = []; bumpPoints(); updatePlan(); notify('路线已清空'); } });
  $('move-route').addEventListener('click', () => {
    if (!editable() || !map || !points.length) return;
    let target;
    try {
      const center = map.getCenter();
      const data = toData(center.lat, center.lng);
      if (!Number.isFinite(data[0]) || !Number.isFinite(data[1])) throw new Error();
      target = normalized([[data[0], data[1]]])[0];
    } catch (e) { return notify('无法读取当前地图中心：' + (e.message || '坐标无效'), true); }
    const centroid = [points.reduce((sum, p) => sum + p[0], 0) / points.length, points.reduce((sum, p) => sum + p[1], 0) / points.length];
    const deltaLat = target[0] - centroid[0], deltaLng = target[1] - centroid[1];
    const moved = points.map(p => [p[0] + deltaLat, p[1] + deltaLng]);
    try { normalized(moved); } catch (e) { return notify('移动后超出坐标范围：' + e.message, true); }
    pushHistory();
    points = moved;
    bumpPoints();
    if (virtualStart) virtualStart = { latitude: virtualStart.latitude + deltaLat, longitude: virtualStart.longitude + deltaLng };
    updatePlan();
    notify('路线已整体平移到当前地图中心，形状与长度不变');
  });
  $('align-start').addEventListener('click', () => {
    if (!editable() || !points.length) return;
    if (aligningStart) {
      aligningStart = false;
      notify('已取消起点对齐');
      return;
    }
    aligningStart = true;
    notify('请在地图上点一下你标记的起点位置，整条路线将平移过去，起点锁定到该点（形状不变）');
  });
  function alignRouteStart(target) {
    const deltaLat = target[0] - points[0][0], deltaLng = target[1] - points[0][1];
    const moved = points.map(p => [p[0] + deltaLat, p[1] + deltaLng]);
    try { normalized(moved); } catch (e) { return notify('对齐后超出坐标范围：' + e.message, true); }
    pushHistory();
    points = moved;
    bumpPoints();
    if (virtualStart) virtualStart = { latitude: virtualStart.latitude + deltaLat, longitude: virtualStart.longitude + deltaLng };
    updatePlan();
    notify('路线起点已锁定到你标记的位置，形状与长度不变');
  }
  $('sample').addEventListener('click', () => {
    if (!editable()) return;
    aligningStart = false;
    const center = map ? map.getCenter() : { lat: 39.9928, lng: 116.389 };
    const origin = toData(center.lat, center.lng);
    pushHistory();
    clearEffectiveGeometry(); points = trackOvalPoints(origin[0], origin[1]); bumpPoints();
    $('closed').checked = true;
    $('map-label').textContent = '跑道环线 · 请检查位置';
    updatePlan(); drawRoute(true); notify('已在当前地图中心生成 400 米标准跑道环线（两条直道+两个半圆弯），请检查位置后再开始。');
  });
  $('toggle-markers').addEventListener('click', () => {
    if (!points.length) return;
    showWaypoints = !showWaypoints;
    $('toggle-markers').textContent = showWaypoints ? '隐藏标点' : '显示标点';
    scheduleRedraw();
  });
  for (const id of ['closed', 'pace', 'laps', 'pace-variation', 'route-offset', 'start-delay']) $(id).addEventListener('input', () => {
    if (!editable()) return;
    if (id === 'closed') { clearEffectiveGeometry(); updatePlan(true, false); scheduleRedraw(); return; }
    updatePlan(true, false);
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
      const beforeSnapshot = snapshotPoints();
      const previous = points, previousMode = geometryMode, previousSource = sourceOffsetMeters;
      clearEffectiveGeometry(); points = next; bumpPoints();
      try { readPlan(); } catch (e) { points = previous; geometryMode = previousMode; sourceOffsetMeters = previousSource; bumpPoints(); throw e; }
      history.stack.push(beforeSnapshot);
      if (history.stack.length > history.limit) history.stack.shift();
      history.redo.length = 0;
      aligningStart = false;
      updatePlan(); drawRoute(true); $('map-label').textContent = 'WGS84 · 手动坐标路线'; closeDialog('coordinates-dialog');
    } catch (e) { $('coordinate-error').textContent = e.message; }
  });
  $('start').addEventListener('click', () => {
    aligningStart = false;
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
    // Mirror GpxSampler.limitPoints: area + lengthLoss^2 priority queue so
    // collinear out-and-back reversal tips survive browser GPX export too.
    const n = source.length;
    const prev = new Int32Array(n), next = new Int32Array(n), ver = new Int32Array(n), removed = new Uint8Array(n);
    for (let i = 0; i < n; i++) { prev[i] = i - 1; next[i] = i + 1 < n ? i + 1 : -1; }
    const heap = [];
    const less = (a, b) => a.imp < b.imp || (a.imp === b.imp && a.idx < b.idx);
    const pushHeap = item => {
      let i = heap.length; heap.push(item);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(heap[i], heap[p])) break;
        const t = heap[i]; heap[i] = heap[p]; heap[p] = t; i = p;
      }
    };
    const popHeap = () => {
      if (!heap.length) return null;
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0, len = heap.length;
        while (true) {
          let s = i, l = (i << 1) + 1, r = l + 1;
          if (l < len && less(heap[l], heap[s])) s = l;
          if (r < len && less(heap[r], heap[s])) s = r;
          if (s === i) break;
          const t = heap[i]; heap[i] = heap[s]; heap[s] = t; i = s;
        }
      }
      return top;
    };
    const pushCandidate = idx => {
      const v = ++ver[idx];
      const cur = source[idx], p = source[prev[idx]], q = source[next[idx]];
      const toPrev = distance(cur, p), toNext = distance(cur, q);
      const bPrev = bearing(cur, p) * Math.PI / 180, bNext = bearing(cur, q) * Math.PI / 180;
      const ax = toPrev * Math.sin(bPrev), ay = toPrev * Math.cos(bPrev);
      const bx = toNext * Math.sin(bNext), by = toNext * Math.cos(bNext);
      const area = Math.abs(ax * by - ay * bx) * 0.5;
      const lengthLoss = Math.max(0, toPrev + toNext - distance(p, q));
      pushHeap({ idx, ver: v, imp: area + lengthLoss * lengthLoss });
    };
    for (let i = 1; i < n - 1; i++) pushCandidate(i);
    let count = n;
    while (count > limit) {
      const cand = popHeap();
      if (!cand) break;
      if (removed[cand.idx] || ver[cand.idx] !== cand.ver) continue;
      removed[cand.idx] = 1;
      count--;
      const p = prev[cand.idx], q = next[cand.idx];
      next[p] = q; prev[q] = p;
      if (prev[p] >= 0) pushCandidate(p);
      if (next[q] >= 0) pushCandidate(q);
    }
    const result = [];
    for (let idx = 0; idx >= 0; idx = next[idx]) result.push(source[idx].slice());
    return result;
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
        const beforeSnapshot = snapshotPoints();
        const previous = { points, geometryMode, sourceOffsetMeters, closed:$('closed').checked, laps:$('laps').value, offset:$('route-offset').value };
        points = next; clearEffectiveGeometry(); bumpPoints();
        if (metadata) {
          geometryMode = 'effective'; sourceOffsetMeters = metadata.sourceOffsetMeters;
          $('closed').checked = metadata.closed; $('route-offset').value = String(metadata.sourceOffsetMeters);
          if (!metadata.closed) $('laps').value = '1';
        }
        try { readPlan(); } catch (e) {
          points = previous.points; geometryMode = previous.geometryMode; sourceOffsetMeters = previous.sourceOffsetMeters;
          $('closed').checked = previous.closed; $('laps').value = previous.laps; $('route-offset').value = previous.offset; bumpPoints(); throw e;
        }
        if (previous.points.length) {
          history.stack.push(beforeSnapshot);
          if (history.stack.length > history.limit) history.stack.shift();
          history.redo.length = 0;
        }
        aligningStart = false;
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
