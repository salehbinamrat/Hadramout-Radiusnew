package com.salfanet.admin_app

import com.salfanet.print.VoucherPrinter
import com.salfanet.print.VoucherShareProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val portal = StarlinkPortal(this)
    @Deprecated("Activity callback for the system contact picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (!portal.contact(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    private var sharing: MethodChannel? = null
    private var printer: VoucherPrinter? = null

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        sharing?.setMethodCallHandler(null)
        sharing = null
        VoucherShareProvider.clear(this)
        portal.dispose()
        printer?.dispose()
        printer = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hadramout/starlink")
            .setMethodCallHandler(portal)
        sharing = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hadramout/admin_card_pdf")
        sharing?.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "share" -> VoucherShareProvider.share(this, call.arguments as ByteArray)
                    "clear" -> VoucherShareProvider.clear(this)
                    else -> return@setMethodCallHandler result.notImplemented()
                }
                result.success(null)
            } catch (_: RuntimeException) {
                result.error("pdf", "تعذر فتح المشاركة المؤقتة", null)
            }
        }
        printer = VoucherPrinter(this, flutterEngine.dartExecutor.binaryMessenger)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, AppUpdater.NAME)
            .setMethodCallHandler(AppUpdater(this))
    }
}
