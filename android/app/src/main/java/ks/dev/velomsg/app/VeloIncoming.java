package ks.dev.velomsg.app;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * What the phone hands to Velo from outside:
 *   1. a Velo link  (https://ksvelo.vercel.app/veloapp/chat/...)  -> {"kind":"link","path":"/veloapp/chat/..."}
 *   2. "Share" from another app (text, photos, videos, files)     -> {"kind":"share","text":"...","files":[{name,mime,size}]}
 * The page picks it up with VeloAndroid.takeIncoming() as soon as the person is signed in; nothing is lost if the app was closed.
 */
final class VeloIncoming {
    private VeloIncoming() { }

    private static String pending = "";
    private static final List<Uri> uris = new ArrayList<Uri>();
    static final long MAX_INLINE_BYTES = 12L * 1024 * 1024;   // bigger files are listed but not read into the page

    /** reads an intent that opened the app; returns true when it carried a link or a share */
    static synchronized boolean handle(Context ctx, Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        if (action == null) return false;
        try {
            if (Intent.ACTION_VIEW.equals(action)) {
                Uri d = intent.getData();
                if (d == null || d.getPath() == null || !d.getPath().startsWith("/veloapp/")) return false;
                JSONObject o = new JSONObject();
                o.put("kind", "link");
                o.put("path", d.getEncodedPath() == null ? d.getPath() : d.getEncodedPath());
                pending = o.toString();
                uris.clear();
                intent.setAction(null); intent.setData(null);          // a screen turn must not open the link again
                return true;
            }
            if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
                List<Uri> list = new ArrayList<Uri>();
                if (Intent.ACTION_SEND.equals(action)) {
                    Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                    if (u != null) list.add(u);
                } else {
                    ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                    if (many != null) list.addAll(many);
                }
                ClipData clip = intent.getClipData();
                if (list.isEmpty() && clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) { Uri u = clip.getItemAt(i).getUri(); if (u != null) list.add(u); }
                }
                CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
                if (list.isEmpty() && (text == null || text.length() == 0)) return false;
                JSONObject o = new JSONObject();
                o.put("kind", "share");
                o.put("text", text == null ? "" : text.toString());
                o.put("subject", subject == null ? "" : subject.toString());
                JSONArray files = new JSONArray();
                uris.clear();
                ContentResolver cr = ctx.getContentResolver();
                for (Uri u : list) {
                    JSONObject f = new JSONObject();
                    String mime = null; String name = null; long size = -1;
                    try { mime = cr.getType(u); } catch (Throwable ignored) { }
                    Cursor c = null;
                    try {
                        c = cr.query(u, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null);
                        if (c != null && c.moveToFirst()) { name = c.getString(0); if (!c.isNull(1)) size = c.getLong(1); }
                    } catch (Throwable ignored) { }
                    finally { if (c != null) try { c.close(); } catch (Throwable ignored) { } }
                    if (name == null) { name = u.getLastPathSegment(); }
                    if (mime == null) mime = intent.getType() == null ? "application/octet-stream" : intent.getType();
                    f.put("name", name == null ? "file" : name);
                    f.put("mime", mime);
                    f.put("size", size);
                    files.put(f);
                    uris.add(u);
                }
                o.put("files", files);
                pending = o.toString();
                intent.setAction(null);
                return true;
            }
        } catch (Throwable ignored) { }
        return false;
    }

    /** the link / share waiting for the page, once ("" = none) */
    static synchronized String take() {
        String s = pending == null ? "" : pending;
        pending = "";
        return s;
    }

    /** one shared file as {"name","mime","size","b64"} ("" when it cannot be read or is bigger than 12 MB: then "big":true) */
    static synchronized String file(Context ctx, int index) {
        try {
            if (index < 0 || index >= uris.size()) return "";
            Uri u = uris.get(index);
            JSONObject o = new JSONObject();
            long size = -1;
            Cursor c = null;
            try {
                c = ctx.getContentResolver().query(u, new String[]{OpenableColumns.SIZE}, null, null, null);
                if (c != null && c.moveToFirst() && !c.isNull(0)) size = c.getLong(0);
            } catch (Throwable ignored) { }
            finally { if (c != null) try { c.close(); } catch (Throwable ignored) { } }
            if (size > MAX_INLINE_BYTES) { o.put("big", true); o.put("size", size); return o.toString(); }
            InputStream in = ctx.getContentResolver().openInputStream(u);
            if (in == null) return "";
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int n; long total = 0;
            try {
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_INLINE_BYTES) { o.put("big", true); o.put("size", total); return o.toString(); }
                    out.write(buf, 0, n);
                }
            } finally { try { in.close(); } catch (Throwable ignored) { } }
            o.put("size", total);
            o.put("b64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            return o.toString();
        } catch (Throwable t) { return ""; }
    }
}
