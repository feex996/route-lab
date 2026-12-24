package dev.dsh.routelab;

import android.content.Intent;
import android.location.Location;
import android.location.LocationManager;
import android.os.Handler;
import android.os.SystemClock;
import org.json.JSONObject;

/** Actual service logic with JVM Android doubles; not an Android device test. */
public final class MockLocationServiceTest {
    private static int checks;
    private static void yes(boolean value, String label) {
        checks++; if (!value) throw new AssertionError(label);
    }
    private static void near(double actual, double expected, String label) {
        yes(Double.isFinite(actual) && Math.abs(actual - expected) < 1e-7, label + ": " + actual);
    }
    private static MockLocationService service() {
        yes(Handler.queue.isEmpty(), "no leaked prior ticker");
        MockLocationService s = new MockLocationService(); s.onCreate(); return s;
    }
    private static void action(MockLocationService s, String action) {
        s.onStartCommand(new Intent(s,MockLocationService.class).setAction(action),0,1);
    }
    private static void fixed(MockLocationService s, String text) {
        s.onStartCommand(new Intent(s,MockLocationService.class).setAction(MockLocationService.FIXED).putExtra("position",text),0,1);
    }
    private static void fixed(MockLocationService s, double lat, double lon) {
        fixed(s,"{\"latitude\":"+lat+",\"longitude\":"+lon+"}");
    }
    private static String routePlan(Integer delay) {
        return "{\"points\":[[30,120],[30.001,120]],\"closed\":false,\"paceSeconds\":360,\"laps\":1,\"paceVariationPercent\":8"
            + (delay == null ? "" : ",\"startDelaySeconds\":" + delay) + "}";
    }
    private static void route(MockLocationService s, String plan) {
        s.onStartCommand(new Intent(s,MockLocationService.class).setAction(MockLocationService.START).putExtra("plan",plan),0,1);
    }
    private static void route(MockLocationService s, Integer delay) { route(s, routePlan(delay)); }
    private static void route(MockLocationService s) { route(s, Integer.valueOf(0)); }
    private static void advance(long millis) { SystemClock.now += millis; Handler.runNext(); }
    private static JSONObject snapshot() { return MockLocationService.snapshot(); }
    private static void waiting(MockLocationService s, double remaining) throws Exception {
        yes(MockLocationService.isRunning() && snapshot().getBoolean("waiting"), "route countdown running");
        near(snapshot().getDouble("countdownSeconds"),remaining,"countdown remaining seconds");
        near(snapshot().getDouble("elapsedSeconds"),0,"waiting excludes elapsed route time");
        near(snapshot().getDouble("distanceMeters"),0,"waiting excludes route distance");
        near(snapshot().getDouble("speedMps"),0,"waiting snapshot speed zero");
        for (String provider : new String[]{"gps", "network"}) {
            Location fix=s.testLocations.fixes.get(provider);
            near(fix.latitude,30,"waiting holds first latitude " + provider);
            near(fix.longitude,120,"waiting holds first longitude " + provider);
            near(fix.speed,0,"waiting output speed zero " + provider);
        }
        yes(s.testPower.last.held && s.foreground && Handler.queue.size()==1,"waiting maintains wake lock foreground and one timer");
        yes(s.testPower.lastScreen!=null && s.testPower.lastScreen.held,"waiting keeps the screen awake so the receiving app stays visible");
    }
    private static void clean(MockLocationService s) {
        yes(!MockLocationService.isRunning(), "running cleared");
        yes(s.testLocations.providers.isEmpty(), "both providers removed");
        yes(!s.testPrefs.installed, "provider recovery flag cleared");
        yes(s.testPower.last == null || !s.testPower.last.held, "wake lock released");
        yes(s.testPower.lastScreen == null || !s.testPower.lastScreen.held, "screen wake lock released with the session");
        yes(!s.foreground && Handler.queue.isEmpty(), "foreground and ticker removed");
        yes(!snapshot().optBoolean("waiting") && snapshot().optDouble("countdownSeconds", -1)==0, "stopped countdown cleared");
    }
    public static void main(String[] args) throws Exception {
        MockLocationService s = service(); fixed(s,0,0);
        yes(MockLocationService.isRunning() && MockLocationService.isFixedRunning(), "fixed service starts without route");
        yes(s.testLocations.providers.size()==3 && s.testLocations.updates==3, "all mocked providers receive the first fix before running ack");
        yes(s.testLocations.providers.contains("fused"), "the fused provider is mocked so running apps never mix real fixes with simulated ones");
        yes(s.testPower.last.held && s.foreground, "fixed service maintains foreground and wake lock");
        yes(s.testPower.lastScreen!=null && s.testPower.lastScreen.held,"fixed mode also keeps the screen awake");
        yes("fixed".equals(snapshot().getString("mode")) && snapshot().getDouble("totalMeters")==0, "fixed snapshot distinct from route");
        yes(snapshot().getInt("startDelaySeconds")==0 && snapshot().getDouble("countdownSeconds")==0 && !snapshot().getBoolean("waiting"), "fixed mode has no countdown");
        yes(s.foregroundNotification.title.contains("定点") && s.foregroundNotification.actions.size()==1, "fixed notification has stop only");
        yes(MockLocationService.STOP.equals(s.foregroundNotification.actions.get(0).intent.intent.getAction()), "notification stop action is real service command");
        Location first=s.testLocations.fixes.get(LocationManager.GPS_PROVIDER);
        near(first.latitude,0,"explicit zero latitude"); near(first.longitude,0,"explicit zero longitude");
        near(first.speed,0,"stationary speed"); near(first.bearing,0,"stationary bearing");
        yes(first.time>0 && first.nanos>0 && first.accuracy==5, "complete timestamp and accuracy fields");
        yes(first.time==s.testLocations.fixes.get("network").time
                && first.nanos==s.testLocations.fixes.get("network").nanos,
                "providers in one tick share one sample timestamp");
        long run=snapshot().getLong("runId");
        advance(1000);
        yes(s.testLocations.updates==6 && s.testLocations.fixes.get("gps").nanos>first.nanos, "stationary fix refreshes with increasing monotonic time on every mocked provider");
        near(snapshot().getDouble("elapsedSeconds"),1,"holding clock advances");
        advance(3600000);
        yes(MockLocationService.isFixedRunning() && !snapshot().getBoolean("finished"), "stationary simulation does not auto-complete");
        near(snapshot().getDouble("distanceMeters"),0,"stationary distance remains zero");
        action(s,MockLocationService.PAUSE);
        yes(!snapshot().getBoolean("paused") && MockLocationService.isFixedRunning(), "route pause command ignored in fixed mode");
        fixed(s,31.123456,-118.5);
        near(s.testLocations.fixes.get("network").latitude,31.123456,"update reaches network provider");
        near(s.testLocations.fixes.get("gps").longitude,-118.5,"update reaches GPS provider");
        near(snapshot().getDouble("elapsedSeconds"),3601,"updates preserve clock");
        yes(snapshot().getLong("runId")==run && s.testLocations.adds==3, "updates preserve session and existing providers");
        fixed(s,"{\"latitude\":null,\"longitude\":0}");
        yes(MockLocationService.isFixedRunning() && !snapshot().getString("error").isEmpty(), "bad update reports error without terminating good fix");
        advance(1000); near(snapshot().getDouble("latitude"),31.123456,"bad update does not replace target");
        fixed(s,32,122); yes(snapshot().getString("error").isEmpty(), "valid update clears prior error");
        action(s,MockLocationService.STOP); clean(s);
        action(s,MockLocationService.STOP); clean(s);

        s=service(); s.fineGranted=false; fixed(s,30,120); clean(s);
        yes(snapshot().getString("error").contains("精确位置"), "fine permission required");
        s=service(); s.testOps.result=1; fixed(s,30,120); clean(s);
        yes(snapshot().getString("error").contains("开发者选项"), "mock authorization required");
        s=service(); s.testLocations.enabled=false; fixed(s,30,120); clean(s);
        yes(snapshot().getString("error").contains("定位开关"), "system location switch required");
        s=service(); fixed(s,"{\"latitude\":99,\"longitude\":0}"); clean(s);
        yes(s.testLocations.adds==0, "invalid initial target installs no providers");
        s=service(); s.testLocations.failAdd="network"; fixed(s,30,120); clean(s);
        yes(s.testLocations.adds==1 && s.testLocations.removes==1, "partial provider setup rolls back");
        s=service(); s.testLocations.failOutput="network"; fixed(s,30,120);
        yes(MockLocationService.isFixedRunning() && s.testLocations.updates==2,
                "one provider failure does not suppress the other provider outputs");
        yes(snapshot().getString("error").contains("network"), "partial provider failure is visible");
        action(s,MockLocationService.STOP); clean(s);
        yes(s.testLocations.removes==3, "failed provider and remaining providers are cleaned up");
        s=service(); fixed(s,30,120); s.testLocations.failOutput="gps"; fixed(s,31,121);
        yes(!snapshot().getString("error").isEmpty() && s.testLocations.fixes.get("network").latitude==31,
                "update provider failure is isolated and reports failure");
        action(s,MockLocationService.STOP); clean(s);
        s=service(); fixed(s,30,120); s.onDestroy(); clean(s);

        s=service(); route(s);
        yes(MockLocationService.isRunning() && !MockLocationService.isFixedRunning(), "route still starts after fixed sessions");
        yes(s.foregroundNotification.actions.size()==2, "route notification keeps pause and stop");
        s.testLocations.outputMillis=25;
        advance(250);
        yes(android.os.Handler.lastDelay==175L, "tick scheduling subtracts provider work from the 250ms cadence: " + android.os.Handler.lastDelay);
        s.testLocations.outputMillis=0;
        advance(1000); yes(snapshot().getDouble("distanceMeters")>0 && snapshot().getDouble("speedMps")>0, "route moves with nonzero speed");
        yes(android.os.Handler.lastDelay > 0 && android.os.Handler.lastDelay <= 250L,
                "slow ticks skip missed deadlines instead of scheduling a burst: " + android.os.Handler.lastDelay);
        fixed(s,40,116);
        yes(MockLocationService.isRunning() && "route".equals(snapshot().getString("mode")), "fixed command cannot hijack active route");
        yes(snapshot().getString("error").contains("先停止"), "mode conflict has clear feedback");
        action(s,MockLocationService.PAUSE);
        double pausedDistance=snapshot().getDouble("distanceMeters");
        int notifyAfterPause=s.testNotifications.notifyCount;
        for (int i=0; i<10; i++) advance(250);
        yes(s.testNotifications.notifyCount==notifyAfterPause, "paused 250ms ticks do not spam notifications: " + (s.testNotifications.notifyCount - notifyAfterPause));
        advance(2500);
        yes(s.testNotifications.notifyCount==notifyAfterPause+1, "paused notification refreshes at 5s interval");
        near(snapshot().getDouble("distanceMeters"),pausedDistance,"route pause preserves distance");
        near(snapshot().getDouble("speedMps"),0,"route pause emits zero speed");
        action(s,MockLocationService.PAUSE); advance(1000);
        yes(snapshot().getDouble("distanceMeters")>pausedDistance, "route resumes normally");
        action(s,MockLocationService.STOP); clean(s);
        fixed(s,40,116);
        yes(MockLocationService.isFixedRunning() && snapshot().getLong("runId")>run, "stopped route can switch to fixed with new session");
        near(snapshot().getDouble("bearingDeg"),0,"fixed session resets stale route bearing");
        action(s,MockLocationService.STOP); clean(s);
        route(s); advance(3600000); clean(s);
        yes(snapshot().getBoolean("finished"), "completed route still removes providers");

        for (int delay : new int[]{5,6}) {
            s=service(); route(s,delay==6 ? (Integer)null : Integer.valueOf(delay));
            yes(snapshot().getInt("startDelaySeconds")==delay,"configured or default delay " + delay);
            yes(s.testLocations.updates==3,"initial waiting fix reaches every mocked provider");
            waiting(s,delay);
            yes(s.foregroundNotification.title.contains("倒计时") && s.foregroundNotification.text.contains("保持起点"),"foreground notification explains waiting");
            advance(1250); waiting(s,delay-1.25);
            action(s,MockLocationService.PAUSE); waiting(s,delay-1.25);
            yes(snapshot().getBoolean("paused") && s.testNotifications.last.title.contains("倒计时已暂停"),"pause notification explains frozen countdown");
            int beforeWaitingUpdates=s.testLocations.updates;
            advance(10000); waiting(s,delay-1.25);
            yes(s.testLocations.updates==beforeWaitingUpdates+3,"paused countdown continues refreshing fixed output on every provider");
            action(s,MockLocationService.PAUSE); waiting(s,delay-1.25);
            yes(!snapshot().getBoolean("paused"),"resume clears paused flag during delay");
            advance(delay*1000-1250);
            yes(!snapshot().getBoolean("waiting"),"exact countdown boundary is not waiting");
            near(snapshot().getDouble("countdownSeconds"),0,"boundary countdown zero");
            near(snapshot().getDouble("elapsedSeconds"),0,"boundary route time zero");
            near(snapshot().getDouble("distanceMeters"),0,"boundary route distance zero");
            yes(!s.testNotifications.last.title.contains("倒计时"),"boundary notification switches to route immediately");
            advance(1000);
            near(snapshot().getDouble("elapsedSeconds"),1,"route clock excludes delay and countdown pause");
            AppPlan delayed=AppPlan.parse(routePlan(delay));
            double factor=delayed.route.deviationLengthFactor();
            PaceProfile profile=new PaceProfile(delayed.totalMeters(),delayed.speedMps()/factor,delayed.paceVariationPercent,snapshot().getLong("runId"));
            near(snapshot().getDouble("distanceMeters"),profile.distanceAt(1)*factor,"movement uses effective pace time after delay");
            yes(s.testLocations.fixes.get("gps").latitude>30 && s.testLocations.fixes.get("gps").speed>0,"position and output speed move after delay");
            action(s,MockLocationService.PAUSE); advance(3000);
            near(snapshot().getDouble("elapsedSeconds"),1,"movement pause keeps effective time");
            action(s,MockLocationService.PAUSE); advance(1000);
            near(snapshot().getDouble("elapsedSeconds"),2,"movement resume also excludes pause");
            long durationMillis=(long)Math.floor(profile.totalSeconds()*1000);
            advance(durationMillis-2000);
            yes(MockLocationService.isRunning() && !snapshot().getBoolean("finished"),"route does not finish before full effective duration");
            advance(1); clean(s);
            yes(snapshot().getBoolean("finished"),"route finishes after delay and both pauses excluded");
            near(snapshot().getDouble("elapsedSeconds"),profile.totalSeconds(),"finished elapsed remains planned duration");
        }

        s=service(); route(s,6); advance(1000); waiting(s,5);
        action(s,MockLocationService.STOP); clean(s);
        yes(s.testLocations.removes==3,"stopping countdown removes both providers");
        s=service(); route(s,5); s.onDestroy(); clean(s);
        s=service(); route(s,5); s.testLocations.failOutput="network"; advance(250);
        yes(!snapshot().getString("error").isEmpty() && s.testLocations.updates==5,
                "waiting output failure keeps the remaining providers running");
        s.testLocations.failOutput=""; action(s,MockLocationService.STOP); clean(s);

        s=service();
        s.testLocations.addMillis=2000; s.testLocations.outputMillis=750;
        s.testLocations.beforeOutput=() -> yes(!MockLocationService.isRunning(),"readiness stays false before both initial outputs succeed");
        route(s,5);
        s.testLocations.beforeOutput=null; s.testLocations.outputMillis=0;
        waiting(s,5);
        advance(1000); waiting(s,4);
        action(s,MockLocationService.STOP); clean(s);

        s=service(); fixed(s,31,121); advance(2500);
        long fixedRun=snapshot().getLong("runId");
        android.os.PowerManager.WakeLock held=s.testPower.last;
        int fixedUpdates=s.testLocations.updates;
        final MockLocationService handoff=s;
        final android.os.PowerManager.WakeLock handoffWake=held;
        s.testLocations.beforeOutput=() -> {
            yes(!MockLocationService.isRunning(),"handoff readiness waits for first route output");
            yes(handoff.testLocations.providers.size()==3 && handoff.testPower.last==handoffWake && handoffWake.held && handoff.foreground,"handoff keeps providers wake lock and foreground during first output");
        };
        route(s,5); s.testLocations.beforeOutput=null;
        yes(MockLocationService.isRunning() && !MockLocationService.isFixedRunning(),"fixed hands off to running route");
        yes(snapshot().getLong("runId")>fixedRun,"handoff run id increases monotonically");
        long routeRun=snapshot().getLong("runId");
        yes(s.testLocations.adds==3 && s.testLocations.removes==0 && s.testLocations.updates==fixedUpdates+3,"handoff outputs first route point to every provider without reinstallation or removal");
        yes(s.testPower.last==held && held.held && s.foreground && !s.stopped,"handoff reuses held wake lock and ongoing service");
        yes(s.testNotifications.last.actions.size()==2,"handoff notification switches to route controls");
        waiting(s,5);
        advance(1000); waiting(s,4);
        route(s,0); route(s,"malformed duplicate route start");
        yes(snapshot().getLong("runId")==routeRun && snapshot().getInt("startDelaySeconds")==5,"active route START leaves run and delay intact");
        waiting(s,4);
        advance(4000); near(snapshot().getDouble("distanceMeters"),0,"handoff exact countdown boundary has zero distance");
        advance(1000); near(snapshot().getDouble("elapsedSeconds"),1,"handoff resets clock from previous fixed session");
        yes(snapshot().getDouble("distanceMeters")>0 && Handler.queue.size()==1,"handoff moves with one ticker");
        action(s,MockLocationService.STOP); clean(s);

        s=service(); fixed(s,40,116); fixedRun=snapshot().getLong("runId"); held=s.testPower.last;
        route(s);
        yes(snapshot().getLong("runId")>fixedRun && !snapshot().getBoolean("waiting"),"zero-delay handoff is immediate");
        near(snapshot().getDouble("countdownSeconds"),0,"zero-delay handoff countdown zero");
        near(snapshot().getDouble("distanceMeters"),0,"zero-delay handoff starts at zero distance");
        near(snapshot().getDouble("elapsedSeconds"),0,"zero-delay handoff starts at zero elapsed");
        yes(s.testPower.last==held && s.testLocations.adds==3 && s.testLocations.removes==0,"zero-delay handoff retains live output resources");
        advance(1000); yes(snapshot().getDouble("distanceMeters")>0,"zero-delay handoff moves on next tick");
        action(s,MockLocationService.STOP); clean(s);

        s=service(); fixed(s,32,122); advance(1000);
        fixedRun=snapshot().getLong("runId"); held=s.testPower.last;
        String[] invalidPlans={null,"not JSON",routePlan(5).replace("[30,120]","[99,120]"),routePlan(5).replace("\"paceSeconds\":360","\"paceSeconds\":119"),routePlan(5).replace("\"startDelaySeconds\":5","\"startDelaySeconds\":null"),routePlan(5).replace("\"startDelaySeconds\":5","\"startDelaySeconds\":301"),routePlan(5).replace("\"laps\":1","\"laps\":0"),routePlan(5).replace("[30.001,120]","[30.000001,120]")};
        for (String invalid : invalidPlans) {
            int priorUpdates=s.testLocations.updates;
            Location priorFix=s.testLocations.fixes.get("gps");
            double priorElapsed=snapshot().getDouble("elapsedSeconds");
            route(s,invalid);
            yes(MockLocationService.isFixedRunning() && snapshot().getLong("runId")==fixedRun,"malformed handoff retains fixed session");
            yes(!snapshot().getString("error").isEmpty(),"malformed handoff reports validation error");
            yes(s.testLocations.updates==priorUpdates && s.testLocations.fixes.get("gps")==priorFix,"malformed handoff does not replace good output");
            near(snapshot().getDouble("elapsedSeconds"),priorElapsed,"malformed handoff leaves fixed clock unchanged");
            yes(s.testLocations.adds==3 && s.testLocations.removes==0 && s.testPower.last==held && held.held && s.foreground && Handler.queue.size()==1,"malformed handoff preserves providers wake lock foreground and ticker");
            yes(snapshot().getInt("startDelaySeconds")==0 && !snapshot().getBoolean("waiting") && snapshot().getDouble("countdownSeconds")==0,"malformed handoff leaves fixed countdown state");
            advance(1000);
            near(snapshot().getDouble("latitude"),32,"malformed handoff keeps fixed latitude");
            near(snapshot().getDouble("longitude"),122,"malformed handoff keeps fixed longitude");
        }
        s.fineGranted=false; route(s,5);
        yes(MockLocationService.isFixedRunning() && snapshot().getString("error").contains("精确位置"),"handoff permission validation preserves fixed session");
        s.fineGranted=true; route(s,5);
        yes(snapshot().getString("error").isEmpty() && snapshot().getLong("runId")>fixedRun,"valid handoff clears prior errors and starts new route session");
        waiting(s,5); action(s,MockLocationService.STOP); clean(s);

        s=service(); fixed(s,30,120); s.testLocations.failRemove="gps"; action(s,MockLocationService.STOP);
        yes(!MockLocationService.isRunning() && s.testPrefs.installed && snapshot().getString("error").contains("未能确认"), "cleanup failure retains recovery flag and reports limitation");
        s.testLocations.failRemove=""; MockLocationService.recoverStaleProviders(s); clean(s);
        s=service(); s.testLocations.providers.add("gps"); s.testLocations.providers.add("network"); s.testPrefs.installed=true;
        MockLocationService.recoverStaleProviders(s); clean(s);
        android.os.Build.VERSION.SDK_INT=26;
        s=service(); fixed(s,30,120);
        yes(MockLocationService.isFixedRunning() && s.foreground, "API 26 location check and foreground branch");
        action(s,MockLocationService.STOP); clean(s);
        s=service(); s.testPrefs.failCommitTrue=true; fixed(s,30,120);
        clean(s);
        yes(s.testLocations.adds==0 && snapshot().getString("error").contains("同步保存"),"failed durable intent aborts before any provider is added");
        s=service(); fixed(s,30,120);
        yes(s.testPrefs.disk.installed && s.testPrefs.applies==0,"recovery intent is durable without asynchronous apply");
        s.testPrefs.failCommitFalse=true; action(s,MockLocationService.STOP);
        yes(s.testLocations.providers.isEmpty() && s.testPrefs.disk.installed,"failed clear commit preserves durable recovery intent");
        yes(snapshot().getString("error").contains("同步清除") && !snapshot().getString("notice").contains("已移除模拟定位"),"failed clear is not reported as clean success");
        fixed(s,30,120);
        yes(!MockLocationService.isRunning() && s.testLocations.adds==3,"failed recovery prevents provider replacement");
        s.testPrefs.failCommitFalse=false; action(s,MockLocationService.STOP); clean(s);
        yes(!s.testPrefs.disk.installed,"successful retry durably clears intent");

        s=service(); fixed(s,30,120); s.testLocations.failRemove="network";
        s.testLocations.failOutput="gps"; advance(250);
        yes(snapshot().getString("error").contains("gps") && !snapshot().getString("error").contains("[") && s.testLocations.updates==5,
                "first provider failure keeps the remaining providers outputting with clean formatting");
        s.testLocations.failOutput="network"; advance(250);
        yes(snapshot().getString("error").contains("gps") && snapshot().getString("error").contains("network"),
                "sequential partial provider failures preserve earlier failed provider warnings");
        s.testLocations.failOutput="fused"; advance(250);
        yes(!MockLocationService.isRunning() && snapshot().getString("error").contains("均无法输出")
                && snapshot().getString("error").contains("未能确认"),
                "all-provider failure ends output with cleanup error visible");
        yes(s.testLocations.providers.size()==1 && s.testPrefs.disk.installed,"partial removal keeps recovery intent");
        android.content.SharedPreferences.Disk disk=s.testPrefs.disk;
        MockLocationService retry=service(); retry.testPrefs=new android.content.SharedPreferences(disk);
        retry.testLocations.providers.addAll(s.testLocations.providers); retry.testLocations.failRemove="network";
        MockLocationService.recoverStaleProviders(retry);
        yes(retry.testPrefs.disk.installed && retry.testLocations.adds==0 && retry.testLocations.updates==0,"new instance failed recovery never injects");
        retry.testLocations.failRemove=""; MockLocationService.recoverStaleProviders(retry); clean(retry);
        yes(!disk.installed && retry.testLocations.adds==0,"new instance retries partial cleanup without restart");

        // The Error models process death after the framework installed GPS but
        // before addProvider can update its in-memory list; no onDestroy runs.
        s=service(); final MockLocationService interrupted=s;
        s.testLocations.beforeAdd=() -> yes(interrupted.testPrefs.disk.installed,"intent committed before every provider installation");
        s.testLocations.afterAdd=() -> { throw new AssertionError("simulated process death"); };
        try { fixed(s,30,120); throw new IllegalStateException("interruption not reached"); }
        catch (AssertionError expected) { yes("simulated process death".equals(expected.getMessage()),"interrupted immediately after framework add"); }
        yes(s.testPrefs.disk.installed && s.testLocations.providers.contains("gps"),"interruption retains durable intent and installed provider");
        java.lang.reflect.Field latch=MockLocationService.class.getDeclaredField("recoveryRequired");
        latch.setAccessible(true); latch.setBoolean(null,false); // New-process static state.
        MockLocationService recovered=service();
        recovered.testPrefs=new android.content.SharedPreferences(s.testPrefs.disk);
        recovered.testLocations.providers.addAll(s.testLocations.providers);
        MockLocationService.recoverStaleProviders(recovered); clean(recovered);
        yes(!recovered.testPrefs.disk.installed && recovered.testLocations.adds==0 && recovered.testLocations.updates==0,"disk-only recovery removes interrupted setup and never restarts injection");

        s=service(); route(s,5); advance(12500);
        near(snapshot().getDouble("elapsedSeconds"),7.5,"delayed tick uses elapsed time rather than tick count");
        AppPlan lagPlan=AppPlan.parse(routePlan(5));
        double lagFactor=lagPlan.route.deviationLengthFactor();
        PaceProfile lagProfile=new PaceProfile(lagPlan.totalMeters(),lagPlan.speedMps()/lagFactor,lagPlan.paceVariationPercent,snapshot().getLong("runId"));
        near(snapshot().getDouble("distanceMeters"),lagProfile.distanceAt(7.5)*lagFactor,"delayed tick catches up accurately");
        yes(Handler.queue.size()==1,"delayed tick does not create timer backlog");
        action(s,MockLocationService.STOP); clean(s);

        // Background runs: the screen lock lives in the foreground service, so it must
        // survive losing the lock and be re-acquired on the next tick without the UI.
        s=service(); route(s); advance(1000);
        android.os.PowerManager.WakeLock backgroundScreen=s.testPower.lastScreen;
        yes(backgroundScreen!=null && backgroundScreen.held,"running session holds the screen wake lock");
        backgroundScreen.release();
        advance(0);
        yes(backgroundScreen.held,"revoked screen lock is re-acquired on the next tick");
        action(s,MockLocationService.STOP);
        clean(s);

        System.out.println("PASS: " + checks + " native service lifecycle assertions (JVM test doubles; no device)");
    }
}
