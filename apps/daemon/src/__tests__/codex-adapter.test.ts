import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodexAdapter } from '../adapters/codex.js';
import type { AgentEvent } from '../adapters/types.js';

function createFakeServerScript(dir: string, body: string): string {
  const scriptPath = join(dir, 'fake-codex-app-server.mjs');
  const source = [
    "import readline from 'node:readline';",
    'const rl = readline.createInterface({ input: process.stdin });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    body,
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (typeof onMessage === "function") onMessage(msg);',
    '});',
  ].join('\n');
  writeFileSync(scriptPath, source, 'utf8');
  return scriptPath;
}

async function waitForEvent(
  events: AgentEvent[],
  predicate: (event: AgentEvent) => boolean,
  timeoutMs = 3000,
): Promise<AgentEvent> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    `Timed out waiting for event. Received: ${JSON.stringify(events)}`,
  );
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

describe('CodexAdapter', () => {
  let tempDir: string;
  const activeAdapters: CodexAdapter[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'codex-adapter-test-'));
  });

  afterEach(async () => {
    for (const adapter of activeAdapters.splice(0)) {
      adapter.stop();
      await adapter.exit;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('sends initialize and thread/start with configured params and emits idle status_change', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      const seen = [];
      function onMessage(msg) {
        seen.push(msg);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-fake' } });
        } else if (msg.method === 'thread/start') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              thread: { id: 'thr_123' },
              model: 'gpt-5-codex',
              seenInit: seen[0],
              seenThreadStart: msg,
            },
          });
          send({ method: 'thread/started', params: { thread: { id: 'thr_123' } } });
          // Echo captured requests as notification so test can inspect exact payloads
          send({
            method: 'item/agentMessage/delta',
            params: {
              threadId: 'thr_123',
              turnId: 't0',
              itemId: 'inspect',
              delta: JSON.stringify(seen),
            },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
      model: 'gpt-5-codex',
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    const statusEvent = await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );
    expect(statusEvent.data).toEqual({
      status: 'idle',
      providerSessionId: 'thr_123',
      model: 'gpt-5-codex',
    });

    const inspectEvent = await waitForEvent(
      events,
      (e) => e.kind === 'assistant_delta' && e.data.itemId === 'inspect',
    );
    const received = JSON.parse(String(inspectEvent.data.text)) as Array<{
      id: number;
      method: string;
      params: Record<string, unknown>;
    }>;
    expect(received[0]).toMatchObject({
      method: 'initialize',
      params: {
        clientInfo: { name: 'hextrail-agentd', title: 'Hextrail', version: '0.1.0' },
        capabilities: null,
      },
    });
    expect(received[1]).toMatchObject({
      method: 'thread/start',
      params: {
        cwd: tempDir,
        model: 'gpt-5-codex',
        approvalPolicy: 'on-request',
        sandbox: 'read-only',
      },
    });
  });

  it('queues prompts until thread/start completes and flushes queued prompts sequentially after turn/completed', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      const turnStarts = [];
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          setTimeout(() => {
            send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-fake' } });
          }, 30);
        } else if (msg.method === 'thread/start') {
          setTimeout(() => {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              result: { thread: { id: 'thr_q' }, model: 'o3' },
            });
          }, 30);
        } else if (msg.method === 'turn/start') {
          turnStarts.push(msg.params);
          const turnId = 'turn_' + turnStarts.length;
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } });
          send({
            method: 'item/agentMessage/delta',
            params: {
              threadId: 'thr_q',
              turnId,
              itemId: 'msg_' + turnStarts.length,
              delta: JSON.stringify(msg.params),
            },
          });
          setTimeout(() => {
            send({
              method: 'turn/completed',
              params: {
                threadId: 'thr_q',
                turn: { id: turnId, status: 'completed', durationMs: 25 },
              },
            });
          }, 25);
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    // Auto-starts on sendPrompt and queues both prompts until ready + turn completion
    adapter.sendPrompt('first prompt');
    adapter.sendPrompt('second prompt');

    await waitForCondition(
      () =>
        events.filter(
          (e) => e.kind === 'status_change' && e.data.statusDetail === 'completed',
        ).length === 2,
    );

    const deltas = events.filter((e) => e.kind === 'assistant_delta');
    expect(deltas).toHaveLength(2);
    expect(JSON.parse(String(deltas[0]?.data.text))).toEqual({
      threadId: 'thr_q',
      input: [{ type: 'text', text: 'first prompt', text_elements: [] }],
    });
    expect(JSON.parse(String(deltas[1]?.data.text))).toEqual({
      threadId: 'thr_q',
      input: [{ type: 'text', text: 'second prompt', text_elements: [] }],
    });
  });

  it('handles agentMessage deltas and fallback item/completed text only when no deltas were seen', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_msg' } } });
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_1' } } });
          // Streamed item: delta followed by completed -> completed must not duplicate
          send({
            method: 'item/agentMessage/delta',
            params: { threadId: 'thr_msg', turnId: 'turn_1', itemId: 'am_1', delta: 'hello ' },
          });
          send({
            method: 'item/agentMessage/delta',
            params: { threadId: 'thr_msg', turnId: 'turn_1', itemId: 'am_1', delta: 'world' },
          });
          send({
            method: 'item/completed',
            params: {
              threadId: 'thr_msg',
              turnId: 'turn_1',
              item: { type: 'agentMessage', id: 'am_1', text: 'hello world' },
            },
          });
          // Non-streamed item: completed without prior deltas -> fallback final delta
          send({
            method: 'item/completed',
            params: {
              threadId: 'thr_msg',
              turnId: 'turn_1',
              item: { type: 'agentMessage', id: 'am_2', text: 'fallback text' },
            },
          });
          send({
            method: 'turn/completed',
            params: { threadId: 'thr_msg', turn: { id: 'turn_1', status: 'completed', durationMs: 10 } },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.sendPrompt('hi');

    await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.statusDetail === 'completed',
    );

    const deltas = events.filter((e) => e.kind === 'assistant_delta');
    expect(deltas).toEqual([
      {
        kind: 'assistant_delta',
        data: { text: 'hello ', itemId: 'am_1', turnId: 'turn_1', partial: true },
      },
      {
        kind: 'assistant_delta',
        data: { text: 'world', itemId: 'am_1', turnId: 'turn_1', partial: true },
      },
      {
        kind: 'assistant_delta',
        data: { text: 'fallback text', itemId: 'am_2', final: true },
      },
    ]);
  });

  it('maps item/started and item/completed for commandExecution, fileChange, mcpToolCall, dynamicToolCall, and webSearch', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_tools' } } });
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_t' } } });

          const items = [
            { type: 'commandExecution', id: 'c1', command: 'ls -la', cwd: '/repo', status: 'inProgress' },
            { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', kind: 'update', diff: '+x' }], status: 'inProgress' },
            { type: 'mcpToolCall', id: 'm1', tool: 'github_issue', arguments: { id: 42 }, status: 'inProgress' },
            { type: 'dynamicToolCall', id: 'd1', tool: 'custom_lookup', arguments: { q: 'abc' }, status: 'inProgress' },
            { type: 'webSearch', id: 'w1', query: 'hextrail docs' },
          ];
          for (const item of items) {
            send({ method: 'item/started', params: { item } });
          }

          send({
            method: 'item/completed',
            params: {
              item: { type: 'commandExecution', id: 'c1', command: 'ls -la', cwd: '/repo', status: 'completed', aggregatedOutput: 'file.txt', exitCode: 0 },
            },
          });
          send({
            method: 'item/completed',
            params: {
              item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', kind: 'update', diff: '+x' }], status: 'declined' },
            },
          });
          send({
            method: 'item/completed',
            params: {
              item: { type: 'mcpToolCall', id: 'm1', tool: 'github_issue', arguments: { id: 42 }, status: 'failed', error: { message: 'not found' } },
            },
          });
          send({
            method: 'item/completed',
            params: {
              item: { type: 'dynamicToolCall', id: 'd1', tool: 'custom_lookup', arguments: { q: 'abc' }, status: 'completed', content: 'found' },
            },
          });
          send({
            method: 'item/completed',
            params: {
              item: { type: 'webSearch', id: 'w1', query: 'hextrail docs', rawOutput: { hits: 3 } },
            },
          });

          send({
            method: 'turn/completed',
            params: { turn: { id: 'turn_t', status: 'completed', durationMs: 50 } },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.sendPrompt('run tools');

    await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.statusDetail === 'completed',
    );

    const toolCalls = events.filter((e) => e.kind === 'tool_call');
    expect(toolCalls).toEqual([
      {
        kind: 'tool_call',
        data: {
          tool: 'bash',
          toolName: 'bash',
          input: { command: 'ls -la', cwd: '/repo' },
          itemId: 'c1',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'apply_patch',
          toolName: 'apply_patch',
          input: { changes: [{ path: 'a.ts', kind: 'update', diff: '+x' }] },
          itemId: 'f1',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'github_issue',
          toolName: 'github_issue',
          input: { id: 42 },
          itemId: 'm1',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'custom_lookup',
          toolName: 'custom_lookup',
          input: { q: 'abc' },
          itemId: 'd1',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'web_search',
          toolName: 'web_search',
          input: 'hextrail docs',
          itemId: 'w1',
        },
      },
    ]);

    const toolResults = events.filter((e) => e.kind === 'tool_result');
    expect(toolResults).toEqual([
      {
        kind: 'tool_result',
        data: { tool: 'bash', itemId: 'c1', ok: true, output: 'file.txt', exitCode: 0 },
      },
      {
        kind: 'tool_result',
        data: { tool: 'apply_patch', itemId: 'f1', ok: false, output: null, exitCode: null },
      },
      {
        kind: 'tool_result',
        data: {
          tool: 'github_issue',
          itemId: 'm1',
          ok: false,
          output: { message: 'not found' },
          exitCode: null,
        },
      },
      {
        kind: 'tool_result',
        data: { tool: 'custom_lookup', itemId: 'd1', ok: true, output: 'found', exitCode: null },
      },
      {
        kind: 'tool_result',
        data: { tool: 'web_search', itemId: 'w1', ok: true, output: { hits: 3 }, exitCode: null },
      },
    ]);
  });

  it('handles commandExecution and fileChange server approval requests, deduplicates gated item/started, and responds via resolveToolCall', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      const approvalResponses = [];
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_appr' } } });
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_a' } } });
          // 1. commandExecution approval request
          send({
            jsonrpc: '2.0',
            id: 101,
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: 'thr_appr',
              turnId: 'turn_a',
              itemId: 'cmd_gated',
              command: 'rm -rf /tmp/x',
              cwd: '/repo',
              reason: 'cleanup',
            },
          });
          // Gated item/started should be skipped as duplicate
          send({
            method: 'item/started',
            params: {
              item: { type: 'commandExecution', id: 'cmd_gated', command: 'rm -rf /tmp/x', cwd: '/repo' },
            },
          });
          // 2. fileChange approval request
          send({
            jsonrpc: '2.0',
            id: 'req-fc-2',
            method: 'item/fileChange/requestApproval',
            params: {
              threadId: 'thr_appr',
              turnId: 'turn_a',
              itemId: 'fc_gated',
              changes: [{ path: 'README.md' }],
              reason: 'update docs',
            },
          });
          // 3. legacy execCommandApproval + applyPatchApproval
          send({
            jsonrpc: '2.0',
            id: 103,
            method: 'execCommandApproval',
            params: {
              callId: 'legacy_exec_1',
              command: ['git', 'status'],
              cwd: '/repo',
              reason: 'inspect',
            },
          });
          send({
            jsonrpc: '2.0',
            id: 104,
            method: 'applyPatchApproval',
            params: {
              callId: 'legacy_patch_1',
              fileChanges: { 'a.ts': { type: 'update' } },
              reason: 'patch',
            },
          });
        } else if (msg.id !== undefined && !msg.method) {
          approvalResponses.push(msg);
          if (approvalResponses.length === 4) {
            send({
              method: 'item/agentMessage/delta',
              params: {
                threadId: 'thr_appr',
                turnId: 'turn_a',
                itemId: 'resp_dump',
                delta: JSON.stringify(approvalResponses),
              },
            });
            send({
              method: 'turn/completed',
              params: { turn: { id: 'turn_a', status: 'completed', durationMs: 40 } },
            });
          }
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.sendPrompt('do risky things');

    await waitForCondition(
      () => events.filter((e) => e.kind === 'tool_call').length === 4,
    );

    const toolCalls = events.filter((e) => e.kind === 'tool_call');
    expect(toolCalls).toEqual([
      {
        kind: 'tool_call',
        data: {
          tool: 'bash',
          toolName: 'bash',
          input: { command: 'rm -rf /tmp/x', cwd: '/repo', reason: 'cleanup' },
          itemId: 'cmd_gated',
          approvalRequestId: '101',
          requestKind: 'item/commandExecution/requestApproval',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'apply_patch',
          toolName: 'apply_patch',
          input: { changes: [{ path: 'README.md' }], reason: 'update docs' },
          itemId: 'fc_gated',
          approvalRequestId: 'req-fc-2',
          requestKind: 'item/fileChange/requestApproval',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'bash',
          toolName: 'bash',
          input: { command: 'git status', cwd: '/repo', reason: 'inspect' },
          itemId: 'legacy_exec_1',
          approvalRequestId: '103',
          requestKind: 'execCommandApproval',
        },
      },
      {
        kind: 'tool_call',
        data: {
          tool: 'apply_patch',
          toolName: 'apply_patch',
          input: { changes: { 'a.ts': { type: 'update' } }, reason: 'patch' },
          itemId: 'legacy_patch_1',
          approvalRequestId: '104',
          requestKind: 'applyPatchApproval',
        },
      },
    ]);

    // Unknown id is a no-op
    adapter.resolveToolCall({
      decision: 'allow',
      tool: 'bash',
      data: { approvalRequestId: 'unknown-999' },
    });

    // 1. Resolve by approvalRequestId (allow -> accept)
    adapter.resolveToolCall({
      decision: 'allow',
      tool: 'bash',
      data: { approvalRequestId: '101' },
    });

    // 2. Resolve by itemId (deny -> decline)
    adapter.resolveToolCall({
      decision: 'deny',
      tool: 'apply_patch',
      data: { itemId: 'fc_gated' },
    });

    // 3. Resolve via legacy JSON sendPrompt fallback with most-recent (104)
    adapter.sendPrompt(
      JSON.stringify({
        type: 'approval_resolved',
        decision: 'approve',
        tool: 'apply_patch',
        data: { approvalRequestId: '104' },
      }),
    );

    // 4. Resolve remaining pending (103) via most-recent fallback (no ids)
    adapter.resolveToolCall({
      decision: 'rejected',
      tool: 'bash',
    });

    await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.statusDetail === 'completed',
    );

    const dumpEvent = await waitForEvent(
      events,
      (e) => e.kind === 'assistant_delta' && e.data.itemId === 'resp_dump',
    );
    expect(JSON.parse(String(dumpEvent.data.text))).toEqual([
      { jsonrpc: '2.0', id: 101, result: { decision: 'accept' } },
      { jsonrpc: '2.0', id: 'req-fc-2', result: { decision: 'decline' } },
      { jsonrpc: '2.0', id: 104, result: { decision: 'accept' } },
      { jsonrpc: '2.0', id: 103, result: { decision: 'decline' } },
    ]);
  });

  it('maps turn/completed statuses, attaches tokenUsage, emits failed turn errors and error notifications', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      let turnNum = 0;
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_status' } } });
        } else if (msg.method === 'turn/start') {
          turnNum++;
          if (turnNum === 1) {
            send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 't_fail' } } });
            send({
              method: 'thread/tokenUsage/updated',
              params: {
                threadId: 'thr_status',
                turnId: 't_fail',
                tokenUsage: { total: { inputTokens: 10, outputTokens: 5 } },
              },
            });
            send({
              method: 'error',
              params: { message: 'transient warning' },
            });
            send({
              method: 'turn/completed',
              params: {
                turn: {
                  id: 't_fail',
                  status: 'failed',
                  durationMs: 120,
                  error: { message: 'model quota exceeded' },
                },
              },
            });
          } else {
            send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 't_int' } } });
            send({
              method: 'turn/completed',
              params: {
                turn: { id: 't_int', status: 'interrupted', durationMs: 30 },
              },
            });
          }
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.sendPrompt('turn 1');

    await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.turnId === 't_fail' && e.data.status === 'error',
    );

    // Ensure tokenUsage was cleared after first turn before second turn completes without tokenUsage
    adapter.sendPrompt('turn 2');
    await waitForEvent(
      events,
      (e) =>
        e.kind === 'status_change' &&
        e.data.turnId === 't_int' &&
        e.data.status === 'interrupted',
    );

    const failStatus = events.find(
      (e) => e.kind === 'status_change' && e.data.turnId === 't_fail' && e.data.status === 'error',
    );
    expect(failStatus?.data).toEqual({
      status: 'error',
      turnId: 't_fail',
      providerSessionId: 'thr_status',
      statusDetail: 'failed',
      durationMs: 120,
      tokenUsage: { total: { inputTokens: 10, outputTokens: 5 } },
    });

    const intStatus = events.find(
      (e) =>
        e.kind === 'status_change' &&
        e.data.turnId === 't_int' &&
        e.data.status === 'interrupted',
    );
    expect(intStatus?.data).toEqual({
      status: 'interrupted',
      turnId: 't_int',
      providerSessionId: 'thr_status',
      statusDetail: 'interrupted',
      durationMs: 30,
    });
    expect('tokenUsage' in (intStatus?.data ?? {})).toBe(false);

    const errorEvents = events.filter((e) => e.kind === 'error');
    expect(errorEvents).toEqual([
      { kind: 'error', data: { message: 'transient warning' } },
      { kind: 'error', data: { message: 'model quota exceeded', turnId: 't_fail' } },
    ]);
  });

  it('sends turn/interrupt without killing process when a turn is active, keeping session usable', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_int' } } });
        } else if (msg.method === 'turn/start') {
          const text = msg.params.input[0].text;
          const turnId = text === 'long task' ? 'turn_active' : 'turn_followup';
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } });
          send({ method: 'turn/started', params: { threadId: 'thr_int', turn: { id: turnId } } });
          if (turnId === 'turn_followup') {
            send({
              method: 'item/agentMessage/delta',
              params: { threadId: 'thr_int', turnId, itemId: 'ok_after', delta: 'still alive' },
            });
            send({
              method: 'turn/completed',
              params: { turn: { id: turnId, status: 'completed', durationMs: 5 } },
            });
          }
        } else if (msg.method === 'turn/interrupt') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
          send({
            method: 'turn/completed',
            params: {
              turn: { id: msg.params.turnId, status: 'interrupted', durationMs: 12 },
            },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.sendPrompt('long task');

    await waitForEvent(
      events,
      (e) =>
        e.kind === 'status_change' &&
        e.data.status === 'running' &&
        e.data.turnId === 'turn_active',
    );

    adapter.interrupt();

    await waitForEvent(
      events,
      (e) =>
        e.kind === 'status_change' &&
        e.data.status === 'interrupted' &&
        e.data.turnId === 'turn_active',
    );

    // Session remains alive and accepts another prompt
    adapter.sendPrompt('follow up');
    const afterDelta = await waitForEvent(
      events,
      (e) => e.kind === 'assistant_delta' && e.data.text === 'still alive',
    );
    expect(afterDelta.data.turnId).toBe('turn_followup');
  });

  it('responds with -32601 Method not found to unknown server requests and falls back to pty_output for non-JSON stdout', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      console.log('plain boot banner');
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_unk' } } });
          send({ jsonrpc: '2.0', id: 555, method: 'unsupported/serverMethod', params: { foo: 1 } });
        } else if (msg.id === 555 && msg.error) {
          send({
            method: 'item/agentMessage/delta',
            params: {
              threadId: 'thr_unk',
              turnId: 't0',
              itemId: 'err_echo',
              delta: JSON.stringify(msg),
            },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    const ptyEvent = await waitForEvent(events, (e) => e.kind === 'pty_output');
    expect(ptyEvent).toEqual({
      kind: 'pty_output',
      data: { stream: 'stdout', text: 'plain boot banner' },
    });

    const echoEvent = await waitForEvent(
      events,
      (e) => e.kind === 'assistant_delta' && e.data.itemId === 'err_echo',
    );
    expect(JSON.parse(String(echoEvent.data.text))).toEqual({
      jsonrpc: '2.0',
      id: 555,
      error: { code: -32601, message: 'Method not found' },
    });
  });

  it('emits an error event with method and message when a JSON-RPC request fails', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32001, message: 'invalid workspace' },
          });
        }
      }
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    const errEvent = await waitForEvent(events, (e) => e.kind === 'error');
    expect(errEvent.data.method).toBe('thread/start');
    expect(String(errEvent.data.message)).toContain('thread/start');
    expect(String(errEvent.data.message)).toContain('invalid workspace');
  });

  it('kills the process on interrupt() when no turn is active', async () => {
    const scriptPath = createFakeServerScript(
      tempDir,
      `
      function onMessage(msg) {
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_idle_kill' } } });
        }
      }
      setInterval(() => {}, 1000);
      `,
    );

    const adapter = new CodexAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: tempDir,
    });
    activeAdapters.push(adapter);

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.interrupt();
    const exit = await adapter.exit;
    expect(exit.code !== 0 || exit.signal !== null).toBe(true);
  });
});
