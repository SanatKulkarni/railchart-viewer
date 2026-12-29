package in.railchart.viewer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

/**
 * Tiny native Android WebView wrapper around RailChart's shared web UI.
 *
 * Transport strategy (zero extra APK bloat):
 * 1. Primary: a hidden 1x1 Chromium WebView pre-warmed on
 *    https://www.irctc.co.in/online-charts/ executes same-origin fetch() over
 *    real HTTP/2 (or HTTP/3), real Chrome/WebView TLS, Sec-Fetch-* headers, and
 *    session cookies — avoiding HttpsURLConnection HTTP/1.1 tarpits/timeouts.
 * 2. Fallback: HttpsURLConnection using the real WebView User-Agent, shared
 *    CookieManager cookies, browser-like headers, and detailed phase/timing
 *    diagnostics if the hidden WebView cannot initialize or fails a request.
 */
public class MainActivity extends Activity {
    private static final String IRCTC_ORIGIN = "https://www.irctc.co.in";
    private static final String IRCTC_CHARTS_PAGE = IRCTC_ORIGIN + "/online-charts/";
    private static final String IRCTC_API_PATH = "/online-charts/api/";
    private static final String IRCTC_BASE = IRCTC_ORIGIN + IRCTC_API_PATH;
    private static final String APP_ENTRY = "file:///android_asset/www/index.html";

    private static final int ENGINE_WAIT_MS = 10000;
    private static final int ENGINE_COMMIT_GRACE_MS = 5000;
    private static final int FETCH_TIMEOUT_MS = 18000;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 20000;
    private static final int ENGINE_RETRY_COOLDOWN_MS = 8000;
    private static final int MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

    private static final Set<String> ALLOWED_ENDPOINTS = new HashSet<>(
            Arrays.asList("trainComposition", "vacantBerth", "coachComposition")
    );

    private enum EngineState {
        LOADING,
        READY,
        FAILED
    }

    private static final class PendingRequest {
        final String requestId;
        final String endpoint;
        final String payloadJson;
        final long startedMs;
        Runnable waitTimer;
        Runnable fetchWatchdog;

        PendingRequest(String requestId, String endpoint, String payloadJson, long startedMs) {
            this.requestId = requestId;
            this.endpoint = endpoint;
            this.payloadJson = payloadJson;
            this.startedMs = startedMs;
        }
    }

    private WebView webView;
    private WebView irctcWebView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newFixedThreadPool(6);
    private final ConcurrentHashMap<String, PendingRequest> pendingEngine = new ConcurrentHashMap<>();
    private final List<PendingRequest> pendingQueue = new ArrayList<>();

    private EngineState engineState = EngineState.LOADING;
    private String engineError = "";
    private int engineStatusCode = 0;
    private long lastEngineAttemptMs = 0L;
    private Runnable commitGraceTimer;
    private volatile String webViewUserAgent =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private OnBackInvokedCallback backCallback;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#1a365d"));

        // Hidden Chromium fetch engine (must stay attached & 1x1 so Chromium does not throttle JS/network)
        irctcWebView = createIrctcEngineWebView();
        FrameLayout.LayoutParams engineParams = new FrameLayout.LayoutParams(1, 1);
        root.addView(irctcWebView, engineParams);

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

        String ua = settings.getUserAgentString();
        if (ua != null && !ua.isEmpty()) {
            webViewUserAgent = ua;
        }

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(irctcWebView, false);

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

