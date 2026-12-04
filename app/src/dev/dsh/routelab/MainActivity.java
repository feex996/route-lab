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
import java.util.List;

public final class MainActivity extends Activity {
    private static final int PERMISSIONS = 71, IMPORT_GPX = 81, EXPORT_GPX = 82;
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
                out.put("version", "1.0.4");
                if (!out.has("waiting")) out.put("waiting", false);
                if (!out.has("countdownSeconds")) out.put("countdownSeconds", 0);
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
                    StringBuilder xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"RouteLab\" xmlns=\"http://www.topografix.com/GPX/1/1\"><trk><name>轨迹模拟器路线</name><trkseg>\n");
                    for (double[] p : plan.points) appendGpxPoint(xml, p);
                    if (plan.closed && RouteEngine.distanceMeters(plan.points[0][0], plan.points[0][1], plan.points[plan.points.length - 1][0], plan.points[plan.points.length - 1][1]) > 0.01) appendGpxPoint(xml, plan.points[0]);
                    xml.append("</trkseg></trk></gpx>\n");
                    pendingExport = xml.toString();
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/gpx+xml").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE, "route-lab.gpx");
                    startActivityForResult(save, EXPORT_GPX);
                } catch (Exception e) { setError(message(e)); }
            });
        }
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
                    JSONArray points = parseGpx(new String(bytes, StandardCharsets.UTF_8));
                    sendEvent(new JSONObject().put("type", "routeImported").put("points", points));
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

    private static JSONArray parseGpx(String xml) throws Exception {
        if (xml.toUpperCase(java.util.Locale.ROOT).contains("<!DOCTYPE")) throw new IllegalArgumentException("GPX 文件含不支持的 XML 声明");
        XmlPullParser parser = Xml.newPullParser();
        parser.setInput(new StringReader(xml));
        List<double[]> tracks = new ArrayList<double[]>(), routes = new ArrayList<double[]>(), waypoints = new ArrayList<double[]>();
        int count = 0;
        for (int event = parser.getEventType(); event != XmlPullParser.END_DOCUMENT; event = parser.next()) {
            if (event != XmlPullParser.START_TAG) continue;
            String name = parser.getName();
            if (!"trkpt".equals(name) && !"rtept".equals(name) && !"wpt".equals(name)) continue;
            if (++count > 5000) throw new IllegalArgumentException("GPX 最多支持 5000 个路线点");
            double lat = Double.parseDouble(parser.getAttributeValue(null, "lat"));
            double lon = Double.parseDouble(parser.getAttributeValue(null, "lon"));
            List<double[]> list = "trkpt".equals(name) ? tracks : "rtept".equals(name) ? routes : waypoints;
            list.add(new double[]{lat, lon});
        }
        List<double[]> selected = !tracks.isEmpty() ? tracks : !routes.isEmpty() ? routes : waypoints;
        double[][] coordinates = selected.toArray(new double[0][]);
        new RouteEngine(coordinates, false);
        JSONArray result = new JSONArray();
        for (double[] p : coordinates) result.put(new JSONArray().put(p[0]).put(p[1]));
        return result;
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
        stopLocationUpdates();
        if (web != null) { web.removeJavascriptInterface("Android"); web.destroy(); web = null; }
        super.onDestroy();
    }
}
