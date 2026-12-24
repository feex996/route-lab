package dev.dsh.routelab;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** WGS84 route interpolation using a spherical Earth of mean radius 6371008.8 m. */
public final class RouteEngine {
    private static final double R = 6371008.8;
    private static final double CORNER_RADIUS_METERS = 8.0;
    private static final double WANDER_PERIOD_SLOW = 240.0;
    private static final double WANDER_PERIOD_MID = 90.0;
    private static final double WANDER_PERIOD_FINE = 70.0;
    private static final double CORNER_PROBE_METERS = 20.0;
    private static final double TANGENT_PROBE_METERS = 5.0;
    private static final double CORNER_GAIN = 0.30;
    private static final double CORNER_RATIO_MAX = 0.65;
    private static final double JITTER_RATIO = 0.06;
    private static final double WANDER_BLEND_FRACTION = 0.10;
    private static final double WANDER_BLEND_METERS = 15.0;
    private static final int MAX_GEOMETRY_POINTS = 120000;
    private final BaseRoute base;
    private final boolean closed;
    private final int deviationAmplitude;
    private final int seed;
    private final int slowCycles;
    private final int midCycles;
    private final int fineCycles;
    private final int jitterLattices;
    private final double wanderBlend;
    private final double[][] points;
    private final double[] cumulative;
    private final double length;

    public static final class Sample {
        public final double latitude, longitude, bearing;
        private Sample(double latitude, double longitude, double bearing) {
            this.latitude = latitude;
            this.longitude = longitude;
            this.bearing = bearing;
        }
    }

    private static final class BaseRoute {
        final double[][] points;
        final double[] cumulative;
        final double length;
        private double[] cumTurn;
        private double seamTurn;

        BaseRoute(double[][] points) {
            this(points, cumulative(points));
        }

        BaseRoute(double[][] points, double[] cumulative) {
            this.points = points;
            this.cumulative = cumulative;
            this.length = cumulative[cumulative.length - 1];
        }

        void ensureTurnTable(boolean closed) {
            if (cumTurn != null) return;
            int segCount = points.length - 1;
            double[] bearings = new double[segCount];
            for (int i = 0; i < segCount; i++) {
                bearings[i] = bearingDegrees(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
            }
            double[] turns = new double[points.length];
            for (int i = 1; i < segCount; i++) {
                turns[i] = turns[i - 1] + signedDegrees(bearings[i] - bearings[i - 1]);
            }
            if (segCount > 0) turns[segCount] = turns[segCount - 1];
            seamTurn = (closed && segCount > 0) ? signedDegrees(bearings[0] - bearings[segCount - 1]) : 0.0;
            cumTurn = turns;
        }

        /** Finds segment index where cumulative[seg] <= distance <= cumulative[seg + 1] using a monotonic hint. */
        int segmentAt(double distance, int hint) {
            int maxSeg = points.length - 2;
            if (maxSeg <= 0 || distance <= 0) return 0;
            if (distance >= length) return maxSeg;
            int seg = hint < 0 ? 0 : Math.min(maxSeg, hint);
            if (cumulative[seg] <= distance && distance < cumulative[seg + 1]) return seg;
            if (distance >= cumulative[seg + 1]) {
                while (seg < maxSeg && cumulative[seg + 1] <= distance) seg++;
                return seg;
            }
            int found = Arrays.binarySearch(cumulative, distance);
            seg = found >= 0 ? Math.min(maxSeg, found) : Math.max(0, Math.min(maxSeg, -found - 2));
            while (seg < maxSeg && cumulative[seg + 1] <= distance) seg++;
            return seg;
        }

        double turnDegrees(int seg1, int seg2, boolean wrapped) {
            if (!wrapped) return cumTurn[seg2] - cumTurn[seg1];
            int lastSeg = points.length - 2;
            return (cumTurn[lastSeg] - cumTurn[seg1]) + seamTurn + cumTurn[seg2];
        }

        Sample sample(double meters) {
            return sample(meters, -1);
        }

        Sample sample(double meters, int segHint) {
            double distance = Math.max(0, Math.min(length, meters));
            int end;
            if (segHint >= 0) {
                end = segmentAt(distance, segHint) + 1;
            } else {
                int found = Arrays.binarySearch(cumulative, distance);
                end = found >= 0 ? Math.min(points.length - 1, found + 1) : -found - 1;
            }
            end = Math.max(1, Math.min(points.length - 1, end));
            double[] a = points[end - 1], b = points[end];
            double segment = cumulative[end] - cumulative[end - 1];
            double fraction = segment <= 0 ? 0 : Math.max(0, Math.min(1, (distance - cumulative[end - 1]) / segment));
            if (fraction <= 0) return new Sample(a[0], a[1], bearingDegrees(a[0], a[1], b[0], b[1]));
            if (fraction >= 1) return new Sample(b[0], b[1], bearingDegrees(a[0], a[1], b[0], b[1]));
            double[] p = interpolate(a, b, fraction);
            return new Sample(p[0], p[1], bearingDegrees(p[0], p[1], b[0], b[1]));
        }
    }

    private static final class Corner {
        final double[] entry, exit;
        final double cutIn, cutOut;
        Corner(double[] entry, double[] exit, double cutIn, double cutOut) {
            this.entry = entry; this.exit = exit; this.cutIn = cutIn; this.cutOut = cutOut;
        }
    }

