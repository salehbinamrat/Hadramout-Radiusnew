import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const mobileRoot = path.join(repoRoot, 'mobile');

test('Phase 3 (Mobile Monorepo): shared_ui declares flutter_secure_storage & intl and exports unified core modules', () => {
  const pubspec = fs.readFileSync(path.join(mobileRoot, 'shared_ui/pubspec.yaml'), 'utf8');
  assert.match(pubspec, /flutter_secure_storage:\s*\^9\.2\.2/);
  assert.match(pubspec, /intl:\s*'>=0\.19\.0 <0\.21\.0'/);

  const barrel = fs.readFileSync(path.join(mobileRoot, 'shared_ui/lib/salfanet_shared_ui.dart'), 'utf8');
  assert.match(barrel, /export 'src\/hadramout_formatters\.dart';/);
  assert.match(barrel, /export 'src\/hadramout_storage\.dart';/);
  assert.match(barrel, /export 'src\/hadramout_theme_controller\.dart';/);
});

test('Phase 3 (Anti-Duplication Gate): 4 Flutter apps re-export unified formatters, storage, and theme_controller', () => {
  for (const app of ['admin_app', 'agent_app', 'collector_app', 'technician_app']) {
    const fmt = fs.readFileSync(path.join(mobileRoot, app, 'lib/core/formatters.dart'), 'utf8').trim();
    assert.match(fmt, /^export 'package:salfanet_shared_ui\/salfanet_shared_ui\.dart'/, `${app} formatters.dart must re-export from shared_ui`);

    const theme = fs.readFileSync(path.join(mobileRoot, app, 'lib/core/theme/theme_controller.dart'), 'utf8').trim();
    assert.match(theme, /^export 'package:salfanet_shared_ui\/salfanet_shared_ui\.dart'/, `${app} theme_controller.dart must re-export from shared_ui`);
  }

  for (const app of ['admin_app', 'collector_app', 'technician_app']) {
    const storage = fs.readFileSync(path.join(mobileRoot, app, 'lib/core/storage/app_storage.dart'), 'utf8').trim();
    assert.match(storage, /^export 'package:salfanet_shared_ui\/salfanet_shared_ui\.dart'/, `${app} app_storage.dart must re-export from shared_ui`);
  }
});

test('Phase 3 (Mobile Unit Tests): shared_ui includes hadramout_formatters_test.dart', () => {
  const testFile = path.join(mobileRoot, 'shared_ui/test/hadramout_formatters_test.dart');
  assert.ok(fs.existsSync(testFile), 'hadramout_formatters_test.dart must exist');
  const txt = fs.readFileSync(testFile, 'utf8');
  assert.match(txt, /formatCurrency/);
  assert.match(txt, /formatCompactCurrency/);
  assert.match(txt, /formatDateTime/);
});
