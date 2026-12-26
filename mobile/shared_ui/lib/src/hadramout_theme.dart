import 'package:flutter/material.dart';

/// لوحة الألوان الرسمية الموحدة لـ Hadramout-RadiusPlus:
/// التركوازي الزيتي اللماع + الأبيض الناصع مع حواف بارزة وخلفيات خيارات متناسقة في الوضع النهاري.
abstract final class HadramoutColors {
  // التركوازي الزيتي اللماع ومكمّلاته
  static const Color primary = Color(0xFF0F6B66);
  static const Color primaryDeep = Color(0xFF0A4F4B);
  static const Color primaryBright = Color(0xFF14857D);
  static const Color oliveAccent = Color(0xFF3F6B35);
  static const Color oliveMuted = Color(0xFF526B2D);

  // الوضع النهاري: أبيض ناصع + إطارات بارزة + خلفيات خيارات متناسقة مع النص
  static const Color lightBackground = Color(0xFFFFFFFF);
  static const Color lightCard = Color(0xFFF7FBFA);
  static const Color lightBorder = Color(0xFF6E9A94);
  static const Color lightFrameBorder = Color(0xFF5B8A84);
  static const Color lightBorderActive = Color(0xFF0F6B66);
  static const Color lightOptionSurface = Color(0xFFE6F3F0);
  static const Color lightOptionActive = Color(0xFFCEE8E3);
  static const Color lightInk = Color(0xFF0A2423);
  static const Color lightInkSecondary = Color(0xFF2D5451);
  static const Color lightOptionActiveText = Color(0xFF083D3A);

  // الوضع الليلي: تركوازي بترولي عميق
  static const Color darkBackground = Color(0xFF0A1A19);
  static const Color darkCard = Color(0xFF112625);
  static const Color darkBorder = Color(0xFF2A524F);
  static const Color darkOptionSurface = Color(0xFF132C2B);
  static const Color darkInk = Color(0xFFF2FAF9);

  /// تدرج التركوازي الزيتي اللماع للأزرار والعناوين الرئيسية.
  static const LinearGradient glossyPrimaryGradient = LinearGradient(
    begin: Alignment.topRight,
    end: Alignment.bottomLeft,
    colors: [primaryDeep, primary, oliveAccent],
  );
}

/// منشئ السمات الموحّد لتطبيقات حضرموت راديوس الخمسة (Material 3).
abstract final class HadramoutTheme {
  static ThemeData light({Color seedColor = HadramoutColors.primary}) {
    final scheme = ColorScheme.fromSeed(
      seedColor: seedColor,
      brightness: Brightness.light,
      primary: HadramoutColors.primary,
      onPrimary: Colors.white,
      secondary: HadramoutColors.oliveAccent,
      onSecondary: Colors.white,
      surface: HadramoutColors.lightBackground,
      onSurface: HadramoutColors.lightInk,
      outline: HadramoutColors.lightBorder,
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: HadramoutColors.lightBackground,
      cardTheme: CardThemeData(
        color: HadramoutColors.lightCard,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: const BorderSide(
            color: HadramoutColors.lightFrameBorder,
            width: 1.5,
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: HadramoutColors.lightOptionSurface,
        labelStyle: const TextStyle(color: HadramoutColors.lightInkSecondary),
        hintStyle: const TextStyle(color: HadramoutColors.lightInkSecondary),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(
            color: HadramoutColors.lightFrameBorder,
            width: 1.5,
          ),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(
            color: HadramoutColors.lightBorderActive,
            width: 2.0,
          ),
        ),
      ),
      dropdownMenuTheme: DropdownMenuThemeData(
        menuStyle: MenuStyle(
          backgroundColor: const WidgetStatePropertyAll(HadramoutColors.lightOptionSurface),
          side: const WidgetStatePropertyAll(
            BorderSide(color: HadramoutColors.lightFrameBorder, width: 1.5),
          ),
        ),
      ),
    );
  }

  static ThemeData dark({Color seedColor = HadramoutColors.primaryBright}) {
    final scheme = ColorScheme.fromSeed(
      seedColor: seedColor,
      brightness: Brightness.dark,
      primary: HadramoutColors.primaryBright,
      onPrimary: Colors.white,
      secondary: const Color(0xFF7FA850),
      onSecondary: HadramoutColors.darkBackground,
      surface: HadramoutColors.darkBackground,
      onSurface: HadramoutColors.darkInk,
      outline: HadramoutColors.darkBorder,
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: HadramoutColors.darkBackground,
      cardTheme: CardThemeData(
        color: HadramoutColors.darkCard,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: const BorderSide(color: HadramoutColors.darkBorder, width: 1.2),
        ),
      ),
    );
  }
}
