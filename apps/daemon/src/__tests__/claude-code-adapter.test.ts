import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildClaudeCodeArgs,
  ClaudeCodeAdapter,
} from '../adapters/claude-code.js';
import type { AgentEvent } from '../adapters/types.js';

function waitForEvent(
  events: AgentEvent[],
  adapter: ClaudeCodeAdapter,
  predicate: (e: AgentEvent) => boolean,
  timeoutMs = 5000,
): Promise<AgentEvent> {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for adapter event`));
    }, timeoutMs);

    const off = adapter.onEvent((event) => {
      if (predicate(event)) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

describe('ClaudeCodeAdapter', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'hextrail-claude-adapter-'));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeFakeCli(name: string, source: string): string {
    const scriptPath = path.join(tempDir, `${name}.cjs`);
    writeFileSync(scriptPath, source, 'utf8');
    return scriptPath;
  }

  it('builds default Claude CLI args and supports overrides', () => {
    expect(buildClaudeCodeArgs({})).toEqual([
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'manual',
      '--permission-prompts',
      'host',
    ]);

    expect(
      buildClaudeCodeArgs({
        permissionMode: 'acceptEdits',
        model: 'claude-sonnet-4-5',
        resumeSessionId: 'sess_42',
        extraArgs: ['--max-turns', '5'],
      }),
    ).toEqual([
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'acceptEdits',
      '--permission-prompts',
      'host',
      '--model',
      'claude-sonnet-4-5',
      '--resume',
      'sess_42',
      '--max-turns',
      '5',
    ]);

    expect(
      buildClaudeCodeArgs({
        args: ['fake-cli.cjs', '--flag'],
        extraArgs: ['--extra'],
        model: 'ignored-when-args-override',
      }),
    ).toEqual(['fake-cli.cjs', '--flag', '--extra']);
  });

  it('handles init, user NDJSON input, partial streaming with duplicate suppression, thinking, and success result', async () => {
    const scriptPath = writeFakeCli(
      'stream-and-result',
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

send({
  type: 'system',
  subtype: 'init',
  session_id: 'sess_init_1',
  model: 'claude-sonnet-4-5',
  permissionMode: 'manual',
  cwd: process.cwd(),
});

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  // Echo received user message shape back as plain stdout marker for test assertion
  process.stdout.write('RECEIVED:' + JSON.stringify(msg) + '\\n');

  send({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      delta: { type: 'thinking_delta', thinking: 'Checking repo...' },
    },
  });
  send({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      delta: { type: 'text_delta', text: 'Hello ' },
    },
  });
  send({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      delta: { type: 'text_delta', text: 'world!' },
    },
  });
  // Final assistant message repeats thinking & text and includes tool_use (must not duplicate text or emit tool_call)
  send({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Checking repo...' },
        { type: 'text', text: 'Hello world!' },
        { type: 'tool_use', id: 'toolu_ignored', name: 'Read', input: { file_path: 'README.md' } },
      ],
    },
  });
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'sess_init_1',
    duration_ms: 420,
    duration_api_ms: 350,
    num_turns: 1,
    total_cost_usd: 0.0025,
    result: 'Hello world!',
    usage: { input_tokens: 120, output_tokens: 34 },
  });
  process.exit(0);
});
`,
    );

    const adapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    expect(adapter.kind).toBe('claude_code');

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    // sendPrompt auto-starts the adapter
    adapter.sendPrompt('Explain hextrail');

    const exit = await adapter.exit;
    expect(exit.code).toBe(0);

    // Init status_change
    expect(events).toContainEqual({
      kind: 'status_change',
      data: {
        status: 'running',
        providerSessionId: 'sess_init_1',
        model: 'claude-sonnet-4-5',
        permissionMode: 'manual',
        cwd: expect.any(String),
      },
    });

    // Verified stdin NDJSON user message shape
    const receivedMarker = events.find(
      (e) =>
        e.kind === 'pty_output' &&
        typeof e.data.text === 'string' &&
        e.data.text.startsWith('RECEIVED:'),
    );
    expect(receivedMarker).toBeDefined();
    const sentPayload = JSON.parse(
      (receivedMarker!.data.text as string).slice('RECEIVED:'.length),
    ) as unknown;
    expect(sentPayload).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Explain hextrail' }],
      },
    });

    // Partial deltas emitted once; no duplicate text from assistant or result; no tool_call from tool_use
    const deltas = events.filter((e) => e.kind === 'assistant_delta');
    expect(deltas).toEqual([
      { kind: 'assistant_delta', data: { text: 'Checking repo...', channel: 'thought', partial: true } },
      { kind: 'assistant_delta', data: { text: 'Hello ', partial: true } },
      { kind: 'assistant_delta', data: { text: 'world!', partial: true } },
    ]);
    expect(events.filter((e) => e.kind === 'tool_call')).toHaveLength(0);

    // Result status_change with camelCase metrics & usage
    expect(events).toContainEqual({
      kind: 'status_change',
      data: {
        status: 'idle',
        subtype: 'success',
        providerSessionId: 'sess_init_1',
        durationMs: 420,
        durationApiMs: 350,
        numTurns: 1,
        totalCostUsd: 0.0025,
        usage: { input_tokens: 120, output_tokens: 34 },
      },
    });
  });

  it('emits assistant text when no partials arrived and falls back to result text when no assistant text arrived', async () => {
    const scriptPath = writeFakeCli(
      'no-partials',
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

let turn = 0;
rl.on('line', () => {
  turn += 1;
  if (turn === 1) {
    send({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Quiet thought' },
          { type: 'text', text: 'Direct assistant reply' },
        ],
      },
    });
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Direct assistant reply',
      num_turns: 1,
    });
  } else {
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Result-only fallback reply',
      num_turns: 1,
    });
    process.exit(0);
  }
});
`,
    );

    const adapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    adapter.start();
    adapter.sendPrompt('turn 1');
    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.sendPrompt('turn 2');
    const exit = await adapter.exit;
    expect(exit.code).toBe(0);

    const deltas = events.filter((e) => e.kind === 'assistant_delta');
    expect(deltas).toEqual([
      { kind: 'assistant_delta', data: { text: 'Quiet thought', channel: 'thought' } },
      { kind: 'assistant_delta', data: { text: 'Direct assistant reply' } },
      { kind: 'assistant_delta', data: { text: 'Result-only fallback reply' } },
    ]);
  });

  it('gates can_use_tool control_request via tool_call, writes allow/deny control_response, and maps tool_result', async () => {
    const scriptPath = writeFakeCli(
      'tool-approval',
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

const responses = [];

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'user') {
    send({
      type: 'control_request',
      request_id: 'req_allow_1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'echo ok' },
        tool_use_id: 'toolu_1',
      },
    });
    send({
      type: 'control_request',
      request_id: 'req_deny_2',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'rm -rf /' },
      },
    });
    return;
  }

  if (msg.type === 'control_response') {
    responses.push(msg);
    process.stdout.write('CTRL_RESP:' + JSON.stringify(msg) + '\\n');
    if (responses.length === 2) {
      send({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: 'ok\\n',
              is_error: false,
            },
            {
              type: 'tool_result',
              tool_use_id: 'toolu_2',
              content: [
                { type: 'text', text: 'Permission denied' },
                { type: 'text', text: 'by policy' },
              ],
              is_error: true,
            },
          ],
        },
      });
      send({ type: 'result', subtype: 'success', is_error: false });
      process.exit(0);
    }
  }
});
`,
    );

    const adapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    adapter.start();
    adapter.sendPrompt('run commands');

    const call1 = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.requestId === 'req_allow_1',
    );
    const call2 = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.requestId === 'req_deny_2',
    );

    expect(call1).toEqual({
      kind: 'tool_call',
      data: {
        tool: 'Bash',
        toolName: 'Bash',
        input: { command: 'echo ok' },
        requestId: 'req_allow_1',
        toolUseId: 'toolu_1',
      },
    });
    expect(call2).toEqual({
      kind: 'tool_call',
      data: {
        tool: 'Bash',
        toolName: 'Bash',
        input: { command: 'rm -rf /' },
        requestId: 'req_deny_2',
        toolUseId: null,
      },
    });

    adapter.resolveToolCall({
      decision: 'allow',
      tool: 'Bash',
      input: { command: 'echo ok' },
      data: call1.data,
    });
    adapter.resolveToolCall({
      decision: 'deny',
      tool: 'Bash',
      input: { command: 'rm -rf /' },
      data: call2.data,
      reason: 'Dangerous rm command',
    });
    // Resolving when nothing is pending should be a safe no-op
    adapter.resolveToolCall({
      decision: 'allow',
      tool: 'Bash',
      data: { requestId: 'req_nonexistent' },
    });

    const exit = await adapter.exit;
    expect(exit.code).toBe(0);

    const ctrlResponses = events
      .filter(
        (e) =>
          e.kind === 'pty_output' &&
          typeof e.data.text === 'string' &&
          e.data.text.startsWith('CTRL_RESP:'),
      )
      .map((e) => JSON.parse((e.data.text as string).slice('CTRL_RESP:'.length)) as unknown);

    expect(ctrlResponses).toEqual([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'req_allow_1',
          response: {
            behavior: 'allow',
            updatedInput: { command: 'echo ok' },
          },
        },
      },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'req_deny_2',
          response: {
            behavior: 'deny',
            message: 'Dangerous rm command',
          },
        },
      },
    ]);

    const toolResults = events.filter((e) => e.kind === 'tool_result');
    expect(toolResults).toEqual([
      {
        kind: 'tool_result',
        data: {
          toolUseId: 'toolu_1',
          ok: true,
          output: 'ok\n',
        },
      },
      {
        kind: 'tool_result',
        data: {
          toolUseId: 'toolu_2',
          ok: false,
          output: 'Permission denied\nby policy',
        },
      },
    ]);
  });

  it('supports legacy approval_resolved JSON payloads sent via sendPrompt', async () => {
    const scriptPath = writeFakeCli(
      'legacy-approval',
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

const received = [];

send({
  type: 'control_request',
  request_id: 'req_legacy_1',
  request: {
    subtype: 'can_use_tool',
    tool_name: 'Write',
    input: { file_path: 'a.txt', content: 'first' },
    tool_use_id: 'tu_legacy_1',
  },
});
send({
  type: 'control_request',
  request_id: 'req_legacy_2',
  request: {
    subtype: 'can_use_tool',
    tool_name: 'Bash',
    input: { command: 'pwd' },
    tool_use_id: 'tu_legacy_2',
  },
});

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  received.push(msg);
  process.stdout.write('LEGACY_IN:' + JSON.stringify(msg) + '\\n');
  if (received.length === 2) {
    process.exit(0);
  }
});
`,
    );

    const adapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.requestId === 'req_legacy_2',
    );

    // Without requestId, resolves most recent pending (req_legacy_2)
    adapter.sendPrompt(
      JSON.stringify({
        type: 'approval_resolved',
        decision: 'approve',
        tool: 'Bash',
        input: { command: 'pwd' },
      }),
    );

    // Second legacy payload resolves remaining pending (req_legacy_1) as deny with default message
    adapter.sendPrompt(
      JSON.stringify({
        type: 'approval_resolved',
        decision: 'reject',
        tool: 'Write',
        input: { file_path: 'a.txt', content: 'first' },
      }),
    );

    const exit = await adapter.exit;
    expect(exit.code).toBe(0);

    const frames = events
      .filter(
        (e) =>
          e.kind === 'pty_output' &&
          typeof e.data.text === 'string' &&
          e.data.text.startsWith('LEGACY_IN:'),
      )
      .map((e) => JSON.parse((e.data.text as string).slice('LEGACY_IN:'.length)) as unknown);

    expect(frames).toEqual([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'req_legacy_2',
          response: {
            behavior: 'allow',
            updatedInput: { command: 'pwd' },
          },
        },
      },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'req_legacy_1',
          response: {
            behavior: 'deny',
            message: 'Denied by Hextrail policy',
          },
        },
      },
    ]);
  });

  it('emits error and error status_change on error results, and routes non-JSON stdout/stderr to pty_output', async () => {
    const scriptPath = writeFakeCli(
      'error-and-pty',
      `
process.stdout.write('plain stdout banner\\n');
process.stderr.write('diagnostic stderr line\\n');
process.stdout.write(JSON.stringify({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  result: 'API rate limit hit',
  session_id: 'sess_err',
  duration_ms: 99,
}) + '\\n');
process.stdout.write(JSON.stringify({
  type: 'result',
  subtype: 'error_max_turns',
  is_error: true,
}) + '\\n');
process.exit(0);
`,
    );

    const adapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    const exit = await adapter.exit;
    expect(exit.code).toBe(0);

    expect(events).toContainEqual({
      kind: 'pty_output',
      data: { stream: 'stdout', text: 'plain stdout banner' },
    });
    expect(events).toContainEqual({
      kind: 'pty_output',
      data: { stream: 'stderr', text: 'diagnostic stderr line' },
    });
    expect(events).toContainEqual({
      kind: 'error',
      data: { message: 'API rate limit hit' },
    });
    expect(events).toContainEqual({
      kind: 'status_change',
      data: {
        status: 'error',
        subtype: 'error_during_execution',
        providerSessionId: 'sess_err',
        durationMs: 99,
      },
    });
    expect(events).toContainEqual({
      kind: 'error',
      data: { message: 'error_max_turns' },
    });
    // Error result text should not be duplicated as assistant_delta
    expect(events.filter((e) => e.kind === 'assistant_delta')).toHaveLength(0);
  });

  it('sends interrupt control_request frame on interrupt() and falls back to SIGINT if unresponsive', async () => {
    // 1. Cooperative CLI exits upon receiving interrupt control_request
    const coopScript = writeFakeCli(
      'interrupt-coop',
      `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess_intr' }) + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  process.stdout.write('INTR_FRAME:' + JSON.stringify(msg) + '\\n');
  if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'interrupt') {
    process.exit(0);
  }
});
`,
    );

    const coopAdapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [coopScript],
      cwd: tempDir,
    });
    const coopEvents: AgentEvent[] = [];
    coopAdapter.onEvent((e) => coopEvents.push(e));
    coopAdapter.start();

    await waitForEvent(
      coopEvents,
      coopAdapter,
      (e) => e.kind === 'status_change' && e.data.status === 'running',
    );
    coopAdapter.interrupt();

    const coopExit = await coopAdapter.exit;
    expect(coopExit.code).toBe(0);

    const intrLine = coopEvents.find(
      (e) =>
        e.kind === 'pty_output' &&
        typeof e.data.text === 'string' &&
        e.data.text.startsWith('INTR_FRAME:'),
    );
    expect(intrLine).toBeDefined();
    const intrFrame = JSON.parse(
      (intrLine!.data.text as string).slice('INTR_FRAME:'.length),
    ) as { type: string; request_id: string; request: { subtype: string } };
    expect(intrFrame.type).toBe('control_request');
    expect(intrFrame.request_id).toMatch(/^intr_/);
    expect(intrFrame.request).toEqual({ subtype: 'interrupt' });

    // 2. Stubborn CLI ignores stdin control_request; fallback SIGINT kills it after 500ms
    const stubbornScript = writeFakeCli(
      'interrupt-stubborn',
      `
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess_stubborn' }) + '\\n');
process.stdin.resume();
setInterval(() => {}, 10_000);
`,
    );

    const stubbornAdapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [stubbornScript],
      cwd: tempDir,
    });
    const stubbornEvents: AgentEvent[] = [];
    stubbornAdapter.onEvent((e) => stubbornEvents.push(e));
    stubbornAdapter.start();

    await waitForEvent(
      stubbornEvents,
      stubbornAdapter,
      (e) => e.kind === 'status_change' && e.data.status === 'running',
    );
    stubbornAdapter.interrupt();

    const stubbornExit = await stubbornAdapter.exit;
    expect(stubbornExit.signal === 'SIGINT' || stubbornExit.code !== 0).toBe(true);
  });

  it('reports spawn errors and propagates non-zero exit codes', async () => {
    const missingAdapter = new ClaudeCodeAdapter({
      command: path.join(tempDir, 'definitely-missing-claude-binary'),
      args: [],
      cwd: tempDir,
    });
    const missingEvents: AgentEvent[] = [];
    missingAdapter.onEvent((e) => missingEvents.push(e));
    missingAdapter.start();

    const missingExit = await missingAdapter.exit;
    expect(missingExit).toEqual({ code: null, signal: null });
    expect(missingEvents.some((e) => e.kind === 'error')).toBe(true);

    const failScript = writeFakeCli('nonzero-exit', 'process.exit(42);\n');
    const failAdapter = new ClaudeCodeAdapter({
      command: process.execPath,
      args: [failScript],
      cwd: tempDir,
    });
    failAdapter.start();
    const failExit = await failAdapter.exit;
    expect(failExit.code).toBe(42);
  });
});
