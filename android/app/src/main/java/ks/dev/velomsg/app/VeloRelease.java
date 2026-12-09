package ks.dev.velomsg.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Velo self-update from GitHub Releases. This class has no Android types in it, so it can be run and tested on a computer.
 *
 *  Where : https://github.com/ksdev-67/Velo-Updates/releases  (a public repository, so the app needs no key)
 *  A release for Velo Messenger or Velo Business:
 *      title       = the version, for example  4.0.1
 *      tag / title / APK file name must say  Messenger  or  Business  (any one of them is enough to tell which app it is for)
 *      description = the "New Things" shown in the app and on the update website
 *      attached    = the APK built for that version (a Velo APK file name already contains Messenger / Business)
 *  The app downloads the newest release that is newer than its own version, checks the file, and installs it
 *  after the app was not used for 2 minutes (or when the person taps Install).
 */
final class VeloRelease {
    static String api = "https://api.github.com/repos/ksdev-67/Velo-Updates/releases?per_page=100";   // the tests point this at a local server
    static final long CHECK_EVERY_MS = 12L * 60 * 60 * 1000;         // look for a new release every 12 hours
    static final long RETRY_AFTER_MS = 15L * 60 * 1000;              // ...and not more often than this when GitHub could not be reached
    static final long IDLE_BEFORE_INSTALL_MS = 2L * 60 * 1000;       // an update is only installed after the app was NOT used for 2 minutes
    static final long MAX_APK = 150L * 1024 * 1024;
    static final int MAX_JSON = 6 * 1024 * 1024;

    /** one release of one app */
    static final class Rel {
        String tag = "", title = "", notes = "", date = "", version = "";
        String apkName = "", apkUrl = "", digest = "";
        long apkId = 0, apkSize = 0;
        boolean hasApk() { return apkUrl != null && !apkUrl.isEmpty(); }
    }

    interface Progress { void on(long done, long total); }

    // ------------------------------------------------------------------ versions
    static int[] parse(String v) {
        if (v == null) return null;
        String[] p = v.trim().split("\\.", -1);
        if (p.length != 3) return null;
        int[] r = new int[3];
        for (int i = 0; i < 3; i++) {
            if (!p[i].matches("[0-9]{1,4}")) return null;
            r[i] = Integer.parseInt(p[i]);
        }
        return r;
    }

    static int cmp(String a, String b) {
        int[] x = parse(a), y = parse(b);
        if (x == null && y == null) return 0;
        if (x == null) return -1;
        if (y == null) return 1;
        for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
        return 0;
    }

    private static final Pattern VER = Pattern.compile("(?<![0-9.])([0-9]{1,4})\\.([0-9]{1,4})\\.([0-9]{1,4})(?![0-9])");

    /** the first version number in a text: "4.0.1", "Velo 4.0.1", "4.0.1V" -> "4.0.1"; "" when there is none */
    static String findVersion(String text) {
        if (text == null) return "";
        Matcher m = VER.matcher(text);
        return m.find() ? Integer.parseInt(m.group(1)) + "." + Integer.parseInt(m.group(2)) + "." + Integer.parseInt(m.group(3)) : "";
    }

    // ------------------------------------------------------------------ which app is a release / a file for?
    private static final String[] MSG = {"messenger", "messanger", "velomsg"};
    private static final String[] BUS = {"business", "velobs"};

    static boolean mentions(String text, String appKey) {
        if (text == null) return false;
        String t = text.toLowerCase(Locale.ROOT);
        for (String k : "velomsg".equals(appKey) ? MSG : BUS) if (t.contains(k)) return true;
        return false;
    }

    private static String other(String appKey) { return "velomsg".equals(appKey) ? "velobs" : "velomsg"; }

