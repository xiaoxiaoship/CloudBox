import os from 'node:os';

export interface DeviceHardwareInfo {
  hostname: string;
  osType: string;
  osRelease: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  memoryTotalBytes: number;
}

/** Identify the physical machine behind a local resource alert. */
export function getDeviceHardwareInfo(): DeviceHardwareInfo {
  const cpus = os.cpus();
  const model = cpus[0]?.model?.trim();
  return {
    hostname: os.hostname(),
    osType: os.type(),
    osRelease: os.release(),
    arch: os.arch(),
    cpuModel: model && model !== '' ? model : 'Unknown processor',
    cpuCores: cpus.length,
    memoryTotalBytes: os.totalmem(),
  };
}
