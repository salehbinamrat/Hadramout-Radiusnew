import { PrismaMariaDb } from '@prisma/adapter-mariadb';

// The default remains the native client. The portable build is limited to local
// fixtures, with no URL parameters, proxy options or insecure TLS overrides.
export function labDriver(): { adapter?: PrismaMariaDb } {
  if (process.env.RADIUSPLUS_LAB_MARIADB !== '1') return {};
  const value = process.env.DATABASE_URL || (process.env.NODE_ENV !== 'production'
    ? 'mysql://fixture@127.0.0.1:1/unused_lab' : '');
  const url = new URL(value);
  if (url.protocol !== 'mysql:' || url.hostname !== '127.0.0.1' || url.search || url.hash ||
      !/^\/(?:phase[a-z0-9_]+|[a-z0-9_]+_lab(?:_[a-z0-9_]+)?)$/.test(url.pathname)) {
    throw new Error('Only an isolated loopback MariaDB fixture is supported');
  }
  return { adapter: new PrismaMariaDb({
    host: url.hostname, port: Number(url.port || 3306), database: url.pathname.slice(1),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    connectionLimit: 6, allowPublicKeyRetrieval: false,
  }) };
}