    public RouteEngine(double[][] input, boolean closed) { this(input, closed, 0, false); }

    /** Builds rounded turns; the human-like lateral deviation is applied at run time. */
    public RouteEngine(double[][] input, boolean closed, int routeOffsetMeters) {
        this(input, closed, routeOffsetMeters, false);
    }

    /** Uses already-effective geometry (no re-rounding); deviation still applies at run time. */
    public static RouteEngine fromEffective(double[][] input, boolean closed, int routeOffsetMeters) {
        return new RouteEngine(input, closed, routeOffsetMeters, true);
    }

    public static RouteEngine fromEffective(double[][] input, boolean closed) {
        return fromEffective(input, closed, 0);
    }

    private RouteEngine(double[][] input, boolean closed, int routeOffsetMeters, boolean effective) {
        if (input == null || input.length < 2 || input.length > 5000) throw new IllegalArgumentException("路线需要 2 至 5000 个点");
        if (routeOffsetMeters < 0 || routeOffsetMeters > 10) throw new IllegalArgumentException("路线偏移需在 0 至 10 米之间");
        List<double[]> list = new ArrayList<double[]>();
        for (double[] p : input) {
            if (p == null || p.length != 2 || !Double.isFinite(p[0]) || !Double.isFinite(p[1]) || Math.abs(p[0]) > 85 || Math.abs(p[1]) > 180) {
                throw new IllegalArgumentException("路线坐标无效：纬度范围 -85 至 85，经度范围 -180 至 180");
            }
            if (list.isEmpty() || distanceMeters(list.get(list.size() - 1)[0], list.get(list.size() - 1)[1], p[0], p[1]) > 0.0001) list.add(p.clone());
        }
        if (list.size() < 2) throw new IllegalArgumentException("请选择至少两个不同的位置");
        double[] first = list.get(0), last = list.get(list.size() - 1);
        if (closed && distanceMeters(first[0], first[1], last[0], last[1]) > 0.0001) list.add(first.clone());
        double[][] original = list.toArray(new double[0][]);
        double[] originalCumulative = cumulative(original);
        double inputLength = originalCumulative[original.length - 1];
        if (!Double.isFinite(inputLength) || inputLength <= 0 || inputLength > 200000) throw new IllegalArgumentException("单圈路线应小于或等于 200 公里");
        if (effective) {
            base = new BaseRoute(original, originalCumulative);
            points = base.points;
            cumulative = base.cumulative;
            length = base.length;
        } else {
            double[][] smoothed = smoothPath(roundCorners(original, closed), closed);
            base = new BaseRoute(smoothed);
            if (!Double.isFinite(base.length) || base.length <= 0 || base.length > 200000) throw new IllegalArgumentException("单圈路线应小于或等于 200 公里");
            points = base.points;
            cumulative = base.cumulative;
            length = base.length;
        }
        deviationAmplitude = routeOffsetMeters;
        this.closed = closed;
        seed = routeSeed(original, closed, length);
        slowCycles = Math.max(1, (int) Math.round(length / WANDER_PERIOD_SLOW));
        midCycles = Math.max(1, (int) Math.round(length / WANDER_PERIOD_MID));
        fineCycles = Math.max(1, (int) Math.round(length / WANDER_PERIOD_FINE));
        jitterLattices = Math.max(2, (int) Math.round(length / 40.0));
        wanderBlend = closed ? Math.min(WANDER_BLEND_FRACTION, WANDER_BLEND_METERS / Math.max(1.0, length)) : 1.0;
    }

    private Double deviationLengthFactor;

    /**
     * How much longer the run-time deviated path is than the drawn route.
     * Receivers measure distance from the positions they get, so pacing is
     * divided by this factor: the run then takes proportionally longer and the
     * receiver reports the configured pace instead of a visibly faster one.
     */
    public double deviationLengthFactor() {
        if (deviationLengthFactor != null) return deviationLengthFactor;
        if (deviationAmplitude <= 0 || length <= 0) { deviationLengthFactor = 1.0; return 1.0; }
        // Sample as densely as a receiver does (~0.5 m between updates), otherwise the
        // chord sum hides the short-wavelength part of the deviation.
        int steps = Math.max(32, Math.min(20000, (int) Math.ceil(length / 0.5)));
        double[] values = lateralProfile(0L);
        int count = values.length - 1;
        double ds = length / count;
        double measured = 0;
        double prevLat = Double.NaN, prevLon = Double.NaN;
        int centerHint = 0, backHint = 0, aheadHint = 0;
        for (int i = 0; i <= steps; i++) {
            double along = length * i / steps;
            centerHint = base.segmentAt(along, centerHint);
            Sample center = base.sample(along, centerHint);
            double position = Math.min(count - 1e-9, along / ds);
            int idx = (int) Math.floor(position);
            double lateral = values[idx] + (values[idx + 1] - values[idx]) * (position - idx);
            double lat = center.latitude, lon = center.longitude;
            if (Math.abs(lateral) >= 1e-9) {
                double backDist = probeAlong(length, along - TANGENT_PROBE_METERS, closed);
                double aheadDist = probeAlong(length, along + TANGENT_PROBE_METERS, closed);
                backHint = base.segmentAt(backDist, backHint);
                aheadHint = base.segmentAt(aheadDist, aheadHint);
                Sample tangentBack = base.sample(backDist, backHint);
                Sample tangentAhead = base.sample(aheadDist, aheadHint);
                double tangent = bearingDegrees(tangentBack.latitude, tangentBack.longitude, tangentAhead.latitude, tangentAhead.longitude);
                double[] moved = offsetCoordinate(lat, lon, tangent - 90.0, lateral);
                lat = moved[0];
                lon = moved[1];
            }
            if (!Double.isNaN(prevLat)) measured += distanceMeters(prevLat, prevLon, lat, lon);
            prevLat = lat;
            prevLon = lon;
        }
        double factor = measured > 0 ? measured / length : 1.0;
        if (!Double.isFinite(factor) || factor < 1.0 || factor > 1.6) factor = 1.0;
        deviationLengthFactor = factor;
        return factor;
    }

