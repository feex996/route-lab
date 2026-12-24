package dev.dsh.routelab;

import android.database.Cursor;
import android.net.Uri;

/** RouteStateProvider row contract against the same JVM Android doubles as the service test. */
public final class RouteStateProviderTest {
    private static int checks;
    private static void yes(boolean value, String label) {
        checks++; if (!value) throw new AssertionError(label);
    }
    private static void near(double actual, double expected, String label) {
        yes(Double.isFinite(actual) && Math.abs(actual - expected) < 1e-6, label + ": " + actual);
    }
    private static final Uri ANY = Uri.parse("content://dev.dsh.routelab.route/position");
    private static Cursor query(RouteStateProvider provider) {
        return provider.query(ANY, null, null, null, null);
    }
    private static int index(Cursor row, String name) { return row.getColumnIndexOrThrow(name); }

    public static void main(String[] args) throws Exception {
        RouteStateProvider provider = new RouteStateProvider();
        yes(provider.onCreate(), "provider onCreate reports usable");
        yes("vnd.android.cursor.item/vnd.dev.dsh.routelab.position".equals(provider.getType(ANY)),
            "provider publishes an item MIME type");

        // 1) Nothing running: one row, protocol marker, running=0, no coordinates.
        Cursor row = query(provider);
        yes(row.getCount() == 1, "idle query still returns exactly one row");
        yes(row.moveToNext(), "idle row is readable");
        yes("route-lab-1".equals(row.getString(index(row, "protocol"))), "idle row carries protocol marker");
        yes(row.getLong(index(row, "running")) == 0, "idle row reports running=0");
        yes(row.getLong(index(row, "run_id")) == 0, "idle row reports run_id=0");
        yes(row.isNull(index(row, "latitude")) && row.isNull(index(row, "longitude")), "idle row has no coordinates");
        near(row.getDouble(index(row, "speed_mps")), 0, "idle row speed zero");
        near(row.getDouble(index(row, "bearing_deg")), 0, "idle row bearing zero");
        near(row.getDouble(index(row, "updated_elapsed_millis")), 10000, "idle row stamps monotonic clock");
        row.close();

        // 2) Fixed simulation: coordinates and session id flow through.
        MockLocationService service = new MockLocationService(); service.onCreate();
        service.onStartCommand(new android.content.Intent(service, MockLocationService.class)
            .setAction(MockLocationService.FIXED).putExtra("position", "{\"latitude\":30,\"longitude\":120}"), 0, 1);
        row = query(provider);
        yes(row.moveToNext(), "fixed row is readable");
        yes(row.getLong(index(row, "running")) == 1, "fixed row reports running=1");
        long runId = row.getLong(index(row, "run_id"));
        yes(runId > 0, "fixed row carries a session id");
        near(row.getDouble(index(row, "latitude")), 30, "fixed row latitude");
        near(row.getDouble(index(row, "longitude")), 120, "fixed row longitude");
        near(row.getDouble(index(row, "bearing_deg")), 0, "fixed row bearing zero");
        near(row.getDouble(index(row, "speed_mps")), 0, "fixed row speed zero");
        row.close();

        // 3) Route simulation: bearing follows the sample direction (east here).
        service.onStartCommand(new android.content.Intent(service, MockLocationService.class)
            .setAction(MockLocationService.START).putExtra("plan",
                "{\"points\":[[30,120],[30.001,120]],\"closed\":false,\"paceSeconds\":360,\"laps\":1,\"paceVariationPercent\":8,\"startDelaySeconds\":0}"), 0, 1);
        row = query(provider);
        yes(row.moveToNext(), "route row is readable");
        yes(row.getLong(index(row, "running")) == 1, "route row reports running=1");
        yes(row.getLong(index(row, "run_id")) != runId, "route start issues a new session id");
        double bearing = row.getDouble(index(row, "bearing_deg"));
        yes(Double.isFinite(bearing) && bearing >= 0 && bearing < 360, "route row bearing within [0,360)");
        near(bearing, MockLocationService.snapshot().getDouble("bearingDeg"), "route row bearing equals snapshot");
        row.close();
        android.os.SystemClock.now += 1000;
        android.os.Handler.runNext();
        row = query(provider);
        yes(row.moveToNext(), "route row after tick is readable");
        near(row.getDouble(index(row, "updated_elapsed_millis")), 11000, "ticked row advances monotonic stamp");
        double tickedLatitude = row.getDouble(index(row, "latitude"));
        yes(Math.abs(tickedLatitude - 30) < 1e-3, "ticked row latitude stays near route start: " + tickedLatitude);
        yes(row.getDouble(index(row, "speed_mps")) > 0, "ticked row carries nonzero pace speed");
        row.close();

        // 4) Writes are refused: the contract is strictly read-only.
        int thrown = 0;
        try { provider.insert(ANY, null); } catch (UnsupportedOperationException e) { thrown++; }
        try { provider.delete(ANY, null, null); } catch (UnsupportedOperationException e) { thrown++; }
        try { provider.update(ANY, null, null, null); } catch (UnsupportedOperationException e) { thrown++; }
        yes(thrown == 3, "every write path refuses with UnsupportedOperationException");

        // 5) Stopped simulation: back to the idle shape, session id may linger.
        service.onStartCommand(new android.content.Intent(service, MockLocationService.class)
            .setAction(MockLocationService.STOP), 0, 1);
        yes(service.testLocations.providers.isEmpty(), "stop removed mock providers");
        row = query(provider);
        yes(row.moveToNext(), "stopped row is readable");
        yes(row.getLong(index(row, "running")) == 0, "stopped row reports running=0");
        // The last fix lingers in the snapshot after a stop (the UI shows where a
        // session ended); consumers gate on `running`, which is 0 here.
        row.close();

        System.out.println("PASS RouteStateProviderTest " + checks + " checks");
    }
}
