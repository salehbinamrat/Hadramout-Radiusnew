import 'package:flutter/material.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:provider/provider.dart';
import 'package:salfanet_shared_ui/salfanet_shared_ui.dart'
    show
        hadramoutLocale,
        hadramoutSupportedLocales,
        hadramoutLocalizationDelegates;
import 'core/theme/app_theme.dart';
import 'core/theme/theme_controller.dart';
import 'features/network/manager.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initializeDateFormatting('ar', null);
  final theme = ThemeController();
  await theme.restore();
  runApp(
    ChangeNotifierProvider.value(
      value: theme,
      child: Consumer<ThemeController>(
        builder: (_, controller, _) => MaterialApp(
          title: 'حضرموت راديوس — مسؤول الشبكة',
          locale: hadramoutLocale,
          supportedLocales: hadramoutSupportedLocales,
          localizationsDelegates: hadramoutLocalizationDelegates,
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light,
          darkTheme: AppTheme.dark,
          themeMode: controller.mode,
          home: const NetworkManager(),
        ),
      ),
    ),
  );
}
