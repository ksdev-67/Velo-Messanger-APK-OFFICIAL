package ks.dev.velomsg.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.GregorianCalendar;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Velo file updates from GitHub Releases. This class has no Android types in it, so it can be run and tested on a computer.
 *
 *  Where : https://github.com/ksdev-67/Velo-Updates/releases  (a public repository, so the app needs no key)
 *  A release for Velo Messenger or Velo Business:
 *      tag / title = says Messenger or Business and the version, for example  Business-4.0.1   (title 4.0.1)
 *      description = the "New Things" shown in the app and on the update website
 *      attached    = ONLY the files that changed (app.js, index.html, velo-glass.css ...). Every other file stays as it is on the phone.
 *                    A file inside a folder is named with two underscores:  icons__my-note.png  ->  icons/my-note.png
 *      optional    = update.json  {"at": "2026-12-14T00:00:00+05:30", "needs": "4.0.0"}   or a line "Update at: 2026-12-14 00:00" in the description
 *  No APK is ever downloaded. Files are saved quietly; when the time comes (now, or the "at" time) the app shows a
 *  notification "New update of Velo available" and switches to the new files 14 seconds later.
 */
final class VeloRelease {
    static String api = "https://api.github.com/repos/ksdev-67/Velo-Updates/releases?per_page=30";   // the tests point this at a local server
    static final long CHECK_EVERY_MS = 30L * 60 * 1000;               // when the app is open: look for a new release every 30 minutes (the background job looks every 3 hours)
    static final long RETRY_AFTER_MS = 5L * 60 * 1000;               // ...and not more often than this
    static final long COUNTDOWN_MS = 14000;                           // the update starts 14 seconds after the notification
    static final long MAX_FILE = 16L * 1024 * 1024;
    static final long MAX_TOTAL = 48L * 1024 * 1024;
    static final int MAX_JSON = 6 * 1024 * 1024;

    /** one file of a release */
    static final class Asset {
        String name = "", path = "", url = "", digest = "", sha = "";
        long id = 0, size = 0;
    }

    /** one release of one app */
    static final class Rel {
        String tag = "", title = "", notes = "", date = "", version = "", needs = "";
        long at = 0;                                    // the app may switch to this release at this time (0 = at once)
        boolean atBad = false;                          // the schedule could not be read: the release waits until it is fixed
        long ctlId = 0; String ctlUrl = "";             // the update.json asset, if there is one
        List<Asset> files = new ArrayList<Asset>();
        List<String> skipped = new ArrayList<String>(); // attached files that are not used (APKs, names that are not allowed)
    }

    /** what the phone should look like */
    static final class Plan {
        List<Rel> chain = new ArrayList<Rel>();                          // the releases that go in, oldest to newest
        Map<String, Asset> files = new TreeMap<String, Asset>();         // path -> the newest file with that path
        String version = "", sig = "";
        Rel held = null;                                                 // the first release that waits for its time
        Rel blocked = null;                                              // the first release that needs a newer app (APK)
        boolean has() { return !chain.isEmpty() && !files.isEmpty(); }
    }

    interface Progress { void on(long done, long total); }
    /** the phone's own web files (the ones inside the APK) */
    interface Base { void copyInto(File dir) throws IOException; }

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

    static boolean isNewer(String candidate, String installed) { return parse(candidate) != null && cmp(candidate, installed) > 0; }

    // ------------------------------------------------------------------ which app is a release for?
    private static final String[] MSG = {"messenger", "messanger", "velomsg"};
    private static final String[] BUS = {"business", "velobs"};

    static boolean mentions(String text, String appKey) {
        if (text == null) return false;
        String t = text.toLowerCase(Locale.ROOT);
        for (String k : "velomsg".equals(appKey) ? MSG : BUS) if (t.contains(k)) return true;
        return false;
    }

