package com.salfanet.admin_app

import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.net.Uri
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.view.View
import android.view.WindowManager
import android.webkit.*
import android.widget.*
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class StarlinkPortal(private val host: Activity) : MethodChannel.MethodCallHandler {
    private var dialog: Dialog? = null
    private var picker: MethodChannel.Result? = null

    fun dispose() {
        dialog?.dismiss()
        picker?.success(null)
        picker = null
    }

    fun contact(request: Int, result: Int, data: Intent?): Boolean {
        if (request != 7281) return false
        val uri = data?.data
        val phone = if (result == Activity.RESULT_OK && uri?.scheme == "content" &&
            uri.authority == "com.android.contacts") runCatching {
                host.contentResolver.query(uri, arrayOf(Phone.NUMBER), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                }
            }.getOrNull() else null
        picker?.success(phone)
        picker = null
        return true
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (dialog != null || picker != null) return result.error("busy", null, null)
        if (call.method == "phone") {
            picker = result
            try {
                host.startActivityForResult(Intent(Intent.ACTION_PICK, Phone.CONTENT_URI), 7281)
            } catch (_: Exception) {
                picker = null
                result.error("contacts", null, null)
            }
            return
        }
        val id = call.argument<String>("profile") ?: return result.error("id", null, null)
        if (!Regex("[a-f0-9-]{36}").matches(id)) return result.error("id", null, null)
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                return result.error("unsupported", null, null)
            }
            val key = "hr-" + id
            when (call.method) {
                "clear" -> {
                    // Never clear the default profile or any other account.
                    ProfileStore.getInstance().deleteProfile(key)
                    result.success(true)
                }
                "open" -> show(key, call.argument<String>("label") ?: "Starlink", result)
                else -> result.notImplemented()
            }
        } catch (_: Exception) {
            result.error("isolation", null, null)
        }
    }

    private fun approved(uri: Uri): Boolean {
        val name = uri.host?.lowercase() ?: return false
        return uri.scheme == "https" && uri.userInfo == null && uri.port in listOf(-1,443) &&
            (name == "starlink.com" || name.endsWith(".starlink.com"))
    }

    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private fun show(key: String, title: String, result: MethodChannel.Result) {
        val web = WebView(host)
        try {
            // Must precede settings, navigation, history and all storage access.
            WebViewCompat.setProfile(web, key)
            check(WebViewCompat.getProfile(web).name == key)
        } catch (e: Exception) {
            web.destroy()
            throw e
        }
        val sheet = Dialog(host, android.R.style.Theme_Material_Light_NoActionBar)
        sheet.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val root = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        val bar = LinearLayout(host)
        val meter = ProgressBar(host,null,android.R.attr.progressBarStyleHorizontal)
        val name = TextView(host).apply {
            text = title
            setPadding(24,12,24,12)
            maxLines = 2
        }
        var outcome = "return"
        fun button(label: String, action: (View) -> Unit) {
            bar.addView(Button(host).apply {
                text = label
                setOnClickListener { action(it) }
            }, LinearLayout.LayoutParams(0,-2,1f))
        }
        button("الحسابات") { sheet.dismiss() }
        button("رجوع") { if (web.canGoBack()) web.goBack() else sheet.dismiss() }
        button("تحديث") { web.reload() }
        button("خيارات") { anchor ->
            PopupMenu(host, anchor).apply {
                menu.add("تأكيد رقم الحساب")
                menu.add("انتهت الجلسة")
                setOnMenuItemClickListener {
                    outcome = if (it.title == "انتهت الجلسة") "expired" else "confirm"
                    sheet.dismiss()
                    true
                }
                show()
            }
        }
        root.addView(name)
        root.addView(bar)
        root.addView(meter)
        root.addView(web, LinearLayout.LayoutParams(-1,0,1f))
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
        }
        web.webViewClient = object: WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.isForMainFrame && !approved(request.url)
            @Deprecated("Legacy navigation callback")
            override fun shouldOverrideUrlLoading(view: WebView, url: String) = !approved(Uri.parse(url))
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (request.isForMainFrame && !approved(request.url))
                    WebResourceResponse("text/plain","utf-8",403,"Blocked",emptyMap(),null) else null
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (!approved(Uri.parse(url))) { view.stopLoading(); sheet.dismiss() }
            }
        }
        web.webChromeClient = object: WebChromeClient() {
            override fun onProgressChanged(view: WebView, progress: Int) {
                meter.progress = progress
                meter.visibility = if (progress == 100) View.INVISIBLE else View.VISIBLE
            }
        }
        sheet.setContentView(root)
        sheet.setOnDismissListener {
            web.stopLoading()
            root.removeView(web)
            web.destroy()
            dialog = null
            result.success(outcome)
        }
        sheet.show()
        dialog = sheet
        web.loadUrl("https://www.starlink.com/account")
    }
}
