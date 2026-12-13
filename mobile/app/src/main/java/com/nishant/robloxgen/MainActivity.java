package com.nishant.robloxgen;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Two web views: the app's own screen (local files, the only one that can call Native) and a Roblox browser that is
 * shown over it while a run is going. The app's JavaScript drives the Roblox browser through the small Native bridge.
 */
public class MainActivity extends Activity {
    private static final String COOKIE_NAME = ".ROBLOSECURITY";

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView ui;
    private WebView rb;
    private LinearLayout overlay;
    private TextView statusText;
    private Button stopButton;

    private String desktopUa = null;
    private String gotoId = null;
    private Runnable gotoTimeout = null;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0a0a0c"));
        root.setFitsSystemWindows(true);

        ui = new WebView(this);
        setup(ui);
        ui.addJavascriptInterface(new Bridge(), "Native");
        ui.setWebViewClient(new WebViewClient());
        root.addView(ui, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setBackgroundColor(Color.parseColor("#0a0a0c"));
        overlay.setVisibility(View.GONE);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(12), dp(6), dp(8), dp(6));
        statusText = new TextView(this);
        statusText.setTextColor(Color.WHITE);
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusText.setMaxLines(2);
        bar.addView(statusText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        stopButton = new Button(this);
        stopButton.setText("Stop");
        stopButton.setOnClickListener(v -> runJs(ui, "window.__stop && window.__stop()"));
        bar.addView(stopButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        overlay.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        rb = new WebView(this);
        setup(rb);
        CookieManager.getInstance().setAcceptThirdPartyCookies(rb, true);
        WebSettings rs = rb.getSettings();
        // what Chrome's own "Desktop site" switch sends: same browser version, desktop platform part
        Matcher ver = Pattern.compile("Chrome/([0-9.]+)").matcher(rs.getUserAgentString());
        desktopUa = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + (ver.find() ? ver.group(1) : "120.0.0.0") + " Safari/537.36";
        rs.setSupportZoom(true);
        rs.setBuiltInZoomControls(true);
        rs.setDisplayZoomControls(false);
        rb.setWebViewClient(new RobloxClient());
        overlay.addView(rb, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        WebView.setWebContentsDebuggingEnabled(true);
        ui.loadUrl("file:///android_asset/ui/index.html");
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private void setup(WebView w) {
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        w.setBackgroundColor(Color.parseColor("#0a0a0c"));
    }

    private void runJs(WebView w, String code) {
        w.post(() -> w.evaluateJavascript(code, null));
    }

    /** Hands a result to the app screen: its JavaScript receives the call id and a JSON text. */
    private void resolve(String id, String json) {
        final String js = "window.__native && window.__native(" + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")";
        main.post(() -> ui.evaluateJavascript(js, null));
    }

    private void finishGoto(boolean ok) {
        if (gotoId == null) return;
        String id = gotoId;
        gotoId = null;
        if (gotoTimeout != null) main.removeCallbacks(gotoTimeout);
        resolve(id, ok ? "true" : "false");
    }

    private class RobloxClient extends WebViewClient {
        @Override
        public void onPageFinished(WebView view, String url) {
            finishGoto(true);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request != null && request.isForMainFrame()) finishGoto(false);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
        }
    }

    private String loginCookie() {
        String all = CookieManager.getInstance().getCookie("https://www.roblox.com");
        if (all == null) return null;
        for (String part : all.split(";")) {
            String p = part.trim();
            if (p.startsWith(COOKIE_NAME + "=")) return p.substring(COOKIE_NAME.length() + 1);
        }
        return null;
    }

    /** "phone" is the plain web view as it comes; "desktop" is the same thing asking for the desktop site. */
    private void applyLook(String look) {
        boolean desktop = "desktop".equals(look);
        WebSettings rs = rb.getSettings();
        rs.setUserAgentString(desktop ? desktopUa : null);
        rs.setUseWideViewPort(desktop);
        rs.setLoadWithOverviewMode(desktop);
    }

    private void showOverlay(boolean on) {
        overlay.setVisibility(on ? View.VISIBLE : View.GONE);
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void tap(float cssX, float cssY) {
        final float sc = rb.getScale();
        final float x = cssX * sc;
        final float y = cssY * sc;
        long t = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        rb.dispatchTouchEvent(down);
        down.recycle();
        main.postDelayed(() -> {
            long t2 = SystemClock.uptimeMillis();
            MotionEvent up = MotionEvent.obtain(t2 - 60, t2, MotionEvent.ACTION_UP, x, y, 0);
            up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            rb.dispatchTouchEvent(up);
            up.recycle();
        }, 60);
    }

    private class Bridge {
        @JavascriptInterface
        public void call(final String id, final String name, final String arg) {
            main.post(() -> {
                try {
                    dispatch(id, name, new JSONObject(arg == null || arg.isEmpty() ? "{}" : arg));
                } catch (Exception e) {
                    resolve(id, "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
                }
            });
        }
    }

    private void dispatch(final String id, String name, JSONObject a) throws Exception {
        switch (name) {
            case "rbOpen": {
                final String cookie = a.isNull("cookie") ? null : a.optString("cookie", null);
                final String look = a.optString("look", "phone");
                final CookieManager cm = CookieManager.getInstance();
                cm.removeAllCookies(new ValueCallback<Boolean>() {
                    @Override
                    public void onReceiveValue(Boolean removed) {
                        if (cookie != null && !cookie.isEmpty()) {
                            String c = COOKIE_NAME + "=" + cookie + "; Domain=.roblox.com; Path=/; Secure; HttpOnly; SameSite=None";
                            cm.setCookie("https://www.roblox.com", c);
                        }
                        cm.flush();
                        WebStorage.getInstance().deleteAllData();
                        rb.clearCache(true);
                        rb.clearHistory();
                        applyLook(look);
                        rb.loadUrl("about:blank");
                        showOverlay(true);
                        resolve(id, "true");
                    }
                });
                break;
            }
            case "rbClose":
                rb.loadUrl("about:blank");
                showOverlay(false);
                resolve(id, "true");
                break;
            case "rbGoto": {
                finishGoto(false);
                gotoId = id;
                gotoTimeout = () -> finishGoto(false);
                main.postDelayed(gotoTimeout, a.optInt("timeout", 45000));
                rb.loadUrl(a.getString("url"));
                break;
            }
            case "rbJs":
                rb.evaluateJavascript(a.getString("code"), value -> resolve(id, value == null ? "null" : value));
                break;
            case "rbTap":
                tap((float) a.getDouble("x"), (float) a.getDouble("y"));
                resolve(id, "true");
                break;
            case "rbCookie": {
                String c = loginCookie();
                resolve(id, c == null ? "null" : JSONObject.quote(c));
                break;
            }
            case "rbStatus":
                statusText.setText(a.optString("text", ""));
                stopButton.setVisibility(a.optBoolean("stop", true) ? View.VISIBLE : View.GONE);
                resolve(id, "true");
                break;
            case "copy": {
                ClipboardManager cb = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cb.setPrimaryClip(ClipData.newPlainText("accounts", a.getString("text")));
                resolve(id, "true");
                break;
            }
            case "share": {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, a.optString("name", "accounts.txt"));
                send.putExtra(Intent.EXTRA_TEXT, a.getString("text"));
                startActivity(Intent.createChooser(send, "Export accounts"));
                resolve(id, "true");
                break;
            }
            case "openUrl": {
                String u = a.getString("url");
                if (!u.startsWith("https://www.roblox.com/")) {
                    resolve(id, "false");
                    break;
                }
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
                resolve(id, "true");
                break;
            }
            case "http":
                http(id, a);
                break;
            default:
                resolve(id, "{\"error\":\"unknown call\"}");
        }
    }

    /** One plain request to roblox.com (used for the alive check, which needs no browser). */
    private void http(final String id, final JSONObject a) {
        new Thread(() -> {
            try {
                URL url = new URL(a.getString("url"));
                String host = url.getHost();
                if (!"https".equals(url.getProtocol()) || !(host.equals("roblox.com") || host.endsWith(".roblox.com"))) {
                    resolve(id, "{\"error\":\"only roblox.com is allowed\"}");
                    return;
                }
                HttpURLConnection c = (HttpURLConnection) url.openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(20000);
                c.setInstanceFollowRedirects(false);
                c.setRequestMethod(a.optString("method", "GET"));
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36");
                c.setRequestProperty("Accept", "application/json");
                String cookie = a.optString("cookie", "");
                if (!cookie.isEmpty()) c.setRequestProperty("Cookie", COOKIE_NAME + "=" + cookie);
                JSONObject h = a.optJSONObject("headers");
                if (h != null) {
                    Iterator<String> it = h.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        c.setRequestProperty(k, h.getString(k));
                    }
                }
                String body = a.optString("body", "");
                if (!body.isEmpty()) {
                    c.setDoOutput(true);
                    OutputStream os = c.getOutputStream();
                    os.write(body.getBytes(StandardCharsets.UTF_8));
                    os.close();
                }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] buf = new byte[4096];
                    int n;
                    while ((n = in.read(buf)) > 0 && out.size() < 200000) out.write(buf, 0, n);
                    in.close();
                }
                JSONObject res = new JSONObject();
                res.put("status", status);
                res.put("body", out.toString("UTF-8"));
                resolve(id, res.toString());
            } catch (Exception e) {
                resolve(id, "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
            }
        }).start();
    }

    @Override
    public void onBackPressed() {
        if (overlay.getVisibility() == View.VISIBLE) {
            runJs(ui, "window.__stop && window.__stop()");
            return;
        }
        super.onBackPressed();
    }
}
