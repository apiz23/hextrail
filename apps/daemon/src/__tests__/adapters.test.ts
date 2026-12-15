import { describe, expect, it } from 'vitest';
import { ShellAdapter } from '../adapters/shell.js';
import type { AgentEvent } from '../adapters/types.js';

describe('ShellAdapter', () => {
  it('parses NDJSON events from stdout, maps non-JSON to pty_output, and forwards stdin', async () => {
    const script = [
      "const rl = require('readline').createInterface({ input: process.stdin });",
      "console.log('booting shell');",
      "console.error('warn line');",
      "rl.on('line', (line) => {",
      "  if (line === 'ping') {",
      "    console.log(JSON.stringify({ kind: 'assistant_delta', data: { text: 'pong' } }));",
      '    process.exit(0);',
      '  }',
      '});',
    ].join('\n');

    const adapter = new ShellAdapter({
      command: process.execPath,
      args: ['-e', script],
      cwd: process.cwd(),
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();
    adapter.sendPrompt('ping');

    const exit = await adapter.exit;
    expect(exit.code).toBe(0);
    expect(events).toContainEqual({
      kind: 'pty_output',
      data: { stream: 'stdout', text: 'booting shell' },
    });
    expect(events).toContainEqual({
      kind: 'pty_output',
      data: { stream: 'stderr', text: 'warn line' },
    });
    expect(events).toContainEqual({
      kind: 'assistant_delta',
      data: { text: 'pong' },
    });
  });

  it('kills process tree on interrupt()', async () => {
    const script = [
      "const { spawn } = require('child_process');",
      "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "console.log(JSON.stringify({ kind: 'assistant_delta', data: { text: 'ready' } }));",
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const adapter = new ShellAdapter({
      command: process.execPath,
      args: ['-e', script],
      cwd: process.cwd(),
    });

    let ready = false;
    await new Promise<void>((resolve) => {
      adapter.onEvent((e) => {
        if (e.kind === 'assistant_delta' && !ready) {
          ready = true;
          resolve();
        }
      });
      adapter.start();
    });

    adapter.interrupt();
    const exit = await adapter.exit;
    expect(exit.code !== 0 || exit.signal !== null).toBe(true);
  });
});
