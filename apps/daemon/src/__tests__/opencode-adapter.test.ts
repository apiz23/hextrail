import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenCodeAdapter } from '../adapters/opencode-acp.js';
import type { AgentEvent } from '../adapters/types.js';

function waitForEvent(
  events: AgentEvent[],
  adapter: OpenCodeAdapter,
  predicate: (e: AgentEvent) => boolean,
  timeoutMs = 5_000,
): Promise<AgentEvent> {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise<AgentEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(
        new Error(
          `Timed out waiting for event. Seen so far: ${JSON.stringify(events)}`,
        ),
      );
    }, timeoutMs);
    const unsub = adapter.onEvent((e) => {
      if (predicate(e)) {
        clearTimeout(timer);
        unsub();
        resolve(e);
      }
    });
  });
}

/**
 * Fake OpenCode ACP JSON-RPC 2.0 server script.
 * Controlled via env `FAKE_ACP_MODE` and prompt text commands.
 */
const FAKE_ACP_SERVER_SCRIPT = String.raw`
const readline = require('node:readline');

const mode = process.env.FAKE_ACP_MODE || 'normal';
const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sendNote(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

let serverReqId = 100;
const pendingServerReqs = new Map();

function sendServerReq(method, params) {
  const id = serverReqId++;
  return new Promise((resolve) => {
    pendingServerReqs.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}

if (mode === 'non_json_banner') {
  process.stdout.write('opencode acp booting...\n');
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  // Response to a server-initiated request
  if (msg.id !== undefined && msg.method === undefined && (msg.result !== undefined || msg.error !== undefined)) {
    const resolver = pendingServerReqs.get(msg.id);
    if (resolver) {
      pendingServerReqs.delete(msg.id);
      resolver(msg);
    }
    return;
  }

  // Client notification
  if (msg.id === undefined && typeof msg.method === 'string') {
    if (msg.method === 'session/cancel') {
      // Echo back via a text chunk so test can verify process stayed alive and received cancel
      sendNote('session/update', {
        sessionId: msg.params && msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'CANCELLED:' + (msg.params && msg.params.sessionId) },
          messageId: 'cancel-ack',
        },
      });
    }
    return;
  }

  // Client request
  const { id, method, params } = msg;

  if (method === 'initialize') {
    if (mode === 'init_error') {
      send({ jsonrpc: '2.0', id, error: { code: -32001, message: 'init failed' } });
      return;
    }
    // Emit unknown response & unknown notification to verify adapter ignores them
    send({ jsonrpc: '2.0', id: 999999, result: { ignored: true } });
    sendNote('unknown/notification', { foo: 'bar' });

    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        echoedInitParams: params,
      },
    });
    // Also echo init params via a stdout line only when requested
    if (mode === 'echo_init') {
      sendNote('session/update', {
        sessionId: 'init',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify(params) },
          messageId: 'init-echo',
        },
      });
    }
    return;
  }

  if (method === 'session/load') {
    if (mode === 'load_fail_fallback') {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'session not found' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: params.sessionId,
        modes: { currentModeId: 'code' },
      },
    });
    return;
  }

  if (method === 'session/new') {
    if (mode === 'new_error') {
      send({ jsonrpc: '2.0', id, error: { code: -32003, message: 'session/new failed' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'sess-new-1',
        modes: { currentModeId: 'build', availableModes: [{ id: 'build' }] },
      },
    });
    return;
  }

  if (method === 'session/prompt') {
    const promptText =
      params && Array.isArray(params.prompt) && params.prompt[0] && params.prompt[0].text
        ? params.prompt[0].text
        : '';

    if (promptText === 'trigger_prompt_error') {
      send({ jsonrpc: '2.0', id, error: { code: -32010, message: 'prompt execution error' } });
      return;
    }

    if (promptText === 'basic_updates') {
      // Ignored update kinds
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'plan', entries: [] },
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'current_mode_update', currentModeId: 'build' },
      });
      // Thought chunk
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'thinking...' },
        },
      });
      // Message chunk (object content)
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello ' },
          messageId: 'msg-1',
        },
      });
      // Message chunk (array content)
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: [
            { type: 'text', text: 'world' },
            { type: 'image', data: 'ignored' },
            { type: 'text', text: '!' },
          ],
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (promptText === 'unknown_server_req') {
      const resp = await sendServerReq('fs/read_text_file', { path: '/etc/hosts' });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'SERVER_REQ_RESP:' + JSON.stringify(resp) },
          messageId: 'unknown-req-result',
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (promptText === 'tool_perm_after_update_allow') {
      // 1. Emit tool_call update
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-allow-1',
          title: 'Run shell command',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'ls -la' },
        },
      });
      // 2. Request permission (after short tick or immediately)
      const permResp = await sendServerReq('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tc-allow-1',
          title: 'Run shell command',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'ls -la' },
        },
        options: [
          { optionId: 'opt-allow-always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
        ],
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-allow-1',
          status: 'completed',
          rawOutput: { permResp, stdout: 'file.txt' },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (promptText === 'tool_pre_resolution') {
      // 1. Emit tool_call update FIRST, wait 60ms so client calls resolveToolCall before request_permission arrives
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-pre-1',
          title: 'Write file',
          kind: 'edit',
          status: 'pending',
          rawInput: { path: 'a.txt' },
        },
      });
      await new Promise((r) => setTimeout(r, 60));
      const permResp = await sendServerReq('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tc-pre-1',
          title: 'Write file',
          kind: 'edit',
          status: 'pending',
          rawInput: { path: 'a.txt' },
        },
        options: [
          { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
        ],
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-pre-1',
          status: 'failed',
          content: { permResp, error: 'denied by user' },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (promptText === 'tool_perm_direct_cancelled') {
      // Permission request WITHOUT prior tool_call update and WITHOUT any reject option
      const permResp = await sendServerReq('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tc-cancel-1',
          title: 'Delete file',
          kind: 'delete',
          rawInput: { path: 'secret.txt' },
        },
        options: [
          { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
        ],
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-cancel-1',
          status: 'failed',
          rawOutput: { permResp },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
      return;
    }

    if (promptText === 'tool_perm_empty_options') {
      const permResp = await sendServerReq('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tc-empty-1',
          title: 'Empty options tool',
          rawInput: {},
        },
        options: [],
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-empty-1',
          status: 'completed',
          rawOutput: { permResp },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (promptText === 'legacy_approval') {
      const permResp = await sendServerReq('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tc-legacy-1',
          title: 'Legacy tool',
          kind: 'execute',
          rawInput: { cmd: 'echo hi' },
        },
        options: [
          { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'opt-deny', name: 'Deny', kind: 'reject_always' },
        ],
      });
      sendNote('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-legacy-1',
          status: 'completed',
          rawOutput: { permResp },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    // Default echo prompt
    sendNote('session/update', {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ECHO:' + promptText },
        messageId: 'echo-1',
      },
    });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }

  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } });
});
`;