    public int pointCount() { return points.length; }
    public double lengthMeters() { return length; }

    /** A copy of the effective route, useful for drawing and GPX export. */
    public double[][] routePoints() {
        double[][] copy = new double[points.length][2];
        for (int i = 0; i < points.length; i++) copy[i] = points[i].clone();
        return copy;
    }

    public Sample sample(double meters) {
        if (!Double.isFinite(meters)) throw new IllegalArgumentException("路线距离必须为有限数值");
        return base.sample(meters);
    }

    /** Weighted neighbour average; removes the per-waypoint corners before sampling. */
    private static double[][] smoothPath(double[][] path, boolean closed) {
        if (path.length < 3) return path;
        boolean loops = closed && distanceMeters(path[0][0], path[0][1], path[path.length - 1][0], path[path.length - 1][1]) <= 0.0001;
        int n = loops ? path.length - 1 : path.length;
        if (n < 3) return path;
        double[][] current = new double[n][2];
        for (int i = 0; i < n; i++) current[i] = path[i].clone();
        for (int pass = 0; pass < 2; pass++) {
            double[][] next = new double[n][2];
            double spacing = loops ? Math.max(distanceMeters(current[0][0], current[0][1], current[1][0], current[1][1]), 1e-6) : 0.0;
            for (int i = 0; i < n; i++) {
                if (!loops && (i == 0 || i == n - 1)) { next[i] = current[i].clone(); continue; }
                int before = loops ? ((i - 1) % n + n) % n : Math.max(0, i - 1);
                int after = loops ? (i + 1) % n : Math.min(n - 1, i + 1);
                double[] target = new double[]{
                    0.25 * current[before][0] + 0.5 * current[i][0] + 0.25 * current[after][0],
                    0.25 * current[before][1] + 0.5 * current[i][1] + 0.25 * current[after][1]};
                double shift = distanceMeters(current[i][0], current[i][1], target[0], target[1]);
                if (shift <= 1e-9) { next[i] = target; continue; }
                double weight = loops ? Math.min(1.0, Math.min(i, n - i) * spacing / 3.0) : 1.0;
                double move = Math.min(0.3, shift) * weight;
                if (move <= 1e-9) { next[i] = current[i].clone(); continue; }
                double ratio = move / shift;
                double dLng = target[1] - current[i][1];
                next[i] = (dLng > -180.0 && dLng < 180.0)
                    ? new double[]{current[i][0] + (target[0] - current[i][0]) * ratio, current[i][1] + dLng * ratio}
                    : interpolate(current[i], target, ratio);
            }
            current = next;
        }
        if (!loops) return current;
        // Translate the smoothed loop so the requested start stays exactly in place.
        double deltaLat = path[0][0] - current[0][0], deltaLng = path[0][1] - current[0][1];
        double[][] out = new double[n + 1][2];
        for (int i = 0; i < n; i++) out[i] = new double[]{current[i][0] + deltaLat, current[i][1] + deltaLng};
        out[n] = out[0].clone();
        return out;
    }

    private static double[][] roundCorners(double[][] source, boolean closed) {
        int count = source.length;
        boolean loopHasRepeatedEnd = closed && distanceMeters(source[0][0], source[0][1], source[count - 1][0], source[count - 1][1]) <= 0.0001;
        int unique = loopHasRepeatedEnd ? count - 1 : count;
        if (unique < (closed ? 3 : 3)) return source;
        Corner[] corners = new Corner[unique];
        for (int i = 0; i < unique; i++) {
            if (!closed && (i == 0 || i == unique - 1)) continue;
            int previous = i == 0 ? unique - 1 : i - 1;
            int next = i == unique - 1 ? 0 : i + 1;
            double[] before = source[previous], vertex = source[i], after = source[next];
            double incoming = distanceMeters(before[0], before[1], vertex[0], vertex[1]);
            double outgoing = distanceMeters(vertex[0], vertex[1], after[0], after[1]);
            if (incoming < 0.5 || outgoing < 0.5) continue;
            double inBearing = bearingDegrees(before[0], before[1], vertex[0], vertex[1]);
            double outBearing = bearingDegrees(vertex[0], vertex[1], after[0], after[1]);
            double turn = signedDegrees(outBearing - inBearing);
            double absTurn = Math.abs(turn);
            if (absTurn < 7.0 || absTurn > 175.0) continue;
            double tangent = Math.tan(Math.toRadians(absTurn) / 2.0);
            double cut = Math.min(CORNER_RADIUS_METERS * tangent, Math.min(incoming, outgoing) * 0.45);
            if (!Double.isFinite(cut) || cut < 0.5) continue;
            double[] entry = interpolate(before, vertex, (incoming - cut) / incoming);
            double[] exit = interpolate(vertex, after, cut / outgoing);
            corners[i] = new Corner(entry, exit, cut, cut);
        }
        List<double[]> out = new ArrayList<double[]>();
        if (closed) {
            out.add(source[0].clone());
            Corner first = corners[0];
            if (first == null) {
                // No eligible turn at the seam; retain the requested start as-is.
                for (int i = 1; i < unique; i++) {
                    Corner corner = corners[i];
                    if (corner == null) out.add(source[i].clone());
                    else {
                        out.add(corner.entry);
                        appendQuadratic(out, source[i], corner.entry, corner.exit, false);
                    }
                }
                out.add(source[0].clone());
            } else {
                // Split the seam corner into two cubic pieces. The requested
                // start remains the first sample inside the rounded turn.
                appendSeamCubic(out, source, first, false);
                for (int i = 1; i < unique; i++) {
                    Corner corner = corners[i];
                    if (corner == null) out.add(source[i].clone());
                    else {
                        out.add(corner.entry);
                        appendQuadratic(out, source[i], corner.entry, corner.exit, false);
                    }
                }
                out.add(first.entry);
                appendSeamCubic(out, source, first, true);
            }
        } else {
            out.add(source[0].clone());
            for (int i = 1; i < unique - 1; i++) {
                Corner corner = corners[i];
                if (corner == null) out.add(source[i].clone());
                else {
                    out.add(corner.entry);
                    appendQuadratic(out, source[i], corner.entry, corner.exit, false);
                }
            }
            out.add(source[unique - 1].clone());
        }
        return removeAdjacentDuplicates(out);
    }

