// Optional, offline generator for the MariaDB adapter. Keep the canonical
// schema and the default native "prisma generate" workflow untouched.
const { getConfig, getGenerator } = require('@prisma/internals');
const { readFileSync, realpathSync } = require('node:fs');
const path = require('node:path');

async function generate() {
  const schemaPath = path.resolve(__dirname, '../prisma/schema.prisma');
  const { generators } = await getConfig({ datamodel: readFileSync(schemaPath, 'utf8'), ignoreEnvVarErrors: true });
  const [client] = generators;
  if (generators.length !== 1 || client.provider.value !== 'prisma-client-js' || client.output) {
    throw Error('Review Prisma generator settings before enabling the optional JS build.');
  }
  client.config.engineType = 'client';
  const generatorPath = realpathSync(path.resolve(__dirname, '../node_modules/@prisma/client/generator-build/index.js'));
  client.output = { fromEnvVar: null, value: path.resolve(path.dirname(generatorPath), '../../../.prisma/client') };
  const generator = await getGenerator({
    schemaPath, overrideGenerators: [client], skipDownload: true,
    registry: { 'prisma-client-js': { type: 'rpc', isNode: true, generatorPath } },
  });
  try {
    await generator.generate();
    console.log('Generated Prisma JS client for the MariaDB driver adapter.');
  } finally {
    generator.stop();
  }
}
generate().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
