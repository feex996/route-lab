package dev.dsh.routelab;

import java.util.Random;

/** Smooth bounded pace (seconds per kilometer) with an exact full-route average. */
public final class PaceProfile {
    private static final double[] WEIGHTS = {0.55, 0.30, 0.15};
    private static final double TWO_PI = Math.PI * 2.0;
    private final double totalMeters, averageSpeed, totalSeconds, amplitude;
    private final int baseCycles;
    private final double[] phases = new double[WEIGHTS.length];

    public PaceProfile(double totalMeters, double averageSpeed, int variationPercent, long seed) {
        double duration = totalMeters / averageSpeed;
        if (!Double.isFinite(totalMeters) || totalMeters <= 0 || !Double.isFinite(averageSpeed) || averageSpeed <= 0
                || !Double.isFinite(duration) || duration <= 0 || duration / 90.0 > Integer.MAX_VALUE - 3
                || variationPercent < 0 || variationPercent > 20) {
            throw new IllegalArgumentException("配速变化参数无效");
        }
        this.totalMeters = totalMeters;
        this.averageSpeed = averageSpeed;
        this.totalSeconds = duration;
        this.amplitude = variationPercent / 100.0;
        this.baseCycles = Math.max(1, (int)Math.round(duration / 90.0));
        Random random = new Random(seed);
        for (int i = 0; i < phases.length; i++) phases[i] = random.nextDouble() * TWO_PI;
    }

    public double totalSeconds() { return totalSeconds; }

    /** Pace is parameterized by distance, so its integral is elapsed time. */
    private double timeFractionAt(double distanceFraction) {
        double integral = 0;
        for (int i = 0; i < WEIGHTS.length; i++) {
            double omega = TWO_PI * (baseCycles + i);
            integral += WEIGHTS[i] * (Math.cos(phases[i]) - Math.cos(omega * distanceFraction + phases[i])) / omega;
        }
        return distanceFraction + amplitude * integral;
    }

    private double paceRatioAt(double distanceFraction) {
        double wave = 0;
        for (int i = 0; i < WEIGHTS.length; i++) {
            wave += WEIGHTS[i] * Math.sin(TWO_PI * (baseCycles + i) * distanceFraction + phases[i]);
        }
        return 1 + amplitude * wave;
    }

    public double distanceAt(double elapsedSeconds) {
        if (!Double.isFinite(elapsedSeconds)) throw new IllegalArgumentException("运行时间必须为有限数值");
        double t = Math.max(0, Math.min(totalSeconds, elapsedSeconds));
        if (t == 0) return 0;
        if (t >= totalSeconds) return totalMeters;
        if (amplitude == 0) return Math.min(totalMeters, averageSpeed * t);
        // Pace ratio remains positive (>= 0.8), so the inverse is unique.
        double low = 0, high = 1, fraction = t / totalSeconds;
        for (int n = 0; n < 44; n++) {
            double middle = (low + high) / 2;
            if (timeFractionAt(middle) < fraction) low = middle; else high = middle;
        }
        return totalMeters * (low + high) / 2;
    }

    /** Callers output zero speed when paused or finished; this is the moving profile. */
    public double speedAt(double elapsedSeconds) {
        return averageSpeed / paceRatioAt(distanceAt(elapsedSeconds) / totalMeters);
    }
}
