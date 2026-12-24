package dev.dsh.routelab;

public final class ProbeDiagnosticsTest {
    private static int checks;
    private static void check(boolean value, String label) {
        checks++;
        if (!value) throw new AssertionError(label);
    }
    public static void main(String[] args) {
        check(ProbeDiagnostics.callbackMillis(10000000001L, 10000000000L) == -1L, "one nanosecond future fix rejected before rounding");
        check(ProbeDiagnostics.callbackMillis(10000000000L, 10000000000L) == 10000L, "exact current timestamp accepted");
        check(ProbeDiagnostics.callbackMillis(0L, 10000000000L) == -1L, "zero timestamp remains unknown");
        check(ProbeDiagnostics.callbackMillis(-1L, 10000000000L) == -1L, "negative timestamp remains unknown");
        ProbeDiagnostics d = new ProbeDiagnostics();
        d.observe(1, true, 10000, 0, 0, 10);
        d.observe(1, true, 11000, 0, .00009, 10);
        ProbeDiagnostics.Result moving = d.diagnose(1, 10000, 11000, 0, 0, 0);
        check("fresh".equals(moving.freshness), "monotonic callback age is fresh");
        check(moving.ageMillis == 1000, "age follows monotonic time");
        check("match".equals(moving.comparison) && moving.distanceMeters == 0, "delayed movement compares nearby history not latest output");
        check(moving.outputTimeDeltaMillis == 0, "zero time delta is legal");
        ProbeDiagnostics.Result mismatch = d.diagnose(1, 11000, 11000, 1, 1, 0);
        check("mismatch".equals(mismatch.comparison), "fresh distant output differs");
        check("stale".equals(d.diagnose(1, 10000, 15001, 0, 0, 0).freshness), "old callback expires");
        check("fresh".equals(d.diagnose(1, 10000, 15000, 0, 0, 0).freshness), "freshness boundary inclusive");
        check("unknown".equals(d.diagnose(1, 12000, 11000, 0, 0, 0).freshness), "future elapsed time never fresh");
        check("unknown".equals(d.diagnose(1, 0, 11000, 0, 0, 0).freshness), "absent elapsed time unknown");
        check("unknown".equals(d.diagnose(1, 9000, 11000, 0, 0, 0).comparison), "callback before observed run not compared");
        check("unknown".equals(d.diagnose(1, 13000, 13000, 0, 0, 0).comparison), "no nearby output stays unknown");
        check("unknown".equals(d.diagnose(1, 11000, 11000, Double.NaN, 0, 0).comparison), "missing coordinate not zero");
        d.observe(2, true, 12000, 2, 2, 0);
        check("unknown".equals(d.diagnose(1, 11000, 12000, 0, 0, 0).comparison), "previous run never compared to new session");
        check("unknown".equals(d.diagnose(1, 11000, 12000, 0, 0, 0).freshness), "previous run cannot be fresh for current session");
        check("unknown".equals(d.diagnose(2, 11000, 12000, 2, 2, 0).comparison), "old fix cannot borrow new run identity");
        d.observe(2, false, 13000, 2, 2, 0);
        check("unknown".equals(d.diagnose(2, 12000, 13000, 2, 2, 0).comparison), "stopped output history invalidated");
        System.out.println("PASS ProbeDiagnosticsTest " + checks + " checks");
    }
}
