package dev.dsh.routelab;

import org.json.JSONObject;

/** Validates user-selected targets independently of route length/pace. */
public final class FixedPositionTest {
    private static int checks;
    private static void yes(boolean value, String label) {
        checks++; if (!value) throw new AssertionError(label);
    }
    private static void rejects(String value, String label) throws Exception {
        checks++;
        try { FixedPosition.parse(value); }
        catch (IllegalArgumentException | org.json.JSONException expected) { return; }
        throw new AssertionError("Should reject " + label);
    }
    public static void main(String[] args) throws Exception {
        for (double[] p : new double[][]{{0,0},{85,180},{-85,-180},{30.123456,120.654321},{-34.25,118.5}}) {
            FixedPosition target = FixedPosition.parse(new JSONObject().put("latitude",p[0]).put("longitude",p[1]).toString());
            yes(target.latitude == p[0] && target.longitude == p[1], "exact accepted target");
            FixedPosition restored = FixedPosition.parse(target.toJson().toString());
            yes(restored.latitude == target.latitude && restored.longitude == target.longitude, "JSON roundtrip");
            yes(target.toJson().length() == 2, "no route or real-location fields");
        }
        FixedPosition strings = FixedPosition.parse("{\"latitude\":\"0\",\"longitude\":\"-120.25\"}");
        yes(strings.latitude == 0 && strings.longitude == -120.25, "numeric text coordinate");
        for (String value : new String[]{"null","true","false","\"\"","\" \"","\"NaN\"","\"Infinity\"","\"oops\"","{}","[]","86","-86"}) {
            rejects("{\"latitude\":" + value + ",\"longitude\":0}", "latitude " + value);
        }
        for (String value : new String[]{"null","true","\"\"","\"NaN\"","\"-Infinity\"","{}","[]","181","-181"}) {
            rejects("{\"latitude\":0,\"longitude\":" + value + "}", "longitude " + value);
        }
        rejects(null, "null payload"); rejects("", "empty payload"); rejects("[]", "array payload");
        rejects("{}", "missing fields"); rejects("{\"latitude\":0}", "missing longitude");
        rejects(new String(new char[1025]).replace('\0','x'), "oversized payload");
        System.out.println("PASS: " + checks + " fixed-position assertions");
    }
}
