import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type AddressLookup = (hostname: string) => Promise<ResolvedAddress[]>;

const defaultLookup: AddressLookup = async hostname => {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  return addresses.map(item => ({ address: item.address, family: item.family === 6 ? 6 : 4 }));
};

function ipv4Value(address: string): number {
  return address.split('.').reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

function ipv4InRange(value: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((value & mask) >>> 0) === ((ipv4Value(base) & mask) >>> 0);
}

const BLOCKED_IPV4_RANGES: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function ipv6Value(input: string): bigint | null {
  let address = input.toLowerCase().split('%', 1)[0] ?? '';
  const lastColon = address.lastIndexOf(':');
  const possibleIpv4 = address.slice(lastColon + 1);
  if (isIPv4(possibleIpv4)) {
    const value = ipv4Value(possibleIpv4);
    address = `${address.slice(0, lastColon)}:${((value >>> 16) & 0xffff).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tail = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array.from({ length: missing }, () => '0'), ...tail];
  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function ipv6InRange(value: bigint, base: string, bits: number): boolean {
  const prefix = ipv6Value(base);
  if (prefix === null) return false;
  const remaining = 128n - BigInt(bits);
  const mask = ((1n << 128n) - 1n) ^ ((1n << remaining) - 1n);
  return (value & mask) === (prefix & mask);
}

const BLOCKED_IPV6_RANGES: [string, number][] = [
  ['::', 96], ['100::', 64], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
];

function isBlockedIpv6(address: string): boolean {
  const value = ipv6Value(address);
  if (value === null) return true;
  if ((value >> 32n) === 0xffffn) {
    const mapped = Number(value & 0xffffffffn) >>> 0;
    return BLOCKED_IPV4_RANGES.some(([base, bits]) => ipv4InRange(mapped, base, bits));
  }
  return BLOCKED_IPV6_RANGES.some(([base, bits]) => ipv6InRange(value, base, bits));
}

export function isBlockedAddress(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/g, '');
  if (isIPv4(normalized)) {
    const value = ipv4Value(normalized);
    return BLOCKED_IPV4_RANGES.some(([base, bits]) => ipv4InRange(value, base, bits));
  }
  if (isIPv6(normalized)) return isBlockedIpv6(normalized);
  return true;
}

export async function resolvePublicAddress(
  hostname: string,
  allowPrivateHosts: boolean,
  addressLookup: AddressLookup = defaultLookup,
): Promise<ResolvedAddress> {
  const normalized = hostname.replace(/^\[|\]$/g, '');
  const directFamily = isIPv4(normalized) ? 4 : isIPv6(normalized) ? 6 : 0;
  const addresses = directFamily
    ? [{ address: normalized, family: directFamily as 4 | 6 }]
    : await addressLookup(normalized);
  if (!addresses.length) throw new Error('主机没有可用的 DNS 地址');
  if (!allowPrivateHosts && addresses.some(item => isBlockedAddress(item.address))) {
    throw new Error('不允许访问本机或内网地址');
  }
  const selected = addresses[0];
  if (!selected) throw new Error('主机没有可用的 DNS 地址');
  return selected;
}