    /** the releases for one app (appKey "velomsg" or "velobs"), oldest to newest. Drafts and pre-releases are left out. */
    static List<Rel> parseReleases(String json, String appKey) {
        List<Rel> out = new ArrayList<Rel>();
        Object root;
        try { root = Json.parse(json); } catch (RuntimeException e) { return out; }
        if (!(root instanceof List)) return out;
        Set<String> seen = new HashSet<String>();
        for (Object o : (List<?>) root) {                              // GitHub lists the newest first
            if (!(o instanceof Map)) continue;
            Map<?, ?> m = (Map<?, ?>) o;
            if (isTrue(m.get("draft")) || isTrue(m.get("prerelease"))) continue;
            Rel r = new Rel();
            r.tag = str(m.get("tag_name"));
            r.title = str(m.get("name"));
            r.notes = str(m.get("body")).replace("\r", "").trim();
            r.date = str(m.get("published_at"));
            String head = r.tag + " " + r.title;
            boolean forMe = mentions(head, appKey), forOther = mentions(head, other(appKey));

            List<Map<?, ?>> apks = new ArrayList<Map<?, ?>>();
            Object assets = m.get("assets");
            if (assets instanceof List) for (Object a : (List<?>) assets) {
                if (!(a instanceof Map)) continue;
                Map<?, ?> am = (Map<?, ?>) a;
                String n = str(am.get("name")).toLowerCase(Locale.ROOT);
                String state = str(am.get("state"));
                if (n.endsWith(".apk") && (state.isEmpty() || "uploaded".equals(state)) && !str(am.get("browser_download_url")).isEmpty()) apks.add(am);
            }
            Map<?, ?> pick = null;
            for (Map<?, ?> a : apks) if (mentions(str(a.get("name")), appKey)) { if (pick == null || (isDebug(pick) && !isDebug(a))) pick = a; }
            if (pick == null && forMe && !forOther) {                   // the title / tag says it is for this app; the file name may be anything
                for (Map<?, ?> a : apks) if (!mentions(str(a.get("name")), other(appKey))) { if (pick == null || (isDebug(pick) && !isDebug(a))) pick = a; }
            }
            if (pick == null && !(forMe && !forOther)) continue;        // not a release of this app

            String ver = findVersion(r.title);
            if (ver.isEmpty()) ver = findVersion(r.tag);
            if (ver.isEmpty() && pick != null) ver = findVersion(str(pick.get("name")));
            if (ver.isEmpty() || !seen.add(ver)) continue;               // no version number, or the same version twice (the newest one wins)
            r.version = ver;
            if (pick != null) {
                r.apkName = str(pick.get("name"));
                r.apkUrl = str(pick.get("browser_download_url"));
                r.apkId = num(pick.get("id"));
                r.apkSize = num(pick.get("size"));
                r.digest = str(pick.get("digest"));
            }
            out.add(r);
        }
        Collections.sort(out, new Comparator<Rel>() { public int compare(Rel a, Rel b) { return cmp(a.version, b.version); } });
        return out;
    }

    private static boolean isDebug(Map<?, ?> a) { return str(a.get("name")).toLowerCase(Locale.ROOT).contains("debug"); }

    /** the newest release that has an APK, or null */
    static Rel newestWithApk(List<Rel> list) {
        Rel best = null;
        for (Rel r : list) if (r.hasApk() && (best == null || cmp(r.version, best.version) > 0)) best = r;
        return best;
    }

    static boolean isNewer(String candidate, String installed) { return parse(candidate) != null && cmp(candidate, installed) > 0; }

    // ------------------------------------------------------------------ when
    static boolean due(long last, long lastTry, long now) {
        if (lastTry > 0 && now - lastTry < RETRY_AFTER_MS) return false;
        return last <= 0 || now - last >= CHECK_EVERY_MS || last > now;
    }

    /** a downloaded update is only installed after the app was not used for 2 minutes */
    static boolean idleEnough(long lastUsed, long now) { return lastUsed <= 0 || now - lastUsed >= IDLE_BEFORE_INSTALL_MS || lastUsed > now; }

