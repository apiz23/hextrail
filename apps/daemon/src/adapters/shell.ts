import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { EVENT_KINDS, type EventKind } from '@hextrail/protocol';
import type { AgentAdapter, AgentEvent } from './types.js';

const VALID_EVENT_KINDS = new Set<string>(EVENT_KINDS);

export interface ShellAdapterOptions {
  kind?: string;
  command: string;
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
}

type ChildStdio = ChildProcessByStdio<Writable, Readable, Readable>;

/**
 * Spawns a child process and adapts newline-delimited JSON on stdout to
 * `AgentEvent`s. Non-JSON lines and stderr lines map to `pty_output`.
 * Kills the full process tree on `interrupt()` / `stop()`.
 */
export class ShellAdapter implements AgentAdapter {
  readonly kind: string;
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  private readonly options: ShellAdapterOptions;
  private readonly listeners = new Set<(e: AgentEvent) => void>();
  private child: ChildStdio | null = null;
  private started = false;
  private exited = false;
  private resolveExit!: (res: { code: number | null; signal: NodeJS.Signals | null }) => void;

  constructor(options: ShellAdapterOptions) {
    this.kind = options.kind ?? 'shell';
    this.options = options;
    this.exit = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    const child = spawn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: this.options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell: this.options.shell ?? false,
    });
    this.child = child;

    this.pipeLines(child.stdout, (line) => {
      const parsed = parseJsonEvent(line);
      if (parsed) {
        this.emit(parsed);
      } else {
        this.emit({ kind: 'pty_output', data: { stream: 'stdout', text: line } });
      }
    });

    this.pipeLines(child.stderr, (line) => {
      this.emit({ kind: 'pty_output', data: { stream: 'stderr', text: line } });
    });

    child.on('error', (err) => {
      this.emit({ kind: 'error', data: { message: err.message } });
      this.finishExit(null, null);
    });

    child.on('close', (code, signal) => {
      this.finishExit(code, signal);
    });
  }

  sendPrompt(text: string): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return;
    const line = text.endsWith('\n') ? text : `${text}\n`;
    stdin.write(line);
  }

  interrupt(): void {
    this.killTree('SIGINT');
  }

  stop(): void {
    this.killTree('SIGTERM');
    if (process.platform !== 'win32' && this.child?.pid && !this.exited) {
      const pid = this.child.pid;
      const timer = setTimeout(() => {
        if (!this.exited) {
          this.killPosixTree(pid, 'SIGKILL');
        }
      }, 500);
      timer.unref();
    }
  }

  onEvent(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private finishExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.resolveExit({ code, signal });
  }

  private killTree(signal: NodeJS.Signals): void {
    if (this.exited || !this.child?.pid) {
      this.finishExit(null, signal);
      return;
    }
    const pid = this.child.pid;
    if (process.platform === 'win32') {
      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('error', () => {
          try {
            this.child?.kill();
          } catch {
            // ignore
          }
        });
      } catch {
        try {
          this.child.kill();
        } catch {
          // ignore
        }
      }
      return;
    }

    this.killPosixTree(pid, signal);
  }

  private killPosixTree(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        this.child?.kill(signal);
      } catch {
        // already exited
      }
    }
  }

  private pipeLines(stream: Readable, onLine: (line: string) => void): void {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) {
          onLine(line);
        }
      }
    });
    stream.on('end', () => {
      const trailing = buffer.replace(/\r$/, '');
      if (trailing.length > 0) {
        onLine(trailing);
      }
      buffer = '';
    });
  }
}

function parseJsonEvent(line: string): AgentEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isRecord(parsed)) return null;
    if (typeof parsed.kind !== 'string' || !VALID_EVENT_KINDS.has(parsed.kind)) return null;
    const data = isRecord(parsed.data) ? parsed.data : {};
    return { kind: parsed.kind as EventKind, data };
  } catch {
    return null;
  }
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}
