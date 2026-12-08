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
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Velo self-update ("over the air"): the web part of the app (screens, features, styles) can be replaced
 * without a new APK. This class has no Android types in it, so it can be run and tested on a computer.
 *
 *  Server  : https://ksveloupdates.pages.dev/<velomsg|velobs>/<version>/manifest.txt   (Cloudflare Pages, files come from the Velo-Updates repo)
 *  Versions: a.b.c. The "a" is the APK (it never changes by update). The app asks for the NEXT version only:
 *            a.b.(c+1), or a.(b+1).0 - and keeps asking from there until there is no newer one (4.0.0 > 4.0.1 > 4.0.2 > 4.1.0).
 *  Safety  : every file has a SHA-256 in the manifest and is checked before the update is kept; the update is applied on the next
 *            start after the app was not used for 2 minutes (never while it is in use); if the new version does not start properly 3 times it is thrown away and the
 *            previous one (or the files inside the APK) are used again. A new APK always removes downloaded updates.
 */
final class VeloOta {
    static String site = "https://ksveloupdates.pages.dev";          // the tests point this at a local server
    static final long CHECK_EVERY_MS = 12L * 60 * 60 * 1000;         // look for updates every 12 hours
    static final long RETRY_AFTER_MS = 15L * 60 * 1000;              // ...and not more often than this when the server could not be reached
    static final long IDLE_BEFORE_SWAP_MS = 2L * 60 * 1000;          // a downloaded update is only swapped in after the app was NOT used for 2 minutes
    static final int MAX_STEPS = 80;
    static final long MAX_FILE = 40L * 1024 * 1024;
    static final long MAX_TOTAL = 80L * 1024 * 1024;

    /** what this class needs from the phone (VeloUpdater implements it with Android calls) */
    interface Env {
        File root();                       // <app files>/velo-ota
        String get(String key, String def);
        void put(String key, String value);
        String appKey();                   // "velobs" | "velomsg"
        String apkVersion();               // versionName of the installed APK, for example "4.0.0"
        long apkCode();                    // versionCode of the installed APK
        boolean unmetered();               // on Wi-Fi (not a metered / mobile connection)
        long now();
        void setServerBasePath(String path); // tells Capacitor which folder holds the web files; "" = the files inside the APK
        void log(String message);
    }

    private static final Object LOCK = new Object();
    private static volatile boolean checking = false;

    static boolean isChecking() { return checking; }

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

    static String maxOf(String a, String b) { return cmp(a, b) >= 0 ? a : b; }

    private static boolean csvHas(String csv, String v) {
        if (csv == null || csv.isEmpty()) return false;
        for (String s : csv.split(",")) if (s.equals(v)) return true;
        return false;
    }

    /** the web version that is running (an installed update, or the one inside the APK) */
    static String webVersion(Env env) {
        String a = env.get("active", "");
        return !a.isEmpty() ? a : env.apkVersion();
    }

    private static String highest(Env env) {
        String v = env.apkVersion();
        if (parse(v) == null) v = "0.0.0";
        v = maxOf(v, env.get("active", ""));
        v = maxOf(v, env.get("ready", ""));
        String bad = env.get("bad", "");
        if (!bad.isEmpty()) for (String b : bad.split(",")) v = maxOf(v, b);
        return v;
    }

    /** The app calls this while it is open (every few seconds) and when it goes to the background. */
    static void markUsed(Env env) {
        try { env.put("used", String.valueOf(env.now())); } catch (Throwable ignored) { /* nothing to do */ }
    }

    /** true when the app has not been used for 2 minutes (or never recorded: first run) */
    static boolean idleEnough(Env env) {
        long used = toLong(env.get("used", "0"));
        return used <= 0 || env.now() - used >= IDLE_BEFORE_SWAP_MS;
    }