    // ------------------------------------------------------------------ network
    private static HttpURLConnection open(String url, String accept) throws IOException {
        String u = url;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", "VeloApp-updater");
            c.setRequestProperty("Accept", accept);
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || loc.isEmpty()) throw new IOException("bad redirect");
                u = new URL(new URL(u), loc).toString();
                continue;
            }
            if (code == 403 || code == 429) { c.disconnect(); throw new IOException("GitHub is busy right now (try again later)"); }
            if (code != 200) { c.disconnect(); throw new IOException("GitHub answered " + code); }
            return c;
        }
        throw new IOException("too many redirects");
    }

    /** the releases list as text */
    static String fetch(String url) throws IOException {
        HttpURLConnection c = open(url, "application/vnd.github+json");
        try {
            InputStream in = c.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                bo.write(buf, 0, n);
                if (bo.size() > MAX_JSON) throw new IOException("answer too big");
            }
            return new String(bo.toByteArray(), "UTF-8");
        } finally { c.disconnect(); }
    }

    /** downloads the APK of a release into dir (checks size and, when GitHub gives one, the SHA-256). Returns the finished file. */
    static File download(Rel r, File dir, Progress p) throws IOException {
        if (!r.hasApk()) throw new IOException("this release has no APK file");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no space to save the update");
        File part = new File(dir, "velo-" + r.version + ".apk.part");
        File done = new File(dir, "velo-" + r.version + ".apk");
        if (part.exists()) part.delete();
        HttpURLConnection c = open(r.apkUrl, "application/octet-stream");
        try {
            long total = c.getContentLength() > 0 ? c.getContentLength() : r.apkSize;
            if (total > MAX_APK || r.apkSize > MAX_APK) throw new IOException("the APK is too big");
            MessageDigest md;
            try { md = MessageDigest.getInstance("SHA-256"); } catch (Exception e) { throw new IOException("no SHA-256"); }
            InputStream in = c.getInputStream();
            OutputStream out = new FileOutputStream(part);
            long got = 0, lastTick = 0;
            try {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    md.update(buf, 0, n);
                    got += n;
                    if (got > MAX_APK) throw new IOException("the APK is too big");
                    if (p != null && got - lastTick >= 65536) { lastTick = got; p.on(got, total); }
                }
            } catch (IOException e) {
                try { out.close(); } catch (IOException ignored) { }
                part.delete();
                throw e;
            }
            out.close();
            if (p != null) p.on(got, total);
            if (got < 1024 || (r.apkSize > 0 && got != r.apkSize)) { part.delete(); throw new IOException("the download was cut short"); }
            String want = r.digest == null ? "" : r.digest.trim().toLowerCase(Locale.ROOT);
            if (want.startsWith("sha256:")) {
                String have = hex(md.digest());
                if (!want.substring(7).equals(have)) { part.delete(); throw new IOException("the downloaded file does not match GitHub's checksum"); }
            }
            if (done.exists()) done.delete();
            if (!part.renameTo(done)) { part.delete(); throw new IOException("could not save the update"); }
            return done;
        } finally { c.disconnect(); }
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        return sb.toString();
    }

    // ------------------------------------------------------------------ json helpers
    private static String str(Object o) { return o == null || o == Json.NULL ? "" : String.valueOf(o); }
    private static boolean isTrue(Object o) { return Boolean.TRUE.equals(o); }
    private static long num(Object o) { return o instanceof Number ? ((Number) o).longValue() : 0; }

    /** a small JSON reader (objects -> Map, arrays -> List, numbers -> Double, true / false, strings, null -> Json.NULL) */
    static final class Json {
        static final Object NULL = new Object();
        private final String s;
        private int i = 0;
        private Json(String s) { this.s = s; }

        static Object parse(String text) {
            Json j = new Json(text == null ? "" : text);
            j.ws();
            Object v = j.value(0);
            j.ws();
            if (j.i != j.s.length()) throw new IllegalArgumentException("extra text");
            return v;
        }

        private void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }

        private Object value(int depth) {
            if (depth > 40 || i >= s.length()) throw new IllegalArgumentException("bad json");
            char c = s.charAt(i);
            if (c == '{') {
                i++;
                Map<String, Object> m = new java.util.LinkedHashMap<String, Object>();
                ws();
                if (i < s.length() && s.charAt(i) == '}') { i++; return m; }
                while (true) {
                    ws();
                    if (i >= s.length() || s.charAt(i) != '"') throw new IllegalArgumentException("key");
                    String k = string();
                    ws();
                    if (i >= s.length() || s.charAt(i) != ':') throw new IllegalArgumentException("colon");
                    i++;
                    ws();
                    m.put(k, value(depth + 1));
                    ws();
                    if (i >= s.length()) throw new IllegalArgumentException("end");
                    char d = s.charAt(i++);
                    if (d == '}') return m;
                    if (d != ',') throw new IllegalArgumentException("comma");
                }
            }
            if (c == '[') {
                i++;
                List<Object> l = new ArrayList<Object>();
                ws();
                if (i < s.length() && s.charAt(i) == ']') { i++; return l; }
                while (true) {
                    ws();
                    l.add(value(depth + 1));
                    ws();
                    if (i >= s.length()) throw new IllegalArgumentException("end");
                    char d = s.charAt(i++);
                    if (d == ']') return l;
                    if (d != ',') throw new IllegalArgumentException("comma");
                }
            }
            if (c == '"') return string();
            if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
            if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
            if (s.startsWith("null", i)) { i += 4; return NULL; }
            int st = i;
            while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
            if (st == i) throw new IllegalArgumentException("value");
            return Double.valueOf(s.substring(st, i));
        }

        private String string() {
            i++;                                                     // the opening quote
            StringBuilder b = new StringBuilder();
            while (i < s.length()) {
                char c = s.charAt(i++);
                if (c == '"') return b.toString();
                if (c == '\\') {
                    if (i >= s.length()) break;
                    char e = s.charAt(i++);
                    switch (e) {
                        case 'n': b.append('\n'); break;
                        case 't': b.append('\t'); break;
                        case 'r': b.append('\r'); break;
                        case 'b': b.append('\b'); break;
                        case 'f': b.append('\f'); break;
                        case 'u':
                            if (i + 4 > s.length()) throw new IllegalArgumentException("unicode");
                            b.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                            i += 4;
                            break;
                        default: b.append(e);
                    }
                } else b.append(c);
            }
            throw new IllegalArgumentException("string");
        }
    }
}
