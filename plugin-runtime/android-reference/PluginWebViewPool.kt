package com.orbit.pluginruntime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebMessagePortCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.util.concurrent.CopyOnWriteArraySet

/**
 * 单实例离线 WebView 插件沙箱池：
 *
 * 1. **按需懒启动（0 MB 空载原则）**：若没有任何已授权且含 `clientBundle` 的插件，绝不创建 WebView。
 * 2. **单实例状态共享**：保证 `SidebarRow` 数字角标与全屏 `Screen`/`ModalBottomSheet` 共用同一份内存状态和 React Query 缓存。
 * 3. **纵深安全边界**：
 *    - 仅通过 `WebViewAssetLoader` 从 APK `assets/orbit-plugin-runtime/` 加载离线资源；
 *    - 彻底禁用 `file://` 与 `content://` 访问；
 *    - `shouldInterceptRequest` 拦截一切非同源外部直连请求（返回 403），强制所有业务通信走 Kotlin 长连接；
 *    - 使用 `WebMessageChannel` 隔离端口通信，不向页面暴露全局 `@JavascriptInterface`。
 * 4. **进程崩溃自愈**：捕获 `onRenderProcessGone` 并重建隔离进程，绝不拖垮 Orbit 原生主进程。
 */
class PluginWebViewPool(
    private val appContext: Context,
    private val onWebEvent: (WebToHostEvent) -> Unit,
    private val onRenderProcessRecovered: () -> Unit,
) {

    private var webView: WebView? = null
    private var hostPort: WebMessagePortCompat? = null
    private var pageLoaded = false
    private var webReady = false
    private val pendingOutbound = ArrayList<String>()
    private val containerListeners = CopyOnWriteArraySet<() -> Unit>()
    private val lock = Any()

    private val assetLoader = WebViewAssetLoader.Builder()
        .setDomain(SANDBOX_HOST)
        .addPathHandler(
            SANDBOX_PATH_PREFIX,
            WebViewAssetLoader.AssetsPathHandler(appContext),
        )
        .build()

    fun isInitialized(): Boolean = synchronized(lock) { webView != null }

    /**
     * 当确认至少存在 1 个已授权 UI 插件时才初始化共享 WebView；
     * 若全部 UI 插件均已禁用或撤销，调用 `releaseIfIdle()` 释放内存。
     */
    @SuppressLint("SetJavaScriptEnabled")
    fun ensureStarted(): WebView = synchronized(lock) {
        webView?.let { return it }

        val wv = WebView(appContext).apply {
            setBackgroundColor(Color.parseColor("#090b0f"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true // 仅限 appassets 同源隔离存储（用于 device scope 设置）
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                setSupportZoom(false)
            }
            webViewClient = SandboxWebViewClient()
        }

        pageLoaded = false
        webReady = false
        webView = wv
        wv.loadUrl(ENTRY_URL)
        return wv
    }

    fun attachToContainer(parent: FrameLayout) {
        val wv = ensureStarted()
        val currentParent = wv.parent as? ViewGroup
        if (currentParent === parent) return
        currentParent?.removeView(wv)
        parent.removeAllViews()
        parent.addView(wv)
    }

    fun detachFromContainer(parent: FrameLayout) {
        val wv = synchronized(lock) { webView } ?: return
        if (wv.parent === parent) {
            parent.removeView(wv)
        }
    }

    fun postJson(json: String) {
        synchronized(lock) {
            if (!webReady || hostPort == null) {
                pendingOutbound.add(json)
                return
            }
            hostPort?.postMessage(WebMessageCompat(json))
        }
    }

    fun releaseIfIdle() {
        val old: WebView?
        synchronized(lock) {
            old = webView
            webView = null
            hostPort = null
            pageLoaded = false
            webReady = false
            pendingOutbound.clear()
        }
        old?.let { view ->
            (view.parent as? ViewGroup)?.removeView(view)
            view.stopLoading()
            view.destroy()
        }
    }

    private fun setupMessageChannel(view: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.CREATE_WEB_MESSAGE_CHANNEL) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.POST_WEB_MESSAGE)
        ) {
            return
        }
        val channel = WebViewCompat.createWebMessageChannel(view)
        val port0 = channel[0]
        val port1 = channel[1]

        port0.setWebMessageCallback(
            object : WebMessagePortCompat.WebMessageCallbackCompat() {
                override fun onMessage(port: WebMessagePortCompat, message: WebMessageCompat?) {
                    val raw = message?.data ?: return
                    val parsed = PluginBridgeProtocol.decodeWebMessage(raw) ?: return
                    if (parsed is WebToHostEvent.Ready) {
                        flushPendingMessages()
                    }
                    onWebEvent(parsed)
                }
            },
        )

        synchronized(lock) {
            hostPort = port0
        }
        WebViewCompat.postWebMessage(
            view,
            WebMessageCompat("", arrayOf(port1)),
            Uri.parse(SANDBOX_ORIGIN),
        )
    }

    private fun flushPendingMessages() {
        val queued: List<String>
        val port: WebMessagePortCompat?
        synchronized(lock) {
            webReady = true
            port = hostPort
            queued = pendingOutbound.toList()
            pendingOutbound.clear()
        }
        if (port != null) {
            for (msg in queued) {
                port.postMessage(WebMessageCompat(msg))
            }
        }
    }

    private inner class SandboxWebViewClient : WebViewClient() {

        override fun shouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): WebResourceResponse? {
            val url = request.url
            if (url.scheme == "https" &&
                url.host == SANDBOX_HOST &&
                (url.path ?: "").startsWith(SANDBOX_PATH_PREFIX)
            ) {
                return assetLoader.shouldInterceptRequest(url)
            }
            // 严禁插件通过 WebView 直连任何外网、局域网或本机端口
            return WebResourceResponse(
                "text/plain",
                "utf-8",
                403,
                "Blocked by Orbit Plugin Sandbox",
                emptyMap(),
                ByteArrayInputStream(ByteArray(0)),
            )
        }

        override fun shouldOverrideUrlLoading(
            view: WebView,
            request: WebResourceRequest,
        ): Boolean {
            // 拦截顶级跳转：外部链接必须走 PluginBridgeProtocol `web.navigate(externalUrl)` 由宿主统一确认打开
            return true
        }

        override fun onPageFinished(view: WebView, url: String?) {
            synchronized(lock) {
                if (pageLoaded) return
                pageLoaded = true
            }
            setupMessageChannel(view)
        }

        override fun onRenderProcessGone(
            view: WebView,
            detail: RenderProcessGoneDetail,
        ): Boolean {
            releaseIfIdle()
            onRenderProcessRecovered()
            // 返回 true 通知系统已安全捕获，防止宿主 App 崩溃退出
            return true
        }
    }

    companion object {
        const val SANDBOX_HOST = "appassets.androidplatform.net"
        const val SANDBOX_ORIGIN = "https://$SANDBOX_HOST"
        const val SANDBOX_PATH_PREFIX = "/orbit-plugin-runtime/"
        const val ENTRY_URL = "$SANDBOX_ORIGIN${SANDBOX_PATH_PREFIX}index.html"
    }
}
