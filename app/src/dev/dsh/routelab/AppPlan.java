package dev.dsh.routelab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Validated, local-only route plan. Coordinates are WGS84 latitude/longitude. */
public final class AppPlan {
    public final double[][] points;
    public final boolean closed;
    public final int paceSeconds;
    public final int laps;
    public final int paceVariationPercent;
    public final int startDelaySeconds;
    public final int routeOffsetMeters;
    public final String geometryMode;
    public final int sourceOffsetMeters;
    public final RouteEngine route;

    private AppPlan(double[][] points, boolean closed, int paceSeconds, int laps, int paceVariationPercent, int startDelaySeconds, int routeOffsetMeters, String geometryMode, int sourceOffsetMeters) {
        this.points = points;
        this.closed = closed;
        this.paceSeconds = paceSeconds;
        this.laps = laps;
        this.paceVariationPercent = paceVariationPercent;
        this.startDelaySeconds = startDelaySeconds;
        this.routeOffsetMeters = routeOffsetMeters;
        this.geometryMode = geometryMode;
        this.sourceOffsetMeters = sourceOffsetMeters;
        this.route = "effective".equals(geometryMode) ? RouteEngine.fromEffective(points, closed, routeOffsetMeters) : new RouteEngine(points, closed, routeOffsetMeters);
        if (route.lengthMeters() < 20 || route.lengthMeters() > 200000) {
            throw new IllegalArgumentException("单圈路线需要在 20 米至 200 公里之间");
        }
    }

    public static AppPlan parse(String text) throws JSONException {
        if (text == null || text.length() > 1500000) {
            throw new IllegalArgumentException("路线文件过大");
        }
        JSONObject value = new JSONObject(text);
        JSONArray array = value.getJSONArray("points");
        if (array.length() < 2 || array.length() > 5000) {
            throw new IllegalArgumentException("请选择 2 至 5000 个路线点");
        }
        double[][] points = new double[array.length()][2];
        for (int i = 0; i < array.length(); i++) {
            JSONArray point = array.getJSONArray(i);
            if (point.length() != 2) throw new IllegalArgumentException("每个路线点应为纬度、经度");
            points[i][0] = point.getDouble(0);
            points[i][1] = point.getDouble(1);
        }
        int pace = integer(value, "paceSeconds", 360);
        int laps = integer(value, "laps", 1);
        int variation = integer(value, "paceVariationPercent", 8);
        int delay = integer(value, "startDelaySeconds", 6);
        int routeOffset = integer(value, "routeOffsetMeters", 2);
        Object rawMode = value.has("geometryMode") ? value.get("geometryMode") : "raw";
        if (!(rawMode instanceof String) || (!"raw".equals(rawMode) && !"effective".equals(rawMode))) throw new IllegalArgumentException("路线几何类型无效");
        String geometryMode = (String) rawMode;
        int sourceOffset = integer(value, "sourceOffsetMeters", routeOffset);
        boolean closed = value.has("closed") ? value.getBoolean("closed") : true;
        if (sourceOffset < 0 || sourceOffset > 10) throw new IllegalArgumentException("来源路线偏移需在 0 至 10 米之间");
        if ("effective".equals(geometryMode) && closed && RouteEngine.distanceMeters(points[0][0], points[0][1], points[points.length - 1][0], points[points.length - 1][1]) > 0.0001) throw new IllegalArgumentException("闭合有效轨迹缺少闭合点");
        if (pace < 120 || pace > 1800) throw new IllegalArgumentException("配速需在 2:00 至 30:00 / 公里之间");
        if (laps < 1 || laps > 100) throw new IllegalArgumentException("圈数需在 1 至 100 之间");
        if (variation < 0 || variation > 20) throw new IllegalArgumentException("平滑变速幅度需在 0% 至 20% 之间");
        if (delay < 0 || delay > 300) throw new IllegalArgumentException("起跑延迟需在 0 至 300 秒之间");
        if (routeOffset < 0 || routeOffset > 10) throw new IllegalArgumentException("路线偏移需在 0 至 10 米之间");
        if (!closed && laps != 1) throw new IllegalArgumentException("多圈运行需要开启闭合路线");
        return new AppPlan(points, closed, pace, laps, variation, delay, routeOffset, geometryMode, sourceOffset);
    }

    private static int integer(JSONObject value, String name, int fallback) throws JSONException {
        if (!value.has(name)) return fallback;
        Object raw = value.get(name);
        if (raw == JSONObject.NULL || raw instanceof Boolean || (!(raw instanceof Number) && !(raw instanceof String))) {
            throw new IllegalArgumentException("计划中的数值参数需要使用整数");
        }
        double number = value.getDouble(name);
        if (!Double.isFinite(number) || number != Math.rint(number) || number < Integer.MIN_VALUE || number > Integer.MAX_VALUE) throw new IllegalArgumentException("计划中的数值参数需要使用整数");
        return (int) number;
    }

    public double speedMps() { return 1000.0 / paceSeconds; }
    public double totalMeters() { return route.lengthMeters() * laps; }

    public JSONObject toJson() throws JSONException {
        JSONObject out = new JSONObject();
        JSONArray array = new JSONArray();
        for (double[] p : points) array.put(new JSONArray().put(p[0]).put(p[1]));
        out.put("points", array);
        out.put("closed", closed);
        out.put("paceSeconds", paceSeconds);
        out.put("laps", laps);
        out.put("paceVariationPercent", paceVariationPercent);
        out.put("startDelaySeconds", startDelaySeconds);
        out.put("routeOffsetMeters", routeOffsetMeters);
        out.put("geometryMode", geometryMode);
        if ("effective".equals(geometryMode)) out.put("sourceOffsetMeters", sourceOffsetMeters);
        return out;
    }
}
