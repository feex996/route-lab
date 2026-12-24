package dev.dsh.routelab;

import java.util.ArrayDeque;

/** Read-only, bounded observations of service snapshots, NOT provider acceptance. */
public final class ProbeDiagnostics {
    public static final long FRESH_MILLIS = 5000, NEAR_MILLIS = 1500;
    private final ArrayDeque<Sample> history = new ArrayDeque<Sample>();
    private long runId = -1, firstObserved;
    private static final class Sample {
        final long time;
        final double lat, lon, speed;
        Sample(long time, double lat, double lon, double speed) {
            this.time = time; this.lat = lat; this.lon = lon; this.speed = speed;
        }
    }
    public static final class Result {
        public long ageMillis = -1, outputTimeDeltaMillis = -1;
        public String freshness = "unknown", comparison = "unknown";
        public double distanceMeters = Double.NaN, toleranceMeters = Double.NaN;
    }
    /** Reject future timestamps before millisecond truncation can hide them. */
    public static long callbackMillis(long locationNanos, long nowNanos) {
        return locationNanos > 0 && locationNanos <= nowNanos ? locationNanos / 1000000L : -1L;
    }
    private static boolean coordinates(double lat, double lon) {
        return Double.isFinite(lat) && Double.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    }
    public synchronized void observe(long id, boolean running, long now, double lat, double lon, double speed) {
        if (!running || id <= 0) { history.clear(); runId = -1; return; }
        if (id != runId) { history.clear(); runId = id; firstObserved = now; }
        if (!coordinates(lat, lon)) return;
        // Snapshot time is only an observation time; allow one output interval in tolerance.
        history.addLast(new Sample(now, lat, lon, Double.isFinite(speed) ? Math.max(0, speed) : 0));
        while (history.size() > 128 || (!history.isEmpty() && now - history.peekFirst().time > 30000)) history.removeFirst();
    }
    public synchronized Result diagnose(long id, long locationTime, long now, double lat, double lon, double accuracy) {
        Result result = new Result();
        if (locationTime <= 0 || now < locationTime || id != runId) return result;
        result.ageMillis = now - locationTime;
        result.freshness = result.ageMillis <= FRESH_MILLIS ? "fresh" : "stale";
        // Never compare a previous session or an older callback to the new run's position.
        if (id != runId || locationTime < firstObserved || !coordinates(lat, lon)) return result;
        Sample nearest = null;
        long delta = Long.MAX_VALUE;
        for (Sample sample : history) {
            long d = Math.abs(sample.time - locationTime);
            if (d < delta) { nearest = sample; delta = d; }
        }
        if (nearest == null || delta > NEAR_MILLIS) return result;
        double a = Math.toRadians(lat), b = Math.toRadians(nearest.lat);
        double dLat = b - a, dLon = Math.toRadians(nearest.lon - lon);
        double h = Math.sin(dLat / 2) * Math.sin(dLat / 2)
            + Math.cos(a) * Math.cos(b) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        result.distanceMeters = 6371008.8 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
        result.outputTimeDeltaMillis = delta;
        result.toleranceMeters = 10 + (Double.isFinite(accuracy) ? Math.max(0, accuracy) : 0)
            + nearest.speed * (1 + delta / 1000.0);
        result.comparison = result.distanceMeters <= result.toleranceMeters ? "match" : "mismatch";
        return result;
    }
}
