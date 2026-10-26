package com.sawacode.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.google.firebase.FirebaseException;
import com.google.firebase.auth.AuthResult;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.PhoneAuthCredential;
import com.google.firebase.auth.PhoneAuthOptions;
import com.google.firebase.auth.PhoneAuthProvider;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import org.json.JSONObject;

/**
 * sawa for Android: a full-screen WebView that serves the app's own pages from the APK over
 * https://app.persistlink.local/ (a secure origin, so camera, microphone and WebRTC work), plus a small native
 * bridge for what a page cannot do: save downloads, read the clipboard, keep the screen on, vibrate.
 */
public class MainActivity extends Activity {
    private static final String TAG = "sawa";
    private static final String HOST = "app.persistlink.local";
    private static final int REQ_PERMS = 41, REQ_FILE = 42;

    private WebView web;
    private PermissionRequest pendingWebPermission;
    private ValueCallback<Uri[]> fileCallback;
    private String phoneVerificationId;
    static volatile boolean visible;

    @Override
    protected void onStart() { super.onStart(); visible = true; }

    @Override
    protected void onStop() { super.onStop(); visible = false; }

    private void installCrashReporter() {
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override public void uncaughtException(Thread thread, Throwable error) {
                try {
                    String trace = Log.getStackTraceString(error);
                    getSharedPreferences("diagnostics", MODE_PRIVATE).edit().putString("last_crash", trace.substring(0, Math.min(trace.length(), 1800))).apply();
                } catch (Throwable ignored) { }
                if (previous != null) previous.uncaughtException(thread, error);
            }
        });
    }

    private void showLastCrash() {
        final String trace = getSharedPreferences("diagnostics", MODE_PRIVATE).getString("last_crash", "");
        if (trace == null || trace.isEmpty()) return;
        new android.app.AlertDialog.Builder(this).setTitle("تشخيص sawa").setMessage(trace).setPositiveButton("حسنًا", new android.content.DialogInterface.OnClickListener() {
            @Override public void onClick(android.content.DialogInterface dialog, int which) {
                getSharedPreferences("diagnostics", MODE_PRIVATE).edit().remove("last_crash").apply();
            }
        }).show();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installCrashReporter();
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0B10);
        getWindow().setStatusBarColor(0xFF0A0B10);
        getWindow().setNavigationBarColor(0xFF0A0B10);
        setContentView(web, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW); // LAN mode uses ws:// from the https origin
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setUserAgentString(s.getUserAgentString() + " sawaApp/2.0");
        web.addJavascriptInterface(new NativeFS(), "NativeFS");
        // Remote debugging is a development tool: never leave the devtools socket open in a release APK.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 43);
        }

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return super.shouldInterceptRequest(v, req);
                String path = u.getPath();
                if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                try {
                    InputStream in = getAssets().open("www" + path);
                    Map<String, String> h = new HashMap<>();
                    h.put("Cache-Control", "no-store");
                    return new WebResourceResponse(mime(path), "utf-8", 200, "OK", h, in);
                } catch (IOException e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<String, String>(), new java.io.ByteArrayInputStream(new byte[0]));
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !HOST.equals(req.getUrl().getHost()); // never navigate away from our own pages
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // only our own origin may use camera/microphone
                if (!HOST.equals(request.getOrigin().getHost())) { request.deny(); return; }
                runOnUiThread(new Runnable() {
                    public void run() { handleWebPermission(request); }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    startActivityForResult(params.createIntent(), REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, "js: " + m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
        });

        PushService.fetchToken(this); // wake-up push token (no-op in the Firebase-free build)
        goImmersive();
        String start = "https://" + HOST + "/index.html";
        Intent i = getIntent();
        if (i != null && i.getData() != null && ("sawa".equals(i.getData().getScheme()) || "persistlink".equals(i.getData().getScheme()))) {
            // persistlink://call/123456789  ->  #call/123456789 ; persistlink://support/<code> -> #support/<code>
            String deep = i.getData().getHost() + (i.getData().getPath() == null ? "" : i.getData().getPath());
            if (deep != null && !deep.isEmpty()) start += "#" + deep;
        }
        web.loadUrl(start);
        web.post(new Runnable() { @Override public void run() { showLastCrash(); } });
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    // ---- camera / microphone ------------------------------------------------------------------------------
    private void handleWebPermission(PermissionRequest request) {
        List<String> need = new ArrayList<>();
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && !has(Manifest.permission.RECORD_AUDIO)) need.add(Manifest.permission.RECORD_AUDIO);
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && !has(Manifest.permission.CAMERA)) need.add(Manifest.permission.CAMERA);
        }
        if (need.isEmpty()) { request.grant(request.getResources()); return; }
        pendingWebPermission = request;
        requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    private boolean has(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != REQ_PERMS || pendingWebPermission == null) return;
        PermissionRequest r = pendingWebPermission;
        pendingWebPermission = null;
        List<String> ok = new ArrayList<>();
        for (String res : r.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res) && has(Manifest.permission.RECORD_AUDIO)) ok.add(res);
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res) && has(Manifest.permission.CAMERA)) ok.add(res);
        }
        if (ok.isEmpty()) r.deny(); else r.grant(ok.toArray(new String[0]));
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(res == RESULT_OK && data != null ? WebChromeClient.FileChooserParams.parseResult(res, data) : null);
            fileCallback = null;
        }
    }

    // ---- window ------------------------------------------------------------------------------------------------
    private void goImmersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.onBackPressed ? window.onBackPressed() : false)", new ValueCallback<String>() {
            public void onReceiveValue(String v) {
                if (!"true".equals(v)) finish();
            }
        });
    }

    @Override protected void onPause() { super.onPause(); web.onPause(); web.resumeTimers(); } // keep timers/RTC alive in the background
    @Override protected void onResume() { super.onResume(); web.onResume(); }
    @Override protected void onDestroy() {
        stopService(new Intent(this, CallService.class));
        web.destroy(); super.onDestroy();
    }

    private void phoneEvent(String state, String detail) {
        final String json = "{\"state\":" + JSONObject.quote(state) + ",\"detail\":" + JSONObject.quote(detail == null ? "" : detail) + "}";
        web.post(new Runnable() { public void run() {
            web.evaluateJavascript("window.onPhoneVerification && window.onPhoneVerification(" + JSONObject.quote(json) + ")", null);
        }});
    }

    private String phoneError(Throwable error) {
        String name = error == null ? "" : error.getClass().getSimpleName();
        if (name.contains("TooManyRequests")) return "محاولات كثيرة، انتظر قليلاً ثم أعد المحاولة.";
        if (name.contains("InvalidCredentials")) return "رقم الهاتف غير صالح.";
        if (name.contains("MissingActivity")) return "تعذّر فتح تحقق reCAPTCHA.";
        return "تعذّر التحقق من رقم الهاتف. تأكد من الإنترنت ثم حاول مرة أخرى.";
    }

    private void completePhoneCredential(PhoneAuthCredential credential) {
        FirebaseAuth.getInstance().signInWithCredential(credential).addOnCompleteListener(this, new OnCompleteListener<AuthResult>() {
            @Override public void onComplete(Task<AuthResult> task) {
                if (!task.isSuccessful()) { phoneEvent("error", phoneError(task.getException())); return; }
                String number = task.getResult() != null && task.getResult().getUser() != null ? task.getResult().getUser().getPhoneNumber() : "";
                phoneEvent("verified", number == null ? "" : number);
            }
        });
    }

    private void startPhoneVerification(final String phone) {
        if (!phone.matches("^\\+[1-9]\\d{7,14}$")) { phoneEvent("error", "أدخل الرقم بصيغة دولية، مثل +9647701234567."); return; }
        try {
            PhoneAuthProvider.OnVerificationStateChangedCallbacks callbacks = new PhoneAuthProvider.OnVerificationStateChangedCallbacks() {
                @Override public void onVerificationCompleted(PhoneAuthCredential credential) { completePhoneCredential(credential); }
                @Override public void onVerificationFailed(FirebaseException error) { phoneEvent("error", phoneError(error)); }
                @Override public void onCodeSent(String id, PhoneAuthProvider.ForceResendingToken token) {
                    phoneVerificationId = id;
                    phoneEvent("sent", phone.substring(Math.max(0, phone.length() - 4)));
                }
                @Override public void onCodeAutoRetrievalTimeOut(String id) {
                    phoneVerificationId = id;
                    phoneEvent("waiting", "");
                }
            };
            PhoneAuthOptions options = PhoneAuthOptions.newBuilder(FirebaseAuth.getInstance())
                    .setPhoneNumber(phone).setTimeout(60L, TimeUnit.SECONDS).setActivity(this).setCallbacks(callbacks).build();
            PhoneAuthProvider.verifyPhoneNumber(options);
        } catch (Throwable error) { phoneEvent("error", phoneError(error)); }
    }

    // ---- bridge exposed to the page as window.NativeFS ---------------------------------------------------------
    private class Download {
        OutputStream out; Uri uri; String name;
    }
    private final Map<String, Download> downloads = new HashMap<>();
    private int nextId = 1;

    public class NativeFS {
        @JavascriptInterface
        public void phoneStart(final String phone) {
            runOnUiThread(new Runnable() { public void run() {
                startPhoneVerification(phone == null ? "" : phone.replaceAll("[\\s()\\-]", ""));
            }});
        }

        @JavascriptInterface
        public void phoneVerify(final String code) {
            runOnUiThread(new Runnable() { public void run() {
                if (phoneVerificationId == null || code == null || !code.matches("^\\d{4,10}$")) {
                    phoneEvent("error", "أدخل رمز التحقق الذي وصلك برسالة SMS."); return;
                }
                try { completePhoneCredential(PhoneAuthProvider.getCredential(phoneVerificationId, code)); }
                catch (Throwable error) { phoneEvent("error", phoneError(error)); }
            }});
        }

        @JavascriptInterface
        public String beginDownload(String name) {
            try {
                name = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
                Download d = new Download();
                d.name = name;
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/sawa");
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                ContentResolver cr = getContentResolver();
                d.uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                d.out = cr.openOutputStream(d.uri);
                String id = "d" + (nextId++);
                downloads.put(id, d);
                return id;
            } catch (Exception e) {
                Log.e(TAG, "beginDownload", e);
                return "";
            }
        }

        @JavascriptInterface
        public boolean writeChunk(String id, String b64) {
            Download d = downloads.get(id);
            if (d == null) return false;
            try { d.out.write(Base64.decode(b64, Base64.DEFAULT)); return true; }
            catch (IOException e) { Log.e(TAG, "writeChunk", e); return false; }
        }

        @JavascriptInterface
        public String finishDownload(String id) {
            Download d = downloads.remove(id);
            if (d == null) return "";
            try {
                d.out.close();
                if (d.uri != null) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(d.uri, v, null, null);
                }
            } catch (IOException e) { Log.e(TAG, "finishDownload", e); }
            return "Downloads/sawa/" + d.name;
        }

        @JavascriptInterface
        public String readClipboard() {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) return "";
            ClipData c = cm.getPrimaryClip();
            if (c == null || c.getItemCount() == 0) return "";
            CharSequence t = c.getItemAt(0).coerceToText(MainActivity.this);
            return t == null ? "" : t.toString();
        }

        @JavascriptInterface
        public String getPushToken() {
            return getSharedPreferences(PushService.PREFS, MODE_PRIVATE).getString("token", "");
        }

        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void setCallAudio(final boolean on) { // route call audio to the loudspeaker and keep the process in the foreground
            runOnUiThread(new Runnable() {
                public void run() {
                    AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                    if (am != null) {
                        am.setMode(on ? AudioManager.MODE_IN_COMMUNICATION : AudioManager.MODE_NORMAL);
                        am.setSpeakerphoneOn(on);
                    }
                    try {
                        Intent svc = new Intent(MainActivity.this, CallService.class);
                        if (on) {
                            if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
                        } else {
                            stopService(svc);
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "call service", e);
                    }
                }
            });
        }

        @JavascriptInterface
        public void toggleLandscape() { // portrait/auto <-> landscape, for a wider view of the remote screen
            runOnUiThread(new Runnable() {
                public void run() {
                    boolean land = getRequestedOrientation() == ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
                    setRequestedOrientation(land ? ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                }
            });
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) v.vibrate(ms);
        }
    }
}