describe('OpenCodeAdapter (ACP JSON-RPC 2.0)', () => {
  let tmpDir: string;
  let scriptPath: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'hextrail-opencode-acp-'));
    scriptPath = join(tmpDir, 'fake-acp-server.cjs');
    writeFileSync(scriptPath, FAKE_ACP_SERVER_SCRIPT, 'utf8');
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function createAdapter(opts?: {
    mode?: string;
    sessionId?: string;
    cwd?: string;
  }): OpenCodeAdapter {
    return new OpenCodeAdapter({
      command: process.execPath,
      args: [scriptPath],
      cwd: opts?.cwd ?? tmpDir,
      sessionId: opts?.sessionId,
      env: {
        ...process.env,
        FAKE_ACP_MODE: opts?.mode ?? 'normal',
      },
    });
  }

  it('sends initialize params + session/new, queues early prompts, and maps status/message/thought updates', async () => {
    const adapter = createAdapter({ mode: 'echo_init' });
    expect(adapter.kind).toBe('opencode');

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    // Call sendPrompt before start to verify auto-start + queueing until sessionId is ready
    adapter.sendPrompt('basic_updates');

    const initEcho = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'assistant_delta' && e.data.messageId === 'init-echo',
    );
    expect(JSON.parse(String(initEcho.data.text))).toEqual({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });

    const idleAfterInit = await waitForEvent(
      events,
      adapter,
      (e) =>
        e.kind === 'status_change' &&
        e.data.status === 'idle' &&
        e.data.providerSessionId === 'sess-new-1' &&
        e.data.stopReason === undefined,
    );
    expect(idleAfterInit.data.modes).toEqual({
      currentModeId: 'build',
      availableModes: [{ id: 'build' }],
    });

    const idleAfterPrompt = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.stopReason === 'end_turn',
    );
    expect(idleAfterPrompt.data).toEqual({
      status: 'idle',
      providerSessionId: 'sess-new-1',
      stopReason: 'end_turn',
    });

    expect(events).toContainEqual({
      kind: 'status_change',
      data: { status: 'running', providerSessionId: 'sess-new-1' },
    });
    expect(events).toContainEqual({
      kind: 'assistant_delta',
      data: { text: 'thinking...', sessionId: 'sess-new-1', channel: 'thought' },
    });
    expect(events).toContainEqual({
      kind: 'assistant_delta',
      data: { text: 'Hello ', sessionId: 'sess-new-1', messageId: 'msg-1' },
    });
    expect(events).toContainEqual({
      kind: 'assistant_delta',
      data: { text: 'world!', sessionId: 'sess-new-1', messageId: null },
    });

    // Ensure plan/available_commands_update/current_mode_update did not emit unexpected events
    expect(events.filter((e) => e.kind === 'error')).toHaveLength(0);

    adapter.stop();
    await adapter.exit;
  });

  it('loads an existing session when sessionId is provided and falls back to session/new on load error', async () => {
    const adapterLoad = createAdapter({ sessionId: 'existing-sess-42' });
    const loadEvents: AgentEvent[] = [];
    adapterLoad.onEvent((e) => loadEvents.push(e));
    adapterLoad.start();

    const loaded = await waitForEvent(
      loadEvents,
      adapterLoad,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );
    expect(loaded.data.providerSessionId).toBe('existing-sess-42');
    expect(loaded.data.modes).toEqual({ currentModeId: 'code' });
    adapterLoad.stop();
    await adapterLoad.exit;

    // Now test fallback when session/load fails
    const adapterFallback = createAdapter({
      mode: 'load_fail_fallback',
      sessionId: 'missing-sess-99',
    });
    const fallbackEvents: AgentEvent[] = [];
    adapterFallback.onEvent((e) => fallbackEvents.push(e));
    adapterFallback.start();

    const created = await waitForEvent(
      fallbackEvents,
      adapterFallback,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );
    expect(created.data.providerSessionId).toBe('sess-new-1');
    expect(fallbackEvents.filter((e) => e.kind === 'error')).toHaveLength(0);
    adapterFallback.stop();
    await adapterFallback.exit;
  });

  it('handles tool_call update followed by session/request_permission (allow_once), without duplicating tool_call, and emits tool_result', async () => {
    const adapter = createAdapter();
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.sendPrompt('tool_perm_after_update_allow');

    const tcEvent = await waitForEvent(events, adapter, (e) => e.kind === 'tool_call');
    expect(tcEvent.data).toMatchObject({
      tool: 'execute',
      toolName: 'execute',
      input: { command: 'ls -la' },
      toolCallId: 'tc-allow-1',
      title: 'Run shell command',
      kind: 'execute',
      status: 'pending',
    });

    // Give server a tick to send session/request_permission so permission arrives before resolveToolCall
    await new Promise((r) => setTimeout(r, 30));

    adapter.resolveToolCall({
      decision: 'approved',
      tool: 'execute',
      data: { toolCallId: 'tc-allow-1' },
    });

    const resultEvent = await waitForEvent(events, adapter, (e) => e.kind === 'tool_result');
    expect(resultEvent.data.toolCallId).toBe('tc-allow-1');
    expect(resultEvent.data.ok).toBe(true);
    expect(resultEvent.data.status).toBe('completed');
    expect(resultEvent.data.tool).toBe('execute');
    expect(resultEvent.data.toolName).toBe('execute');
    expect(resultEvent.data.output).toEqual({
      permResp: {
        jsonrpc: '2.0',
        id: 100,
        result: { outcome: { outcome: 'selected', optionId: 'opt-allow-once' } },
      },
      stdout: 'file.txt',
    });

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.stopReason === 'end_turn',
    );

    // Must NOT have duplicated tool_call when session/request_permission arrived
    expect(events.filter((e) => e.kind === 'tool_call')).toHaveLength(1);

    adapter.stop();
    await adapter.exit;
  });

  it('handles preResolution when resolveToolCall arrives after tool_call update but before session/request_permission (reject_once)', async () => {
    const adapter = createAdapter();
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => {
      events.push(e);
      // Resolve immediately upon receiving tool_call update (server delays permission request by 60ms)
      if (e.kind === 'tool_call' && e.data.toolCallId === 'tc-pre-1') {
        adapter.resolveToolCall({
          decision: 'deny',
          tool: 'edit',
          data: { toolCallId: 'tc-pre-1' },
        });
      }
    });
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.sendPrompt('tool_pre_resolution');

    const resultEvent = await waitForEvent(events, adapter, (e) => e.kind === 'tool_result');
    expect(resultEvent.data.toolCallId).toBe('tc-pre-1');
    expect(resultEvent.data.ok).toBe(false);
    expect(resultEvent.data.status).toBe('failed');
    expect(resultEvent.data.tool).toBe('edit');
    expect(resultEvent.data.output).toEqual({
      permResp: {
        jsonrpc: '2.0',
        id: 100,
        result: { outcome: { outcome: 'selected', optionId: 'opt-reject-once' } },
      },
      error: 'denied by user',
    });

    expect(events.filter((e) => e.kind === 'tool_call')).toHaveLength(1);

    adapter.stop();
    await adapter.exit;
  });

  it('emits tool_call on direct session/request_permission and responds cancelled when no matching reject/allow option exists', async () => {
    const adapter = createAdapter();
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    // 1. Expired decision with only allow_once option -> outcome: cancelled
    adapter.sendPrompt('tool_perm_direct_cancelled');
    const tcCancel = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.toolCallId === 'tc-cancel-1',
    );
    expect(tcCancel.data).toMatchObject({
      tool: 'delete',
      toolName: 'delete',
      input: { path: 'secret.txt' },
      toolCallId: 'tc-cancel-1',
      title: 'Delete file',
      kind: 'delete',
    });

    adapter.resolveToolCall({
      decision: 'expired',
      tool: 'delete',
      data: { itemId: 'tc-cancel-1' },
    });

    const cancelResult = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_result' && e.data.toolCallId === 'tc-cancel-1',
    );
    expect(cancelResult.data.output).toEqual({
      permResp: {
        jsonrpc: '2.0',
        id: 100,
        result: { outcome: { outcome: 'cancelled' } },
      },
    });

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.stopReason === 'cancelled',
    );

    // 2. Allow decision with empty options -> outcome: cancelled (fail closed)
    adapter.sendPrompt('tool_perm_empty_options');
    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.toolCallId === 'tc-empty-1',
    );
    adapter.resolveToolCall({
      decision: 'allow',
      tool: 'Empty options tool',
    });

    const emptyResult = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_result' && e.data.toolCallId === 'tc-empty-1',
    );
    expect(emptyResult.data.output).toEqual({
      permResp: {
        jsonrpc: '2.0',
        id: 101,
        result: { outcome: { outcome: 'cancelled' } },
      },
    });

    // 3. Legacy JSON approval_resolved sent through sendPrompt
    adapter.sendPrompt('legacy_approval');
    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_call' && e.data.toolCallId === 'tc-legacy-1',
    );
    adapter.sendPrompt(
      JSON.stringify({
        type: 'approval_resolved',
        approvalId: 'appr-1',
        decision: 'approve',
        tool: 'execute',
      }),
    );

    const legacyResult = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'tool_result' && e.data.toolCallId === 'tc-legacy-1',
    );
    expect(legacyResult.data.output).toEqual({
      permResp: {
        jsonrpc: '2.0',
        id: 102,
        result: { outcome: { outcome: 'selected', optionId: 'opt-allow-always' } },
      },
    });

    adapter.stop();
    await adapter.exit;
  });

  it('sends session/cancel notification on interrupt() without killing the process', async () => {
    const adapter = createAdapter();
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.interrupt();

    const ack = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'assistant_delta' && e.data.messageId === 'cancel-ack',
    );
    expect(ack.data.text).toBe('CANCELLED:sess-new-1');

    // Process is still alive and can accept another prompt
    adapter.sendPrompt('still alive');
    const echo = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'assistant_delta' && e.data.text === 'ECHO:still alive',
    );
    expect(echo.data.text).toBe('ECHO:still alive');

    adapter.stop();
    await adapter.exit;
  });

  it('responds -32601 to unknown server requests', async () => {
    const adapter = createAdapter();
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.sendPrompt('unknown_server_req');

    const respEvent = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'assistant_delta' && e.data.messageId === 'unknown-req-result',
    );
    const parsed = JSON.parse(String(respEvent.data.text).replace(/^SERVER_REQ_RESP:/, ''));
    expect(parsed).toEqual({
      jsonrpc: '2.0',
      id: 100,
      error: {
        code: -32601,
        message: 'Method not found: fs/read_text_file',
      },
    });

    adapter.stop();
    await adapter.exit;
  });

  it('emits error events on initialize, session/new, and session/prompt RPC errors without unhandled rejections', async () => {
    // 1. initialize error
    const initErrAdapter = createAdapter({ mode: 'init_error' });
    const initEvents: AgentEvent[] = [];
    initErrAdapter.onEvent((e) => initEvents.push(e));
    initErrAdapter.start();

    const initErr = await waitForEvent(initEvents, initErrAdapter, (e) => e.kind === 'error');
    expect(initErr.data).toMatchObject({
      method: 'initialize',
      code: -32001,
      message: 'init failed',
    });
    initErrAdapter.stop();
    await initErrAdapter.exit;

    // 2. session/new error
    const newErrAdapter = createAdapter({ mode: 'new_error' });
    const newEvents: AgentEvent[] = [];
    newErrAdapter.onEvent((e) => newEvents.push(e));
    newErrAdapter.start();

    const newErr = await waitForEvent(newEvents, newErrAdapter, (e) => e.kind === 'error');
    expect(newErr.data).toMatchObject({
      method: 'session/new',
      code: -32003,
      message: 'session/new failed',
    });
    newErrAdapter.stop();
    await newErrAdapter.exit;

    // 3. session/prompt error
    const promptErrAdapter = createAdapter();
    const promptEvents: AgentEvent[] = [];
    promptErrAdapter.onEvent((e) => promptEvents.push(e));
    promptErrAdapter.start();
    await waitForEvent(
      promptEvents,
      promptErrAdapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    promptErrAdapter.sendPrompt('trigger_prompt_error');
    const promptErr = await waitForEvent(promptEvents, promptErrAdapter, (e) => e.kind === 'error');
    expect(promptErr.data).toMatchObject({
      method: 'session/prompt',
      code: -32010,
      message: 'prompt execution error',
    });
    promptErrAdapter.stop();
    await promptErrAdapter.exit;
  });

  it('falls back to pty_output for non-JSON stdout lines', async () => {
    const adapter = createAdapter({ mode: 'non_json_banner' });
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    adapter.start();

    const banner = await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'pty_output' && e.data.stream === 'stdout',
    );
    expect(banner.data).toEqual({
      stream: 'stdout',
      text: 'opencode acp booting...',
    });

    await waitForEvent(
      events,
      adapter,
      (e) => e.kind === 'status_change' && e.data.status === 'idle',
    );

    adapter.stop();
    await adapter.exit;
  });
});