    private static void appendSeamCubic(List<double[]> out, double[][] source, Corner seam, boolean firstPiece) {
        double[] vertex = source[0];
        double[] entry = localMeters(vertex, seam.entry);
        double[] exit = localMeters(vertex, seam.exit);
        double entryLength = Math.hypot(entry[0], entry[1]);
        double exitLength = Math.hypot(exit[0], exit[1]);
        double inEast = entryLength < 1e-9 ? 0.0 : -entry[0] / entryLength;
        double inNorth = entryLength < 1e-9 ? 1.0 : -entry[1] / entryLength;
        double outEast = exitLength < 1e-9 ? 0.0 : exit[0] / exitLength;
        double outNorth = exitLength < 1e-9 ? 1.0 : exit[1] / exitLength;
        double tangentEast = inEast + outEast;
        double tangentNorth = inNorth + outNorth;
        double tangentLength = Math.hypot(tangentEast, tangentNorth);
        if (tangentLength < 1e-9) {
            tangentEast = outEast;
            tangentNorth = outNorth;
            tangentLength = Math.max(1e-9, Math.hypot(tangentEast, tangentNorth));
        }
        tangentEast /= tangentLength;
        tangentNorth /= tangentLength;
        double handle = Math.min(seam.cutIn * 0.60, Math.min(entryLength, exitLength) * 0.60);
        handle = Math.max(0.1, handle);
        double[] p0, p1, p2, p3;
        if (firstPiece) {
            p0 = entry;
            p1 = new double[]{entry[0] + inEast * handle, entry[1] + inNorth * handle};
            p2 = new double[]{-tangentEast * handle, -tangentNorth * handle};
            p3 = new double[]{0.0, 0.0};
        } else {
            p0 = new double[]{0.0, 0.0};
            p1 = new double[]{tangentEast * handle, tangentNorth * handle};
            p2 = new double[]{exit[0] - outEast * handle, exit[1] - outNorth * handle};
            p3 = exit;
        }
        appendCubicLocal(out, vertex, p0, p1, p2, p3);
    }

    private static void appendCubicLocal(List<double[]> out, double[] origin, double[] p0, double[] p1, double[] p2, double[] p3) {
        double span = Math.hypot(p0[0] - p1[0], p0[1] - p1[1])
            + Math.hypot(p1[0] - p2[0], p1[1] - p2[1])
            + Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
        int steps = Math.max(2, Math.min(128, (int)Math.ceil(span / 0.5)));
        for (int i = 1; i <= steps; i++) {
            if (out.size() >= MAX_GEOMETRY_POINTS) throw new IllegalArgumentException("平滑后的路线点过多");
            double t = (double)i / steps, u = 1.0 - t;
            double east = u * u * u * p0[0] + 3.0 * u * u * t * p1[0] + 3.0 * u * t * t * p2[0] + t * t * t * p3[0];
            double north = u * u * u * p0[1] + 3.0 * u * u * t * p1[1] + 3.0 * u * t * t * p2[1] + t * t * t * p3[1];
            out.add(fromLocalMeters(origin, east, north));
        }
    }

