package dev.dsh.routelab;

import org.json.JSONObject;

/** Standalone executable checks; no Android device required. */
public final class RouteEngineTest {
    private static int checks;
    private static void near(double actual, double expected, double tolerance, String label) {
        checks++;
        if (!Double.isFinite(actual) || Math.abs(actual - expected) > tolerance) throw new AssertionError(label + ": got " + actual + ", expected " + expected);
    }
    private static void yes(boolean value, String label) {
        checks++; if (!value) throw new AssertionError(label);
    }
    private interface Action { void run() throws Exception; }
    private static void rejects(Action action, String label) {
        checks++;
        try { action.run(); } catch (IllegalArgumentException | org.json.JSONException expected) { return; }
        catch (Exception e) { throw new AssertionError(label, e); }
        throw new AssertionError("Should reject: " + label);
    }
    public static void main(String[] args) throws Exception {
        near(RouteEngine.distanceMeters(0,0,0,1), 111195.0802335329, 0.001, "equator 1 degree");
        near(RouteEngine.distanceMeters(10,20,10,20), 0, 1e-9, "zero distance");
        near(RouteEngine.distanceMeters(40,120,40.5,120.2), RouteEngine.distanceMeters(40.5,120.2,40,120), 1e-7, "symmetry");
        final RouteEngine east = new RouteEngine(new double[][]{{0,0},{0,0.01}}, false);
        near(east.sample(0).latitude, 0, 1e-12, "start latitude");
        near(east.sample(-100).longitude, 0, 1e-12, "negative clamp");
        near(east.sample(1e8).longitude, .01, 1e-12, "end clamp");
        near(east.sample(east.lengthMeters()/2).longitude, .005, 1e-9, "half segment");
        near(east.sample(1).bearing, 90, 1e-8, "east bearing");
        final RouteEngine north = new RouteEngine(new double[][]{{39,116},{39.001,116}}, false);
        near(north.sample(1).bearing, 0, 1e-8, "north bearing");
        RouteEngine closed = new RouteEngine(new double[][]{{0,0},{0,.01}}, true);
        near(closed.lengthMeters(), east.lengthMeters()*2, 1e-7, "loop length");
        near(closed.sample(closed.lengthMeters()).longitude, 0, 1e-12, "loop endpoint");
        RouteEngine seamRounded = new RouteEngine(new double[][]{{0,0},{0,.003},{.003,.003},{.003,0}}, true, 0);
        double[][] seamPoints = seamRounded.routePoints();
        near(seamPoints[0][0], 0, 1e-12, "closed seam preserves requested start latitude");
        near(seamPoints[0][1], 0, 1e-12, "closed seam preserves requested start longitude");
        near(seamPoints[seamPoints.length - 1][0], 0, 1e-12, "closed seam preserves repeated start latitude");
        near(seamPoints[seamPoints.length - 1][1], 0, 1e-12, "closed seam preserves repeated start longitude");
        double seamOutBearing = RouteEngine.bearingDegrees(seamPoints[0][0], seamPoints[0][1], seamPoints[1][0], seamPoints[1][1]);
        double seamInBearing = RouteEngine.bearingDegrees(seamPoints[seamPoints.length - 2][0], seamPoints[seamPoints.length - 2][1], seamPoints[seamPoints.length - 1][0], seamPoints[seamPoints.length - 1][1]);
        yes(Math.abs(((seamOutBearing - seamInBearing + 540) % 360) - 180) < 3.0, "closed seam has continuous tangent");
        RouteEngine reversal = new RouteEngine(new double[][]{{0,0},{0,.002},{0,0}}, false, 2);
        boolean reversalRetained = false;
        for (double[] p : reversal.routePoints()) if (RouteEngine.distanceMeters(p[0], p[1], 0, .002) < 2.1) reversalRetained = true;
        yes(reversalRetained, "offset resampling retains reversal vertex");
        RouteEngine rounded = new RouteEngine(new double[][]{{0,0},{0,.001},{.001,.001}}, false, 0);
        yes(rounded.pointCount() > 3, "right-angle corner expanded into a curve");
        near(rounded.sample(0).latitude, 0, 1e-12, "rounded open route preserves start");
        near(rounded.sample(rounded.lengthMeters()).longitude, .001, 1e-10, "rounded open route preserves end");
        boolean cornerRetained = false;
        for (double[] p : rounded.routePoints()) if (RouteEngine.distanceMeters(p[0],p[1],0,.001) < 0.05) cornerRetained = true;
        yes(!cornerRetained, "square control corner removed from effective geometry");
        double east200m = 200.0 / 111195.0802335329;
        double turnRad = Math.toRadians(260.0);
        double hairpinEndLat = Math.cos(turnRad) * east200m;
        double hairpinEndLon = east200m + Math.sin(turnRad) * east200m;
        RouteEngine hairpin = new RouteEngine(new double[][]{{0,0},{0,east200m},{hairpinEndLat,hairpinEndLon}}, false, 0);
        double[][] hairpinPoints = hairpin.routePoints();
        yes(hairpinPoints.length >= 30, "near-hairpin Bézier samples follow curve length, not endpoint chord: " + hairpinPoints.length);
        double maxHairpinTurn = 0, previousHairpinBearing = RouteEngine.bearingDegrees(hairpinPoints[0][0],hairpinPoints[0][1],hairpinPoints[1][0],hairpinPoints[1][1]);
        for (int i = 2; i < hairpinPoints.length; i++) {
            double bearing = RouteEngine.bearingDegrees(hairpinPoints[i-1][0],hairpinPoints[i-1][1],hairpinPoints[i][0],hairpinPoints[i][1]);
            maxHairpinTurn = Math.max(maxHairpinTurn, Math.abs(((bearing - previousHairpinBearing + 540) % 360) - 180));
            previousHairpinBearing = bearing;
        }
        yes(maxHairpinTurn < 10.0, "near-hairpin effective path avoids abrupt per-sample heading changes: " + maxHairpinTurn);
        RouteEngine straightBase = new RouteEngine(new double[][]{{0,0},{0,.003}}, false, 0);
        RouteEngine shifted = new RouteEngine(new double[][]{{0,0},{0,.003}}, false, 2);
        near(shifted.sample(0).latitude, 0, 1e-12, "offset route preserves open start");
        near(shifted.sample(shifted.lengthMeters()).longitude, .003, 1e-10, "offset route preserves open end");
        double maxSideMeters = 0;
        for (double[] p : shifted.routePoints()) maxSideMeters = Math.max(maxSideMeters, Math.abs(p[0]) * Math.PI / 180 * 6371008.8);
        yes(maxSideMeters > 0.5 && maxSideMeters <= 2.05, "lateral offset stays within configured amplitude");
        yes(shifted.lengthMeters() > straightBase.lengthMeters(), "smooth offset contributes to traveled distance");
        RouteEngine shiftedAgain = new RouteEngine(new double[][]{{0,0},{0,.003}}, false, 2);
        near(shifted.sample(shifted.lengthMeters()*.37).latitude, shiftedAgain.sample(shiftedAgain.lengthMeters()*.37).latitude, 1e-12, "offset geometry deterministic");
        rejects(() -> new RouteEngine(new double[][]{{0,0},{0,.001}}, false, 6), "offset range");
        RouteEngine alreadyClosed = new RouteEngine(new double[][]{{0,0},{0,.01},{0,0}}, true);
        yes(alreadyClosed.pointCount() == 3, "no duplicate closing point");
        RouteEngine duplicates = new RouteEngine(new double[][]{{0,0},{0,0},{0,.01},{0,.01}}, false);
        yes(duplicates.pointCount() == 2, "consecutive duplicate removal");
        RouteEngine dateline = new RouteEngine(new double[][]{{1,179.999},{1,-179.999}}, false);
        near(Math.abs(dateline.sample(dateline.lengthMeters()/2).longitude), 180, 1e-7, "dateline shortest path");
        near(dateline.lengthMeters(), 222.356, 0.02, "dateline distance");
        RouteEngine tiny = new RouteEngine(new double[][]{{0,0},{0,.00000001}}, false);
        yes(Double.isFinite(tiny.sample(tiny.lengthMeters()/2).longitude), "millimeter segment stable");
        RouteEngine high = new RouteEngine(new double[][]{{84.9,10},{84.9,10.01}}, false);
        near(RouteEngine.distanceMeters(84.9,10,high.sample(high.lengthMeters()/2).latitude,high.sample(high.lengthMeters()/2).longitude),high.lengthMeters()/2,.00001,"high latitude interpolation");
        rejects(() -> new RouteEngine(null, false), "null route");
        rejects(() -> new RouteEngine(new double[][]{{1,2},{1,2}}, false), "all duplicates");
        rejects(() -> new RouteEngine(new double[][]{{Double.NaN,0},{0,1}}, false), "NaN coordinate");
        rejects(() -> new RouteEngine(new double[][]{{86,0},{0,1}}, false), "latitude range");
        rejects(() -> new RouteEngine(new double[][]{{0,181},{0,1}}, false), "longitude range");
        rejects(() -> new RouteEngine(new double[][]{{0,0},{0,180}}, false), "long or antipodal segment");
        rejects(() -> new RouteEngine(new double[][]{{0,0},{0,2.0}}, false, 5), "reject oversized route before geometry sampling");
        rejects(() -> east.sample(Double.POSITIVE_INFINITY), "infinite distance");
        rejects(() -> east.sample(Double.NaN), "NaN distance");
        for (int i=0; i<=1000; i++) {
            double d = east.lengthMeters()*i/1000;
            RouteEngine.Sample sample = east.sample(d);
            near(RouteEngine.distanceMeters(0,0,sample.latitude,sample.longitude), d, .000001, "constant distance " + i);
        }
        String valid = "{\"points\":[[39,116],[39.001,116]],\"closed\":true,\"paceSeconds\":360,\"laps\":3,\"startDelaySeconds\":0}";
        AppPlan plan = AppPlan.parse(valid);
        near(plan.speedMps(), 1000.0/360, 1e-12, "pace speed");
        near(plan.totalMeters(), plan.route.lengthMeters()*3, 1e-6, "total loop distance uses effective route");
        near(AppPlan.parse(plan.toJson().toString()).totalMeters(),plan.totalMeters(),1e-6,"plan JSON roundtrip");
        yes(plan.routeOffsetMeters == 2, "legacy plan defaults to two-meter route offset");
        yes(AppPlan.parse(plan.toJson().toString()).routeOffsetMeters == 2, "route offset JSON roundtrip");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceSeconds",119).toString()),"too fast");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceSeconds",1801).toString()),"too slow");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("laps",0).toString()),"zero laps");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("laps",101).toString()),"too many laps");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("closed",false).toString()),"multiple open laps");
        rejects(() -> AppPlan.parse("{\"points\":[[0,0],[0,.00001]]}"),"too short");
        rejects(() -> AppPlan.parse("{\"points\":[[0,0],[0,.0004,2]]}"),"coordinate shape");
        rejects(() -> AppPlan.parse("{\"points\":[[0,0]]}"),"not enough points");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("laps",1.5).toString()),"fractional laps rejected instead of rounded");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceSeconds",360.5).toString()),"fractional pace rejected");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("laps","invalid").toString()),"malformed laps rejected instead of defaulted");
        yes(AppPlan.parse(new JSONObject(valid).put("laps",1).put("closed",false).toString()).laps==1,"single open route");
        yes(plan.paceVariationPercent == 8, "old plan defaults to eight percent variation");
        yes(AppPlan.parse(plan.toJson().toString()).paceVariationPercent == 8, "default variation JSON roundtrip");
        for (int amount : new int[]{0, 8, 14, 20}) {
            AppPlan varied = AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", amount).toString());
            yes(varied.paceVariationPercent == amount, "accepted variation " + amount);
            yes(AppPlan.parse(varied.toJson().toString()).paceVariationPercent == amount, "variation JSON roundtrip " + amount);
            near(varied.totalMeters() / varied.speedMps(), plan.totalMeters() / plan.speedMps(), 1e-9, "variation preserves planned duration");
        }
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", -1).toString()), "negative variation");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", 21).toString()), "excessive variation");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", 8.5).toString()), "fractional variation");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", JSONObject.NULL).toString()), "null variation");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", true).toString()), "boolean variation");
        rejects(() -> AppPlan.parse(new JSONObject(valid).put("paceVariationPercent", "invalid").toString()), "malformed variation");
        for (int amount : new int[]{0, 1, 2, 5}) {
            AppPlan offsetPlan = AppPlan.parse(new JSONObject(valid).put("routeOffsetMeters", amount).toString());
            yes(offsetPlan.routeOffsetMeters == amount, "accepted route offset " + amount);
            yes(AppPlan.parse(offsetPlan.toJson().toString()).routeOffsetMeters == amount, "route offset JSON roundtrip " + amount);
        }
        for (Object invalid : new Object[]{-1, 6, 2.5, JSONObject.NULL, true, "invalid"}) {
            rejects(() -> AppPlan.parse(new JSONObject(valid).put("routeOffsetMeters", invalid).toString()), "invalid route offset " + invalid);
        }
        JSONObject legacy = new JSONObject(valid);
        legacy.remove("startDelaySeconds");
        AppPlan defaultDelay = AppPlan.parse(legacy.toString());
        yes(defaultDelay.startDelaySeconds == 6, "missing launch delay defaults to six seconds");
        yes(defaultDelay.toJson().getInt("startDelaySeconds") == 6, "default launch delay exported explicitly");
        yes(AppPlan.parse(defaultDelay.toJson().toString()).startDelaySeconds == 6, "default launch delay JSON roundtrip");
        for (int delay : new int[]{0, 5, 6, 300}) {
            AppPlan delayed = AppPlan.parse(new JSONObject(valid).put("startDelaySeconds", delay).toString());
            yes(delayed.startDelaySeconds == delay, "accepted launch delay " + delay);
            yes(AppPlan.parse(delayed.toJson().toString()).startDelaySeconds == delay, "launch delay JSON roundtrip " + delay);
            near(delayed.totalMeters() / delayed.speedMps(), plan.totalMeters() / plan.speedMps(), 1e-9, "delay excludes route duration " + delay);
        }
        for (Object invalid : new Object[]{-1, 301, 5.5, JSONObject.NULL, true, false, "invalid", "NaN", "Infinity", "-Infinity", "1e309", 2147483648L, new JSONObject()}) {
            rejects(() -> AppPlan.parse(new JSONObject(valid).put("startDelaySeconds", invalid).toString()), "invalid launch delay " + invalid);
        }
        System.out.println("PASS: " + checks + " route and plan assertions");
    }
}
