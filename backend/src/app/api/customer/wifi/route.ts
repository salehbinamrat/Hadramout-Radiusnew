import { logInfo, logError, logWarn } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { getGenieACSCredentials } from '@/lib/genieacs/disabled-credentials';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { classifyWlanSlots, extractTr181Wlans, isSlotActive, pickVisibleWlans, tr181AccessPointOf } from '@/lib/genieacs/wlan-band';

type GenieAcsRecord = Record<string, unknown>;

interface GenieAcsDeviceId {
  _SerialNumber?: unknown;
  _ProductClass?: unknown;
  _Manufacturer?: unknown;
}

interface GenieAcsDevice extends GenieAcsRecord {
  _id?: string;
  _deviceId?: GenieAcsDeviceId;
  _lastInform?: string | number | Date;
  VirtualParameters?: GenieAcsRecord;
  InternetGatewayDevice?: GenieAcsRecord & {
    LANDevice?: GenieAcsRecord;
  };
  Device?: GenieAcsRecord & {
    WiFi?: GenieAcsRecord;
  };
}

interface WlanConfigItem {
  index: number;
  ssid: string;
  enabled: boolean;
  channel: string;
  standard: string;
  security: string;
  password: string;
  band: string;
  totalAssociations: number;
  bssid: string;
}

interface ConnectedHostItem {
  macAddress: string;
  ipAddress: string;
  hostname: string;
  associatedDevice: string;
  active: boolean;
  signalStrength: string;
}

const PPP_USERNAME_PATHS = [
  'VirtualParameters.pppUsername',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
  'Device.PPP.Interface.1.Username',
];

