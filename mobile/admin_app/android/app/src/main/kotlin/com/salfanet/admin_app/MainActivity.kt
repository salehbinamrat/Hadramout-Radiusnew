package com.salfanet.admin_app

import com.salfanet.print.VoucherPrinter
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val portal = StarlinkPortal(this)
    @Deprecated("Activity callback for the system contact picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (!portal.contact(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    private var printer: VoucherPrinter? = null

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        portal.dispose()
        printer?.dispose()
        printer = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hadramout/starlink")
            .setMethodCallHandler(portal)
        printer = VoucherPrinter(this, flutterEngine.dartExecutor.binaryMessenger)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, AppUpdater.NAME)
            .setMethodCallHandler(AppUpdater(this))
    }
}
