package dev.dsh.routelab;

import java.util.Random;

/**
 * Smooth bounded pace profile. The configured pace is the nominal speed; when
 * variation is enabled each run also draws a random mean bias, so the average
 * pace of a run floats inside the variation band instead of being pinned to the
 * nominal pace. The whole route is still covered exactly: total duration is
 * integrated from the instantaneous speed, so a biased run simply takes longer
 * or shorter than the nominal plan.
 */
public final class PaceProfile {
    private static final double[] WEIGHTS = {0.55, 0.30, 0.15};
    private static final double TWO_PI = Math.PI * 2.0;
    static final int TABLE_STEPS = 8192;
    private static final double MIN_RATIO = 0.25;
    private final double totalMeters, averageSpeed, totalSeconds, amplitude, bias, cycles;
    private final double[] phases = new double[WEIGHTS.length];
    private final double[] timeCost = new double[TABLE_STEPS + 1];

    public PaceProfile(double totalMeters, double averageSpeed, int variationPercent, long seed) {
        double duration = totalMeters / averageSpeed;
        if (!Double.isFinite(totalMeters) || totalMeters <= 0 || !Double.isFinite(averageSpeed) || averageSpeed <= 0
                || !Double.isFinite(duration) || duration <= 0 || duration / 90.0 > Integer.MAX_VALUE - 3
                || variationPercent < 0 || variationPercent > 20) {
            throw new IllegalArgumentException("配速变化参数无效");
        }
        this.totalMeters = totalMeters;
        this.averageSpeed = averageSpeed;
        this.amplitude = variationPercent / 100.0;
        this.cycles = Math.max(1.0, duration / 90.0);
        Random random = new Random(seed);
        for (int i = 0; i < phases.length; i++) phases[i] = random.nextDouble() * TWO_PI;
        // Mean bias: with variation enabled the average pace is no longer fixed.
        this.bias = amplitude == 0 ? 0 : amplitude * (random.nextDouble() * 2 - 1);
        double cost = 0;
        timeCost[0] = 0;
        double previous = 1 / speedRatioAt(0);
        for (int i = 1; i <= TABLE_STEPS; i++) {
            double current = 1 / speedRatioAt((double) i / TABLE_STEPS);
            cost += (previous + current) / 2 / TABLE_STEPS;
            timeCost[i] = cost;
            previous = current;
        }
        this.totalSeconds = duration * cost;
    }

    public double totalSeconds() { return totalSeconds; }

    /** Instantaneous speed as a multiple of the nominal speed. */
    private double speedRatioAt(double distanceFraction) {
        double wave = 0;
        for (int i = 0; i < WEIGHTS.length; i++) {
            wave += WEIGHTS[i] * Math.sin(TWO_PI * (cycles + i) * distanceFraction + phases[i]);
        }
        return Math.max(MIN_RATIO, 1 + bias + amplitude * wave);
    }

    /** Index of the cost segment containing a normalized elapsed time. */
    private int segmentIndexAt(double elapsedSeconds) {
        double target = totalSeconds <= 0 ? 0 : elapsedSeconds / totalSeconds * timeCost[TABLE_STEPS];
        int low = 1, high = TABLE_STEPS;
        while (low < high) {
            int middle = (low + high) >>> 1;
            if (timeCost[middle] < target) low = middle + 1; else high = middle;
        }
        return low;
    }

    /** Maps a normalized elapsed time back to the covered distance fraction. */
    private double distanceFractionAt(double elapsedSeconds, int segment) {
        double target = totalSeconds <= 0 ? 0 : elapsedSeconds / totalSeconds * timeCost[TABLE_STEPS];
        // timeCost is normalized over TABLE_STEPS intervals. The first segment
        // must use the same inverse mapping as every later segment; omitting the
        // segment-width factor made its midpoint jump almost to the route end.
        if (segment <= 1) {
            double fraction = timeCost[1] <= 0 ? 0 : target / timeCost[1];
            return Math.max(0, Math.min(1.0 / TABLE_STEPS, fraction / TABLE_STEPS));
        }
        double span = timeCost[segment] - timeCost[segment - 1];
        double fraction = span <= 0 ? 0 : (target - timeCost[segment - 1]) / span;
        return Math.min(1, (segment - 1 + fraction) / TABLE_STEPS);
    }

    public double distanceAt(double elapsedSeconds) {
        if (!Double.isFinite(elapsedSeconds)) throw new IllegalArgumentException("运行时间必须为有限数值");
        double t = Math.max(0, Math.min(totalSeconds, elapsedSeconds));
        if (t == 0) return 0;
        if (t >= totalSeconds) return totalMeters;
        return totalMeters * distanceFractionAt(t, segmentIndexAt(t));
    }

    /** Callers output zero speed when paused or finished; this is the moving profile. */
    public double speedAt(double elapsedSeconds) {
        if (!Double.isFinite(elapsedSeconds)) throw new IllegalArgumentException("运行时间必须为有限数值");
        double t = Math.max(0, Math.min(totalSeconds, elapsedSeconds));
        // The reported speed is the exact slope of distanceAt in the same segment,
        // so the derived position and the output speed can never disagree.
        int segment = segmentIndexAt(t);
        double span = timeCost[segment] - timeCost[segment - 1];
        if (span <= 0) return averageSpeed * speedRatioAt((double) segment / TABLE_STEPS);
        return averageSpeed * (1.0 / TABLE_STEPS) / span;
    }
}
