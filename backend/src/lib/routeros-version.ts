// Store only the version token (remote_sites.routerOsVersion is VARCHAR(16)).
// Treat version as inventory, not proof that a package or feature is installed.
export function routerOsVersion(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 80 || /[\r\n]/.test(raw)) return null;
  const match = /^(?:RouterOS +)?v?([1-9]\d*(?:\.\d+){0,3}(?:(?:alpha|beta|rc)\d+)?)(?: +\((?:long-term|stable|testing|development|beta|rc|current|bugfix|release-candidate)\))?$/i.exec(raw.trim());
  return match && match[1].length <= 16 ? match[1].toLowerCase() : null;
}
