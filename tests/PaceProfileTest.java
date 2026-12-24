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
        double band = variation / 100.0;
        if (variation == 0) near(curve.totalSeconds(), targetTime, 1e-9, "zero variation keeps the nominal duration");
        else yes(Math.abs(curve.totalSeconds() - targetTime) <= targetTime * band * 1.2 + 1e-9,
                "varied run duration floats inside the band instead of being pinned");
        near(curve.distanceAt(-1), 0, 0, "negative time clamped");
        near(curve.distanceAt(0), 0, 0, "exact start");
        near(curve.distanceAt(curve.totalSeconds()), meters, 0, "exact final distance");
        near(curve.distanceAt(curve.totalSeconds() + 10), meters, 0, "overshoot clamped");
        double averagePace = curve.totalSeconds() * 1000.0 / meters;
        if (variation == 0) near(averagePace, pace, 1e-9, "zero variation keeps the nominal average pace");
        else yes(Math.abs(averagePace - pace) <= pace * band * 1.2 + 1e-9,
                "average pace floats inside the band: " + averagePace);
        double previous = 0, minPace = Double.POSITIVE_INFINITY, maxPace = 0;
        double runSeconds = curve.totalSeconds();
        for (int i = 1; i <= 720; i++) {
            double t = runSeconds * i / 721.0;
            double distance = curve.distanceAt(t), speed = curve.speedAt(t), instantaneousPace = 1000 / speed;
            yes(distance > previous && distance < meters, "strictly increasing bounded distance");
            yes(instantaneousPace >= pace / (1 + 2 * band) - 1e-6
                    && instantaneousPace <= pace / (1 - 2 * band) + 1e-6, "pace variation bounds");
            minPace = Math.min(minPace, instantaneousPace); maxPace = Math.max(maxPace, instantaneousPace);
            double h = Math.min(.001, Math.min(t, runSeconds - t) / 4);
            double differenceSpeed = (curve.distanceAt(t+h) - curve.distanceAt(t-h)) / (2*h);
            near(differenceSpeed, speed, .01, "position derivative agrees with output speed");
            if (variation == 0) near(distance, meanSpeed * t, Math.max(1e-9, meters * 1e-14), "zero variation linear distance");
            previous = distance;
        }
        if (variation > 0) yes(maxPace - minPace > pace * variation / 100.0 / 3, "nonconstant pace throughout route");
        else near(maxPace - minPace, 0, 1e-9, "zero variation constant speed");
        // No jumps across normal sampling times or at the endpoint.
        double h = Math.min(.0001, runSeconds / 100000);
        near(curve.distanceAt(runSeconds - h), meters, meanSpeed / .25 * h + .00001, "continuous endpoint");
        near(curve.speedAt(-1), curve.speedAt(0), 1e-12, "speed lower time clamp");
        near(curve.speedAt(runSeconds + 1), curve.speedAt(runSeconds), 1e-12, "speed upper time clamp");
    }
    public static void main(String[] args) {
        profile(20, 120, 8, 1);
        profile(5000, 360, 8, 987654321);
        profile(5000, 360, 20, 42);
        profile(20000000, 1800, 20, 2026);
        profile(5000, 360, 0, 42);
        PaceProfile start = new PaceProfile(5000, 1000.0 / 360, 0, 7);
        double firstBoundary = start.totalSeconds() / PaceProfile.TABLE_STEPS;
        double firstMid = firstBoundary / 2;
        near(start.distanceAt(firstMid), 5000.0 / (2.0 * PaceProfile.TABLE_STEPS), 1e-9,
                "first table interval midpoint remains near the route start");
        double epsilon = Math.min(1e-6, firstBoundary / 1000);
        double before = start.distanceAt(firstBoundary - epsilon);
        double at = start.distanceAt(firstBoundary);
        double after = start.distanceAt(firstBoundary + epsilon);
        yes(before <= at && at <= after, "distance is monotone across first table boundary");
        yes(at - before < 0.001 && after - at < 0.001, "first table boundary has no route-scale jump");
        near(start.distanceAt(firstBoundary + epsilon) - start.distanceAt(firstBoundary - epsilon),
                start.speedAt(firstBoundary) * 2 * epsilon, 1e-5,
                "first table boundary derivative agrees with speed");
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
        near(integrated * dt, 5000, .01, "speed integral reaches the planned distance at the actual run time");
        yes(Math.abs(first.totalSeconds() - 5000 / (1000.0/360)) > 1e-6,
                "varied run no longer finishes at the nominal duration");
        PaceProfile flat = new PaceProfile(5000, 1000.0/360, 8, 123);
        near(flat.totalSeconds(), first.totalSeconds(), 0, "same seed keeps the same biased duration");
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