    // ------------------------------------------------------------------ file names
    private static final Set<String> TYPES = new HashSet<String>(java.util.Arrays.asList(
        "html", "htm", "js", "mjs", "css", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico",
        "mp3", "wav", "ogg", "m4a", "aac", "webm", "mp4", "woff", "woff2", "ttf", "otf", "txt"));
    private static final Set<String> KEEP = new HashSet<String>(java.util.Arrays.asList(      // these belong to the APK itself
        "update.json", "native-bridge.js", "cordova.js", "cordova_plugins.js", "capacitor.config.json", "capacitor.plugins.json"));

    /** "app.js" -> "app.js"; "icons__my-note.png" -> "icons/my-note.png"; null when the file is not an allowed web file */
    static String toPath(String name) {
        if (name == null) return null;
        String n = name.trim();
        if (n.isEmpty() || n.length() > 120) return null;
        String[] seg = n.split("__", -1);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < seg.length; i++) {
            if (!seg[i].matches("[A-Za-z0-9][A-Za-z0-9._\\- ]*") || seg[i].contains("..")) return null;
            if (i > 0) sb.append('/');
            sb.append(seg[i]);
        }
        String path = sb.toString();
        String low = path.toLowerCase(Locale.ROOT);
        if (KEEP.contains(low)) return null;
        int dot = low.lastIndexOf('.');
        if (dot < 0 || !TYPES.contains(low.substring(dot + 1))) return null;
        return path;
    }

    // ------------------------------------------------------------------ schedule
    private static final Pattern WHEN = Pattern.compile("^(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:[T ]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?\\s*(Z|z|UTC|[+-]\\d{2}(?::?\\d{2})?)?$");
    private static final Pattern NOTE_AT = Pattern.compile("^[ \\t>*_`#-]*(?:update[ _-]*at|updates?[ _-]*on|schedule[d]?|release[ _-]*at|at)[ \\t*_`]*[:=][ \\t*_`]*(.+?)[ \\t*_`]*$", Pattern.CASE_INSENSITIVE | Pattern.MULTILINE);

    /**
     * "2026-12-14T00:00:00+05:30", "2026-12-14 00:00 +05:30", "2026-12-14T00:00Z", "2026-12-14 18:30" (the phone's own time), "2026-12-14"
     * -> milliseconds; -1 when the text is not a date
     */
    static long parseWhen(String text, TimeZone local) {
        if (text == null) return -1;
        Matcher m = WHEN.matcher(text.trim());
        if (!m.matches()) return -1;
        TimeZone tz = local == null ? TimeZone.getDefault() : local;
        String z = m.group(7);
        if (z != null) {
            if (z.equalsIgnoreCase("z") || z.equalsIgnoreCase("utc")) tz = TimeZone.getTimeZone("UTC");
            else {
                String d = z.substring(1).replace(":", "");
                int hh = Integer.parseInt(d.substring(0, 2)), mm = d.length() >= 4 ? Integer.parseInt(d.substring(2, 4)) : 0;
                if (hh > 14 || mm > 59) return -1;
                tz = TimeZone.getTimeZone("GMT" + z.charAt(0) + String.format(Locale.ROOT, "%02d:%02d", hh, mm));
            }
        }
        int y = Integer.parseInt(m.group(1)), mo = Integer.parseInt(m.group(2)), d = Integer.parseInt(m.group(3));
        int h = m.group(4) == null ? 0 : Integer.parseInt(m.group(4)), mi = m.group(5) == null ? 0 : Integer.parseInt(m.group(5)), s = m.group(6) == null ? 0 : Integer.parseInt(m.group(6));
        if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return -1;
        GregorianCalendar c = new GregorianCalendar(tz, Locale.ROOT);
        c.setLenient(false);
        c.clear();
        try { c.set(y, mo - 1, d, h, mi, s); return c.getTimeInMillis(); } catch (IllegalArgumentException e) { return -1; }
    }

    /** reads update.json:  {"at": "...", "needs": "4.0.0", "sha256": {"app.js": "..."}} */
    static void applyControl(Rel r, String text, TimeZone local) {
        Object root;
        try { root = Json.parse(text); } catch (RuntimeException e) { r.atBad = true; return; }          // a broken update.json: wait until it is fixed
        if (!(root instanceof Map)) { r.atBad = true; return; }
        Map<?, ?> m = (Map<?, ?>) root;
        String at = str(m.get("at"));
        if (at.isEmpty()) at = str(m.get("update_at"));
        if (!at.isEmpty()) {
            long t = parseWhen(at, local);
            if (t < 0) { r.atBad = true; r.at = 0; } else { r.atBad = false; r.at = t; }
        }
        String needs = findVersion(str(m.get("needs")));
        if (!needs.isEmpty()) r.needs = needs;
        Object sha = m.get("sha256");
        if (sha instanceof Map) for (Asset a : r.files) {
            String h = str(((Map<?, ?>) sha).get(a.name)).toLowerCase(Locale.ROOT);
            if (h.matches("[0-9a-f]{64}")) a.sha = h;
        }
    }

    // ------------------------------------------------------------------ releases
    /**
     * The releases for one app (appKey "velomsg" or "velobs"), oldest to newest. Drafts and pre-releases are left out.
     * controls = the text of each update.json (by asset id) that was already fetched; the schedule from the description is used when there is none.
     */
    static List<Rel> parseReleases(String json, String appKey, Map<Long, String> controls, TimeZone local) {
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
            r.date = str(m.get("published_at"));
            if (!mentions(r.tag + " " + r.title, appKey)) continue;    // not a release of this app
            String ver = findVersion(r.title);
            if (ver.isEmpty()) ver = findVersion(r.tag);
            if (ver.isEmpty() || !seen.add(ver)) continue;               // no version number, or the same version twice (the newest one wins)
            r.version = ver;

            // description: "New Things"; a line "Update at: 2026-12-14 00:00" is the schedule and is not shown
            String body = str(m.get("body")).replace("\r", "");
            Matcher sm = NOTE_AT.matcher(body);
            if (sm.find()) {
                long t = parseWhen(sm.group(1), local);
                if (t < 0) r.atBad = true; else r.at = t;
                StringBuilder nb = new StringBuilder();
                for (String ln : body.split("\n", -1)) { if (!NOTE_AT.matcher(ln).matches()) nb.append(ln).append('\n'); }
                body = nb.toString();
            }
            r.notes = body.trim();

            Object assets = m.get("assets");
            Set<String> paths = new HashSet<String>();
            if (assets instanceof List) for (Object a : (List<?>) assets) {
                if (!(a instanceof Map)) continue;
                Map<?, ?> am = (Map<?, ?>) a;
                String name = str(am.get("name"));
                String state = str(am.get("state"));
                String url = str(am.get("browser_download_url"));
                if (!(state.isEmpty() || "uploaded".equals(state)) || url.isEmpty()) continue;
                if (name.equalsIgnoreCase("update.json")) { r.ctlId = num(am.get("id")); r.ctlUrl = url; continue; }
                String path = toPath(name);
                if (path == null || !paths.add(path.toLowerCase(Locale.ROOT))) { r.skipped.add(name); continue; }
                Asset x = new Asset();
                x.name = name; x.path = path; x.url = url;
                x.id = num(am.get("id")); x.size = num(am.get("size")); x.digest = str(am.get("digest"));
                if (x.digest.toLowerCase(Locale.ROOT).startsWith("sha256:")) x.sha = x.digest.substring(7).trim().toLowerCase(Locale.ROOT);
                r.files.add(x);
            }
            if (r.ctlId != 0 && controls != null && controls.containsKey(r.ctlId)) applyControl(r, controls.get(r.ctlId), local);
            out.add(r);
        }
        Collections.sort(out, new Comparator<Rel>() { public int compare(Rel a, Rel b) { return cmp(a.version, b.version); } });
        return out;
    }

    // ------------------------------------------------------------------ what should the phone have?
    /** now = Long.MAX_VALUE ignores the schedule (used to save the files before their time) */
    static Plan plan(List<Rel> sorted, String apkVersion, long now) {
        Plan p = new Plan();
        for (Rel r : sorted) {
            if (cmp(r.version, apkVersion) <= 0) continue;               // the app itself already has this version
            if (!r.needs.isEmpty() && cmp(r.needs, apkVersion) > 0) { p.blocked = r; break; }   // it needs a newer APK: it (and everything after it) waits
            if (r.atBad || r.at > now) { p.held = r; break; }            // waits for its time; later releases must not jump ahead of it
            p.chain.add(r);
            for (Asset a : r.files) p.files.put(a.path, a);
        }
        if (!p.chain.isEmpty()) p.version = p.chain.get(p.chain.size() - 1).version;
        p.sig = signature(p);
        return p;
    }

    static String signature(Plan p) {
        StringBuilder sb = new StringBuilder();
        for (Rel r : p.chain) sb.append(r.version).append(';');
        for (Asset a : p.files.values()) sb.append(a.path).append('|').append(a.id).append('|').append(a.size).append(';');
        try { return hex(MessageDigest.getInstance("SHA-256").digest(sb.toString().getBytes("UTF-8"))).substring(0, 24); } catch (Exception e) { return ""; }
    }

    /** true when the plan is newer than what is on the phone (a newer version, or the same version with other files). Never goes back to an older version. */
    static boolean needsApply(Plan p, String applied, String appliedSig) {
        if (!p.has()) return false;
        if (applied == null || applied.isEmpty()) return true;
        int c = cmp(p.version, applied);
        return c > 0 || (c == 0 && !p.sig.equals(appliedSig));
    }

    // ------------------------------------------------------------------ when
    static boolean due(long last, long lastTry, long now) {
        if (lastTry > 0 && now - lastTry < RETRY_AFTER_MS) return false;
        return last <= 0 || now - last >= CHECK_EVERY_MS || last > now;
    }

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

    /** a small text (the releases list, an update.json) */
    static String fetch(String url) throws IOException {
        HttpURLConnection c = open(url, "application/vnd.github+json, application/json, text/plain, */*");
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

    // ------------------------------------------------------------------ saving the files (quietly) and building the new folder
    static File cacheFile(File cache, Asset a) { return new File(cache, a.id + "-" + a.size); }

    /** saves every file of the plan into the cache (a file that is already there is not downloaded again) */
    static void prefetch(Plan p, File cache, Progress prog) throws IOException {
        long total = 0;
        for (Asset a : p.files.values()) {
            if (a.size <= 0 || a.size > MAX_FILE) throw new IOException(a.name + " is empty or too big");
            total += a.size;
        }
        if (total > MAX_TOTAL) throw new IOException("the update is too big");
        if (!cache.isDirectory() && !cache.mkdirs()) throw new IOException("no space to save the update");
        long done = 0;
        for (Asset a : p.files.values()) {
            File f = cacheFile(cache, a);
            if (f.isFile() && f.length() == a.size && (a.sha.isEmpty() || a.sha.equals(sha256(f)))) { done += a.size; continue; }
            File part = new File(cache, a.id + "-" + a.size + ".part");
            if (part.exists()) part.delete();
            HttpURLConnection c = open(a.url, "application/octet-stream");
            try {
                MessageDigest md = digest();
                InputStream in = c.getInputStream();
                OutputStream out = new FileOutputStream(part);
                long got = 0;
                try {
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        got += n;
                        if (got > a.size || got > MAX_FILE) throw new IOException(a.name + " is bigger than expected");
                        out.write(buf, 0, n);
                        md.update(buf, 0, n);
                    }
                } catch (IOException e) {
                    try { out.close(); } catch (IOException ignored) { }
                    part.delete();
                    throw e;
                }
                out.close();
                if (got != a.size) { part.delete(); throw new IOException(a.name + " was cut short"); }
                if (!a.sha.isEmpty() && !a.sha.equals(hex(md.digest()))) { part.delete(); throw new IOException(a.name + " does not match its checksum"); }
                if (f.exists()) f.delete();
                if (!part.renameTo(f)) { part.delete(); throw new IOException("could not save " + a.name); }
            } finally { c.disconnect(); }
            done += a.size;
            if (prog != null) prog.on(done, total);
        }
    }

    /** removes cached files that the plan does not use any more */
    static void pruneCache(File cache, Plan keep) {
        File[] all = cache.listFiles();
        if (all == null) return;
        Set<String> names = new HashSet<String>();
        for (Asset a : keep.files.values()) names.add(cacheFile(cache, a).getName());
        for (File f : all) if (!names.contains(f.getName())) f.delete();
    }

    /**
     * Builds the folder the app will load: a copy of the phone's own files with the plan's files on top.
     * Everything comes from the cache, so this needs no network. Returns the finished folder (root/name).
     */
    static File assemble(File root, String name, Plan p, File cache, Base base) throws IOException {
        if (!p.has()) throw new IOException("nothing to update");
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("no space to save the update");
        File part = new File(root, name + ".part");
        File done = new File(root, name);
        deleteTree(part);
        if (!part.mkdirs()) throw new IOException("cannot make " + part);
        try {
            base.copyInto(part);
            for (Asset a : p.files.values()) {
                File src = cacheFile(cache, a);
                if (!src.isFile() || src.length() != a.size) throw new IOException(a.name + " is not saved yet");
                File out = new File(part, a.path);
                File parent = out.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IOException("cannot make " + parent);
                copy(src, out);
            }
            File idx = new File(part, "index.html");
            if (!idx.isFile() || idx.length() < 200) throw new IOException("index.html is missing");
            String h = readText(idx, 4 * 1024 * 1024).toLowerCase(Locale.ROOT);
            if (!h.contains("</html") || !h.contains("<script")) throw new IOException("index.html is not a complete page");
            for (Asset a : p.files.values()) {
                String low = a.path.toLowerCase(Locale.ROOT);
                if (low.endsWith(".json")) { try { Json.parse(readText(new File(part, a.path), 4 * 1024 * 1024)); } catch (RuntimeException e) { throw new IOException(a.path + " is not valid JSON"); } }
            }
            deleteTree(done);
            if (!part.renameTo(done)) throw new IOException("cannot move " + part + " to " + done);
            return done;
        } catch (IOException e) {
            deleteTree(part);
            throw e;
        }
    }

    // ------------------------------------------------------------------ small helpers
    static MessageDigest digest() throws IOException {
        try { return MessageDigest.getInstance("SHA-256"); } catch (Exception e) { throw new IOException("no SHA-256"); }
    }

    static String sha256(File f) throws IOException {
        MessageDigest md = digest();
        InputStream in = new FileInputStream(f);
        try {
            byte[] buf = new byte[32768];
            int r;
            while ((r = in.read(buf)) > 0) md.update(buf, 0, r);
        } finally { in.close(); }
        return hex(md.digest());
    }

    static void copy(File from, File to) throws IOException {
        InputStream in = new FileInputStream(from);
        try {
            OutputStream os = new FileOutputStream(to);
            try {
                byte[] buf = new byte[32768];
                int r;
                while ((r = in.read(buf)) > 0) os.write(buf, 0, r);
            } finally { os.close(); }
        } finally { in.close(); }
    }

    static String readText(File f, int max) throws IOException {
        InputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) { bo.write(buf, 0, n); if (bo.size() > max) throw new IOException("file too big"); }
            return new String(bo.toByteArray(), "UTF-8");
        } finally { in.close(); }
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.isDirectory() ? f.listFiles() : null;
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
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