    // ------------------------------------------------------------------ start-up: use a downloaded update
    /** Called first thing when the app starts (before the page loads). Never throws. */
    static void applyStaged(Env env) {
        try {
            String code = String.valueOf(env.apkCode());
            String seen = env.get("apkCode", "");
            if (!seen.equals(code)) {
                env.put("apkCode", code);
                if (!seen.isEmpty()) {
                    // a new APK was installed: it has its own web files, so every downloaded update is dropped
                    for (String k : new String[]{"active", "prev", "ready", "trial", "trials", "bad"}) env.put(k, "");
                    deleteTree(env.root());
                }
            }
            String trial = env.get("trial", "");
            if (!trial.isEmpty()) {
                int n = toInt(env.get("trials", "0")) + 1;
                env.put("trials", String.valueOf(n));
                if (n >= 3) rollback(env, trial);          // it never started properly
            }
            String ready = env.get("ready", "");
            boolean idle = idleEnough(env);
            if (!ready.isEmpty() && idle) {
                if (new File(new File(env.root(), ready), "index.html").isFile() && !ready.equals(env.get("active", ""))) {
                    String old = env.get("active", "");
                    env.put("prev", old);
                    env.put("active", ready);
                    env.put("trial", ready);
                    env.put("trials", "1");
                    env.log("Using update " + ready);
                }
                env.put("ready", "");
            }
            String active = env.get("active", "");
            File dir = active.isEmpty() ? null : new File(env.root(), active);
            if (dir != null && new File(dir, "index.html").isFile()) env.setServerBasePath(dir.getAbsolutePath());
            else {
                if (!active.isEmpty()) env.put("active", "");
                env.setServerBasePath("");
            }
            if (idle) cleanup(env);              // nothing is deleted while the app is in use
        } catch (Throwable t) {
            try { env.setServerBasePath(""); } catch (Throwable ignored) { /* the APK's own files are used */ }
        }
    }

    private static void rollback(Env env, String bad) {
        String list = env.get("bad", "");
        if (!csvHas(list, bad)) env.put("bad", list.isEmpty() ? bad : list + "," + bad);
        String prev = env.get("prev", "");
        boolean prevOk = !prev.isEmpty() && !prev.equals(bad) && new File(new File(env.root(), prev), "index.html").isFile();
        env.put("active", prevOk ? prev : "");
        env.put("prev", "");
        env.put("trial", "");
        env.put("trials", "");
        deleteTree(new File(env.root(), bad));
        env.put("lastResult", "Update " + bad + " did not start, so the previous version was restored");
        env.log("Rolled back " + bad);
    }

    /** The page calls this once it is up and running: the update that was being tried is now trusted. */
    static void booted(Env env) {
        try {
            if (!env.get("trial", "").isEmpty()) {
                env.put("trial", "");
                env.put("trials", "");
                env.put("prev", "");          // the old folder is removed at a later start, after 2 idle minutes
            }
        } catch (Throwable ignored) { /* nothing to do */ }
    }

    private static void cleanup(Env env) {
        File[] all = env.root().listFiles();
        if (all == null) return;
        Set<String> keep = new HashSet<String>();
        keep.add(env.get("active", ""));
        keep.add(env.get("ready", ""));
        if (!env.get("trial", "").isEmpty()) keep.add(env.get("prev", ""));
        for (File f : all) if (!keep.contains(f.getName())) deleteTree(f);
    }

    // ------------------------------------------------------------------ looking for updates
    static boolean due(Env env) {
        long now = env.now();
        return now - toLong(env.get("last", "0")) >= CHECK_EVERY_MS && now - toLong(env.get("lastTry", "0")) >= RETRY_AFTER_MS;
    }

    /**
     * Looks for newer versions and downloads the newest one. Returns a short sentence for the Settings screen.
     * force = the person pressed "Check now" (works on mobile data too); otherwise it only runs on Wi-Fi.
     */
    static String check(Env env, boolean force) {
        synchronized (LOCK) {
            if (checking) return "Already checking";
            checking = true;
        }
        String result;
        try {
            if (!force && !env.unmetered()) return "Waiting for Wi-Fi";
            env.put("lastTry", String.valueOf(env.now()));
            String cur = highest(env);
            Manifest found = null;
            for (int step = 0; step < MAX_STEPS; step++) {
                int[] c = parse(cur);
                if (c == null) break;
                Manifest m = fetchManifest(env, c[0] + "." + c[1] + "." + (c[2] + 1));
                if (m == null) m = fetchManifest(env, c[0] + "." + (c[1] + 1) + ".0");
                if (m == null) break;
                found = m;
                cur = m.version;
            }
            if (found == null) result = "Up to date";
            else if (csvHas(env.get("bad", ""), found.version)) result = "Up to date";
            else if (found.version.equals(env.get("ready", ""))) result = "Update " + found.version + " is ready";
            else {
                stage(env, found);
                result = "Update " + found.version + " downloaded. It starts the next time Velo opens";
            }
            env.put("last", String.valueOf(env.now()));
        } catch (java.net.UnknownHostException e) { result = "Could not reach the update server"; env.log("check failed: " + e);
        } catch (java.net.ConnectException e) { result = "Could not reach the update server"; env.log("check failed: " + e);
        } catch (java.net.SocketTimeoutException e) { result = "Could not reach the update server"; env.log("check failed: " + e);
        } catch (IOException e) {
            result = "The update did not download correctly, so it was not used";
            env.log("check failed: " + e);
        } catch (Throwable t) {
            result = "Update check failed";
            env.log("check failed: " + t);
        } finally {
            checking = false;
        }
        env.put("lastResult", result);
        return result;
    }

