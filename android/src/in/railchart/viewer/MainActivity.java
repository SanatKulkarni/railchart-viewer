package in.railchart.viewer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

/**
 * Tiny native Android WebView wrapper around RailChart's shared web UI.
 *
 * Calls IRCTC's online-charts API natively via HttpsURLConnection on the
 * device's own mobile data/Wi-Fi IP — zero CORS, zero datacenter 403 block,
 * zero local server required.
 */
public class MainActivity extends Activity {
    private static final String IRCTC_BASE = "https://www.irctc.co.in/online-charts/api/";
    private static final String APP_ENTRY = "file:///android_asset/www/index.html";
    private static final int CONNECT_TIMEOUT_MS = 12000;
    private static final int READ_TIMEOUT_MS = 12000;
    private static final int MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
    private static final Set<String> ALLOWED_ENDPOINTS = new HashSet<>(
            Arrays.asList("trainComposition", "vacantBerth", "coachComposition")
    );

    private WebView webView;
    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private OnBackInvokedCallback backCallback;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#1a365d"));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#f5f6f8"));
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        // Respect system bars on Android 15+ edge-to-edge
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener((View v, WindowInsets insets) -> {
                android.graphics.Insets sys = insets.getInsets(WindowInsets.Type.systemBars());
                v.setPadding(sys.left, sys.top, sys.right, sys.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDatabaseEnabled(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportMultipleWindows(false);

        webView.addJavascriptInterface(new IrctcBridge(), "RailChartAndroid");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String scheme = uri.getScheme();
                if ("file".equals(scheme)) {
                    return false;
                }
                if ("https".equals(scheme) || "http".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return true;
            }
        });

        // Android 13+ predictive back support
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = () -> {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finish();
                }
            };
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    backCallback
            );
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(APP_ENTRY);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        executor.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void resolveJs(String requestId, JSONObject payload) {
        final String js = "window.__railchartNativeResolve && window.__railchartNativeResolve("
                + JSONObject.quote(requestId) + ", "
                + JSONObject.quote(payload.toString()) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private static String readStreamBounded(InputStream in) throws Exception {
        if (in == null) return "";
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int total = 0;
            int read;
            while ((read = stream.read(buf)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) {
                    throw new IllegalStateException("Upstream response exceeded 4 MB safety limit.");
                }
                out.write(buf, 0, read);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private class IrctcBridge {
        @JavascriptInterface
        public void postIrctc(final String requestId, final String endpoint, final String payloadJson) {
            executor.execute(() -> {
                JSONObject reply = new JSONObject();
                HttpsURLConnection conn = null;
                try {
                    if (!ALLOWED_ENDPOINTS.contains(endpoint)) {
                        reply.put("status", 400);
                        reply.put("code", "INVALID_ENDPOINT");
                        reply.put("error", "Endpoint not allowed.");
                        resolveJs(requestId, reply);
                        return;
                    }

                    URL url = new URL(IRCTC_BASE + endpoint);
                    conn = (HttpsURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                    conn.setReadTimeout(READ_TIMEOUT_MS);
                    conn.setDoOutput(true);
                    conn.setUseCaches(false);
                    conn.setRequestProperty("Content-Type", "application/json");
                    conn.setRequestProperty("Accept", "application/json, text/plain, */*");
                    conn.setRequestProperty("Origin", "https://www.irctc.co.in");
                    conn.setRequestProperty("Referer", "https://www.irctc.co.in/online-charts/");
                    conn.setRequestProperty("User-Agent",
                            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");

                    byte[] bodyBytes = (payloadJson == null ? "{}" : payloadJson).getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bodyBytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(bodyBytes);
                    }

                    int status = conn.getResponseCode();
                    String contentType = conn.getContentType();
                    InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String body = readStreamBounded(stream);

                    reply.put("status", status);
                    reply.put("contentType", contentType == null ? "" : contentType);
                    reply.put("body", body);
                } catch (SocketTimeoutException e) {
                    try {
                        reply.put("status", 504);
                        reply.put("code", "UPSTREAM_TIMEOUT");
                        reply.put("error", "Request to IRCTC timed out.");
                    } catch (Exception ignored) {
                    }
                } catch (Exception e) {
                    try {
                        reply.put("status", 502);
                        reply.put("code", "NETWORK_ERROR");
                        reply.put("error", e.getMessage() == null ? "Network error contacting IRCTC." : e.getMessage());
                    } catch (Exception ignored) {
                    }
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
                resolveJs(requestId, reply);
            });
        }
    }
}
