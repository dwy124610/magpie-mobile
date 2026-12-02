import type { MagpieHost } from '../hostContract';
import type { HostOptions } from './access';
import { createCollector } from './collector';
import { createExecutor } from './executor';

export const createMagpieHost = (options: HostOptions): MagpieHost => ({ ...createCollector(options), ...createExecutor(options) });
