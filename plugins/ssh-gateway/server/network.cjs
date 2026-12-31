'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const os = require('node:os');
const { BlockList } = net;
const { domainToASCII } = require('node:url');
const { ApiError } = require('./common.cjs');

function parseIPv6(input) {
  let address = String(input).toLowerCase();
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  if (!address.includes(':')) return null;
  let ipv4 = null;
  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (net.isIP(tail) !== 4) return null;
    ipv4 = tail.split('.').map(Number);
    address = `${address.slice(0, lastColon + 1)}0:0`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] === '' ? [] : halves[0].split(':');
  const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
  if ([...left, ...right].some((part) => part === '' || !/^[0-9a-f]{1,4}$/.test(part))) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.length !== 8) return null;
  const groups = parts.map((part) => parseInt(part, 16));
  if (ipv4 !== null) {
    groups[6] = (ipv4[0] << 8) | ipv4[1];
    groups[7] = (ipv4[2] << 8) | ipv4[3];
  }
  return groups;
}

function formatIPv6(groups) {
  let bestStart = -1;
  let bestLength = 0;
  let runStart = -1;
  let runLength = 0;
  for (let index = 0; index < 8; index += 1) {
    if (groups[index] === 0) {
      if (runStart < 0) runStart = index;
      runLength += 1;
      if (runLength > bestLength) {
        bestStart = runStart;
        bestLength = runLength;
      }
    } else {
      runStart = -1;
      runLength = 0;
    }
  }
  const hex = groups.map((group) => group.toString(16));
  if (bestLength < 2) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLength).join(':');
  return `${left}::${right}`;
}

function normalizeIp(input) {
  let address = String(input).trim().toLowerCase();
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  const family = net.isIP(address);
  if (family === 4) return address.split('.').map((part) => String(Number(part))).join('.');
  if (family !== 6) return null;
  const groups = parseIPv6(address);
  if (groups === null) return null;
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  }
  return formatIPv6(groups);
}

function familyOf(address) {
  return net.isIP(address) === 4 ? 'ipv4' : net.isIP(address) === 6 ? 'ipv6' : null;
}

function isLoopback(address) {
  const ip = normalizeIp(address);
  if (ip === null) return false;
  if (familyOf(ip) === 'ipv4') return ip.startsWith('127.');
  const groups = parseIPv6(ip);
  return groups !== null && groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
}

function isUnspecified(address) {
  const ip = normalizeIp(address);
  if (ip === null) return false;
  if (familyOf(ip) === 'ipv4') return ip === '0.0.0.0';
  const groups = parseIPv6(ip);
  return groups !== null && groups.every((group) => group === 0);
}

/** Returns a stable error code for addresses that must never be an SSH target. */
function forbiddenAddressCode(address) {
  const ip = normalizeIp(address);
  if (ip === null) return 'HOST_INVALID';
  if (isLoopback(ip)) return 'HOST_LOOPBACK';
  if (isUnspecified(ip)) return 'HOST_UNSPECIFIED';
  if (familyOf(ip) === 'ipv4') {
    if (ip.startsWith('169.254.')) return 'HOST_LINK_LOCAL';
    if (ip.startsWith('0.')) return 'HOST_UNSPECIFIED';
    return null;
  }
  const groups = parseIPv6(ip);
  if (groups !== null && ((groups[0] & 0xffc0) === 0xfe80)) return 'HOST_LINK_LOCAL';
  return null;
}

function localInterfaceAddresses() {
  const result = new Set();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      // Strip IPv6 scope IDs before normalising.
      const normalized = normalizeIp(String(entry.address).split('%')[0]);
      if (normalized !== null) result.add(normalized);
    }
  }
  return result;
}

