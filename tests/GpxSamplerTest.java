package dev.dsh.routelab;

import java.util.Arrays;

/** Checks production GPX sampling without Android or a document picker. */
public final class GpxSamplerTest {
    private static int checks;
    private static void yes(boolean value, String label) {
        checks++;
        if (!value) throw new AssertionError(label);
    }
    private static void near(double actual, double expected, double tolerance, String label) {
        yes(Double.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
            label + ": got " + actual + ", expected " + expected);
    }
    private static double length(double[][] points) {
        double total = 0;
        for (int i = 1; i < points.length; i++) total += RouteEngine.distanceMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
        return total;
    }
    private static boolean contains(double[][] points, double latitude, double longitude) {
        for (double[] point : points) if (point[0] == latitude && point[1] == longitude) return true;
        return false;
    }
    private static void rejects(Runnable action, String label) {
        checks++;
        try { action.run(); } catch (IllegalArgumentException expected) { return; }
        throw new AssertionError("Should reject: " + label);
    }

    public static void main(String[] args) {
        // 5,000 controls become 5,001 effective samples after closure.
        // An area-only simplifier incorrectly deletes the distant collinear tip.
        double[][] controls = new double[5000][2];
        controls[1][1] = .7;
        for (int i = 3; i < controls.length; i++) controls[i][1] = (i - 2) * .000001;
        RouteEngine original = new RouteEngine(controls, true, 0);
        double[][] source = original.routePoints();
        yes(source.length == 5001, "closed fixture crosses the GPX cap by one point");
        double[][] sampled = GpxSampler.limitPoints(source, 5000);
        System.out.println("GPX reversal: " + original.lengthMeters() + " m -> " + length(sampled) + " m");
        double nearestTip = Double.MAX_VALUE;
        for (double[] point : sampled) nearestTip = Math.min(nearestTip, Math.hypot(point[0], point[1] - .7));
        yes(nearestTip < 1e-5, "sampling retains the distant collinear reversal tip after centreline smoothing: " + nearestTip);
        near(length(sampled), original.lengthMeters(), .001, "sampling does not discard the 155 km out-and-back");
        yes(sampled.length == 5000, "sampled GPX meets the point cap");
        yes(Arrays.equals(sampled[0], source[0]) && Arrays.equals(sampled[sampled.length - 1], source[source.length - 1]), "closed endpoints remain exact");
        RouteEngine restored = RouteEngine.fromEffective(sampled, true);
        near(restored.lengthMeters(), original.lengthMeters(), .001, "restored effective geometry retains the full reversal");
        yes(Arrays.deepEquals(restored.routePoints(), sampled), "restoration does not apply a second smoothing pass");
        yes(Arrays.deepEquals(sampled, GpxSampler.limitPoints(source, 5000)), "sampling is deterministic");
        double sourceTip = Double.MAX_VALUE;
        for (double[] point : source) sourceTip = Math.min(sourceTip, Math.hypot(point[0], point[1] - .7));
        yes(sourceTip < 1e-5, "sampling does not mutate its source");
        double[][] aggressivelySampled = GpxSampler.limitPoints(source, 20);
        double decimatedTip = Double.MAX_VALUE;
        for (double[] point : aggressivelySampled) decimatedTip = Math.min(decimatedTip, Math.hypot(point[0], point[1] - .7));
        yes(aggressivelySampled.length == 20 && decimatedTip < 1e-5, "reversal also survives substantial decimation");
        near(length(aggressivelySampled), original.lengthMeters(), .001, "substantial decimation preserves reversal distance");

        double[][] straight = new double[6000][2];
        for (int i = 0; i < straight.length; i++) straight[i][1] = i * .000001;
        for (int limit : new int[]{2, 3, 20, 5000, 6000, 7000}) {
            double[][] result = GpxSampler.limitPoints(straight, limit);
            yes(result.length == Math.min(limit, straight.length), "output count for limit " + limit);
            yes(Arrays.equals(result[0], straight[0]) && Arrays.equals(result[result.length - 1], straight[straight.length - 1]), "open endpoints for limit " + limit);
            near(length(result), length(straight), .00001, "collinear forward distance for limit " + limit);
            boolean increasing = true;
            for (int i = 1; i < result.length; i++) if (result[i][1] <= result[i - 1][1]) increasing = false;
            yes(increasing, "source order retained for limit " + limit);
            result[0][0] = 1;
            yes(straight[0][0] == 0, "output does not alias source for limit " + limit);
        }
        double[][] dateline = {{0,179.9},{0,-179.9},{0,179.9},{0,179.8},{0,179.7}};
        double[][] across = GpxSampler.limitPoints(dateline, 4);
        yes(contains(across, 0, -179.9), "dateline reversal uses geodesic length loss");
        near(length(across), length(dateline), .001, "dateline reversal distance retained");
        double[][] repeated = {{0,0},{0,0},{0,.001},{0,.001},{0,.002}};
        double[][] unique = GpxSampler.limitPoints(repeated, 3);
        near(length(unique), length(repeated), .00001, "duplicate samples do not break priority queue updates");
        double[][] curved = new RouteEngine(new double[][]{{30,120},{30.0005,120},{30.0005,120.0005},{30.001,120.0005},{30.001,120.001}}, false, 2).routePoints();
        double[][] curve = GpxSampler.limitPoints(curved, 20);
        yes(curve.length == 20, "curved path respects cap");
        yes(Arrays.equals(curve[0], curved[0]) && Arrays.equals(curve[curve.length - 1], curved[curved.length - 1]), "curved path endpoints retained");
        yes(length(curve) > .95 * length(curved), "moderate curve decimation retains route extent");
        rejects(() -> GpxSampler.limitPoints(null, 5000), "null source");
        rejects(() -> GpxSampler.limitPoints(new double[][]{{0,0}}, 5000), "insufficient source points");
        rejects(() -> GpxSampler.limitPoints(straight, 1), "invalid point limit");
        System.out.println("PASS: " + checks + " GPX sampling assertions (no Android document picker)");
    }
}
