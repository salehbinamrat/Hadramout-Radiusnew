import 'package:admin_app/features/resources/hotspot_resources.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('M25 M26 edit preserves exact stored bytes including large and fractional units', () {
    final config = hotspotProfilesConfig();
    for (final bytes in [3000000000,3145728000,1048577,'9223372036854775807']) {
      final fields = config.initialOf!({'usageQuota':bytes});
      expect(profileQuota(fields['usageQuotaValue'],fields['usageQuotaUnit']),bytes.toString());
    }
    expect(profileQuota('٣٠٠٠','MB'),'3000000000');
    expect(profileQuota('3000','MiB'),'3145728000');
    expect(profileQuota('','MB'),isNull);
    expect(() => profileQuota('0','MB'),throwsFormatException);
    expect(() => profileQuota('0.1','B'),throwsFormatException);
  });
}
