import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inventory} from './api-contracts.mjs';

for (const {app,paths,files,missing,literalMethods,unsupported} of inventory()) {
  const read=file=>readFileSync(new URL('../'+app+'_app/'+file,import.meta.url),'utf8');
  test(app+' | '+files+' Dart files, '+paths+' distinct API path patterns, server isolation and release',()=>{
    assert.deepEqual(missing,[]);
    assert.ok(literalMethods > 0);
    assert.deepEqual(unsupported,[]);
    const api=read('lib/core/api/api_client.dart');
    assert.match(api,/API_BASE_URL/);
    assert.match(api,/setBaseUrl[\s\S]*await (?:clearSession|SecureStorage.instance.clearToken)\(\)/);
    assert.match(api,/hadramoutTransportAllowed/);
    assert.match(api,['agent','customer'].includes(app)?/Bearer \$(?:t|token)'/:/PersistCookieJar/);
    const version = readFileSync(new URL('../../VERSION',import.meta.url),'utf8').trim();
    assert.match(version,/^24\.\d+\.\d+$/);
    assert.equal(read('pubspec.yaml').match(/^version: ([\d.]+)\+[1-9]\d*$/m)?.[1],version);
    let formatters = read('lib/core/formatters.dart');
    if (formatters.includes("export 'package:salfanet_shared_ui/salfanet_shared_ui.dart'")) {
      assert.match(formatters, /show[\s\S]*formatCurrency[\s\S]*formatDateTime/);
      assert.ok(read('../shared_ui/lib/salfanet_shared_ui.dart').includes("export 'src/hadramout_formatters.dart'"));
      formatters = read('../shared_ui/lib/src/hadramout_formatters.dart');
    }
    assert.match(formatters,/Duration\(hours: 3\)/);
    assert.match(formatters,/ر\.ي/);
  });
}
