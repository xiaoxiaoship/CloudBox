import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ServiceAutomation } from '../../src/main/serviceAutomation.ts';

describe('service automation schedule', () => {
  it('does not restart the Web service after a manual stop inside the scheduled window', async () => {
    let running = false;
    let starts = 0;
    let stops = 0;
    const server = {
      getStatus: () => ({ running, port: 8686 }),
      start: async () => {
        starts += 1;
        running = true;
      },
      stop: async () => {
        stops += 1;
        running = false;
      },
    };
    const frp = {
      start: async () => {},
      stop: async () => {},
    };
    const values = new Map<string, unknown>([
      ['server.scheduleEnabled', true],
      // Equal start/end means "always inside the window" for the scheduler.
      ['server.scheduleStart', '00:00'],
      ['server.scheduleEnd', '00:00'],
      ['frp.syncWithServer', false],
      ['ddns.syncWithServer', false],
      ['cacheCleanup.autoEnabled', false],
    ]);
    const automation = new ServiceAutomation({
      server: server as never,
      frp: frp as never,
      settings: { get: (key: string) => values.get(key) },
    });
    automation.dispose();
    const tick = async (): Promise<void> => {
      await (automation as unknown as { tick(): Promise<void> }).tick();
    };

    await tick();
    assert.equal(starts, 1);
    assert.equal(running, true);

    // Simulate the administrator turning online mode off manually.
    running = false;
    await tick();
    assert.equal(starts, 1, 'schedule must not restart the service inside the same window');
    assert.equal(running, false);
    assert.equal(stops, 0);
  });
});
