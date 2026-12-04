export function recordTiming(label: string, duration: number) {
  if (process.env.CELESTE_PROFILE === '1') {
    const metrics = globalThis as typeof globalThis & {__benchProfile?: [string, number][]};
    const samples = metrics.__benchProfile ??= [];
    if (samples.length < 10000) samples.push([label, duration]);
  }
}
