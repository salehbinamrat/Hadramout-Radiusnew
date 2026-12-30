export interface RouterSettings {
  id: string
  name: string
  type: string
  authMode: string
  ipAddress: string
  nasname: string
  username?: string
  port: number
  coaPort?: number
  vpnClientId?: string
  description?: string
  latitude?: number | null
  longitude?: number | null
  updatedAt?: string
}

export function routerForm(router?: RouterSettings) {
  return {
    name: router?.name ?? '', type: router?.type ?? 'mikrotik', authMode: router?.authMode ?? 'radius',
    ipAddress: router?.ipAddress ?? '', nasIpAddress: router?.nasname ?? '',
    username: router?.username ?? '', port: String(router?.port ?? 8728),
    coaPort: String(router?.coaPort ?? 3799),
    password: '', secret: '', description: router?.description ?? '', vpnClientId: router?.vpnClientId ?? '',
    latitude: String(router?.latitude ?? ''), longitude: String(router?.longitude ?? ''),
  }
}

export function routerPayload(form: ReturnType<typeof routerForm>, current: RouterSettings | null) {
  const before = routerForm(current ?? undefined)
  const data: Record<string, string | number | null> = {}
  for (const key of ['name', 'type', 'ipAddress', 'nasIpAddress', 'description', 'vpnClientId', 'latitude', 'longitude',
    'username', 'password', 'port', 'coaPort', 'authMode', 'secret'] as const) {
    if (form.type !== 'mikrotik' && ['username', 'password', 'port', 'authMode'].includes(key)) continue
    const value = key === 'password' ? form[key] : form[key].trim()
    if ((key === 'password' || key === 'secret' || key === 'nasIpAddress') && !value.trim()) continue
    if (current && value === before[key]) continue
    if (key === 'latitude' || key === 'longitude') {
      if (current && value && before[key] && Number(value) === Number(before[key])) continue
      data[key] = value ? Number(value) : null
    } else {
      data[key] = (key === 'port' || key === 'coaPort') ? Number(value) : value
    }
  }
  return current ? { id: current.id, expectedUpdatedAt: current.updatedAt, ...data } : data
}

// Only used on explicit clipboard copy for a freshly added local router.
// Never interpolate a stored credential or render it in the script preview.
export function localScriptForCopy(template: string, key: string) {
  const placeholder = ':local hrSecret ""'
  const lines = template.split('\n')
  const index = lines.indexOf(placeholder)
  if (index < 0 || lines.lastIndexOf(placeholder) !== index || !/^[ -~]{6,128}$/.test(key) || /["\\{}`]/.test(key)) {
    throw new Error('Invalid local RADIUS template or key')
  }
  lines[index] = ':local hrSecret "' + key.replace(/\$/g, () => '\\$') + '"'
  return lines.filter(line => line !== '# Enter the NAS secret locally between the quotes before running.').join('\n')
}
