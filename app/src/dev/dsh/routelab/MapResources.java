package dev.dsh.routelab;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/** Local HTTPS asset origin and a bounded, allow-listed road tile cache. */
public final class MapResources {
    public static final String ORIGIN = "https://appassets.androidplatform.net";
    public static final String HOME = ORIGIN + "/assets/index.html";
    private static final Pattern TILE = Pattern.compile("^/tiles/(hot|osmde|osm|amap|amapst|amaprd)/(\\d{1,2})/(\\d{1,7})/(\\d{1,7})\\.(png|jpg)$");
    private static final long FRESH_MS = 7L * 24 * 60 * 60 * 1000;
    private static final long MAX_CACHE = 32L * 1024 * 1024;
    private final Context context;
    private final File directory;
    private final String userAgent;
    private final Semaphore networkSlots = new Semaphore(4);
    private long approxCacheBytes = -1L;
    private int writes;

    @SuppressWarnings("deprecation")
    public MapResources(Context context) {
        this.context = context.getApplicationContext();
        String version = "1.0.26";
        try {
            String name = this.context.getPackageManager().getPackageInfo(this.context.getPackageName(), 0).versionName;
            if (name != null && name.trim().length() > 0) version = name;
        } catch (Exception ignored) { }
        this.userAgent = "RouteLab/" + version + " (Android; local route planner)";
        directory = new File(this.context.getCacheDir(), "road-tiles-v1");
        directory.mkdirs();
    }
    public static boolean isLocal(Uri uri) {
        return "https".equals(uri.getScheme()) && "appassets.androidplatform.net".equals(uri.getHost()) && (uri.getPort() == -1 || uri.getPort() == 443);
    }
    public WebResourceResponse intercept(Uri uri) {
        if (!isLocal(uri)) return failure(403, "External resource blocked");
        String path = uri.getPath();
        if (path == null) return failure(404, "Not found");
        if (path.startsWith("/assets/")) {
            String name = path.substring(8);
            if (!("index.html".equals(name) || "app.js".equals(name) || "app.css".equals(name)
                    || "vendor/leaflet.js".equals(name) || "vendor/leaflet.css".equals(name) || "vendor/LEAFLET-LICENSE.txt".equals(name))) return failure(404, "Not found");
            String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "application/javascript" : name.endsWith(".css") ? "text/css" : "text/plain";
            try { return new WebResourceResponse(type, "UTF-8", context.getAssets().open(name)); }
            catch (IOException e) { return failure(404, "Asset not found"); }
        }
        Matcher matcher = TILE.matcher(path);
        if (!matcher.matches()) return failure(404, "Not found");
        String source = matcher.group(1);
        int z = Integer.parseInt(matcher.group(2)), x = Integer.parseInt(matcher.group(3)), y = Integer.parseInt(matcher.group(4));
        if (z < 0 || z > 19 || x < 0 || y < 0 || x >= (1 << z) || y >= (1 << z)) return failure(400, "Invalid tile");
        String key = source + "-" + z + "-" + x + "-" + y + ".tile";
        File cached = new File(directory, key);
        byte[] stale = readCache(cached);
        if (stale != null && System.currentTimeMillis() - cached.lastModified() < FRESH_MS) return image(stale);
        boolean acquired = false;
        HttpsURLConnection connection = null;
        try {
            acquired = networkSlots.tryAcquire(2, TimeUnit.SECONDS);
            if (!acquired) return stale != null ? image(stale) : failure(503, "Map busy; retry");
            String address;
            if ("amap".equals(source)) {
                address = "https://webrd0" + ((x + y) % 4 + 1) + ".is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=" + x + "&y=" + y + "&z=" + z;
            } else if ("amapst".equals(source)) {
                address = "https://webst0" + ((x + y) % 4 + 1) + ".is.autonavi.com/appmaptile?style=6&x=" + x + "&y=" + y + "&z=" + z;
            } else if ("amaprd".equals(source)) {
                address = "https://webst0" + ((x + y) % 4 + 1) + ".is.autonavi.com/appmaptile?style=8&x=" + x + "&y=" + y + "&z=" + z;
            } else if ("hot".equals(source)) {
                address = "https://a.tile.openstreetmap.fr/hot/" + z + "/" + x + "/" + y + ".png";
            } else if ("osmde".equals(source)) {
                address = "https://tile.openstreetmap.de/" + z + "/" + x + "/" + y + ".png";
            } else {
                address = "https://tile.openstreetmap.org/" + z + "/" + x + "/" + y + ".png";
            }
            connection = (HttpsURLConnection) new URL(address).openConnection();
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("User-Agent", userAgent);
            connection.setRequestProperty("Accept", "image/png,image/jpeg");
            if (connection.getResponseCode() != 200) throw new IOException("Map HTTP " + connection.getResponseCode());
            byte[] bytes;
            try (InputStream stream = connection.getInputStream()) { bytes = readBounded(stream); }
            if (!isImage(bytes)) throw new IOException("Map returned a non-image response");
            cache(cached, bytes);
            return image(bytes);
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            return stale != null ? image(stale) : failure(503, "Map unavailable; try another source");
        } finally {
            if (connection != null) connection.disconnect();
            if (acquired) networkSlots.release();
        }
    }
    private static byte[] readBounded(InputStream stream) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192]; int n;
        while ((n = stream.read(buffer)) != -1) {
            if (output.size() + n > 512 * 1024) throw new IOException("Tile too large");
            output.write(buffer, 0, n);
        }
        return output.toByteArray();
    }
    private static boolean isImage(byte[] bytes) {
        return bytes != null && bytes.length > 32 && ((bytes[0] == (byte)0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G') || (bytes[0] == (byte)0xff && bytes[1] == (byte)0xd8 && bytes[2] == (byte)0xff));
    }
    private byte[] readCache(File file) {
        if (!file.isFile()) return null;
        try (InputStream input = new FileInputStream(file)) {
            byte[] bytes = readBounded(input);
            return isImage(bytes) ? bytes : null;
        } catch (IOException e) { return null; }
    }
    private synchronized void cache(File file, byte[] bytes) {
        File temporary = new File(directory, file.getName() + ".tmp");
        try {
            long previousSize = file.isFile() ? file.length() : 0L;
            try (FileOutputStream output = new FileOutputStream(temporary)) { output.write(bytes); }
            if (!temporary.renameTo(file)) {
                temporary.delete();
                return;
            }
            if (approxCacheBytes < 0L) {
                approxCacheBytes = scanCacheBytes();
            } else {
                approxCacheBytes = Math.max(0L, approxCacheBytes - previousSize + bytes.length);
            }
            writes++;
            if (approxCacheBytes > MAX_CACHE || writes % 64 == 0) prune();
        } catch (IOException ignored) { temporary.delete(); }
    }
    private long scanCacheBytes() {
        File[] files = directory.listFiles((dir, name) -> name.endsWith(".tile"));
        if (files == null) return 0L;
        long total = 0L;
        for (File file : files) total += file.length();
        return total;
    }
    private void prune() {
        File[] files = directory.listFiles((dir, name) -> name.endsWith(".tile"));
        if (files == null) { approxCacheBytes = 0L; return; }
        long total = 0; for (File file : files) total += file.length();
        if (total <= MAX_CACHE) { approxCacheBytes = total; return; }
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File file : files) {
            long size = file.length(); if (file.delete()) total -= size;
            if (total <= MAX_CACHE * 3 / 4) break;
        }
        approxCacheBytes = Math.max(0L, total);
    }
    private static WebResourceResponse image(byte[] bytes) {
        String type = bytes[0] == (byte)0xff ? "image/jpeg" : "image/png";
        return new WebResourceResponse(type, null, 200, "OK", Collections.singletonMap("Cache-Control", "private, max-age=86400"), new ByteArrayInputStream(bytes));
    }
    private static WebResourceResponse failure(int code, String text) {
        return new WebResourceResponse("text/plain", "UTF-8", code, code == 403 ? "Forbidden" : code == 404 ? "Not Found" : code == 400 ? "Bad Request" : "Service Unavailable", Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(text.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }
}