function normalizeHostname(input) {
  if (typeof input !== 'string') throw new ApiError(400, 'HOST_INVALID', '主机地址必须是字符串');
  let value = input.trim();
  if (value.length === 0 || value.length > 300 || /[\s\u0000-\u001f\u007f/\\@?#]/.test(value)) {
    throw new ApiError(400, 'HOST_INVALID', '主机地址格式不合法');
  }
  if (value.startsWith('[')) {
    if (!value.endsWith(']') || net.isIP(value.slice(1, -1)) !== 6) {
      throw new ApiError(400, 'HOST_INVALID', 'IPv6 主机地址格式不合法');
    }
    return normalizeIp(value.slice(1, -1));
  }
  const literal = net.isIP(value);
  if (literal === 4 || literal === 6) {
    const normalized = normalizeIp(value);
    if (normalized === null) throw new ApiError(400, 'HOST_INVALID', '主机地址格式不合法');
    return normalized;
  }
  value = value.replace(/\.$/, '');
  const ascii = domainToASCII(value);
  if (!ascii || ascii.length === 0 || ascii.length > 253) throw new ApiError(400, 'HOST_INVALID', '主机名格式不合法');
  if (!/^[a-z0-9.-]+$/i.test(ascii) || ascii.startsWith('.') || ascii.includes('..')) {
    throw new ApiError(400, 'HOST_INVALID', '主机名格式不合法');
  }
  for (const label of ascii.split('.')) {
    if (label.length < 1 || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) {
      throw new ApiError(400, 'HOST_INVALID', '主机名格式不合法');
    }
  }
  return ascii.toLowerCase();
}

function parseProtectedEntry(input) {
  if (typeof input !== 'string' || input.trim().length === 0 || input.length > 253) {
    throw new ApiError(400, 'INVALID_PROTECTED_HOST', '受保护主机清单条目格式不合法');
  }
  const raw = input.trim();
  if (raw.includes('/')) {
    const slash = raw.lastIndexOf('/');
    const baseRaw = raw.slice(0, slash);
    const prefixRaw = raw.slice(slash + 1);
    const base = normalizeIp(baseRaw);
    const family = base === null ? null : familyOf(base);
    if (family === null || !/^\d{1,3}$/.test(prefixRaw)) {
      throw new ApiError(400, 'INVALID_PROTECTED_HOST', `受保护 CIDR 格式不合法：${raw}`);
    }
    const prefix = Number(prefixRaw);
    if (prefix < 0 || prefix > (family === 'ipv4' ? 32 : 128)) {
      throw new ApiError(400, 'INVALID_PROTECTED_HOST', `受保护 CIDR 前缀不合法：${raw}`);
    }
    return { type: 'cidr', base, prefix, family };
  }
  const host = normalizeHostname(raw);
  const family = familyOf(host);
  if (family !== null) return { type: 'ip', ip: host, family };
  return { type: 'hostname', host };
}

function normalizeProtectedHosts(value) {
  if (!Array.isArray(value)) throw new ApiError(400, 'INVALID_PROTECTED_HOST', '受保护主机清单必须是数组');
  if (value.length > 200) throw new ApiError(400, 'INVALID_PROTECTED_HOST', '受保护主机清单最多 200 条');
  const result = [];
  const seen = new Set();
  for (const entry of value) {
    const parsed = parseProtectedEntry(entry);
    const normalized = parsed.type === 'cidr' ? `${parsed.base}/${parsed.prefix}`
      : parsed.type === 'ip' ? parsed.ip : parsed.host;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function isAllowedTestLoopback(address, port) {
  const raw = process.env.CLOUDBOX_SSH_GATEWAY_TEST_ALLOW_LOOPBACK;
  if (typeof raw !== 'string' || raw === '' || !isLoopback(address)) return false;
  const normalized = normalizeIp(address);
  const keys = [`${normalized}:${port}`, `[${normalized}]:${port}`];
  return raw.split(',').map((item) => item.trim()).some((item) => keys.includes(item));
}

async function resolveProtectedAddresses(entries) {
  const addresses = new Set();
  const hostnames = entries.filter((entry) => entry.type === 'hostname');
  const results = await Promise.all(hostnames.map(async (entry) => {
    try {
      const rows = await withTimeout(dns.lookup(entry.host, { all: true, verbatim: true }), 2_500);
      return rows.map((row) => normalizeIp(row.address)).filter((value) => value !== null);
    } catch {
      // An unresolvable protected hostname cannot protect an address; the
      // target validation still applies the static rules and other entries.
      return [];
    }
  }));
  for (const row of results) for (const address of row) addresses.add(address);
  return addresses;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function matchesProtected(address, entries) {
  const normalized = normalizeIp(address);
  if (normalized === null) return false;
  const family = familyOf(normalized);
  for (const entry of entries) {
    if (entry.type === 'ip' && entry.ip === normalized) return true;
    if (entry.type === 'cidr' && entry.family === family) {
      const list = new BlockList();
      list.addSubnet(entry.base, entry.prefix, family === 'ipv4' ? 'ipv4' : 'ipv6');
      if (list.check(normalized, family === 'ipv4' ? 'ipv4' : 'ipv6')) return true;
    }
  }
  return false;
}

/**
 * Resolve a target host, validate every DNS result, and return exactly one
 * vetted IP for the SSH client to connect to (prevents DNS rebinding).
 */
async function resolveTargetHost(hostInput, port, settings) {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new ApiError(400, 'INVALID_PORT', '端口必须是 1-65535 的整数');
  }
  const host = normalizeHostname(hostInput);
  const literalFamily = familyOf(host);
  const entries = (settings.protectedHosts || []).map(parseProtectedEntry);
  if (entries.some((entry) => entry.type === 'hostname' && entry.host === host)) {
    throw new ApiError(400, 'HOST_PROTECTED', '目标主机在受保护主机清单中');
  }
  const protectedAddresses = await resolveProtectedAddresses(entries);

  let addresses;
  if (literalFamily !== null) {
    addresses = [host];
  } else {
    let rows;
    try {
      rows = await withTimeout(dns.lookup(host, { all: true, verbatim: true }), 5_000);
    } catch {
      throw new ApiError(400, 'HOST_RESOLUTION_FAILED', '目标主机名无法解析');
    }
    addresses = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const address = normalizeIp(row.address);
      if (address !== null && !addresses.includes(address)) addresses.push(address);
    }
    if (addresses.length === 0) throw new ApiError(400, 'HOST_RESOLUTION_FAILED', '目标主机名无法解析');
  }

  const localAddresses = localInterfaceAddresses();
  for (const address of addresses) {
    const testLoopback = isAllowedTestLoopback(address, port);
    const forbidden = forbiddenAddressCode(address);
    if (forbidden !== null && !testLoopback) {
      const descriptions = {
        HOST_LOOPBACK: '回环地址',
        HOST_LINK_LOCAL: '链路本地地址',
        HOST_UNSPECIFIED: '未指定地址',
      };
      throw new ApiError(400, forbidden, `目标地址被拒绝：${descriptions[forbidden] || '禁止的地址'}`);
    }
    if (localAddresses.has(address) && !testLoopback) {
      throw new ApiError(400, 'HOST_LOCAL_INTERFACE', '目标地址被拒绝：CloudBox 本机网卡地址');
    }
    if (protectedAddresses.has(address) || matchesProtected(address, entries)) {
      throw new ApiError(400, 'HOST_PROTECTED', '目标地址被拒绝：受保护主机清单');
    }
  }
  return { host, address: addresses[0], addresses, family: familyOf(addresses[0]) };
}

module.exports = {
  familyOf,
  forbiddenAddressCode,
  isLoopback,
  normalizeHostname,
  normalizeIp,
  normalizeProtectedHosts,
  parseProtectedEntry,
  resolveTargetHost,
};
