import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { AgentAdapter, AgentEvent } from './types.js';

export type AgentChildProcess = ChildProcessByStdio<Writable, Readable, Readable>;

export interface AgentProcessSpec {
  command: string;
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
}

/**
 * Shared process/NDJSON plumbing for provider-native adapters.
 *
 * Child processes run in their own process group on POSIX so `interrupt()`,
 * `stop()`, and errors tear down the whole tree instead of leaking grandchildren.
 */
export abstract class ProcessAgentAdapter implements AgentAdapter {
  abstract readonly kind: string;
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  protected child: AgentChildProcess | null = null;
  protected started = false;
  protected exited = false;
  protected readonly listeners = new Set<(e: AgentEvent) => void>();

  private resolveExit!: (res: { code: number | null; signal: NodeJS.Signals | null }) => void;

  constructor() {
    this.exit = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  protected abstract spawnSpec(): AgentProcessSpec;

  protected abstract handleStdoutLine(line: string): void;

  protected handleStderrLine(line: string): void {
    this.emit({ kind: 'pty_output', data: { stream: 'stderr', text: line } });
  }

  protected onProcessStarted(): void {}

  protected onProcessExit(
    _code: number | null,
    _signal: NodeJS.Signals | null,
  ): void {}

  abstract sendPrompt(text: string): void;

  start(): void {
    if (this.started || this.exited) return;
    this.started = true;

    const spec = this.spawnSpec();
    let child: AgentChildProcess;
    try {
      child = spawn(spec.command, spec.args ?? [], {
        cwd: spec.cwd,
        env: spec.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
        shell: spec.shell ?? false,
      });
    } catch (err) {
      this.emit({
        kind: 'error',
        data: { message: err instanceof Error ? err.message : String(err) },
      });
      this.finish(null, null);
      return;
    }

    this.child = child;

    pipeLines(child.stdout, (line) => this.handleStdoutLine(line));
    pipeLines(child.stderr, (line) => this.handleStderrLine(line));

    child.on('error', (err) => {
      if (this.exited) return;
      this.emit({ kind: 'error', data: { message: err.message } });
      this.finish(null, null);
    });

    child.on('close', (code, signal) => {
      this.finish(code, signal);
    });

    this.onProcessStarted();
  }

  interrupt(): void {
    if (this.exited || !this.child?.pid) {
      this.finish(null, 'SIGINT');
      return;
    }
    this.killTree('SIGINT');
  }

  stop(): void {
    if (this.exited) return;
    const child = this.child;
    const pid = child?.pid;
    if (!pid) {
      this.finish(null, null);
      return;
    }
    this.killTree('SIGTERM');
    if (process.platform !== 'win32') {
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

  protected emit(event: AgentEvent): void {
    if (this.exited) return;
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  protected writeLine(line: string): boolean {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      stdin.write(line.endsWith('\n') ? line : `${line}\n`);
      return true;
    } catch {
      return false;
    }
  }

  protected writeJson(payload: unknown): boolean {
    return this.writeLine(JSON.stringify(payload));
  }

  protected finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.onProcessExit(code, signal);
    this.resolveExit({ code, signal });
  }

  protected killTree(signal: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (!pid) return;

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
          this.child?.kill();
        } catch {
          // ignore
        }
      }
      return;
    }

    this.killPosixTree(pid, signal);
  }

  protected killPosixTree(pid: number, signal: NodeJS.Signals): void {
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
}

export function pipeLines(stream: Readable, onLine: (line: string) => void): void {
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseJsonRecord(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
