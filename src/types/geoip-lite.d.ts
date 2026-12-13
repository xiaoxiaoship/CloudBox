declare module 'geoip-lite' {
  interface GeoIpLookup { country?: string; region?: string; city?: string; ll?: [number, number]; }
  export function lookup(ip: string): GeoIpLookup | null;
  const geoip: { lookup: typeof lookup };
  export default geoip;
}

