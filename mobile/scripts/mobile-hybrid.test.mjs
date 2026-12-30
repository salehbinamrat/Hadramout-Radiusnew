import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
for (const role of ['admin', 'agent', 'collector', 'customer', 'technician']) {
  test(role + ' binds the hybrid monitor to its own session and clears credentials before a host switch', () => {
    const client = read(role + '_app/lib/core/api/api_client.dart');
    assert.ok(client.includes("role: '" + role + "'"));
    assert.match(client, /HadramoutPathMonitor\([\s\S]*?onMoved: \(\) => onUnauthorized\?\.call\(\)/);
    const screen = read(role + '_app/lib/features/auth/server_settings_screen.dart');
    assert.match(screen, /automaticPaths: ApiClient.instance.automaticPaths/);
    assert.match(client, /await _paths\.start\(saved\)/);
    assert.match(client, /setBaseUrl\(String url\) => _paths\.configure\(url\)/);
    assert.match(client, /_persistServer\(String url\)[\s\S]*?await (?:clearSession|SecureStorage.instance.clearToken)\(\)[\s\S]*?saveServerUrl\(normalized\)[\s\S]*?HadramoutEndpoint.restore/);
    assert.match(client, /HadramoutPathMonitor\.uncertainWrite\(e\)/);
  });
}
