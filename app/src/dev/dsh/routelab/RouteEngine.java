package dev.dsh.routelab;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** WGS84 route interpolation using a spherical Earth of mean radius 6371008.8 m. */
public final class RouteEngine {
    private static final double R = 6371008.8;
    private static final double CORNER_RADIUS_METERS = 8.0;
    private static final double PATH_SAMPLE_METERS = 5.0;
    private static final int MAX_GEOMETRY_POINTS = 120000;
    private static final int MAX_OFFSET_POINTS = 120000;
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
        BaseRoute(double[][] points) {
            this.points = points;
            this.cumulative = cumulative(points);
            this.length = cumulative[cumulative.length - 1];
        }
        Sample sample(double meters) {
            double distance = Math.max(0, Math.min(length, meters));
            int found = Arrays.binarySearch(cumulative, distance);
            int end = found >= 0 ? Math.min(points.length - 1, found + 1) : -found - 1;
            end = Math.max(1, Math.min(points.length - 1, end));
            double[] a = points[end - 1], b = points[end];
            double segment = cumulative[end] - cumulative[end - 1];
            double fraction = Math.max(0, Math.min(1, (distance - cumulative[end - 1]) / segment));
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

    /** Builds rounded turns and a low-amplitude, smooth lateral path offset. */
    public RouteEngine(double[][] input, boolean closed, int routeOffsetMeters) {
        this(input, closed, routeOffsetMeters, false);
    }

    /** Uses already-effective geometry without applying another round or offset. */
    public static RouteEngine fromEffective(double[][] input, boolean closed) {
        return new RouteEngine(input, closed, 0, true);
    }

    private RouteEngine(double[][] input, boolean closed, int routeOffsetMeters, boolean effective) {
        if (input == null || input.length < 2 || input.length > 5000) throw new IllegalArgumentException("路线需要 2 至 5000 个点");
        if (routeOffsetMeters < 0 || routeOffsetMeters > 5) throw new IllegalArgumentException("路线偏移需在 0 至 5 米之间");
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
        double inputLength = cumulative(original)[original.length - 1];
        if (!Double.isFinite(inputLength) || inputLength <= 0 || inputLength > 200000) throw new IllegalArgumentException("单圈路线应小于或等于 200 公里");
        if (effective) {
            points = original;
            cumulative = cumulative(points);
            length = cumulative[cumulative.length - 1];
            return;
        }
        BaseRoute base = new BaseRoute(roundCorners(original, closed));
        if (!Double.isFinite(base.length) || base.length <= 0 || base.length > 200000) throw new IllegalArgumentException("单圈路线应小于或等于 200 公里");
        points = routeOffsetMeters == 0 ? base.points : applyOffset(base, routeOffsetMeters, closed);
        cumulative = cumulative(points);
        length = cumulative[cumulative.length - 1];
        if (!Double.isFinite(length) || length <= 0 || length > 200000) throw new IllegalArgumentException("修整后的单圈路线应小于或等于 200 公里");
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
        double distance = Math.max(0, Math.min(length, meters));
        int found = Arrays.binarySearch(cumulative, distance);
        int end = found >= 0 ? Math.min(points.length - 1, found + 1) : -found - 1;
        end = Math.max(1, Math.min(points.length - 1, end));
        double[] a = points[end - 1], b = points[end];
        double segment = cumulative[end] - cumulative[end - 1];
        double fraction = Math.max(0, Math.min(1, (distance - cumulative[end - 1]) / segment));
        double bearing = bearingDegrees(a[0], a[1], b[0], b[1]);
        if (fraction <= 0) return new Sample(a[0], a[1], bearing);
        if (fraction >= 1) return new Sample(b[0], b[1], bearing);
        double[] p = interpolate(a, b, fraction);
        return new Sample(p[0], p[1], bearingDegrees(p[0], p[1], b[0], b[1]));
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

    private static double[][] applyOffset(BaseRoute base, int amplitudeMeters, boolean closed) {
        int steps = Math.max(1, (int)Math.ceil(base.length / PATH_SAMPLE_METERS));
        long estimated = (long)steps + 1L + base.points.length;
        if (estimated > MAX_OFFSET_POINTS) throw new IllegalArgumentException("偏移后的路线点过多");
        List<double[]> out = new ArrayList<double[]>((int)Math.min(MAX_OFFSET_POINTS, estimated));
        int cycles = Math.max(1, (int)Math.round(base.length / 75.0));
        int vertex = 0;
        for (int i = 0; i <= steps; i++) {
            double along = base.length * i / steps;
            while (vertex < base.points.length && base.cumulative[vertex] <= along + 1e-7) {
                appendOffsetSample(out, base, base.cumulative[vertex], amplitudeMeters, closed, cycles);
                vertex++;
            }
            appendOffsetSample(out, base, along, amplitudeMeters, closed, cycles);
        }
        while (vertex < base.points.length) {
            appendOffsetSample(out, base, base.cumulative[vertex], amplitudeMeters, closed, cycles);
            vertex++;
        }
        double[][] result = removeAdjacentDuplicates(out);
        if (closed && result.length > 1) result[result.length - 1] = result[0].clone();
        return result;
    }

    private static void appendOffsetSample(List<double[]> out, BaseRoute base, double along, int amplitudeMeters, boolean closed, int cycles) {
        if (out.size() >= MAX_OFFSET_POINTS) throw new IllegalArgumentException("偏移后的路线点过多");
        Sample center = base.sample(along);
        double x = base.length <= 0 ? 0 : along / base.length;
        double wave = 0.65 * Math.sin(2 * Math.PI * cycles * x)
            + 0.25 * Math.sin(4 * Math.PI * cycles * x)
            + 0.10 * Math.sin(6 * Math.PI * cycles * x);
        if (!closed) { double envelope = Math.sin(Math.PI * x); wave *= envelope * envelope; }
        double offset = amplitudeMeters * wave;
        out.add(offsetCoordinate(center.latitude, center.longitude, center.bearing - 90.0, offset));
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
