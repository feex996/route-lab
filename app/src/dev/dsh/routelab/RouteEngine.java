package dev.dsh.routelab;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** WGS84 route interpolation using a spherical Earth of mean radius 6371008.8 m. */
public final class RouteEngine {
    private static final double R = 6371008.8;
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

    public RouteEngine(double[][] input, boolean closed) {
        if (input == null || input.length < 2 || input.length > 5000) throw new IllegalArgumentException("路线需要 2 至 5000 个点");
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
        points = list.toArray(new double[0][]);
        cumulative = new double[points.length];
        for (int i = 1; i < points.length; i++) {
            cumulative[i] = cumulative[i - 1] + distanceMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
        }
        length = cumulative[cumulative.length - 1];
        if (!Double.isFinite(length) || length <= 0 || length > 200000) throw new IllegalArgumentException("单圈路线应小于或等于 200 公里");
    }

    public int pointCount() { return points.length; }
    public double lengthMeters() { return length; }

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
        double angular = segment * fraction / R;
        double lat1 = Math.toRadians(a[0]), lon1 = Math.toRadians(a[1]), theta = Math.toRadians(bearing);
        double lat = Math.asin(clamp(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta), -1, 1));
        double lon = lon1 + Math.atan2(Math.sin(theta) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat));
        double latitude = Math.toDegrees(lat), longitude = normalizeLongitude(Math.toDegrees(lon));
        return new Sample(latitude, longitude, bearingDegrees(latitude, longitude, b[0], b[1]));
    }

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

    private static double normalizeLongitude(double longitude) { return ((longitude + 540) % 360) - 180; }
    private static double clamp(double n, double low, double high) { return Math.max(low, Math.min(high, n)); }
}
