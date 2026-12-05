package dev.dsh.routelab;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import android.util.Xml;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.PriorityQueue;

public final class MainActivity extends Activity {
    private static final int PERMISSIONS = 71, IMPORT_GPX = 81, EXPORT_GPX = 82;
    private static final String GPX_NAMESPACE = "http://www.topografix.com/GPX/1/1";
    private static final String ROUTELAB_GPX_NAMESPACE = "urn:dev.dsh.routelab:gpx";
    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private SharedPreferences prefs;
    private volatile String localError = "", localNotice = "";
    private String pendingAction = "", pendingPlan = "", pendingFixed = "", pendingExport = "";
    private JSONObject pendingEvent;
    private boolean pageReady, permissionPending;
    private LocationManager locations;
    private LocationListener locationListener;
    private boolean foundLocation;
    private int locationGeneration;
    private Runnable locationTimeout;
    private volatile boolean locating;
    private volatile JSONObject realLocation;
    private LocationListener probeListener;
    private Runnable probeMonitor;
    private volatile boolean probeActive;
    private volatile JSONObject probeLocation;
    private volatile int probeCount;
    private MapResources mapResources;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("route_lab", MODE_PRIVATE);
        locations = (LocationManager) getSystemService(LOCATION_SERVICE);
        MockLocationService.recoverStaleProviders(this);
        if (state != null) pendingExport = state.getString("pendingExport", "");
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(245, 247, 245));
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets pads = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(pads.left, pads.top, pads.right, pads.bottom);
                return WindowInsets.CONSUMED;
            }
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(245, 247, 245));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setAllowFileAccessFromFileURLs(false);
        web.getSettings().setAllowUniversalAccessFromFileURLs(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(true);
        mapResources = new MapResources(this);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return mapResources.intercept(request.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (MapResources.isLocal(uri) && uri.getPath() != null && uri.getPath().startsWith("/assets/")) return false;
                if ("https".equals(uri.getScheme()) && request.hasGesture()) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) { setError("没有找到可打开链接的浏览器"); }
                }
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (pendingEvent != null) {
                    JSONObject event = pendingEvent;
                    pendingEvent = null;
                    sendEvent(event);
                }
                if (realLocation == null && !MockLocationService.isRunning()
                        && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                    locateRealPosition();
                }
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        root.requestApplyInsets();
        web.loadUrl(MapResources.HOME);
    }

    public final class Bridge {
        @JavascriptInterface public String getState() {
            JSONObject out = MockLocationService.snapshot();
            try {
                out.put("version", "1.0.6");
                if (!out.has("waiting")) out.put("waiting", false);
                if (!out.has("countdownSeconds")) out.put("countdownSeconds", 0);
                out.put("probeActive", probeActive).put("probeCount", probeCount);
                out.put("probeLocation", probeLocation == null ? JSONObject.NULL : probeLocation);
                String fixed = prefs.getString("fixed_position", "");
                out.put("savedFixedPosition", fixed.length() == 0 ? JSONObject.NULL : new JSONObject(fixed));
                out.put("locating", locating);
                out.put("realLocation", realLocation == null ? JSONObject.NULL : realLocation);
                out.put("mockAllowed", MockLocationService.mockAllowed(MainActivity.this));
                out.put("fineLocationGranted", checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED);
                String saved = prefs.getString("saved_plan", "");
                out.put("savedPlan", saved.length() == 0 ? JSONObject.NULL : new JSONObject(saved));
                if (localError.length() > 0) out.put("error", localError);
                if (localNotice.length() > 0) out.put("notice", localNotice);
            } catch (JSONException ignored) { }
            return out.toString();
        }
        @JavascriptInterface public String savePlan(String text) {
            if (MockLocationService.isRunning() && !MockLocationService.isFixedRunning()) return "运行中请先停止再修改路线";
            try {
                if (text != null && text.length() < 1500000 && new JSONObject(text).getJSONArray("points").length() == 0) {
                    prefs.edit().remove("saved_plan").apply();
                    return "";
                }
                AppPlan plan = AppPlan.parse(text);
                prefs.edit().putString("saved_plan", plan.toJson().toString()).apply();
                return "";
            } catch (Exception e) { return message(e); }
        }
        @JavascriptInterface public void start(String text) {
            main.post(() -> {
                if (MockLocationService.isRunning() && !MockLocationService.isFixedRunning()) { setError("已有运行中的路线模拟，请先停止"); return; }
                if (permissionPending) { setError("请先完成当前权限请求，再重试此操作"); return; }
                try {
                    AppPlan plan = AppPlan.parse(text);
                    pendingPlan = plan.toJson().toString();
                    prefs.edit().putString("saved_plan", pendingPlan).apply();
                    localError = ""; localNotice = "";
                    ensurePermissions("start");
                } catch (Exception e) { setError(message(e)); }
            });
        }
        @JavascriptInterface public String saveFixedPosition(String text) {
            try {
                FixedPosition position = FixedPosition.parse(text);
                prefs.edit().putString("fixed_position", position.toJson().toString()).apply();
                return "";
            } catch (Exception e) { return message(e); }
        }
        @JavascriptInterface public void setFixedPosition(String text) {
            main.post(() -> {
                if (MockLocationService.isRunning() && !MockLocationService.isFixedRunning()) {
                    setError("请先停止路线模拟，再使用定点模拟"); return;
                }
                if (permissionPending) { setError("请先完成当前权限请求，再重试此操作"); return; }
                try {
                    pendingFixed = FixedPosition.parse(text).toJson().toString();
                    localError = ""; localNotice = "";
                    ensurePermissions("fixed");
                } catch (Exception e) { setError(message(e)); }
            });
        }
        @JavascriptInterface public void pauseResume() {
            main.post(() -> {
                localError = ""; localNotice = "";
                if (MockLocationService.isRunning()) startService(new Intent(MainActivity.this, MockLocationService.class).setAction(MockLocationService.PAUSE));
            });
        }
        @JavascriptInterface public void stop() {
            main.post(() -> {
                pendingAction = ""; pendingPlan = ""; pendingFixed = "";
                stopLocationProbeInternal("模拟已停止，回读监听已结束", true);
                localError = ""; localNotice = "";
                startService(new Intent(MainActivity.this, MockLocationService.class).setAction(MockLocationService.STOP));
            });
        }
        @JavascriptInterface public void openMockSettings() {
            main.post(() -> openSettings(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS));
        }
        @JavascriptInterface public void openLocationSettings() {
            main.post(() -> openSettings(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
        }
        @JavascriptInterface public void requestLocation() {
            main.post(() -> {
                if (MockLocationService.isRunning()) { setError("请先停止模拟，再获取真实位置"); return; }
                localError = ""; localNotice = "";
                ensurePermissions("locate");
            });
        }
        @JavascriptInterface public void startLocationProbe() {
            main.post(() -> {
                if (!MockLocationService.isRunning()) { sendProbeError("请先启动定点或路线模拟，再开始回读测试"); return; }
                if (permissionPending) { sendProbeError("请先完成当前权限请求，再重试回读"); return; }
                ensurePermissions("probe");
            });
        }
        @JavascriptInterface public void stopLocationProbe() {
            main.post(() -> stopLocationProbeInternal("回读已停止", true));
        }
        @JavascriptInterface public void importGpx() {
            main.post(() -> {
                if (MockLocationService.isRunning()) { setError("请先停止，再导入路线"); return; }
                Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                try { startActivityForResult(choose, IMPORT_GPX); }
                catch (ActivityNotFoundException e) { setError("系统文件选择器不可用，可改用手动坐标输入"); }
            });
        }
        @JavascriptInterface public void exportGpx(String text) {
            main.post(() -> {
                try {
                    AppPlan plan = AppPlan.parse(text);
                    double[][] effective = plan.route.routePoints(), exported = limitGpxPoints(effective, 5000);
                    int sourceOffset = "effective".equals(plan.geometryMode) ? plan.sourceOffsetMeters : plan.routeOffsetMeters;
                    StringBuilder xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"RouteLab\" xmlns=\"" + GPX_NAMESPACE + "\" xmlns:routeLab=\"" + ROUTELAB_GPX_NAMESPACE + "\"><trk><name>轨迹模拟器路线</name><extensions><routeLab:effective-track kind=\"effective\" version=\"1\" closed=\"");
                    xml.append(plan.closed).append("\" source-offset-meters=\"").append(sourceOffset)
                        .append("\" sampled=\"").append(exported.length < effective.length)
                        .append("\" source-point-count=\"").append(effective.length).append("\"/></extensions><trkseg>\n");
                    for (double[] p : exported) appendGpxPoint(xml, p);
                    xml.append("</trkseg></trk></gpx>\n");
                    if (xml.toString().getBytes(StandardCharsets.UTF_8).length > 2 * 1024 * 1024) throw new IllegalArgumentException("导出的 GPX 文件超过 2 MB");
                    pendingExport = xml.toString();
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/gpx+xml").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE, "route-lab.gpx");
                    startActivityForResult(save, EXPORT_GPX);
                } catch (Exception e) { setError(message(e)); }
            });
        }
    }

    private static final class GpxNode {
        int previous, next, version;
        boolean removed;
        GpxNode(int previous, int next) { this.previous = previous; this.next = next; }
    }

    private static final class GpxCandidate {
        final int index, version;
        final double area;
        GpxCandidate(int index, int version, double area) { this.index = index; this.version = version; this.area = area; }
    }

    private static double[][] limitGpxPoints(double[][] source, int limit) {
        if (source == null || source.length < 2) throw new IllegalArgumentException("GPX 路线点不足");
        if (limit < 2) throw new IllegalArgumentException("GPX 点数上限无效");
        if (source.length <= limit) {
            double[][] copy = new double[source.length][2];
            for (int i = 0; i < source.length; i++) copy[i] = source[i].clone();
            return copy;
        }
        final GpxNode[] nodes = new GpxNode[source.length];
        for (int i = 0; i < source.length; i++) nodes[i] = new GpxNode(i - 1, i + 1 < source.length ? i + 1 : -1);
        PriorityQueue<GpxCandidate> candidates = new PriorityQueue<GpxCandidate>(Math.min(source.length, 8192), new Comparator<GpxCandidate>() {
            @Override public int compare(GpxCandidate a, GpxCandidate b) {
                int areaOrder = Double.compare(a.area, b.area);
                return areaOrder != 0 ? areaOrder : Integer.compare(a.index, b.index);
            }
        });
        for (int i = 1; i < source.length - 1; i++) pushGpxCandidate(source, nodes, candidates, i);
        int count = source.length;
        while (count > limit) {
            GpxCandidate candidate = candidates.poll();
            if (candidate == null) throw new IllegalArgumentException("GPX 路线无法抽稀到点数上限");
            GpxNode node = nodes[candidate.index];
            if (node.removed || node.version != candidate.version) continue;
            node.removed = true;
            count--;
            GpxNode previous = nodes[node.previous], next = nodes[node.next];
            previous.next = node.next;
            next.previous = node.previous;
            if (previous.previous >= 0) pushGpxCandidate(source, nodes, candidates, node.previous);
            if (next.next >= 0) pushGpxCandidate(source, nodes, candidates, node.next);
        }
        double[][] result = new double[count][2];
        int index = 0, output = 0, lastIndex = -1;
        while (index >= 0) {
            result[output++] = source[index].clone();
            lastIndex = index;
            index = nodes[index].next;
        }
        if (output != count || lastIndex != source.length - 1) throw new IllegalStateException("GPX 路线抽稀结果无效");
        return result;
    }

    private static void pushGpxCandidate(double[][] source, GpxNode[] nodes, PriorityQueue<GpxCandidate> candidates, int index) {
        GpxNode node = nodes[index];
        node.version++;
        double[] current = source[index];
        double[] previous = source[node.previous];
        double[] next = source[node.next];
        double toPrevious = RouteEngine.distanceMeters(current[0], current[1], previous[0], previous[1]);
        double toNext = RouteEngine.distanceMeters(current[0], current[1], next[0], next[1]);
        double previousBearing = Math.toRadians(RouteEngine.bearingDegrees(current[0], current[1], previous[0], previous[1]));
        double nextBearing = Math.toRadians(RouteEngine.bearingDegrees(current[0], current[1], next[0], next[1]));
        double ax = toPrevious * Math.sin(previousBearing), ay = toPrevious * Math.cos(previousBearing);
        double bx = toNext * Math.sin(nextBearing), by = toNext * Math.cos(nextBearing);
        double area = Math.abs(ax * by - ay * bx) * 0.5;
        candidates.add(new GpxCandidate(index, node.version, area));
    }

    private static void appendGpxPoint(StringBuilder xml, double[] point) {
        xml.append("<trkpt lat=\"").append(point[0]).append("\" lon=\"").append(point[1]).append("\"/>\n");
    }

    private void ensurePermissions(String action) {
        if (permissionPending) { setError("请先完成当前权限请求，再重试此操作"); return; }
        List<String> wanted = new ArrayList<String>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            wanted.add(Manifest.permission.ACCESS_COARSE_LOCATION);
            wanted.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (("start".equals(action) || "fixed".equals(action)) && Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && !prefs.getBoolean("notification_asked", false)) {
            wanted.add(Manifest.permission.POST_NOTIFICATIONS);
            prefs.edit().putBoolean("notification_asked", true).apply();
        }
        if (!wanted.isEmpty()) {
            pendingAction = action;
            permissionPending = true;
            requestPermissions(wanted.toArray(new String[0]), PERMISSIONS);
        } else performAction(action);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode != PERMISSIONS) return;
        permissionPending = false;
        String action = pendingAction;
        pendingAction = "";
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            setError("需要精确位置权限。请在系统权限页允许定位，并选择精确位置");
            return;
        }
        performAction(action);
    }

    private void performAction(String action) {
        if ("locate".equals(action)) {
            if (MockLocationService.isRunning()) { setError("请先停止模拟，再获取真实位置"); return; }
            locateRealPosition(); return;
        }
        if ("probe".equals(action)) { startLocationProbeNow(); return; }
        if ("fixed".equals(action)) {
            try {
                if (MockLocationService.isRunning() && !MockLocationService.isFixedRunning()) throw new IllegalStateException("请先停止路线模拟");
                FixedPosition position = FixedPosition.parse(pendingFixed);
                stopLocationUpdates();
                prefs.edit().putString("fixed_position", position.toJson().toString()).apply();
                Intent fixed = new Intent(this, MockLocationService.class).setAction(MockLocationService.FIXED).putExtra("position", position.toJson().toString());
                if (MockLocationService.isRunning()) startService(fixed); else startForegroundService(fixed);
            } catch (Exception e) { setError(message(e)); }
            return;
        }
        if (!"start".equals(action)) return;
        try {
            if (MockLocationService.isRunning() && !MockLocationService.isFixedRunning()) throw new IllegalStateException("已有运行中的路线模拟，请先停止");
            if (pendingPlan.length() == 0) throw new IllegalArgumentException("请先选择路线");
            stopLocationUpdates();
            prefs.edit().putString("saved_plan", pendingPlan).apply();
            Intent start = new Intent(this, MockLocationService.class).setAction(MockLocationService.START).putExtra("plan", pendingPlan);
            if (MockLocationService.isRunning()) startService(start); else startForegroundService(start);
        } catch (RuntimeException e) { setError(message(e)); }
    }

    private void locateRealPosition() {
        stopLocationUpdates();
        foundLocation = false;
        if (Build.VERSION.SDK_INT >= 28 && !locations.isLocationEnabled()) {
            setError("手机系统定位未打开，请先打开定位开关"); return;
        }
        final int generation = locationGeneration;
        locating = true;
        localNotice = "正在获取真实位置，请稍候";
        locationListener = new LocationListener() {
            @Override public void onLocationChanged(Location value) {
                if (generation != locationGeneration || value == null || value.isFromMockProvider()) return;
                long age = SystemClock.elapsedRealtimeNanos() - value.getElapsedRealtimeNanos();
                if (age < 0 || age > 120000000000L) return;
                foundLocation = true;
                reportLocation(value);
                if (value.hasAccuracy() && value.getAccuracy() <= 30) stopLocationUpdates();
            }
            @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
            @Override public void onProviderEnabled(String provider) { }
            @Override public void onProviderDisabled(String provider) { }
        };
        boolean subscribed = false;
        Location best = null;
        for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, "fused"}) {
            try {
                if (!locations.isProviderEnabled(provider)) continue;
                Location last = locations.getLastKnownLocation(provider);
                if (last != null && !last.isFromMockProvider()) {
                    long age = SystemClock.elapsedRealtimeNanos() - last.getElapsedRealtimeNanos();
                    if (age >= 0 && age < 120000000000L && (best == null || last.getElapsedRealtimeNanos() > best.getElapsedRealtimeNanos())) best = last;
                }
                locations.requestLocationUpdates(provider, 1000, 0, locationListener, Looper.getMainLooper());
                subscribed = true;
            } catch (IllegalArgumentException ignored) {
                // Some phones have no network/fused provider. Continue with available providers.
            } catch (SecurityException e) {
                stopLocationUpdates(); setError("定位权限不可用，请允许精确位置权限后重试"); return;
            }
        }
        if (best != null) { foundLocation = true; reportLocation(best); }
        if (!subscribed) { stopLocationUpdates(); setError("暂时没有可用的定位源，请检查系统定位设置"); return; }
        locationTimeout = () -> {
            if (generation != locationGeneration) return;
            stopLocationUpdates();
            sendNotice(foundLocation ? "已取得位置；蓝点为真实位置，地图下方可查看坐标与精度" : "暂未取得真实位置，可到室外重试；当前地图中心不代表真实位置");
        };
        main.postDelayed(locationTimeout, 30000);
    }

    private void reportLocation(Location location) {
        try {
            long ageMillis = Math.max(0, (SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos()) / 1000000L);
            JSONObject event = new JSONObject().put("type", "location").put("latitude", location.getLatitude()).put("longitude", location.getLongitude())
                .put("accuracy", location.hasAccuracy() ? location.getAccuracy() : JSONObject.NULL)
                .put("timestamp", System.currentTimeMillis() - ageMillis).put("provider", location.getProvider());
            realLocation = event;
            localNotice = "已取得真实位置";
            sendEvent(event);
        } catch (JSONException ignored) { }
    }

    private void startLocationProbeNow() {
        if (!MockLocationService.isRunning()) { sendProbeError("请先启动定点或路线模拟，再开始回读测试"); return; }
        stopLocationProbeInternal("", false);
        probeActive = true;
        probeCount = 0;
        probeLocation = null;
        probeListener = new LocationListener() {
            @Override public void onLocationChanged(Location value) {
                if (!probeActive || value == null) return;
                if (!MockLocationService.isRunning()) {
                    stopLocationProbeInternal("模拟已结束，回读监听已结束", true);
                    return;
                }
                boolean mock = Build.VERSION.SDK_INT >= 31 ? value.isMock() : value.isFromMockProvider();
                try {
                    JSONObject result = new JSONObject()
                        .put("type", "probeLocation")
                        .put("latitude", value.getLatitude())
                        .put("longitude", value.getLongitude())
                        .put("provider", value.getProvider() == null ? "unknown" : value.getProvider())
                        .put("mock", mock)
                        .put("accuracy", value.hasAccuracy() ? value.getAccuracy() : JSONObject.NULL)
                        .put("speedMps", value.hasSpeed() ? value.getSpeed() : JSONObject.NULL)
                        .put("timestamp", value.getTime());
                    probeLocation = result;
                    probeCount++;
                    sendEvent(result);
                } catch (JSONException ignored) { }
            }
            @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
            @Override public void onProviderEnabled(String provider) { }
            @Override public void onProviderDisabled(String provider) { }
        };
        boolean subscribed = false;
        for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
                locations.requestLocationUpdates(provider, 0, 0, probeListener, Looper.getMainLooper());
                subscribed = true;
            } catch (IllegalArgumentException ignored) {
                // A device may omit the network provider; keep any provider that did subscribe.
            } catch (SecurityException e) {
                stopLocationProbeInternal("定位回读权限不可用，请检查精确位置权限", true);
                return;
            }
        }
        if (!subscribed) {
            stopLocationProbeInternal("系统未提供可回读的 GPS／网络测试提供者", true);
            return;
        }
        sendProbeStatus("正在监听 GPS／网络回调；等待系统位置更新");
        probeMonitor = new Runnable() {
            @Override public void run() {
                if (!probeActive) return;
                if (!MockLocationService.isRunning()) {
                    stopLocationProbeInternal("模拟已结束，回读监听已结束", true);
                } else main.postDelayed(this, 500);
            }
        };
        main.postDelayed(probeMonitor, 500);
    }

    private void stopLocationProbeInternal(String reason, boolean notify) {
        if (probeMonitor != null) { main.removeCallbacks(probeMonitor); probeMonitor = null; }
        if (probeListener != null) {
            try { locations.removeUpdates(probeListener); } catch (RuntimeException ignored) { }
            probeListener = null;
        }
        boolean wasActive = probeActive;
        probeActive = false;
        probeCount = 0;
        probeLocation = null;
        if (notify && (wasActive || reason.length() > 0)) {
            try { sendEvent(new JSONObject().put("type", "probeStopped").put("message", reason)); }
            catch (JSONException ignored) { }
        }
    }

    private void sendProbeStatus(String text) {
        try { sendEvent(new JSONObject().put("type", "probeStatus").put("active", probeActive).put("message", text)); }
        catch (JSONException ignored) { }
    }

    private void sendProbeError(String text) {
        try { sendEvent(new JSONObject().put("type", "probeError").put("message", text)); }
        catch (JSONException ignored) { }
    }

    private void stopLocationUpdates() {
        locationGeneration++;
        locating = false;
        if (locationTimeout != null) { main.removeCallbacks(locationTimeout); locationTimeout = null; }
        if (locationListener != null) {
            try { locations.removeUpdates(locationListener); } catch (RuntimeException ignored) { }
            locationListener = null;
        }
    }

    private void openSettings(String action) {
        try { startActivity(new Intent(action)); }
        catch (ActivityNotFoundException e) {
            try { startActivity(new Intent(Settings.ACTION_SETTINGS)); }
            catch (ActivityNotFoundException ignored) { setError("请手动打开系统设置中的开发者选项或定位设置"); }
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        if (requestCode == IMPORT_GPX) {
            if (MockLocationService.isRunning()) { setError("请先停止模拟，再导入路线"); return; }
            new Thread(() -> {
                try {
                    byte[] bytes;
                    try (InputStream input = getContentResolver().openInputStream(uri)) {
                        if (input == null) throw new IllegalArgumentException("未能打开所选文件");
                        ByteArrayOutputStream output = new ByteArrayOutputStream();
                        byte[] buffer = new byte[4096]; int n;
                        while ((n = input.read(buffer)) != -1) {
                            if (output.size() + n > 2 * 1024 * 1024) throw new IllegalArgumentException("GPX 文件请小于 2 MB");
                            output.write(buffer, 0, n);
                        }
                        bytes = output.toByteArray();
                    }
                    sendEvent(parseGpx(new String(bytes, StandardCharsets.UTF_8)));
                } catch (Exception e) { setError(message(e)); }
            }, "gpx-import").start();
        } else if (requestCode == EXPORT_GPX && pendingExport.length() > 0) {
            final String xml = pendingExport;
            pendingExport = "";
            new Thread(() -> {
                try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                    if (output == null) throw new IllegalArgumentException("未能写入所选文件");
                    output.write(xml.getBytes(StandardCharsets.UTF_8));
                    sendNotice("GPX 路线已保存");
                } catch (Exception e) { setError(message(e)); }
            }, "gpx-export").start();
        }
    }

    private static boolean gpxNamespace(String namespace) {
        return namespace == null || namespace.length() == 0 || GPX_NAMESPACE.equals(namespace);
    }

    private static int gpxInteger(String value, int maximum) {
        if (value == null || !value.matches("[0-9]+")) throw new IllegalArgumentException("不支持或无效的 RouteLab 路线标记");
        try {
            int result = Integer.parseInt(value);
            if (result < 0 || result > maximum) throw new NumberFormatException();
            return result;
        } catch (NumberFormatException e) { throw new IllegalArgumentException("不支持或无效的 RouteLab 路线标记"); }
    }

    private static JSONObject parseGpx(String xml) throws Exception {
        if (xml.toUpperCase(java.util.Locale.ROOT).contains("<!DOCTYPE")) throw new IllegalArgumentException("GPX 文件含不支持的 XML 声明");
        XmlPullParser parser = Xml.newPullParser();
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
        parser.setInput(new StringReader(xml));
        List<double[]> tracks = new ArrayList<double[]>(), routes = new ArrayList<double[]>(), waypoints = new ArrayList<double[]>();
        List<String> names = new ArrayList<String>(), namespaces = new ArrayList<String>();
        JSONObject geometry = null;
        int count = 0, trackCount = 0, markerTrack = 0, currentTrack = 0, trackDepth = -1, markerDepth = -1, outsideTrackPoints = 0;
        for (int event = parser.getEventType(); event != XmlPullParser.END_DOCUMENT; event = parser.next()) {
            if (event == XmlPullParser.END_TAG) {
                if (parser.getDepth() == markerDepth) markerDepth = -1;
                if (parser.getDepth() == trackDepth) { currentTrack = 0; trackDepth = -1; }
                if (!names.isEmpty()) { names.remove(names.size() - 1); namespaces.remove(namespaces.size() - 1); }
                continue;
            }
            if (event != XmlPullParser.START_TAG) continue;
            String name = parser.getName(), namespace = parser.getNamespace();
            int depth = parser.getDepth();
            if (markerDepth >= 0 && depth > markerDepth) throw new IllegalArgumentException("不支持或无效的 RouteLab 路线标记");
            if (gpxNamespace(namespace) && "trk".equals(name)) { trackCount++; currentTrack = trackCount; trackDepth = depth; }
            if (ROUTELAB_GPX_NAMESPACE.equals(namespace)) {
                int parent = names.size() - 1;
                boolean validLocation = parent == 2 && "extensions".equals(names.get(parent)) && gpxNamespace(namespaces.get(parent))
                    && "trk".equals(names.get(parent - 1)) && gpxNamespace(namespaces.get(parent - 1))
                    && "gpx".equals(names.get(0)) && gpxNamespace(namespaces.get(0));
                String closed = parser.getAttributeValue(null, "closed"), sampled = parser.getAttributeValue(null, "sampled");
                if (geometry != null || !"effective-track".equals(name) || !validLocation || currentTrack == 0
                    || !"effective".equals(parser.getAttributeValue(null, "kind")) || !"1".equals(parser.getAttributeValue(null, "version"))
                    || (!"true".equals(closed) && !"false".equals(closed))
                    || (sampled != null && !"true".equals(sampled) && !"false".equals(sampled))) throw new IllegalArgumentException("不支持或无效的 RouteLab 路线标记");
                int offset = gpxInteger(parser.getAttributeValue(null, "source-offset-meters"), 5);
                geometry = new JSONObject().put("kind", "effective").put("version", 1).put("closed", "true".equals(closed))
                    .put("sourceOffsetMeters", offset).put("sampled", "true".equals(sampled));
                String sourceCount = parser.getAttributeValue(null, "source-point-count");
                if (sourceCount != null) geometry.put("sourcePointCount", gpxInteger(sourceCount, 120000));
                markerTrack = currentTrack; markerDepth = depth;
            }
            names.add(name); namespaces.add(namespace);
            if (!gpxNamespace(namespace) || (!"trkpt".equals(name) && !"rtept".equals(name) && !"wpt".equals(name))) continue;
            if (++count > 5000) throw new IllegalArgumentException("GPX 最多支持 5000 个路线点");
            double lat = Double.parseDouble(parser.getAttributeValue(null, "lat"));
            double lon = Double.parseDouble(parser.getAttributeValue(null, "lon"));
            if (!Double.isFinite(lat) || !Double.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) throw new IllegalArgumentException("GPX 路线坐标无效");
            List<double[]> list = "trkpt".equals(name) ? tracks : "rtept".equals(name) ? routes : waypoints;
            list.add(new double[]{lat, lon});
            if ("trkpt".equals(name) && currentTrack == 0) outsideTrackPoints++;
        }
        List<double[]> selected = !tracks.isEmpty() ? tracks : !routes.isEmpty() ? routes : waypoints;
        double[][] coordinates = selected.toArray(new double[0][]);
        if (geometry != null) {
            if (trackCount != 1 || markerTrack != 1 || tracks.isEmpty() || outsideTrackPoints != 0) throw new IllegalArgumentException("有效轨迹标记需要唯一轨迹");
            int sourceCount = geometry.has("sourcePointCount") ? geometry.getInt("sourcePointCount") : coordinates.length;
            if (sourceCount < coordinates.length || sourceCount < 2) throw new IllegalArgumentException("RouteLab 原始点数标记无效");
            geometry.put("sourcePointCount", sourceCount);
            boolean closed = geometry.getBoolean("closed");
            if (closed && (coordinates.length < 2 || RouteEngine.distanceMeters(coordinates[0][0], coordinates[0][1], coordinates[coordinates.length - 1][0], coordinates[coordinates.length - 1][1]) > 0.0001)) throw new IllegalArgumentException("闭合有效轨迹缺少闭合点");
            RouteEngine.fromEffective(coordinates, closed);
        } else new RouteEngine(coordinates, false);
        JSONArray result = new JSONArray();
        for (double[] p : coordinates) result.put(new JSONArray().put(p[0]).put(p[1]));
        JSONObject imported = new JSONObject().put("type", "routeImported").put("points", result);
        if (geometry != null) imported.put("geometry", geometry);
        return imported;
    }

    private void setError(String text) {
        localError = text; localNotice = "";
        try { sendEvent(new JSONObject().put("type", "error").put("message", text)); }
        catch (JSONException ignored) { }
    }
    private void sendNotice(String text) {
        localNotice = text;
        try { sendEvent(new JSONObject().put("type", "notice").put("message", text)); }
        catch (JSONException ignored) { }
    }
    private void sendEvent(JSONObject event) {
        main.post(() -> {
            if (isFinishing() || isDestroyed() || web == null) return;
            if (!pageReady) { pendingEvent = event; return; }
            web.evaluateJavascript("window.onNativeEvent && window.onNativeEvent(" + event.toString() + ")", null);
        });
    }
    private static String message(Throwable error) {
        String text = error.getMessage();
        return text == null || text.length() == 0 ? "操作未完成，请检查权限或文件格式" : text;
    }

    @Override protected void onResume() {
        super.onResume();
        MockLocationService.recoverStaleProviders(this);
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        state.putString("pendingExport", pendingExport);
        super.onSaveInstanceState(state);
    }
    @Override protected void onDestroy() {
        stopLocationProbeInternal("页面关闭，回读已停止", false);
        stopLocationUpdates();
        if (web != null) { web.removeJavascriptInterface("Android"); web.destroy(); web = null; }
        super.onDestroy();
    }
}