    // ------------------------------------------------------------------ manifest.txt
    static final class Entry { String path, sha, url; long size; }
    static final class Manifest { String version, readme; List<Entry> files = new ArrayList<Entry>(); }

    private static final String SAFE = "[A-Za-z0-9._\\-/]+";

    /** null = there is no such version (or the server answered with something that is not a manifest) */
    static Manifest fetchManifest(Env env, String version) throws IOException {
        String text = httpText(site + "/" + env.appKey() + "/" + version + "/manifest.txt");
        return text == null ? null : parseManifest(text, env.appKey(), version);
    }

    static Manifest parseManifest(String text, String app, String version) {
        String[] lines = text.replace("\r", "").split("\n");
        if (lines.length < 3 || !lines[0].trim().equals("velo-update 1")) return null;
        Manifest m = new Manifest();
        String mApp = null;
        boolean index = false;
        long total = 0;
        for (int i = 1; i < lines.length; i++) {
            String ln = lines[i].trim();
            if (ln.isEmpty()) continue;
            if (ln.startsWith("app ")) mApp = ln.substring(4).trim();
            else if (ln.startsWith("version ")) m.version = ln.substring(8).trim();
            else if (ln.startsWith("readme ")) m.readme = ln.substring(7).trim();
            else if (ln.startsWith("file ")) {
                String[] p = ln.split(" ", 5);
                if (p.length != 5) return null;
                Entry e = new Entry();
                e.sha = p[1].toLowerCase();
                try { e.size = Long.parseLong(p[2]); } catch (NumberFormatException x) { return null; }
                e.path = p[3];
                e.url = p[4];
                if (!e.sha.matches("[0-9a-f]{64}") || e.size < 0 || e.size > MAX_FILE) return null;
                if (!e.path.matches(SAFE) || e.path.startsWith("/") || e.path.contains("..") || e.path.contains("//") || e.path.startsWith("_update/")) return null;
                if (!e.url.matches(SAFE) || !e.url.startsWith("/" + app + "/") || e.url.contains("..") || e.url.contains("//")) return null;
                total += e.size;
                if (total > MAX_TOTAL) return null;
                if (e.path.equals("index.html")) index = true;
                m.files.add(e);
            }
        }
        if (mApp == null || !mApp.equals(app) || m.version == null || !m.version.equals(version) || parse(version) == null) return null;
        if (!index || m.files.isEmpty()) return null;
        if (m.readme != null && (!m.readme.matches(SAFE) || !m.readme.startsWith("/" + app + "/") || m.readme.contains(".."))) m.readme = null;
        return m;
    }

    // ------------------------------------------------------------------ download
    private static void stage(Env env, Manifest m) throws IOException {
        File root = env.root();
        root.mkdirs();
        File part = new File(root, m.version + ".part");
        deleteTree(part);
        if (!part.mkdirs()) throw new IOException("cannot make " + part);
        String active = env.get("active", "");
        File activeDir = active.isEmpty() ? null : new File(root, active);
        try {
            for (Entry e : m.files) {
                File out = new File(part, e.path);
                File parent = out.getParentFile();
                if (parent != null) parent.mkdirs();
                boolean have = false;
                if (activeDir != null) {                                   // a file that did not change is copied, not downloaded again
                    File old = new File(activeDir, e.path);
                    if (old.isFile() && old.length() == e.size && sha256(old).equals(e.sha)) { copy(old, out); have = true; }
                }
                if (!have) download(site + e.url, out, e);
            }
            File meta = new File(part, "_update");
            meta.mkdirs();
            writeText(new File(meta, "version.txt"), m.version);
            if (m.readme != null) {
                String md = httpText(site + m.readme);
                if (md != null && md.length() < 200000) writeText(new File(meta, "README.md"), md);
            }
            File dest = new File(root, m.version);
            deleteTree(dest);
            if (!part.renameTo(dest)) throw new IOException("cannot move " + part + " to " + dest);
            env.put("ready", m.version);
        } catch (IOException e) {
            deleteTree(part);
            throw e;
        }
    }

