import 'package:flutter/widgets.dart';

/// فئات عرض النافذة وفق معيار Material 3 (بالبكسل المنطقي dp).
enum WindowSize {
  /// أقل من 600dp: الهاتف بالوضع العمودي.
  compact,

  /// 600–839dp: الأجهزة القابلة للطي والأجهزة اللوحية الصغيرة.
  medium,

  /// 840dp فأكثر: الأجهزة اللوحية والشاشات العريضة.
  expanded;

  static WindowSize fromWidth(double width) {
    if (width >= Breakpoints.expanded) return WindowSize.expanded;
    if (width >= Breakpoints.medium) return WindowSize.medium;
    return WindowSize.compact;
  }

  static WindowSize of(BuildContext context) => fromWidth(MediaQuery.sizeOf(context).width);
}

/// نقاط الفصل للاستجابة التخطيطية.
abstract final class Breakpoints {
  static const double medium = 600;
  static const double expanded = 840;
}

/// المقاسات القياسية المشتركة (متوافقة مع WCAG).
abstract final class AppSizes {
  /// الحد الأدنى لمساحة اللمس (48dp وفق Material / WCAG).
  static const double minTouchTarget = 48;

  /// الحد الأقصى لعرض محتوى النماذج والقوائم على الشاشات العريضة.
  static const double contentMaxWidth = 760;

  /// عرض القائمة الجانبية في تخطيط master-detail.
  static const double masterPaneWidth = 380;
}

/// مدد الحركة القياسية مع احترام إعداد تقليل الحركة في النظام.
abstract final class AppMotion {
  static const Duration feedback = Duration(milliseconds: 150);
  static const Duration standard = Duration(milliseconds: 250);
  static const Duration page = Duration(milliseconds: 300);
  static const Duration skeletonPulse = Duration(milliseconds: 1100);

  /// يعيد true إذا طلب النظام تقليل الحركات.
  static bool reduced(BuildContext context) => MediaQuery.maybeOf(context)?.disableAnimations ?? false;

  /// مدة حركة آمنة تعود إلى صفر عند تفعيل تقليل الحركة.
  static Duration safe(BuildContext context, Duration d) => reduced(context) ? Duration.zero : d;
}