        // Start warming the IRCTC origin immediately while the user types their train number
        loadIrctcEngine();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(APP_ENTRY);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private WebView createIrctcEngineWebView() {
        WebView wv = new WebView(this);
        wv.setVisibility(View.INVISIBLE);
        wv.setAlpha(0f);
        wv.setClickable(false);
        wv.setFocusable(false);
        wv.setFocusableInTouchMode(false);
        wv.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setBlockNetworkImage(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setDatabaseEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        wv.addJavascriptInterface(new IrctcEngineBridge(), "__rcNet");
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                String scheme = uri.getScheme();
                String host = uri.getHost();
                // Keep hidden engine strictly confined to https://*.irctc.co.in
                if ("https".equalsIgnoreCase(scheme) && host != null &&
                        (host.equalsIgnoreCase("www.irctc.co.in") || host.equalsIgnoreCase("irctc.co.in"))) {
                    return false;
                }
                return true;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                if (!isIrctcOriginUrl(url) || engineState != EngineState.LOADING) return;
                cancelCommitGraceTimer();
                commitGraceTimer = () -> {
                    if (engineState == EngineState.LOADING) {
                        markEngineReady();
                    }
                };
                mainHandler.postDelayed(commitGraceTimer, ENGINE_COMMIT_GRACE_MS);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isIrctcOriginUrl(url) && engineState == EngineState.LOADING) {
                    markEngineReady();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (request == null || !request.isForMainFrame()) return;
                if (!isIrctcOriginUrl(request.getUrl() != null ? request.getUrl().toString() : null)) return;
                int code = errorResponse != null ? errorResponse.getStatusCode() : 0;
                if (code >= 400) {
                    markEngineFailed(code, "IRCTC page returned HTTP " + code);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request == null || !request.isForMainFrame()) return;
                String desc = error != null && error.getDescription() != null
                        ? error.getDescription().toString()
                        : "Failed to load IRCTC origin";
                markEngineFailed(0, desc);
            }
        });
        return wv;
    }

    private static boolean isIrctcOriginUrl(String url) {
        return url != null && url.startsWith(IRCTC_ORIGIN + "/");
    }

    private void cancelCommitGraceTimer() {
        if (commitGraceTimer != null) {
            mainHandler.removeCallbacks(commitGraceTimer);
            commitGraceTimer = null;
        }
    }

    private void loadIrctcEngine() {
        if (irctcWebView == null) return;
        cancelCommitGraceTimer();
        engineState = EngineState.LOADING;
        engineError = "";
        engineStatusCode = 0;
        lastEngineAttemptMs = System.currentTimeMillis();
        irctcWebView.loadUrl(IRCTC_CHARTS_PAGE);
    }

    private void markEngineReady() {
        cancelCommitGraceTimer();
        engineState = EngineState.READY;
        engineError = "";
        engineStatusCode = 0;
        List<PendingRequest> queued = new ArrayList<>(pendingQueue);
        pendingQueue.clear();
        for (PendingRequest req : queued) {
            if (req.waitTimer != null) {
                mainHandler.removeCallbacks(req.waitTimer);
                req.waitTimer = null;
            }
            executeViaWebView(req);
        }
    }

    private void markEngineFailed(int statusCode, String message) {
        cancelCommitGraceTimer();
        engineState = EngineState.FAILED;
        engineStatusCode = statusCode;
        engineError = message == null ? "Origin load failed" : message;
        List<PendingRequest> queued = new ArrayList<>(pendingQueue);
        pendingQueue.clear();
        for (PendingRequest req : queued) {
            if (req.waitTimer != null) {
                mainHandler.removeCallbacks(req.waitTimer);
                req.waitTimer = null;
            }
            if (statusCode == 403) {
                resolveBlockError(req, "webview", "origin_load");
            } else {
                executeViaHttpFallback(req);
            }
        }
    }

    private void executeViaWebView(PendingRequest req) {
        if (irctcWebView == null || engineState != EngineState.READY) {
            executeViaHttpFallback(req);
            return;
        }

        pendingEngine.put(req.requestId, req);

        req.fetchWatchdog = () -> {
            PendingRequest removed = pendingEngine.remove(req.requestId);
            if (removed == null) return;
            long elapsed = System.currentTimeMillis() - removed.startedMs;
            resolveError(
                    removed.requestId,
                    504,
                    "UPSTREAM_TIMEOUT",
                    "Request to IRCTC timed out after " + formatSec(elapsed) + "s (no response from server).",
                    "webview",
                    "fetch_watchdog",
                    elapsed
            );
        };
        mainHandler.postDelayed(req.fetchWatchdog, FETCH_TIMEOUT_MS + 3000L);

        String path = IRCTC_API_PATH + req.endpoint;
        String safeBody = req.payloadJson == null ? "{}" : req.payloadJson;

        String js = "(function(){"
                + "var id=" + JSONObject.quote(req.requestId) + ";"
                + "var url=" + JSONObject.quote(path) + ";"
                + "var body=" + JSONObject.quote(safeBody) + ";"
                + "var done=false;"
                + "function finish(status,ct,text,code,err){if(done)return;done=true;try{window.__rcNet.onFetchResult(id,status,ct||'',text||'',code||'',err||'');}catch(e){}}"
                + "var ac=(typeof AbortController!=='undefined')?new AbortController():null;"
                + "var timer=setTimeout(function(){if(ac)ac.abort();finish(504,'','','UPSTREAM_TIMEOUT','IRCTC did not respond within " + (FETCH_TIMEOUT_MS / 1000) + "s.');}," + FETCH_TIMEOUT_MS + ");"
                + "fetch(url,{"
                + "method:'POST',"
                + "credentials:'include',"
                + "headers:{'Content-Type':'application/json','Accept':'application/json, text/plain, */*'},"
                + "body:body,"
                + "signal:ac?ac.signal:undefined"
                + "}).then(function(r){"
                + "var ct=r.headers&&r.headers.get?r.headers.get('content-type')||'':'';"
                + "return r.text().then(function(t){"
                + "clearTimeout(timer);"
                + "if(t&&t.length>" + MAX_RESPONSE_BYTES + "){finish(502,ct,'','NETWORK_ERROR','Response exceeded 4 MB limit.');return;}"
                + "finish(r.status,ct,t,'','');"
                + "});"
                + "}).catch(function(e){"
                + "clearTimeout(timer);"
                + "var isAbort=e&&e.name==='AbortError';"
                + "finish(isAbort?504:502,'','',isAbort?'UPSTREAM_TIMEOUT':'NETWORK_ERROR',(e&&e.message)||String(e));"
                + "});"
                + "})();";

        irctcWebView.evaluateJavascript(js, null);
    }

    private void executeViaHttpFallback(PendingRequest req) {
        executor.execute(() -> {
            JSONObject reply = new JSONObject();
            HttpsURLConnection conn = null;
            String phase = "init";
            try {
                URL url = new URL(IRCTC_BASE + req.endpoint);
                conn = (HttpsURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setDoOutput(true);
                conn.setUseCaches(false);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("Accept", "application/json, text/plain, */*");
                conn.setRequestProperty("Accept-Language", "en-IN,en-GB;q=0.9,en-US;q=0.8,en;q=0.7");
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setRequestProperty("Pragma", "no-cache");
                conn.setRequestProperty("Origin", IRCTC_ORIGIN);
                conn.setRequestProperty("Referer", IRCTC_CHARTS_PAGE);
                conn.setRequestProperty("Sec-Fetch-Site", "same-origin");
                conn.setRequestProperty("Sec-Fetch-Mode", "cors");
                conn.setRequestProperty("Sec-Fetch-Dest", "empty");
                conn.setRequestProperty("User-Agent", webViewUserAgent);

                try {
                    String cookie = CookieManager.getInstance().getCookie(IRCTC_ORIGIN);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                } catch (Exception ignored) {
                }

                byte[] bodyBytes = (req.payloadJson == null ? "{}" : req.payloadJson).getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(bodyBytes.length);

                phase = "connect_send";
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bodyBytes);
                }

                phase = "wait_headers";
                int status = conn.getResponseCode();
                String contentType = conn.getContentType();

                phase = "read_body";
                InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String body = readStreamBounded(stream);
                long elapsed = System.currentTimeMillis() - req.startedMs;

                reply.put("status", status);
                reply.put("contentType", contentType == null ? "" : contentType);
                reply.put("body", body);
                reply.put("transport", "http");
                reply.put("elapsedMs", elapsed);
            } catch (SocketTimeoutException e) {
                long elapsed = System.currentTimeMillis() - req.startedMs;
                String detail = "connect_send".equals(phase)
                        ? "connecting to IRCTC"
                        : "wait_headers".equals(phase)
                            ? "waiting for IRCTC response"
                            : "reading IRCTC response";
                resolveError(
                        req.requestId,
                        504,
                        "UPSTREAM_TIMEOUT",
                        "Timed out " + detail + " after " + formatSec(elapsed) + "s.",
                        "http",
                        phase,
                        elapsed
                );
                return;
            } catch (Exception e) {
                long elapsed = System.currentTimeMillis() - req.startedMs;
                resolveError(
                        req.requestId,
                        502,
                        "NETWORK_ERROR",
                        e.getMessage() == null ? "Network error contacting IRCTC." : e.getMessage(),
                        "http",
                        phase,
                        elapsed
                );
                return;
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
            resolveJs(req.requestId, reply);
        });
    }

    private void resolveBlockError(PendingRequest req, String transport, String phase) {
        long elapsed = System.currentTimeMillis() - req.startedMs;
        resolveError(
                req.requestId,
                403,
                "DATACENTER_BLOCKED",
                "IRCTC blocked this request with HTTP 403 (Access Denied). Try turning off any VPN/Private DNS and retry on mobile data or home Wi-Fi.",
                transport,
                phase,
                elapsed
        );
    }

    private void resolveError(String requestId, int status, String code, String error,
                              String transport, String phase, long elapsedMs) {
        JSONObject reply = new JSONObject();
        try {
            reply.put("status", status);
            reply.put("code", code);
            reply.put("error", error);
            reply.put("transport", transport);
            reply.put("phase", phase);
            reply.put("elapsedMs", elapsedMs);
        } catch (Exception ignored) {
        }
        resolveJs(requestId, reply);
    }

    private static String formatSec(long ms) {
        return String.format(java.util.Locale.US, "%.1f", ms / 1000.0);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        if (irctcWebView != null) irctcWebView.onResume();
    }

    @Override
    protected void onPause() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
        if (webView != null) webView.onPause();
        if (irctcWebView != null) irctcWebView.onPause();
        super.onPause();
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
        mainHandler.removeCallbacksAndMessages(null);
        pendingQueue.clear();
        pendingEngine.clear();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        executor.shutdownNow();
        if (irctcWebView != null) {
            irctcWebView.stopLoading();
            irctcWebView.destroy();
            irctcWebView = null;
        }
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
        mainHandler.post(() -> {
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

    private class IrctcEngineBridge {
        @JavascriptInterface
        public void onFetchResult(final String requestId, final int status, final String contentType,
                                  final String body, final String errorCode, final String errorMsg) {
            PendingRequest req = pendingEngine.remove(requestId);
            if (req == null) return;
            if (req.fetchWatchdog != null) {
                mainHandler.removeCallbacks(req.fetchWatchdog);
                req.fetchWatchdog = null;
            }

            long elapsed = System.currentTimeMillis() - req.startedMs;
            if ("UPSTREAM_TIMEOUT".equals(errorCode)) {
                resolveError(
                        req.requestId,
                        504,
                        "UPSTREAM_TIMEOUT",
                        "IRCTC did not respond within " + formatSec(elapsed) + "s. The server may be busy or slow right now — please tap Retry.",
                        "webview",
                        "fetch",
                        elapsed
                );
                return;
            }
            if ("NETWORK_ERROR".equals(errorCode)) {
                // Retry once via HttpsURLConnection fallback if WebView fetch failed immediately
                executeViaHttpFallback(req);
                return;
            }

            JSONObject reply = new JSONObject();
            try {
                reply.put("status", status);
                reply.put("contentType", contentType == null ? "" : contentType);
                reply.put("body", body == null ? "" : body);
                reply.put("transport", "webview");
                reply.put("elapsedMs", elapsed);
            } catch (Exception ignored) {
            }
            resolveJs(req.requestId, reply);
        }
    }

    private class IrctcBridge {
        @JavascriptInterface
        public void postIrctc(final String requestId, final String endpoint, final String payloadJson) {
            if (!ALLOWED_ENDPOINTS.contains(endpoint)) {
                resolveError(requestId, 400, "INVALID_ENDPOINT", "Endpoint not allowed.", "bridge", "validate", 0L);
                return;
            }

            final PendingRequest req = new PendingRequest(requestId, endpoint, payloadJson, System.currentTimeMillis());
            mainHandler.post(() -> {
                if (engineState == EngineState.READY) {
                    executeViaWebView(req);
                    return;
                }
                if (engineState == EngineState.FAILED) {
                    if (engineStatusCode == 403 && System.currentTimeMillis() - lastEngineAttemptMs < ENGINE_RETRY_COOLDOWN_MS) {
                        resolveBlockError(req, "webview", "origin_cached_403");
                        return;
                    }
                    if (System.currentTimeMillis() - lastEngineAttemptMs > ENGINE_RETRY_COOLDOWN_MS) {
                        loadIrctcEngine();
                    }
                    executeViaHttpFallback(req);
                    return;
                }

                // Engine is still warming up — queue briefly before falling back to HttpsURLConnection
                pendingQueue.add(req);
                req.waitTimer = () -> {
                    if (pendingQueue.remove(req)) {
                        executeViaHttpFallback(req);
                    }
                };
                mainHandler.postDelayed(req.waitTimer, ENGINE_WAIT_MS);
            });
        }
    }
}

