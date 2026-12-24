package dev.dsh.routelab;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.SystemClock;
import org.json.JSONObject;

/**
 * Read-only, one-row view of the simulation output for OTHER apps on this
 * device — the contract a companion location module (FakeLoc-style hook) or the
 * user's own app consumes to follow the track when plain mock locations are
 * not enough.
 *
 * ## Why a provider, and why exported
 *
 * Android does not let an app read another app's private files, and a mock
 * location written through `setTestProviderLocation` is visible to any app that
 * subscribes to `gps`/`network` anyway — publishing the same numbers adds no
 * new exposure. A query is also pull-shaped: unlike per-second broadcasts, it
 * wakes nobody and costs nothing while no one asks.
 *
 * ## Contract
 *
 * Single row, columns:
 *
 * | column | type | meaning |
 * |---|---|---|
 * | `protocol` | string | `"route-lab-1"` — bump when the shape changes |
 * | `latitude` | double | current output latitude, `null` when no fix |
 * | `longitude` | double | current output longitude, `null` when no fix |
 * | `speed_mps` | double | ground speed, metres per second |
 * | `bearing_deg` | double | bearing in degrees |
 * | `run_id` | long | simulation session id (also `snapshot().runId`) |
 * | `running` | int | 1 while a session is active, else 0 |
 * | `updated_elapsed_millis` | long | `SystemClock.elapsedRealtime()` of this row |
 *
 * The row is always present. Callers must check `running`/`run_id` and treat
 * `updated_elapsed_millis` as monotonic-clock time, not wall time; a row older
 * than a couple of seconds means the service died without cleanup and the
 * values are stale.
 *
 * No permission gate: a signature-level read permission cannot be honoured by
 * a self-built companion APK (different signing key), and anything weaker is
 * decorative. The numbers are already device-visible through the system mock
 * provider while a session runs; the provider answers nothing when it does not.
 */
public final class RouteStateProvider extends ContentProvider {
    public static final String AUTHORITY = "dev.dsh.routelab.route";
    public static final String PROTOCOL = "route-lab-1";

    private static final String[] COLUMNS = {
        "protocol", "latitude", "longitude", "speed_mps", "bearing_deg",
        "run_id", "running", "updated_elapsed_millis",
    };

    @Override public boolean onCreate() { return true; }

    @Override public Cursor query(Uri uri, String[] projection, String selection,
                                  String[] selectionArgs, String sortOrder) {
        JSONObject snapshot = MockLocationService.snapshot();
        double latitude = finite(snapshot.opt("latitude"));
        double longitude = finite(snapshot.opt("longitude"));
        double speed = bounded(snapshot.opt("speedMps"));
        double bearing = bounded(snapshot.opt("bearingDeg"));
        // snapshot() only carries lat/lng; bearingDeg may be absent on any build,
        // and a non-finite bearing must not leak as NaN across the binder.
        if (Double.isNaN(bearing)) bearing = 0;
        if (Double.isNaN(speed)) speed = 0;

        MatrixCursor cursor = new MatrixCursor(COLUMNS, 1);
        cursor.addRow(new Object[]{
            PROTOCOL,
            Double.isNaN(latitude) ? null : latitude,
            Double.isNaN(longitude) ? null : longitude,
            speed,
            bearing,
            snapshot.optLong("runId", 0),
            snapshot.optBoolean("running", false) ? 1 : 0,
            SystemClock.elapsedRealtime(),
        });
        return cursor;
    }

    @Override public String getType(Uri uri) {
        return "vnd.android.cursor.item/vnd.dev.dsh.routelab.position";
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("RouteStateProvider is read-only");
    }

    @Override public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("RouteStateProvider is read-only");
    }

    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("RouteStateProvider is read-only");
    }

    /** `Double.parseDouble` without throwing: non-numeric and JSON `null` map to NaN. */
    private static double finite(Object value) {
        if (value instanceof Number) {
            double parsed = ((Number) value).doubleValue();
            return Double.isFinite(parsed) ? parsed : Double.NaN;
        }
        return Double.NaN;
    }

    /** Like [finite] but clamps the result into a physical range instead of NaN. */
    private static double bounded(Object value) {
        double parsed = finite(value);
        if (Double.isNaN(parsed)) return Double.NaN;
        return Math.max(0, parsed);
    }
}
