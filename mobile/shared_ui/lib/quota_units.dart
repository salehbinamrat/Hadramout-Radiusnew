const quotaScales = {
  'B': 1, 'KB': 1000, 'MB': 1000000, 'GB': 1000000000, 'TB': 1000000000000,
  'KiB': 1024, 'MiB': 1048576, 'GiB': 1073741824, 'TiB': 1099511627776,
};

String latinNumber(String value) => value.trim()
    .replaceAllMapped(RegExp('[٠-٩]'), (m) => (m[0]!.codeUnitAt(0) - 1632).toString())
    .replaceAll('٫', '.');

String? quotaBytes(String input, String unit) {
  final value = latinNumber(input);
  final scale = quotaScales[unit];
  if (scale == null || !RegExp(r'^\d{1,19}(?:\.\d{1,19})?$').hasMatch(value)) return null;
  final parts = value.split('.');
  final numerator = BigInt.parse(parts.join()) * BigInt.from(scale);
  final denominator = BigInt.from(10).pow(parts.length == 1 ? 0 : parts.last.length);
  final bytes = numerator ~/ denominator;
  if (numerator % denominator != BigInt.zero || bytes < BigInt.one || bytes.bitLength > 63) return null;
  return bytes.toString();
}

/// Fall back to exact bytes for legacy values with no unit evidence or
/// fractional binary values that cannot round-trip through our decimal input.
(String, String) quotaField(String value, String? unit) {
  final bytes = BigInt.tryParse(value);
  if (bytes == null || bytes <= BigInt.zero || !quotaScales.containsKey(unit)) return (value, 'B');
  final size = BigInt.from(quotaScales[unit]!);
  final fraction = ((bytes % size * BigInt.from(10).pow(40)) ~/ size)
      .toString().padLeft(40, '0').replaceFirst(RegExp(r'0+$'), '');
  final text = (bytes ~/ size).toString() + (fraction.isEmpty ? '' : '.$fraction');
  return quotaBytes(text, unit!) == value ? (text, unit) : (value, 'B');
}

/// Use a whole-unit hint only when the historical byte count is exactly
/// divisible. An unknown original unit never authorizes changing the balance.
(String, String) legacyQuota(Object value) {
  final bytes = BigInt.tryParse(value.toString());
  if (bytes == null || bytes <= BigInt.zero) return (value.toString(), 'B');
  for (final unit in ['TiB','TB','GiB','GB','MiB','MB','KiB','KB','B']) {
    final scale = BigInt.from(quotaScales[unit]!);
    if (bytes % scale == BigInt.zero) return ((bytes ~/ scale).toString(), unit);
  }
  return (value.toString(), 'B');
}

String quotaLabel(Object? value, [String? unit]) {
  if (value == null || !RegExp(r'^\d+$').hasMatch(value.toString())) return 'غير معروف';
  final (n, name) = unit == null ? legacyQuota(value) : quotaField(value.toString(), unit);
  return name == 'B' ? '$value بايت' : '$n $name · $value بايت';
}