    private static HttpURLConnection open(String url) throws IOException {
        if (!url.startsWith("https://") && !url.startsWith("http://localhost") && !url.startsWith("http://127.0.0.1")) throw new IOException("only https is allowed");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Accept-Encoding", "identity");
        c.setRequestProperty("Cache-Control", "no-cache");
        c.setRequestProperty("User-Agent", "VeloUpdater/1");
        return c;
    }

    /** the text of a small file, or null when the server says 404 / it is not plain text; IOException when the server cannot be reached */
    private static String httpText(String url) throws IOException {
        HttpURLConnection c = open(url);
        try {
            int code = c.getResponseCode();
            if (code == 404 || code == 403 || code == 410) return null;
            if (code != 200) throw new IOException("HTTP " + code);
            String type = c.getContentType();
            if (type != null && type.toLowerCase().contains("text/html")) return null;      // a site that answers every address with its home page
            InputStream in = c.getInputStream();
            try {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    bo.write(buf, 0, n);
                    if (bo.size() > 3 * 1024 * 1024) throw new IOException("file too big");
                }
                return new String(bo.toByteArray(), "UTF-8");
            } finally { in.close(); }
        } finally { c.disconnect(); }
    }

    private static void download(String url, File out, Entry e) throws IOException {
        HttpURLConnection c = open(url);
        try {
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code + " for " + e.path);
            MessageDigest md = newDigest();
            long n = 0;
            InputStream in = c.getInputStream();
            OutputStream os = new FileOutputStream(out);
            try {
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) {
                    n += r;
                    if (n > e.size || n > MAX_FILE) throw new IOException("too big: " + e.path);
                    md.update(buf, 0, r);
                    os.write(buf, 0, r);
                }
            } finally { try { os.close(); } finally { in.close(); } }
            if (n != e.size) throw new IOException("wrong size: " + e.path);
            if (!hex(md.digest()).equals(e.sha)) throw new IOException("checksum mismatch: " + e.path);
        } finally { c.disconnect(); }
    }

    // ------------------------------------------------------------------ small helpers
    private static MessageDigest newDigest() throws IOException {
        try { return MessageDigest.getInstance("SHA-256"); } catch (Exception e) { throw new IOException(e); }
    }

    static String sha256(File f) throws IOException {
        MessageDigest md = newDigest();
        InputStream in = new FileInputStream(f);
        try {
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) > 0) md.update(buf, 0, r);
        } finally { in.close(); }
        return hex(md.digest());
    }

    private static String hex(byte[] b) {
        char[] d = "0123456789abcdef".toCharArray();
        char[] o = new char[b.length * 2];
        for (int i = 0; i < b.length; i++) { o[i * 2] = d[(b[i] >> 4) & 15]; o[i * 2 + 1] = d[b[i] & 15]; }
        return new String(o);
    }

    private static void copy(File from, File to) throws IOException {
        InputStream in = new FileInputStream(from);
        OutputStream os = new FileOutputStream(to);
        try {
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) > 0) os.write(buf, 0, r);
        } finally { try { os.close(); } finally { in.close(); } }
    }

    private static void writeText(File f, String s) throws IOException {
        OutputStream os = new FileOutputStream(f);
        try { os.write(s.getBytes("UTF-8")); } finally { os.close(); }
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.isDirectory() ? f.listFiles() : null;
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static int toInt(String s) { try { return Integer.parseInt(s.trim()); } catch (Exception e) { return 0; } }
    private static long toLong(String s) { try { return Long.parseLong(s.trim()); } catch (Exception e) { return 0L; } }
}
