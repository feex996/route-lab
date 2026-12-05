package dev.dsh.routelab;

import android.Manifest;
import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Criteria;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Standard Android mock providers only. Android's mock-location flag is retained. */
public final class MockLocationService extends Service {
    public static final String START = "dev.dsh.routelab.START";
    public static final String FIXED = "dev.dsh.routelab.FIXED";
    public static final String STOP = "dev.dsh.routelab.STOP";
    public static final String PAUSE = "dev.dsh.routelab.PAUSE";
    private static final String CHANNEL = "route_simulation";
    private static final int NOTIFICATION_ID = 37;
    private static final Object LOCK = new Object();
    private static boolean running, paused, finished, waiting;
    private static double distance, elapsed, total, speed, countdown, latitude = Double.NaN, longitude = Double.NaN;
    private static int pace = 360, paceVariation, startDelay;
    private static long runId;
    private static String error = "", notice = "", mode = "route";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<String> installed = new ArrayList<String>();
    private LocationManager locations;
    private AppPlan plan;
    private FixedPosition fixedPosition;
    private PaceProfile paceProfile;
    private PowerManager.WakeLock wakeLock;
    private long startTime, pausedTime, pauseStart, lastNotification;
    private boolean active, isPaused;
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (!active) return;
            try {
                tick();
                if (active) handler.postDelayed(this, 1000);
            } catch (RuntimeException e) {
                end(false, readableError(e));
            }
        }
    };

    public static boolean mockAllowed(Context context) {
        try {
            AppOpsManager ops = (AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
            int mode = Build.VERSION.SDK_INT >= 29
                ? ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_MOCK_LOCATION, android.os.Process.myUid(), context.getPackageName())
                : ops.checkOpNoThrow(AppOpsManager.OPSTR_MOCK_LOCATION, android.os.Process.myUid(), context.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (RuntimeException e) { return false; }
    }

    public static boolean isRunning() { synchronized (LOCK) { return running; } }
    public static boolean isFixedRunning() { synchronized (LOCK) { return running && "fixed".equals(mode); } }

    public static JSONObject snapshot() {
        synchronized (LOCK) {
            JSONObject value = new JSONObject();
            try {
                value.put("running", running).put("paused", paused).put("finished", finished).put("mode", mode);
                value.put("distanceMeters", distance).put("elapsedSeconds", elapsed).put("totalMeters", total);
                value.put("speedMps", speed).put("paceSeconds", pace).put("paceVariationPercent", paceVariation).put("runId", runId);
                value.put("startDelaySeconds", startDelay).put("countdownSeconds", countdown).put("waiting", waiting);
                value.put("latitude", Double.isNaN(latitude) ? JSONObject.NULL : latitude);
                value.put("longitude", Double.isNaN(longitude) ? JSONObject.NULL : longitude);
                value.put("error", error).put("notice", notice);
            } catch (JSONException ignored) { }
            return value;
        }
    }

    /** Recover this app's providers after its previous process was interrupted. */
    public static void recoverStaleProviders(Context context) {
        if (isRunning() || !mockAllowed(context)) return;
        SharedPreferences prefs = context.getSharedPreferences("route_lab", MODE_PRIVATE);
        if (!prefs.getBoolean("providers_installed", false)) return;
        LocationManager lm = (LocationManager) context.getSystemService(LOCATION_SERVICE);
        boolean failed = false;
        for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try { lm.removeTestProvider(provider); }
            catch (IllegalArgumentException ignored) { }
            catch (RuntimeException ignored) { failed = true; }
        }
        if (!failed) prefs.edit().putBoolean("providers_installed", false).apply();
    }

    @Override public void onCreate() {
        super.onCreate();
        locations = (LocationManager) getSystemService(LOCATION_SERVICE);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "轨迹模拟状态", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("显示模拟进度，并提供暂停和停止操作");
        channel.setShowBadge(false);
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(channel);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) { stopSelf(); return START_NOT_STICKY; }
        String action = intent.getAction();
        if (STOP.equals(action)) { end(false, ""); return START_NOT_STICKY; }
        if (PAUSE.equals(action)) {
            if (active && fixedPosition == null) togglePause(); else if (!active) stopSelf();
            return START_NOT_STICKY;
        }
        if (FIXED.equals(action)) {
            FixedPosition next;
            try {
                if (active && fixedPosition == null) throw new IllegalStateException("请先停止路线模拟，再使用定点模拟");
                next = FixedPosition.parse(intent.getStringExtra("position"));
            } catch (Exception e) {
                if (active) { synchronized (LOCK) { error = readableError(e); } }
                else end(false, readableError(e));
                return START_NOT_STICKY;
            }
            try {
                if (active) {
                    fixedPosition = next;
                    synchronized (LOCK) { error = ""; notice = "定点模拟位置已更新"; }
                    lastNotification = 0;
                    tick();
                } else beginFixed(next);
            } catch (RuntimeException e) { end(false, readableError(e)); }
            return START_NOT_STICKY;
        }
        if (!START.equals(action)) { if (!active) stopSelf(); return START_NOT_STICKY; }
        if (active && fixedPosition == null) return START_NOT_STICKY;
        AppPlan next;
        try {
            next = AppPlan.parse(intent.getStringExtra("plan"));
            validateStart();
        } catch (Exception e) {
            if (active) { synchronized (LOCK) { error = readableError(e); } }
            else end(false, readableError(e));
            return START_NOT_STICKY;
        }
        try { begin(next); }
        catch (RuntimeException e) { end(false, readableError(e)); }
        return START_NOT_STICKY;
    }

    private void validateStart() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            throw new IllegalStateException("请授予精确位置权限后重试");
        }
        if (!mockAllowed(this)) throw new IllegalStateException("请在开发者选项中，将“模拟位置信息应用”设为“轨迹模拟器”");
        boolean locationEnabled = Build.VERSION.SDK_INT >= 28 ? locations.isLocationEnabled()
            : locations.isProviderEnabled(LocationManager.GPS_PROVIDER);
        if (!locationEnabled) throw new IllegalStateException("请先打开手机的系统定位开关");
        recoverStaleProviders(this);
    }

    private void begin(AppPlan next) {
        boolean reuseOutput = active;
        long thisRunId;
        synchronized (LOCK) { thisRunId = Math.max(System.currentTimeMillis(), runId + 1); }
        PaceProfile nextProfile = new PaceProfile(next.totalMeters(), next.speedMps(), next.paceVariationPercent, thisRunId);
        plan = next;
        fixedPosition = null;
        paceProfile = nextProfile;
        synchronized (LOCK) {
            mode = "route"; running = false; paused = false; finished = false; distance = 0; elapsed = 0;
            total = plan.totalMeters(); pace = plan.paceSeconds; paceVariation = plan.paceVariationPercent;
            startDelay = plan.startDelaySeconds; countdown = startDelay; waiting = startDelay > 0;
            speed = waiting ? 0 : paceProfile.speedAt(0);
            error = ""; notice = routeNotice(); runId = thisRunId;
            RouteEngine.Sample first = plan.route.sample(0);
            latitude = first.latitude; longitude = first.longitude;
        }
        if (reuseOutput) startSession(); else startOutput();
    }

    private String routeNotice() {
        if (isPaused) return waiting ? "起跑倒计时已暂停，正在保持起点" : "已暂停，正在保持当前位置";
        if (waiting) return String.format(Locale.CHINA, "起跑倒计时 %.1f 秒，正在保持起点", countdown);
        return plan.routeOffsetMeters > 0
            ? String.format(Locale.CHINA, "正在输出圆角路线，平滑偏移约 ±%d 米（系统模拟定位）", plan.routeOffsetMeters)
            : "正在输出圆角路线（系统模拟定位）";
    }

    private void beginFixed(FixedPosition next) {
        validateStart();
        plan = null;
        paceProfile = null;
        fixedPosition = next;
        synchronized (LOCK) {
            mode = "fixed"; running = false; paused = false; finished = false;
            distance = 0; elapsed = 0; total = 0; pace = 0; paceVariation = 0; speed = 0;
            startDelay = 0; countdown = 0; waiting = false;
            latitude = next.latitude; longitude = next.longitude;
            error = ""; notice = "正在保持所选模拟位置；点停止恢复系统定位";
            runId = Math.max(System.currentTimeMillis(), runId + 1);
        }
        startOutput();
    }

    private void startOutput() {
        pausedTime = 0;
        isPaused = false;
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(NOTIFICATION_ID, notification);
        addProvider(LocationManager.GPS_PROVIDER);
        addProvider(LocationManager.NETWORK_PROVIDER);
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RouteLab:simulation");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire();
        startSession();
    }

    private void startSession() {
        handler.removeCallbacks(ticker);
        pausedTime = 0;
        pauseStart = 0;
        isPaused = false;
        active = true;
        lastNotification = 0;
        tick(SystemClock.elapsedRealtime(), 0);
        // Provider installation and the first successful output are outside the route clock.
        startTime = SystemClock.elapsedRealtime();
        synchronized (LOCK) { running = true; }
        handler.postDelayed(ticker, 1000);
    }

    private void addProvider(String name) {
        locations.addTestProvider(name, false, false, false, false, true, true, true,
            Criteria.POWER_LOW, Criteria.ACCURACY_FINE);
        installed.add(name);
        getSharedPreferences("route_lab", MODE_PRIVATE).edit().putBoolean("providers_installed", true).apply();
        locations.setTestProviderEnabled(name, true);
    }

    private void togglePause() {
        long now = SystemClock.elapsedRealtime();
        if (!isPaused) {
            pauseStart = now;
            isPaused = true;
        } else {
            pausedTime += now - pauseStart;
            isPaused = false;
        }
        synchronized (LOCK) { paused = isPaused; }
        lastNotification = 0;
        try { tick(); }
        catch (RuntimeException e) { end(false, readableError(e)); }
    }

    private double sessionSeconds(long now) {
        return Math.max(0, ((isPaused ? pauseStart : now) - startTime - pausedTime) / 1000.0);
    }

    private void tick() {
        long now = SystemClock.elapsedRealtime();
        tick(now, sessionSeconds(now));
    }

    private void tick(long now, double seconds) {
        if (fixedPosition != null) {
            outputLocation(fixedPosition.latitude, fixedPosition.longitude, 0, 0);
            synchronized (LOCK) {
                latitude = fixedPosition.latitude; longitude = fixedPosition.longitude;
                elapsed = seconds; distance = 0; speed = 0;
                startDelay = 0; countdown = 0; waiting = false;
            }
            updateNotification(now);
            return;
        }
        double remaining = Math.max(0, plan.startDelaySeconds - seconds);
        boolean pending = remaining > 0;
        double routeSeconds = Math.max(0, seconds - plan.startDelaySeconds);
        double traveled = paceProfile.distanceAt(routeSeconds);
        boolean complete = routeSeconds >= paceProfile.totalSeconds() || traveled >= plan.totalMeters();
        if (complete) traveled = plan.totalMeters();
        double localDistance = complete ? plan.route.lengthMeters() : traveled % plan.route.lengthMeters();
        RouteEngine.Sample sample = plan.route.sample(localDistance);
        float outputSpeed = isPaused || pending || complete ? 0 : (float)paceProfile.speedAt(routeSeconds);
        outputLocation(sample.latitude, sample.longitude, outputSpeed, (float) sample.bearing);
        synchronized (LOCK) {
            if (waiting != pending) lastNotification = 0;
            waiting = pending; countdown = remaining;
            distance = traveled;
            elapsed = Math.min(routeSeconds, paceProfile.totalSeconds());
            latitude = sample.latitude; longitude = sample.longitude;
            speed = outputSpeed;
            notice = routeNotice();
        }
        if (complete) { end(true, ""); return; }
        updateNotification(now);
    }

    private void outputLocation(double lat, double lon, float outputSpeed, float bearing) {
        for (String provider : installed) {
            Location location = new Location(provider);
            location.setLatitude(lat);
            location.setLongitude(lon);
            location.setAccuracy(5f);
            location.setAltitude(0);
            location.setSpeed(outputSpeed);
            location.setBearing(bearing);
            location.setTime(System.currentTimeMillis());
            location.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
            location.setSpeedAccuracyMetersPerSecond(0.2f);
            location.setBearingAccuracyDegrees(5f);
            locations.setTestProviderLocation(provider, location);
        }
    }

    private void updateNotification(long now) {
        if (lastNotification == 0 || now - lastNotification >= 5000 || isPaused || waiting) {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIFICATION_ID, buildNotification());
            lastNotification = now;
        }
    }

    private Notification buildNotification() {
        Intent show = new Intent(this, MainActivity.class);
        PendingIntent open = PendingIntent.getActivity(this, 0, show, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent pauseIntent = PendingIntent.getService(this, 1, new Intent(this, MockLocationService.class).setAction(PAUSE), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stopIntent = PendingIntent.getService(this, 2, new Intent(this, MockLocationService.class).setAction(STOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text;
        boolean fixed = fixedPosition != null;
        synchronized (LOCK) {
            text = fixed
                ? String.format(Locale.CHINA, "%.6f, %.6f · 点停止恢复系统定位", latitude, longitude)
                : waiting
                    ? String.format(Locale.CHINA, "保持起点 · %.1f 秒后起跑 · 点停止可恢复系统定位", countdown)
                    : String.format(Locale.CHINA, "%.2f / %.2f 公里 · 点停止可恢复系统定位", distance / 1000, total / 1000);
        }
        Notification.Builder notification = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_route)
            .setContentTitle(fixed ? "正在保持定点模拟位置" : waiting ? (isPaused ? "起跑倒计时已暂停" : "等待起跑 · 倒计时") : isPaused ? "轨迹模拟已暂停" : "正在模拟 GPS 轨迹")
            .setContentText(text).setContentIntent(open)
            .setOngoing(true).setOnlyAlertOnce(true).setCategory(Notification.CATEGORY_SERVICE);
        if (!fixed) notification.addAction(new Notification.Action.Builder(null, isPaused ? "继续" : "暂停", pauseIntent).build());
        return notification.addAction(new Notification.Action.Builder(null, "停止", stopIntent).build()).build();
    }

    private void end(boolean completed, String failure) {
        active = false;
        handler.removeCallbacks(ticker);
        String cleanupFailure = clearProviders();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        synchronized (LOCK) {
            running = false; paused = false; waiting = false; countdown = 0; speed = 0; finished = completed;
            error = failure.length() > 0 ? failure : cleanupFailure;
            notice = error.length() > 0 ? "模拟定位已停止，请检查设置" : completed ? "路线已完成，已移除模拟定位" : "已停止，已移除模拟定位";
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private String clearProviders() {
        boolean failed = false;
        List<String> cleanup = new ArrayList<String>(installed);
        if (cleanup.isEmpty() && getSharedPreferences("route_lab", MODE_PRIVATE).getBoolean("providers_installed", false)) {
            cleanup.add(LocationManager.GPS_PROVIDER);
            cleanup.add(LocationManager.NETWORK_PROVIDER);
        }
        for (String provider : cleanup) {
            try { locations.removeTestProvider(provider); }
            catch (IllegalArgumentException ignored) { }
            catch (RuntimeException ignored) { failed = true; }
        }
        installed.clear();
        if (!failed) getSharedPreferences("route_lab", MODE_PRIVATE).edit().putBoolean("providers_installed", false).apply();
        return failed ? "未能确认模拟定位已移除。请在开发者选项中取消模拟定位应用，并重新开关系统定位" : "";
    }

    private static String readableError(Throwable e) {
        if (e instanceof SecurityException) return "定位权限或模拟定位授权不可用，请检查开发者选项和精确位置权限";
        String message = e.getMessage();
        return message == null || message.trim().length() == 0 ? "定位服务启动失败，请检查系统设置" : message;
    }

    @Override public void onDestroy() {
        handler.removeCallbacks(ticker);
        if (active) {
            active = false;
            String failure = clearProviders();
            synchronized (LOCK) {
                running = false; paused = false; waiting = false; countdown = 0; speed = 0;
                error = failure;
                notice = "定位服务已结束";
            }
        }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
