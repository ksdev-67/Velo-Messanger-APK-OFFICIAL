package ks.dev.velomsg.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import org.json.JSONObject;

/**
 * Device backup storage. The web page reads the chats and hands the text / photos / voice notes to these
 * functions, which write them to
 *     <phone storage>/Velo Business/BackUPs/Chats/<chat name>/Messages  and  .../Medias
 * With "All files access" the folder sits at the top of the phone storage; without it the same folders are
 * created inside Documents.
 */
public final class VeloBackup {
    /** the folder at the top of the phone storage */
    static final String FOLDER = "Velo Messenger";
    static final int REQ_STORAGE = 6702, REQ_NOTIFICATIONS = 6703;

    private static File backupsDir;      // <storage>/<FOLDER>/BackUPs   (set by begin)
    private static String where = "";    // "storage" or "documents"

    private VeloBackup() { }

    /** "ok" = the folder can be made at the top of the phone storage; otherwise what is still needed. */
    static String state(Context c) {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager() ? "ok" : "need-all-files";
        return c.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED ? "ok" : "need-permission";
    }

    /** Opens the page where the person switches "All files access" on (or asks for the older storage permission). */
    static void requestAccess(Activity a) {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                try {
                    Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + a.getPackageName()));
                    a.startActivity(i);
                } catch (Throwable t) {
                    a.startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                }
            } else {
                a.requestPermissions(new String[]{ Manifest.permission.WRITE_EXTERNAL_STORAGE, Manifest.permission.READ_EXTERNAL_STORAGE }, REQ_STORAGE);
            }
        } catch (Throwable ignored) { }
    }

    /** Asks for the notification permission (Android 13+) so the progress notification can be shown. */
    static void askNotifications(Activity a) {
        try {
            if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                a.requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFICATIONS);
            }
        } catch (Throwable ignored) { }
    }

    /** Creates the folders and checks they can be written. Returns {"ok":true,"path":...,"where":...} or {"ok":false,"error":...}. */
    static synchronized String begin(Context c, boolean allowDocuments) {
        JSONObject o = new JSONObject();
        try {
            File base;
            String st = state(c);
            if ("ok".equals(st)) { base = new File(Environment.getExternalStorageDirectory(), FOLDER); where = "storage"; }
            else if (allowDocuments) { base = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), FOLDER); where = "documents"; }
            else { o.put("ok", false); o.put("error", st); return o.toString(); }
            File dir = new File(base, "BackUPs");
            File chats = new File(dir, "Chats");
            if (!chats.isDirectory() && !chats.mkdirs()) throw new Exception("Could not create the folder " + chats.getPath());
            File probe = new File(chats, ".velo-write-test");
            FileOutputStream f = new FileOutputStream(probe);
            f.write(1); f.close(); probe.delete();
            backupsDir = dir;
            o.put("ok", true); o.put("path", chats.getPath()); o.put("where", where);
        } catch (Throwable e) {
            try { o.put("ok", false); o.put("error", String.valueOf(e.getMessage())); } catch (Throwable ignored) { }
        }
        return o.toString();
    }

    /** Names that are safe as a file or folder name on every phone. */
    static String safeName(String s) {
        if (s == null) return "_";
        String t = s.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        while (t.endsWith(".") || t.endsWith(" ")) t = t.substring(0, t.length() - 1);
        if (t.length() > 80) t = t.substring(0, 80).trim();
        return t.isEmpty() || t.equals(".") || t.equals("..") ? "_" : t;
    }

    private static File resolve(String rel) throws Exception {
        if (backupsDir == null) throw new Exception("Backup folder is not ready");
        File f = backupsDir;
        for (String seg : rel.split("/")) {
            if (seg.isEmpty()) continue;
            f = new File(f, safeName(seg));
        }
        return f;
    }

    private static String write(String rel, byte[] bytes, boolean append) {
        try {
            File f = resolve(rel);
            File p = f.getParentFile();
            if (p != null && !p.isDirectory() && !p.mkdirs()) return "error: could not create " + p.getPath();
            FileOutputStream o = new FileOutputStream(f, append);
            try { o.write(bytes); } finally { o.close(); }
            return "ok";
        } catch (Throwable e) {
            return "error: " + e.getMessage();
        }
    }

    static String writeText(String rel, String text, boolean append) {
        return write(rel, text == null ? new byte[0] : text.getBytes(java.nio.charset.StandardCharsets.UTF_8), append);
    }

    static String writeBase64(String rel, String b64, boolean append) {
        try { return write(rel, Base64.decode(b64, Base64.DEFAULT), append); }
        catch (Throwable e) { return "error: " + e.getMessage(); }
    }
}