function isRecord(value: unknown): value is GenieAcsRecord {
  return typeof value === 'object' && value !== null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function getParamValue(dev: unknown, paths: string[]): string {
  for (const path of paths) {
    const parts = path.split('.');
    let value: unknown = dev;
    for (const part of parts) {
      if (isRecord(value) && part in value) {
        value = value[part];
      } else {
        value = undefined;
        break;
      }
    }
    if (value !== undefined && value !== null) {
      if (isRecord(value) && '_value' in value) {
        value = value._value;
      }
      if (value && String(value) !== '-' && String(value) !== '') {
        return String(value);
      }
    }
  }
  return '';
}

// Helper to verify customer token using CustomerSession
async function verifyCustomerToken(request: NextRequest) {
  try {
    const token = request.headers.get('authorization')?.replace('Bearer ', '');

    if (!token) {
      return null;
    }

    const session = await prisma.customerSession.findFirst({
      where: {
        token,
        verified: true,
        expiresAt: { gte: new Date() },
      },
    });

    if (!session) {
      return null;
    }

    const user = await prisma.pppoeUser.findUnique({
      where: { id: session.userId },
      include: { profile: true },
    });

    return user;
  } catch (error: unknown) {
    logError('Token verification error:', error);
    return null;
  }
}

// GenieACS only holds the parameters it has read from the ONT. When the
// customer's ONT shows no 5GHz network, the usual reason is that the WLAN
// slots of that radio were never read (or went stale), not that the ONT has
// none. Ask the ONT for the whole WLANConfiguration subtree, at most once a
// few hours per device, so the next visit has them. It is a read, not a change.
const WLAN_REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;
const lastWlanRefresh = new Map<string, number>();

function requestWlanRefresh(host: string, authHeader: string, deviceId: string, objectName: string): boolean {
  const last = lastWlanRefresh.get(deviceId) ?? 0;
  if (Date.now() - last < WLAN_REFRESH_EVERY_MS) return false;
  lastWlanRefresh.set(deviceId, Date.now());
  if (lastWlanRefresh.size > 5000) lastWlanRefresh.clear();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  fetch(`${host}/devices/${encodeURIComponent(deviceId)}/tasks?connection_request`, {
    method: 'POST',
    headers: { Authorization: `Basic ${authHeader}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'refreshObject', objectName }),
    signal: ctrl.signal,
  })
    .catch((e: unknown) => logWarn('[Customer WiFi] WLAN refresh request failed:', getErrorMessage(e)))
    .finally(() => clearTimeout(timer));
  return true;
}

// GET - Get customer WiFi/ONT device information
export async function GET(request: NextRequest) {
  try {
    const user = await verifyCustomerToken(request);

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const credentials = await getGenieACSCredentials();

    if (!credentials) {
      // Return 200 (not 400) so the browser doesn't log a red error — GenieACS simply not set up
      return NextResponse.json(
        { success: false, reason: 'not_configured', error: 'GenieACS not configured' }
      );
    }

    const { host, username, password } = credentials;
    const authHeader = Buffer.from(`${username}:${password}`).toString('base64');

    // Fetch ALL devices and find by PPPoE username (same approach as admin API)
    // NOTE: timeout covers both connection AND body reading (clearTimeout is after response.json())
    const ctrl1 = new AbortController();
    const t1 = setTimeout(() => ctrl1.abort(), 10000);
    let allDevices: GenieAcsDevice[];
    try {
      const response = await fetch(`${host}/devices`, {
        method: 'GET',
        headers: {
          'Authorization': `Basic ${authHeader}`,
          'Accept': 'application/json',
        },
        signal: ctrl1.signal,
      });

      if (!response.ok) {
        clearTimeout(t1);
        return NextResponse.json(
          { success: false, error: 'GenieACS API error' },
          { status: response.status }
        );
      }

      allDevices = (await response.json()) as GenieAcsDevice[];
    } finally {
      clearTimeout(t1);
    }

    const device = allDevices.find((dev) => {
      const pppUsername = getParamValue(dev, PPP_USERNAME_PATHS);
      return pppUsername === user.username || pppUsername.toLowerCase() === user.username.toLowerCase();
    });

    if (!device) {
      // Return 200 so browser doesn't log a red error; caller handles !data.success
      return NextResponse.json(
        { success: false, reason: 'device_not_found', error: 'Device not found', device: null }
      );
    }

    // Extract WLAN configurations and connected devices
    const { wlanSlots, ...processedDevice } = extractDeviceInfo(device);

    // No 5GHz network found: have the ONT re-read its WLAN slots (see above).
    const has5G = processedDevice.wlanConfigs.some((w) => w.band === '5GHz');
    const refreshTarget = device.InternetGatewayDevice ? 'InternetGatewayDevice.LANDevice.1.WLANConfiguration' : 'Device.WiFi';
    const wlanRefreshRequested = !has5G && requestWlanRefresh(host, authHeader, String(device._id), refreshTarget);
    if (!has5G) {
      logInfo(`[Customer WiFi] ${user.username}: no 5GHz network (${wlanSlots.length} WLAN slot(s) seen, ${processedDevice.wlanConfigs.length} shown)${wlanRefreshRequested ? ', refresh requested' : ''}`);
    }

    return NextResponse.json({
      success: true,
      device: processedDevice,
      wlanRefreshRequested,
      // ?debug=1: every slot as this server sees it, passwords left out. Only
      // ever this customer's own ONT.
      ...(request.nextUrl.searchParams.get('debug') === '1' && {
        wlanSlots,
        lanDevices: Object.keys(device.InternetGatewayDevice?.LANDevice ?? {}).filter((k) => !k.startsWith('_')),
        dataModel: device.InternetGatewayDevice ? 'TR-098' : device.Device ? 'TR-181' : 'unknown',
      }),
    });
  } catch (error: unknown) {
    if (isAbortError(error)) {
      logWarn('[Customer WiFi GET] GenieACS لم يستجب بعد خمس ثوانٍ');
      return NextResponse.json({
        success: false,
        reason: 'timeout',
        error: 'لم يستجب خادم GenieACS خلال 5 ثوانٍ. قد يكون الجهاز غير متصل.',
        device: null,
      });
    }
    logError('Get WiFi info error:', error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error), device: null },
      { status: 500 }
    );
  }
}

// Helper function to extract device information
function extractDeviceInfo(device: GenieAcsDevice) {
  const safeString = (val: unknown): string => {
    if (val === null || val === undefined) return '-';
    if (isRecord(val) && '_value' in val) return String(val._value || '-');
    return String(val || '-');
  };

  const getNestedValue = (obj: unknown, path: string): unknown => {
    const parts = path.split('.');
    let value: unknown = obj;
    for (const part of parts) {
      if (isRecord(value) && part in value) {
        value = value[part];
      } else {
        return null;
      }
    }
    return value;
  };

  // Extract WLAN configurations
  const wlanConfigs: WlanConfigItem[] = [];
  const wlanSlots: Array<Record<string, unknown>> = [];
  const lanDevice = getNestedValue(device, 'InternetGatewayDevice.LANDevice.1');

  if (isRecord(lanDevice) && isRecord(lanDevice.WLANConfiguration)) {
    // Every slot goes in, also those without an SSID: see wlan-band.ts.
    const rawEntries: Array<{ index: number; wlanObj: GenieAcsRecord; ssid: string; band: string }> = [];
    for (const [key, wlan] of Object.entries(lanDevice.WLANConfiguration)) {
      if (!isNaN(parseInt(key, 10)) && isRecord(wlan)) {
        rawEntries.push({ index: parseInt(key, 10), wlanObj: wlan, ssid: safeString(wlan.SSID), band: '' });
      }
    }
    const bands = classifyWlanSlots(rawEntries.map((e) => ({ index: e.index, wlan: e.wlanObj, enabled: isSlotActive(e.wlanObj) })));
    for (const entry of rawEntries) entry.band = bands.get(entry.index) ?? '2.4GHz';
    wlanSlots.push(
      ...rawEntries.map((e) => ({
        index: e.index,
        ssid: e.ssid,
        enable: safeString(e.wlanObj.Enable),
        status: safeString(e.wlanObj.Status),
        standard: safeString(e.wlanObj.Standard),
        channel: safeString(e.wlanObj.Channel),
        band: e.band,
      })),
    );

    for (const { index, wlanObj, ssid, band } of rawEntries) {
      // Count actual AssociatedDevice entries (more reliable than TotalAssociations field)
      const assocDeviceObj = wlanObj.AssociatedDevice;
      let assocCount = parseInt(safeString(wlanObj.TotalAssociations), 10) || 0;
      if (isRecord(assocDeviceObj)) {
        let actualCount = 0;
        for (const adKey of Object.keys(assocDeviceObj)) {
          if (!isNaN(parseInt(adKey, 10)) && !adKey.startsWith('_')) actualCount++;
        }
        assocCount = Math.max(assocCount, actualCount);
      }

      // Include WLAN if it has an SSID name OR has connected devices
      const hasValidSsid = Boolean(ssid && ssid !== '-' && ssid !== '');
      if (hasValidSsid || assocCount > 0) {
        const enabled = isSlotActive(wlanObj, assocCount);

        wlanConfigs.push({
          index,
          ssid: hasValidSsid ? ssid : '',
          enabled,
          channel: safeString(wlanObj.Channel),
          standard: safeString(wlanObj.Standard),
          security: safeString(wlanObj.BeaconType) || safeString(wlanObj.IEEE11iEncryptionModes) || '-',
          password: safeString(getNestedValue(wlanObj, 'PreSharedKey.1.PreSharedKey')) ||
                   safeString(wlanObj.KeyPassphrase) || '-',
          band: band || '2.4GHz',
          totalAssociations: assocCount,
          bssid: safeString(wlanObj.BSSID),
        });
      }
    }
  }

  // Extract connected WiFi devices from AssociatedDevice (truly connected devices)
  const connectedHosts: ConnectedHostItem[] = [];

  // First, get WLAN AssociatedDevice data (these are actually connected to WiFi)
  for (const wlan of wlanConfigs) {
    const assocDevices = getNestedValue(
      lanDevice,
      `WLANConfiguration.${wlan.index}.AssociatedDevice`
    );

    if (isRecord(assocDevices)) {
      for (const [key, assocDev] of Object.entries(assocDevices)) {
        // Skip non-numeric and metadata keys
        if (isNaN(parseInt(key, 10)) || key.startsWith('_')) continue;

        if (isRecord(assocDev)) {
          // Try multiple MAC address field names (same as admin API)
          let macAddress = safeString(assocDev.AssociatedDeviceMACAddress);
          if (macAddress === '-') macAddress = safeString(assocDev.MACAddress);

          if (macAddress && macAddress !== '-' && macAddress !== '') {
            // Get signal strength - try multiple paths
            let rssi = parseInt(safeString(assocDev.X_HW_RSSI), 10) || 0;
            if (!rssi) rssi = parseInt(safeString(assocDev.SignalStrength), 10) || 0;
            if (!rssi) rssi = parseInt(safeString(assocDev.X_HW_SignalStrength), 10) || 0;

            // Get device hostname - try multiple paths
            let hostName = safeString(assocDev.X_HW_Description);
            if (hostName === '-') hostName = safeString(assocDev.HostName);
            if (hostName === '-') hostName = safeString(assocDev.X_CMCC_HostName);

            // Get IP address - try multiple paths
            let ipAddress = safeString(assocDev.AssociatedDeviceIPAddress);
            if (ipAddress === '-') ipAddress = safeString(assocDev.IPAddress);

            const existing = connectedHosts.find((h) => h.macAddress.toLowerCase() === macAddress.toLowerCase());
            if (!existing) {
              connectedHosts.push({
                macAddress,
                ipAddress,
                hostname: hostName,
                associatedDevice: String(wlan.index), // WLAN index for per-SSID grouping
                active: true, // AssociatedDevice entries are ALWAYS active/connected
                signalStrength: rssi ? `${rssi} dBm` : '-',
              });
            }
          }
        }
      }
    }
  }

  // Now try to enrich with hostname from Hosts table
  const hosts = getNestedValue(device, 'InternetGatewayDevice.LANDevice.1.Hosts');
  if (isRecord(hosts) && isRecord(hosts.Host)) {
    for (const [key, host] of Object.entries(hosts.Host)) {
      if (!isNaN(parseInt(key, 10)) && isRecord(host)) {
        const hostMac = safeString(host.MACAddress);
        const hostname = safeString(host.HostName);
        const ipAddress = safeString(host.IPAddress);

        if (hostMac && hostMac !== '-') {
          // Find matching device in connectedHosts and update hostname/IP
          const existing = connectedHosts.find((h) => h.macAddress.toLowerCase() === hostMac.toLowerCase());
          if (existing) {
            if (hostname && hostname !== '-') existing.hostname = hostname;
            if (ipAddress && ipAddress !== '-') existing.ipAddress = ipAddress;
          }
        }
      }
    }
  }

  logInfo('[Customer WiFi] Total connected devices found:', connectedHosts.length);

  // Dynamic extraction of ALL Virtual Parameters
  const vp = device.VirtualParameters || {};
  const virtualParams: Record<string, unknown> = {};
  if (isRecord(vp)) {
    Object.keys(vp).forEach((key) => {
      const value = vp[key];
      virtualParams[key] = isRecord(value) && value._value !== undefined ? value._value : value;
    });
  }

  // Parameter paths for getting values (same as admin API)
  const getParamFromPaths = (paths: string[]): string => {
    for (const path of paths) {
      const value = getNestedValue(device, path);
      const result = safeString(value);
      if (result !== '-' && result !== '') {
        return result;
      }
    }
    return '-';
  };

  const pppUsername = String(virtualParams.pppUsername || getParamFromPaths([
    'VirtualParameters.pppUsername',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
  ]));

  const pppoeIP = String(virtualParams.pppIP || virtualParams.pppoeIP || getParamFromPaths([
    'VirtualParameters.pppIP',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.ExternalIPAddress',
  ]));

  // RX Power - try multiple manufacturer paths
  let rxPowerRaw: unknown = virtualParams.redaman || virtualParams.RXPower || virtualParams.rxPower;
  if (!rxPowerRaw || rxPowerRaw === '-' || rxPowerRaw === '') {
    rxPowerRaw = getParamFromPaths([
      'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.WANEponInterfaceConfig.RXPower',
      'InternetGatewayDevice.X_ALU_OntOpticalParam.RXPower',
    ]);
  }
  const rxPower = String(rxPowerRaw || '-');

  // Uptime - try VP first as it may already be formatted
  let uptimeRaw: unknown = virtualParams.uptimeDevice || virtualParams.uptime;
  if (!uptimeRaw || uptimeRaw === '-' || uptimeRaw === '') {
    uptimeRaw = getParamFromPaths([
      'InternetGatewayDevice.DeviceInfo.UpTime',
      'Device.DeviceInfo.UpTime',
    ]);
  }
  const uptime = String(uptimeRaw || '-');

  // Temperature - try multiple manufacturer paths
  let tempRaw: unknown = virtualParams.temp || virtualParams.temperature;
  if (!tempRaw || tempRaw === '-' || tempRaw === '') {
    tempRaw = getParamFromPaths([
      'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.TransceiverTemperature',
      'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.TransceiverTemperature',
      'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig.TransceiverTemperature',
      'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.Temperature',
    ]);
  }
  const temp = String(tempRaw || '-');

  // Format functions
  const formatUptime = (uptimeValue: string): string => {
    if (uptimeValue === '-' || !uptimeValue || uptimeValue === '0') return '-';
    if (/\d+d\s+\d+:\d+:\d+/.test(uptimeValue) || /^\d+:\d{2}:\d{2}$/.test(uptimeValue)) {
      return uptimeValue;
    }
    const seconds = parseInt(uptimeValue, 10);
    if (isNaN(seconds) || seconds < 0) return uptimeValue;

    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    return `${days}d ${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const formatRxPower = (rx: string): string => {
    if (rx === '-') return '-';
    if (rx.toLowerCase().includes('dbm')) return rx;
    const val = parseFloat(rx);
    if (!isNaN(val)) {
      if (val < -100) return `${(val / 1000).toFixed(1)} dBm`;
      return `${val.toFixed(1)} dBm`;
    }
    return rx;
  };

  const formatTemp = (t: string): string => {
    if (t === '-') return '-';
    if (t.includes('°')) return t;
    const val = parseFloat(t);
    if (!isNaN(val)) {
      if (val > 1000) return `${(val / 1000).toFixed(0)}°C`;
      return `${val.toFixed(0)}°C`;
    }
    return t;
  };

  // ONTs on the newer TR-181 data model have no WLANConfiguration at all.
  if (wlanConfigs.length === 0) {
    const tr181 = extractTr181Wlans(device);
    wlanConfigs.push(...tr181);
    wlanSlots.push(...tr181.map(({ password: _password, ...slot }) => slot));
  }

  // ONTs expose many preset slots (main, guest, disabled) across both radios.
  const visibleWlans = pickVisibleWlans(wlanConfigs);

  return {
    _id: device._id,
    pppUsername,
    serialNumber: safeString(device._deviceId?._SerialNumber) !== '-'
      ? safeString(device._deviceId?._SerialNumber)
      : safeString(getNestedValue(device, 'InternetGatewayDevice.DeviceInfo.SerialNumber')),
    model: safeString(device._deviceId?._ProductClass) !== '-'
      ? safeString(device._deviceId?._ProductClass)
      : safeString(getNestedValue(device, 'InternetGatewayDevice.DeviceInfo.ModelName')),
    manufacturer: safeString(device._deviceId?._Manufacturer) !== '-'
      ? safeString(device._deviceId?._Manufacturer)
      : safeString(getNestedValue(device, 'InternetGatewayDevice.DeviceInfo.Manufacturer')),
    softwareVersion: safeString(getNestedValue(device, 'InternetGatewayDevice.DeviceInfo.SoftwareVersion')),
    ipAddress: pppoeIP,
    uptime: formatUptime(uptime),
    status: device._lastInform
      ? (Date.now() - new Date(device._lastInform).getTime() < 3600000 ? 'Online' : 'Offline')
      : 'Unknown',
    wlanConfigs: visibleWlans,
    wlanSlots,
    connectedHosts,
    signalStrength: {
      rxPower: formatRxPower(rxPower),
      txPower: String(virtualParams.TXPower || virtualParams.txPower || '-'),
      temperature: formatTemp(temp),
    },
  };
}

// POST - Update WiFi configuration
export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.moderate);
  if (limited) {
    return NextResponse.json(
      { success: false, error: 'Too many requests. Please try again later.' },
      { status: 429 }
    );
  }

  try {
    const user = await verifyCustomerToken(request);

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const body = (await request.json()) as {
      deviceId?: string;
      wlanIndex?: string | number;
      ssid?: string;
      password?: string;
      securityMode?: string;
      enabled?: boolean;
    };
    const { deviceId, wlanIndex, ssid, password } = body;

    logInfo('[Customer WiFi] Update request:', {
      wlanIndex,
      hasSsid: !!ssid,
      hasPassword: !!password,
    });

    // Validation
    if (!deviceId || !wlanIndex || !ssid) {
      logError('[Customer WiFi] Missing parameters:', { deviceId, wlanIndex, ssid: !!ssid });
      return NextResponse.json(
        { success: false, error: 'Missing required parameters' },
        { status: 400 }
      );
    }

    if (ssid.length < 1 || ssid.length > 32) {
      return NextResponse.json(
        { success: false, error: 'يجب أن يكون اسم الشبكة (SSID) بين 1 و32 حرفاً' },
        { status: 400 }
      );
    }

    // Password validation - only if password is provided
    if (password && password.trim()) {
      if (password.length < 8 || password.length > 63) {
        return NextResponse.json(
          { success: false, error: 'يجب أن تكون كلمة المرور بين 8 و63 حرفاً' },
          { status: 400 }
        );
      }
    }

    const credentials = await getGenieACSCredentials();

    if (!credentials) {
      return NextResponse.json(
        { success: false, reason: 'not_configured', error: 'GenieACS not configured' }
      );
    }

    const { host, username: gusername, password: gpassword } = credentials;
    const authHeader = Buffer.from(`${gusername}:${gpassword}`).toString('base64');

    // STEP 1: Verify device exists and belongs to this customer
    const deviceQuery = encodeURIComponent(JSON.stringify({ _id: deviceId }));
    const deviceUrl = `${host}/devices?query=${deviceQuery}`;

    const ctrl2 = new AbortController();
    const t2 = setTimeout(() => ctrl2.abort(), 5000);
    let deviceResponse: Response;
    try {
      deviceResponse = await fetch(deviceUrl, {
        method: 'GET',
        headers: { 'Authorization': `Basic ${authHeader}` },
        signal: ctrl2.signal,
      });
    } finally {
      clearTimeout(t2);
    }

    if (!deviceResponse.ok) {
      logError('[Customer WiFi] Failed to fetch device:', deviceResponse.status, await deviceResponse.text());
      return NextResponse.json(
        { success: false, error: 'Failed to verify device' },
        { status: deviceResponse.status }
      );
    }

    const devices = (await deviceResponse.json()) as GenieAcsDevice[];

    if (!devices || devices.length === 0) {
      logError('[Customer WiFi] Device not found in GenieACS:', deviceId);
      return NextResponse.json(
        { success: false, error: 'Device not found' },
        { status: 404 }
      );
    }

    const device = devices[0];
    const devicePppUsername = getParamValue(device, PPP_USERNAME_PATHS);

    if (devicePppUsername !== user.username && devicePppUsername.toLowerCase() !== user.username.toLowerCase()) {
      logError('[Customer WiFi] Device ownership mismatch for deviceId:', deviceId);
      return NextResponse.json(
        { success: false, error: 'Device not found' },
        { status: 404 }
      );
    }

    const isTr181 = !device.InternetGatewayDevice && !!device.Device?.WiFi;
    const basePath = isTr181 ? `Device.WiFi.SSID.${wlanIndex}` : `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${wlanIndex}`;
    const accessPoint = isTr181 ? tr181AccessPointOf(device, Number(wlanIndex)) : null;

    // Task 1: Update SSID (always)
    const ssidTask = {
      name: 'setParameterValues',
      parameterValues: [
        [`${basePath}.SSID`, ssid, 'xsd:string'],
      ],
    };

    const ssidUrl = `${host}/devices/${encodeURIComponent(deviceId)}/tasks?timeout=3000&connection_request`;

    logInfo('[Customer WiFi] Sending SSID task...');
    const ctrl3 = new AbortController();
    const t3 = setTimeout(() => ctrl3.abort(), 8000);
    let ssidResponse: Response;
    try {
      ssidResponse = await fetch(ssidUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(ssidTask),
        signal: ctrl3.signal,
      });
    } finally {
      clearTimeout(t3);
    }

    if (!ssidResponse.ok) {
      const errorText = await ssidResponse.text();
      logError('[Customer WiFi] SSID task error:', ssidResponse.status, errorText);
      throw new Error('Failed to update SSID');
    }

    logInfo('[Customer WiFi] SSID task created ✅');

    // Task 2: Update password if provided (dual path)
    if (password && password.trim()) {
      const passwordTask = {
        name: 'setParameterValues',
        parameterValues: isTr181
          ? [[`Device.WiFi.AccessPoint.${accessPoint ?? wlanIndex}.Security.KeyPassphrase`, password, 'xsd:string']]
          : [
              [`${basePath}.KeyPassphrase`, password, 'xsd:string'],
              [`${basePath}.PreSharedKey.1.KeyPassphrase`, password, 'xsd:string'],
            ],
      };

      const passwordUrl = `${host}/devices/${encodeURIComponent(deviceId)}/tasks?timeout=3000&connection_request`;

      logInfo('[Customer WiFi] Sending password task...');
      const ctrl4 = new AbortController();
      const t4 = setTimeout(() => ctrl4.abort(), 8000);
      let passwordResponse: Response;
      try {
        passwordResponse = await fetch(passwordUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Basic ${authHeader}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(passwordTask),
          signal: ctrl4.signal,
        });
      } finally {
        clearTimeout(t4);
      }

      if (!passwordResponse.ok) {
        const errorText = await passwordResponse.text();
        logError('[Customer WiFi] Password task error:', passwordResponse.status, errorText);
        // Don't throw - SSID already updated
        logWarn('[Customer WiFi] Password update failed but SSID was updated');
      } else {
        logInfo('[Customer WiFi] Password task created ✅');
      }
    }

    try {
      const refreshTask = {
        name: 'refreshObject',
        objectName: basePath,
      };

      const refreshUrl = `${host}/devices/${encodeURIComponent(deviceId)}/tasks?connection_request`;

      const ctrl5 = new AbortController();
      const t5 = setTimeout(() => ctrl5.abort(), 5000);
      try {
        await fetch(refreshUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Basic ${authHeader}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(refreshTask),
          signal: ctrl5.signal,
        });
      } finally {
        clearTimeout(t5);
      }

      logInfo('[Customer WiFi] Refresh task sent ✅');
    } catch (refreshError: unknown) {
      logWarn('[Customer WiFi] Failed to send refresh task:', refreshError);
    }

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: user.id,
        username: user.username,
        module: 'customer_wifi',
        action: 'update_wifi',
        description: `Customer updated WiFi configuration: SSID = ${ssid}`,
        metadata: JSON.stringify({ deviceId, wlanIndex, ssid }),
        ipAddress: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown',
      },
    });

    return NextResponse.json({
      success: true,
      message: 'WiFi configuration updated successfully',
    });
  } catch (error: unknown) {
    if (isAbortError(error)) {
      logWarn('[Customer WiFi POST] GenieACS لم يستجب خلال المهلة');
      return NextResponse.json(
        { success: false, error: 'لم يستجب خادم GenieACS. قد يكون الجهاز غير متصل حالياً، حاول مجدداً لاحقاً.' },
        { status: 503 }
      );
    }
    const errMsg = getErrorMessage(error);
    logError('[Customer WiFi] Update WiFi error:', error);
    return NextResponse.json(
      { success: false, error: errMsg || 'فشل تحديث إعدادات WiFi' },
      { status: 500 }
    );
  }
}
