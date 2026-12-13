import { localClock, type Config } from './contracts.js';

export function scheduleStatus(config: Config, now: Date) {
  const { day, time } = localClock(now, config.timezone);
  if (!config.enabled) return { day, mode: 'disabled' } as const;
  if (!config.scheduledAt) return { day, mode: 'manual' } as const;
  const at = config.scheduledAt > config.cutoff ? config.scheduledAt : config.cutoff;
  return { day, at, mode: time < at ? 'waiting' : 'due' } as const;
}
