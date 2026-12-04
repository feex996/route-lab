package dev.dsh.routelab;

import org.json.JSONException;
import org.json.JSONObject;

/** A single user-selected mock position, separate from any measured real fix. */
public final class FixedPosition {
    public final double latitude, longitude;

    private FixedPosition(double latitude, double longitude) {
        if (!Double.isFinite(latitude) || !Double.isFinite(longitude) || Math.abs(latitude) > 85 || Math.abs(longitude) > 180) {
            throw new IllegalArgumentException("纬度需在 -85 至 85，经度需在 -180 至 180 之间");
        }
        this.latitude = latitude;
        this.longitude = longitude;
    }

    public static FixedPosition parse(String text) throws JSONException {
        if (text == null || text.length() > 1024) throw new IllegalArgumentException("定点坐标内容无效");
        JSONObject value = new JSONObject(text);
        return new FixedPosition(coordinate(value, "latitude"), coordinate(value, "longitude"));
    }

    private static double coordinate(JSONObject value, String name) throws JSONException {
        Object raw = value.get(name);
        if (raw == JSONObject.NULL || raw instanceof Boolean || (!(raw instanceof Number) && !(raw instanceof String))
                || (raw instanceof String && ((String)raw).trim().length() == 0)) {
            throw new IllegalArgumentException("请填写有效的纬度和经度");
        }
        return value.getDouble(name);
    }

    public JSONObject toJson() throws JSONException {
        return new JSONObject().put("latitude", latitude).put("longitude", longitude);
    }
}