    private static void appendQuadratic(List<double[]> out, double[] control, double[] start, double[] end, boolean includeStart) {
        double[] a = localMeters(control, start), b = localMeters(control, end);
        double entryLength = Math.hypot(a[0], a[1]), exitLength = Math.hypot(b[0], b[1]);
        if (entryLength < 1e-9 || exitLength < 1e-9) { out.add(end.clone()); return; }
        double inEast = -a[0] / entryLength, inNorth = -a[1] / entryLength;
        double outEast = b[0] / exitLength, outNorth = b[1] / exitLength;
        double turn = Math.acos(clamp(inEast * outEast + inNorth * outNorth, -1.0, 1.0));
        double tangentHalf = Math.tan(turn / 2.0);
        double radius = tangentHalf < 1e-9 ? Math.min(entryLength, exitLength) : Math.min(entryLength, exitLength) / tangentHalf;
        double handle = (4.0 / 3.0) * Math.tan(turn / 4.0) * radius;
        handle = Math.min(handle, Math.min(entryLength, exitLength) * 0.60);
        handle = Math.max(0.1, handle);
        double[] p0 = a;
        double[] p1 = new double[]{a[0] + inEast * handle, a[1] + inNorth * handle};
        double[] p2 = new double[]{b[0] - outEast * handle, b[1] - outNorth * handle};
        double[] p3 = b;
        double span = Math.hypot(p0[0] - p1[0], p0[1] - p1[1])
            + Math.hypot(p1[0] - p2[0], p1[1] - p2[1])
            + Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
        int steps = Math.max(2, Math.min(128, (int)Math.ceil(span / 1.0)));
        if (includeStart) out.add(start.clone());
        for (int i = 1; i <= steps; i++) {
            if (out.size() >= MAX_GEOMETRY_POINTS) throw new IllegalArgumentException("平滑后的路线点过多");
            double t = (double)i / steps, u = 1.0 - t;
            double east = u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0];
            double north = u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1];
            out.add(fromLocalMeters(control, east, north));
        }
    }

    /** FNV-style 32-bit fold over quantized control geometry; deterministic across runs. */
    private static int routeSeed(double[][] control, boolean closed, double baseLength) {
        int h = 0x811C9DC5;
        h = mixSeed(h, quantize(control[0][0]));
        h = mixSeed(h, quantize(control[0][1]));
        h = mixSeed(h, quantize(control[control.length - 1][0]));
        h = mixSeed(h, quantize(control[control.length - 1][1]));
        h = mixSeed(h, (int) Math.round(baseLength * 100.0));
        h = mixSeed(h, closed ? 1 : 0);
        h = mixSeed(h, control.length);
        return h;
    }

    private static int quantize(double value) { return (int) Math.round(value * 100000.0); }

    private static int mixSeed(int h, int value) { return (h ^ value) * 0x01000193; }

    /** Deterministic 32-bit integer lattice noise in [-1, 1]; mirrored by the JS display layer. */
    private static double latticeNoise(int index, int seed) {
        int v = index * 0x9E3779B1 ^ seed;
        v ^= v >>> 16;
        v *= 0x85EBCA6B;
        v ^= v >>> 13;
        v *= 0xC2B2AE35;
        v ^= v >>> 16;
        return (v & 0x7FFFFFFF) / (double) 0x7FFFFFFF * 2.0 - 1.0;
    }

    private static double probeAlong(double length, double along, boolean closed) {
        if (closed) {
            double wrapped = along % length;
            return wrapped < 0 ? wrapped + length : wrapped;
        }
        return Math.max(0.0, Math.min(length, along));
    }

    /**
     * Racing-line pull toward the inside of the local turn, in units of the configured
     * amplitude, derived from the precomputed unwrapped heading table in O(1).
     * Positive lateral offset means left of travel, so a right turn (positive signed
     * turn rate) yields a negative ratio (right/inside side). Turns sharper than 90
     * degrees within the probe window — 180-degree out-and-back turnarounds — fade
     * the pull to zero so the apex keeps its geometric meaning.
     */
    private static double cornerRatioFromTurn(double turnDegrees, double windowMeters) {
        if (windowMeters < 1e-6) return 0.0;
        double turnRate = turnDegrees / windowMeters;
        double raw = -turnRate * CORNER_GAIN;
        double ratio = CORNER_RATIO_MAX * Math.tanh(raw / CORNER_RATIO_MAX);
        double magnitude = Math.abs(turnDegrees);
        double softening = magnitude <= 90.0 ? 1.0 : magnitude >= 150.0 ? 0.0 : (150.0 - magnitude) / 60.0;
        return ratio * softening;
    }

    /** Smooth value noise along the route, periodic for closed loops so the seam stays continuous. */
    private static double jitterAt(double x, int lattices, int seedJitter, double envelope) {
        if (envelope <= 0.0) return 0.0;
        double s = x * lattices;
        int k = (int) Math.floor(s);
        double fraction = s - k;
        int lattice = ((k % lattices) + lattices) % lattices;
        int next = (lattice + 1) % lattices;
        double a = latticeNoise(lattice, seedJitter);
        double b = latticeNoise(next, seedJitter);
        return (a + (b - a) * (fraction * fraction * (3.0 - 2.0 * fraction))) * envelope;
    }

    private static int mixLap(long lap) { return (int) ((lap + 1L) * 0x9E3779B1L); }

    /**
     * Samples the route with the human-like lateral deviation applied at run time.
     * The multi-scale wander phases are reseeded per lap, so each lap follows a
     * different line; the first 10% of a closed lap blends the previous lap's
     * phases smoothly so the position never jumps at the seam. The racing-line
     * corner cut and the fine jitter are identical every lap, keeping the corner
     * behavior geometrically consistent while the overall line still drifts.
     */
    private static final double MAX_LATERAL_SLOPE = 0.15;
    private static final int SMOOTH_PASSES = 64;
    private final java.util.Map<Long, double[]> lateralProfiles = new java.util.HashMap<Long, double[]>();

    private double rawLateralSample(double along, double corner, double cap, double jitter, double envelope,
                                    double pSlowCur, double pMidCur, double pFineCur,
                                    double pSlowPrev, double pMidPrev, double pFinePrev, boolean useBlend) {
        double x = length <= 0 ? 0 : Math.max(0, Math.min(1, along / length));
        double phaseSlow, phaseMid, phaseFine;
        if (!useBlend || x >= wanderBlend) {
            phaseSlow = pSlowCur;
            phaseMid = pMidCur;
            phaseFine = pFineCur;
        } else {
            double t = x / wanderBlend, smooth = t * t * (3.0 - 2.0 * t);
            phaseSlow = pSlowPrev * (1.0 - smooth) + pSlowCur * smooth;
            phaseMid = pMidPrev * (1.0 - smooth) + pMidCur * smooth;
            phaseFine = pFinePrev * (1.0 - smooth) + pFineCur * smooth;
        }
        double twoPiX = 2.0 * Math.PI * x;
        double wave = (0.50 * Math.sin(twoPiX * slowCycles + phaseSlow)
            + 0.35 * Math.sin(twoPiX * midCycles + phaseMid)
            + 0.15 * Math.sin(twoPiX * fineCycles + phaseFine)) * envelope;
        double raw = deviationAmplitude * wave + deviationAmplitude * corner + JITTER_RATIO * deviationAmplitude * jitter;
        return Math.max(-cap, Math.min(cap, raw));
    }

    /**
     * Band-limited lateral offset for one lap: the raw terms can swing sideways faster
     * than the runner moves forward, which the receiver draws as a blunt corner (or
     * even a hairpin). The profile is also capped by the local curvature radius and
     * smoothed until its slope stays below MAX_LATERAL_SLOPE.
     */
    private double[] lateralProfile(long lapIndex) {
        double[] cached = lateralProfiles.get(lapIndex);
        if (cached != null) return cached;
        base.ensureTurnTable(closed);
        int count = Math.max(16, (int) Math.round(length / 0.5));
        double ds = length / count;
        int seedCurrent = seed ^ mixLap(lapIndex), seedPrevious = seed ^ mixLap(Math.max(0L, lapIndex - 1L));
        int seedJitter = seed ^ 0x68BC21EB;
        double pSlowCur = latticeNoise(11, seedCurrent) * Math.PI;
        double pMidCur = latticeNoise(23, seedCurrent) * Math.PI;
        double pFineCur = latticeNoise(37, seedCurrent) * Math.PI;
        double pSlowPrev = latticeNoise(11, seedPrevious) * Math.PI;
        double pMidPrev = latticeNoise(23, seedPrevious) * Math.PI;
        double pFinePrev = latticeNoise(37, seedPrevious) * Math.PI;
        boolean blendLap = closed && lapIndex > 0L;
        int pad = blendLap ? Math.min(SMOOTH_PASSES, count) : 0;
        double[] values = new double[count + 1 + 2 * pad];
        double cornerProbe = closed ? Math.min(CORNER_PROBE_METERS, length * 0.49) : CORNER_PROBE_METERS;
        double curvProbe = closed ? Math.min(2.0, length * 0.49) : 2.0;
        int cBackHint = 0, cAheadHint = 0, kBackHint = 0, kAheadHint = 0;
        double worst = 0;
        for (int i = 0; i <= count; i++) {
            double along = ds * i;
            double x = length <= 0 ? 0 : Math.max(0, Math.min(1, along / length));
            double envelope = closed ? 1.0 : Math.sin(Math.PI * x) * Math.sin(Math.PI * x);
            double cBack = probeAlong(length, along - cornerProbe, closed);
            double cAhead = probeAlong(length, along + cornerProbe, closed);
            cBackHint = base.segmentAt(cBack, cBackHint);
            cAheadHint = base.segmentAt(cAhead, cAheadHint);
            boolean cWrapped = closed && (along - cornerProbe < 0.0 || along + cornerProbe >= length);
            double cSpan = closed ? 2.0 * cornerProbe : Math.max(1e-6, cAhead - cBack);
            double corner = cornerRatioFromTurn(base.turnDegrees(cBackHint, cAheadHint, cWrapped), cSpan);

            double kBack = probeAlong(length, along - curvProbe, closed);
            double kAhead = probeAlong(length, along + curvProbe, closed);
            kBackHint = base.segmentAt(kBack, kBackHint);
            kAheadHint = base.segmentAt(kAhead, kAheadHint);
            boolean kWrapped = closed && (along - curvProbe < 0.0 || along + curvProbe >= length);
            double kSpan = closed ? 2.0 * curvProbe : Math.max(1e-6, kAhead - kBack);
            double turnRadians = Math.abs(base.turnDegrees(kBackHint, kAheadHint, kWrapped)) * (Math.PI / 180.0) / kSpan;
            double cap = turnRadians > 1e-4 ? Math.min(deviationAmplitude, 0.35 / turnRadians) : deviationAmplitude;
            double jitter = jitterAt(x, jitterLattices, seedJitter, envelope);
            double val = rawLateralSample(along, corner, cap, jitter, envelope,
                pSlowCur, pMidCur, pFineCur, pSlowPrev, pMidPrev, pFinePrev, blendLap);
            values[pad + i] = val;
            if (i > 0) worst = Math.max(worst, Math.abs(val - values[pad + i - 1]));
        }
        if (blendLap) {
            // Populate ghost margins around the seam so multi-lap smoothing preserves both
            // C0 continuity and C1 slope continuity from lap k-1 into lap k and lap k into k+1.
            for (int g = 1; g <= pad; g++) {
                int leftIdx = count - g;
                double leftAlong = ds * leftIdx;
                double leftX = leftAlong / length;
                double cBack = probeAlong(length, leftAlong - cornerProbe, true);
                double cAhead = probeAlong(length, leftAlong + cornerProbe, true);
                boolean cWrapped = leftAlong - cornerProbe < 0.0 || leftAlong + cornerProbe >= length;
                double corner = cornerRatioFromTurn(base.turnDegrees(base.segmentAt(cBack, -1), base.segmentAt(cAhead, -1), cWrapped), 2.0 * cornerProbe);
                double kBack = probeAlong(length, leftAlong - curvProbe, true);
                double kAhead = probeAlong(length, leftAlong + curvProbe, true);
                boolean kWrapped = leftAlong - curvProbe < 0.0 || leftAlong + curvProbe >= length;
                double turnRad = Math.abs(base.turnDegrees(base.segmentAt(kBack, -1), base.segmentAt(kAhead, -1), kWrapped)) * (Math.PI / 180.0) / (2.0 * curvProbe);
                double cap = turnRad > 1e-4 ? Math.min(deviationAmplitude, 0.35 / turnRad) : deviationAmplitude;
                double jitter = jitterAt(leftX, jitterLattices, seedJitter, 1.0);
                values[pad - g] = rawLateralSample(leftAlong, corner, cap, jitter, 1.0,
                    pSlowPrev, pMidPrev, pFinePrev, pSlowPrev, pMidPrev, pFinePrev, false);

                int rightIdx = g;
                double rightAlong = ds * rightIdx;
                double rightX = rightAlong / length;
                cBack = probeAlong(length, rightAlong - cornerProbe, true);
                cAhead = probeAlong(length, rightAlong + cornerProbe, true);
                cWrapped = rightAlong - cornerProbe < 0.0 || rightAlong + cornerProbe >= length;
                corner = cornerRatioFromTurn(base.turnDegrees(base.segmentAt(cBack, -1), base.segmentAt(cAhead, -1), cWrapped), 2.0 * cornerProbe);
                kBack = probeAlong(length, rightAlong - curvProbe, true);
                kAhead = probeAlong(length, rightAlong + curvProbe, true);
                kWrapped = rightAlong - curvProbe < 0.0 || rightAlong + curvProbe >= length;
                turnRad = Math.abs(base.turnDegrees(base.segmentAt(kBack, -1), base.segmentAt(kAhead, -1), kWrapped)) * (Math.PI / 180.0) / (2.0 * curvProbe);
                cap = turnRad > 1e-4 ? Math.min(deviationAmplitude, 0.35 / turnRad) : deviationAmplitude;
                jitter = jitterAt(rightX, jitterLattices, seedJitter, 1.0);
                values[pad + count + g] = rawLateralSample(rightAlong, corner, cap, jitter, 1.0,
                    pSlowCur, pMidCur, pFineCur, pSlowCur, pMidCur, pFineCur, false);
            }
            worst = Math.max(worst, Math.abs(values[pad] - values[pad - 1]));
            worst = Math.max(worst, Math.abs(values[pad + count + 1] - values[pad + count]));
        }
        double limit = MAX_LATERAL_SLOPE * ds;
        if (worst > limit) {
            int totalLen = values.length;
            double[] scratch = new double[totalLen];
            for (int pass = 0; pass < SMOOTH_PASSES; pass++) {
                double nextWorst = 0;
                if (closed && !blendLap) {
                    for (int i = 0; i < count; i++) {
                        double before = values[i == 0 ? count - 1 : i - 1];
                        double after = values[i + 1];
                        double s = 0.25 * before + 0.5 * values[i] + 0.25 * after;
                        scratch[i] = s;
                        if (i > 0) nextWorst = Math.max(nextWorst, Math.abs(s - scratch[i - 1]));
                    }
                    scratch[count] = scratch[0];
                    nextWorst = Math.max(nextWorst, Math.abs(scratch[count] - scratch[count - 1]));
                } else {
                    scratch[0] = values[0];
                    scratch[totalLen - 1] = values[totalLen - 1];
                    for (int i = 1; i < totalLen - 1; i++) {
                        double s = 0.25 * values[i - 1] + 0.5 * values[i] + 0.25 * values[i + 1];
                        scratch[i] = s;
                        if (i >= pad && i <= pad + count) {
                            nextWorst = Math.max(nextWorst, Math.abs(s - scratch[i - 1]));
                        }
                    }
                    if (pad == 0) nextWorst = Math.max(nextWorst, Math.abs(scratch[count] - scratch[count - 1]));
                }
                double[] swap = values;
                values = scratch;
                scratch = swap;
                if (nextWorst <= limit) break;
            }
        }
        double[] result = pad == 0 ? values : Arrays.copyOfRange(values, pad, pad + count + 1);
        lateralProfiles.put(lapIndex, result);
        // Keep only the neighboring lap profiles. At the accepted 200 km route
        // limit a profile has ~400k doubles, so an unbounded per-lap cache could
        // retain hundreds of megabytes over a 100-lap session.
        java.util.Iterator<Long> keys = lateralProfiles.keySet().iterator();
        while (keys.hasNext()) {
            long cachedLap = keys.next().longValue();
            if (cachedLap < lapIndex - 1L || cachedLap > lapIndex + 1L) keys.remove();
        }
        return result;
    }

    private double lateralAt(double meters, long lapIndex) {
        double[] values = lateralProfile(lapIndex);
        int count = values.length - 1;
        double ds = length / count;
        double along = Math.max(0.0, Math.min(length, meters));
        double position = Math.min(count - 1e-9, along / ds);
        int index = (int) Math.floor(position);
        double fraction = position - index;
        return values[index] + (values[index + 1] - values[index]) * fraction;
    }

    int cachedLateralProfileCount() { return lateralProfiles.size(); }

    public Sample sampleDeviated(double meters, long lapIndex) {
        if (!Double.isFinite(meters)) throw new IllegalArgumentException("路线距离必须为有限数值");
        Sample center = sample(meters);
        if (deviationAmplitude <= 0 || base == null) return center;
        double along = Math.max(0.0, Math.min(length, meters));
        double lateral = lateralAt(along, Math.max(0L, lapIndex));
        if (Math.abs(lateral) < 1e-9) return center;
        Sample tangentBack = base.sample(probeAlong(length, along - TANGENT_PROBE_METERS, closed));
        Sample tangentAhead = base.sample(probeAlong(length, along + TANGENT_PROBE_METERS, closed));
        double tangent = bearingDegrees(tangentBack.latitude, tangentBack.longitude, tangentAhead.latitude, tangentAhead.longitude);
        double[] moved = offsetCoordinate(center.latitude, center.longitude, tangent - 90.0, lateral);
        return new Sample(moved[0], moved[1], center.bearing);
    }

    private static double[][] removeAdjacentDuplicates(List<double[]> source) {
        List<double[]> out = new ArrayList<double[]>(source.size());
        for (double[] point : source) {
            if (out.isEmpty() || distanceMeters(out.get(out.size() - 1)[0], out.get(out.size() - 1)[1], point[0], point[1]) > 0.0001) out.add(point);
        }
        if (out.size() < 2) throw new IllegalArgumentException("平滑后的路线点不足");
        return out.toArray(new double[0][]);
    }

    private static double[] cumulative(double[][] coordinates) {
        double[] values = new double[coordinates.length];
        for (int i = 1; i < coordinates.length; i++) values[i] = values[i - 1] + distanceMeters(coordinates[i - 1][0], coordinates[i - 1][1], coordinates[i][0], coordinates[i][1]);
        return values;
    }

    private static double[] interpolate(double[] a, double[] b, double fraction) {
        double distance = distanceMeters(a[0], a[1], b[0], b[1]);
        double bearing = Math.toRadians(bearingDegrees(a[0], a[1], b[0], b[1]));
        double angular = distance * fraction / R;
        double lat1 = Math.toRadians(a[0]), lon1 = Math.toRadians(a[1]);
        double lat = Math.asin(clamp(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing), -1, 1));
        double lon = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat));
        return new double[]{Math.toDegrees(lat), normalizeLongitude(Math.toDegrees(lon))};
    }

    private static double[] localMeters(double[] origin, double[] point) {
        double distance = distanceMeters(origin[0], origin[1], point[0], point[1]);
        double bearing = Math.toRadians(bearingDegrees(origin[0], origin[1], point[0], point[1]));
        return new double[]{distance * Math.sin(bearing), distance * Math.cos(bearing)};
    }

    private static double[] fromLocalMeters(double[] origin, double east, double north) {
        double distance = Math.hypot(east, north);
        if (distance < 1e-9) return origin.clone();
        return offsetCoordinate(origin[0], origin[1], Math.toDegrees(Math.atan2(east, north)), distance);
    }

    private static double[] offsetCoordinate(double latitude, double longitude, double bearingDegrees, double meters) {
        if (Math.abs(meters) < 1e-9) return new double[]{latitude, longitude};
        double bearing = Math.toRadians(bearingDegrees), angular = meters / R;
        double lat1 = Math.toRadians(latitude), lon1 = Math.toRadians(longitude);
        double lat = Math.asin(clamp(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing), -1, 1));
        double lon = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat));
        return new double[]{Math.toDegrees(lat), normalizeLongitude(Math.toDegrees(lon))};
    }

    private static double signedDegrees(double angle) { return ((angle + 540.0) % 360.0) - 180.0; }
    private static double normalizeLongitude(double longitude) { return ((longitude + 540) % 360) - 180; }
    private static double clamp(double n, double low, double high) { return Math.max(low, Math.min(high, n)); }

    public static double distanceMeters(double lat1, double lon1, double lat2, double lon2) {
        double a = Math.toRadians(lat1), b = Math.toRadians(lat2);
        double dy = b - a, dx = Math.toRadians(lon2 - lon1);
        double h = Math.sin(dy / 2) * Math.sin(dy / 2) + Math.cos(a) * Math.cos(b) * Math.sin(dx / 2) * Math.sin(dx / 2);
        h = clamp(h, 0, 1);
        return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    public static double bearingDegrees(double lat1, double lon1, double lat2, double lon2) {
        double a = Math.toRadians(lat1), b = Math.toRadians(lat2), dx = Math.toRadians(lon2 - lon1);
        double angle = Math.toDegrees(Math.atan2(Math.sin(dx) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dx)));
        return (angle % 360 + 360) % 360;
    }
}
