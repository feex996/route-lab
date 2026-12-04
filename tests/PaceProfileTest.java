package dev.dsh.routelab;

/** Behavioral checks for the moving profile; pause clocks are owned by the service. */
public final class PaceProfileTest {
    private static int checks;
    private static void yes(boolean value, String label) {
        checks++; if (!value) throw new AssertionError(label);
    }
    private static void near(double actual, double expected, double tolerance, String label) {
        yes(Double.isFinite(actual) && Math.abs(actual - expected) <= tolerance, label + ": " + actual + " vs " + expected);
    }
    private interface Action { void run(); }
    private static void rejects(Action action, String label) {
        checks++;
        try { action.run(); } catch (IllegalArgumentException expected) { return; }
        throw new AssertionError("Should reject: " + label);
    }
    private static void profile(double meters, int pace, int variation, long seed) {
        double meanSpeed = 1000.0 / pace, targetTime = meters / meanSpeed;
        PaceProfile curve = new PaceProfile(meters, meanSpeed, variation, seed);
        near(curve.totalSeconds(), targetTime, 1e-9, "target duration unchanged");
        near(curve.distanceAt(-1), 0, 0, "negative time clamped");
        near(curve.distanceAt(0), 0, 0, "exact start");
        near(curve.distanceAt(targetTime), meters, 0, "exact final distance");
        near(curve.distanceAt(targetTime + 10), meters, 0, "overshoot clamped");
        near(curve.totalSeconds() * 1000.0 / meters, pace, 1e-9, "full route average pace");
        double previous = 0, minPace = Double.POSITIVE_INFINITY, maxPace = 0;
        for (int i = 1; i <= 720; i++) {
            double t = targetTime * i / 721.0;
            double distance = curve.distanceAt(t), speed = curve.speedAt(t), instantaneousPace = 1000 / speed;
            yes(distance > previous && distance < meters, "strictly increasing bounded distance");
            yes(instantaneousPace >= pace * (1 - variation / 100.0) - 1e-9
                    && instantaneousPace <= pace * (1 + variation / 100.0) + 1e-9, "pace variation bounds");
            minPace = Math.min(minPace, instantaneousPace); maxPace = Math.max(maxPace, instantaneousPace);
            double h = Math.min(.001, Math.min(t, targetTime - t) / 4);
            double differenceSpeed = (curve.distanceAt(t+h) - curve.distanceAt(t-h)) / (2*h);
            near(differenceSpeed, speed, .002, "position derivative agrees with output speed");
            if (variation == 0) near(distance, meanSpeed * t, Math.max(1e-9, meters * 1e-14), "zero variation linear distance");
            previous = distance;
        }
        if (variation > 0) yes(maxPace - minPace > pace * variation / 100.0 / 3, "nonconstant pace throughout route");
        else near(maxPace - minPace, 0, 1e-9, "zero variation constant speed");
        // No jumps across normal sampling times or at the endpoint.
        double h = Math.min(.0001, targetTime / 100000);
        near(curve.distanceAt(targetTime-h), meters, meanSpeed / .8 * h + .00001, "continuous endpoint");
        near(curve.speedAt(-1), curve.speedAt(0), 1e-12, "speed lower time clamp");
        near(curve.speedAt(targetTime+1), curve.speedAt(targetTime), 1e-12, "speed upper time clamp");
    }
    public static void main(String[] args) {
        profile(20, 120, 8, 1);
        profile(5000, 360, 8, 987654321);
        profile(5000, 360, 20, 42);
        profile(20000000, 1800, 20, 2026);
        profile(5000, 360, 0, 42);
        PaceProfile first = new PaceProfile(5000, 1000.0/360, 8, 123);
        PaceProfile same = new PaceProfile(5000, 1000.0/360, 8, 123);
        PaceProfile other = new PaceProfile(5000, 1000.0/360, 8, 124);
        near(first.distanceAt(67), same.distanceAt(67), 0, "same seed same distance");
        near(first.speedAt(67), same.speedAt(67), 0, "same seed same speed");
        yes(Math.abs(first.distanceAt(67) - other.distanceAt(67)) > .001, "new run seed changes profile");
        // Integrate reported moving speeds independently from distanceAt.
        int pieces = 20000;
        double dt = first.totalSeconds() / pieces;
        double integrated = (first.speedAt(0) + first.speedAt(first.totalSeconds())) / 2;
        for (int i = 1; i < pieces; i++) integrated += first.speedAt(i * dt);
        near(integrated * dt, 5000, .01, "speed integral reaches planned distance at planned time");
        rejects(() -> new PaceProfile(0, 3, 8, 1), "zero distance");
        rejects(() -> new PaceProfile(-1, 3, 8, 1), "negative distance");
        rejects(() -> new PaceProfile(Double.NaN, 3, 8, 1), "NaN distance");
        rejects(() -> new PaceProfile(Double.POSITIVE_INFINITY, 3, 8, 1), "infinite distance");
        rejects(() -> new PaceProfile(100, 0, 8, 1), "zero speed");
        rejects(() -> new PaceProfile(100, -3, 8, 1), "negative speed");
        rejects(() -> new PaceProfile(100, Double.NaN, 8, 1), "NaN speed");
        rejects(() -> new PaceProfile(100, Double.POSITIVE_INFINITY, 8, 1), "infinite speed");
        rejects(() -> new PaceProfile(100, Double.MIN_VALUE, 8, 1), "overflowed duration");
        rejects(() -> new PaceProfile(Double.MIN_VALUE, Double.MAX_VALUE, 8, 1), "underflowed duration");
        rejects(() -> new PaceProfile(100, 3, -1, 1), "negative variation");
        rejects(() -> new PaceProfile(100, 3, 21, 1), "excessive variation");
        rejects(() -> first.distanceAt(Double.NaN), "NaN time");
        rejects(() -> first.distanceAt(Double.POSITIVE_INFINITY), "infinite time");
        rejects(() -> first.speedAt(Double.NEGATIVE_INFINITY), "nonfinite speed time");
        System.out.println("PASS: " + checks + " pace profile assertions");
    }
}
