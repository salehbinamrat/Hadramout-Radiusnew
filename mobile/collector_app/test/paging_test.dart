import 'package:flutter_test/flutter_test.dart';
import 'package:collector_app/core/crud/paging.dart';

void main() {
  group('totalOf', () {
    test('returns null for non-map responses', () {
      expect(totalOf(null), isNull);
      expect(totalOf([1, 2, 3]), isNull);
      expect(totalOf('invalid'), isNull);
    });

    test('reads top-level total and totalCount', () {
      expect(totalOf({'total': 42}), 42);
      expect(totalOf({'totalCount': '125'}), 125);
    });

    test('reads nested pagination.total', () {
      expect(totalOf({'pagination': {'total': 300}}), 300);
      expect(totalOf({'pagination': {'totalCount': 88}}), 88);
    });
  });

  group('hasMorePages', () {
    test('returns false when zero items received', () {
      expect(hasMorePages({'total': 100}, page: 1, got: 0, loaded: 0, pageSize: 50), isFalse);
    });

    test('respects pagination.totalPages when present', () {
      expect(
        hasMorePages({'pagination': {'totalPages': 3}}, page: 2, got: 50, loaded: 100, pageSize: 50),
        isTrue,
      );
      expect(
        hasMorePages({'pagination': {'totalPages': 3}}, page: 3, got: 50, loaded: 150, pageSize: 50),
        isFalse,
      );
    });

    test('falls back to loaded vs total and full-page heuristic', () {
      expect(hasMorePages({'total': 120}, page: 1, got: 50, loaded: 50, pageSize: 50), isTrue);
      expect(hasMorePages({'total': 50}, page: 1, got: 50, loaded: 50, pageSize: 50), isFalse);
      expect(hasMorePages({}, page: 1, got: 50, loaded: 50, pageSize: 50), isTrue);
      expect(hasMorePages({}, page: 1, got: 20, loaded: 20, pageSize: 50), isFalse);
    });
  });
}
