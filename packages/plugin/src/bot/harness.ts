import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { HostError } from '../hostContract';
import { modelSafeText } from './tools';

const wireId = z.string().min(1).max(100);
const frameSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('model'), id: wireId, body: z.record(z.string(), z.unknown()), attachmentIndex: z.number().int().nonnegative().optional() }),
  z.strictObject({ kind: z.literal('tool'), id: wireId, name: z.string().max(80), input: z.unknown(), child: z.boolean() }),
  z.strictObject({ kind: z.literal('plan'), input: z.unknown() }),
  z.strictObject({ kind: z.literal('delegate'), name: z.string().max(80) }),
  z.strictObject({ kind: z.literal('thinking'), text: z.string().max(16_000) }),
  z.strictObject({ kind: z.literal('preamble') }),
  z.strictObject({ kind: z.literal('text'), text: z.string().max(16_000) }),
  z.strictObject({ kind: z.literal('done') }),
  z.strictObject({ kind: z.literal('failed') }),
]);

type Tool = { name: string; description: string; schema: unknown; read: boolean };
export type HarnessInput = {
  id: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  text: string;
  tools: Tool[];
  readOnly: boolean;
  hasAttachments?: true;
};
export type HarnessCallbacks = {
  signal: AbortSignal;
  model(body: object, chunk: (frame: unknown) => void, attachmentIndex?: number): Promise<void>;
  tool(name: string, input: unknown, child: boolean): Promise<unknown>;
  plan(input: unknown): void;
  delegate(name: string): void;
  thinking?(text: string): void;
  preamble?(): void;
  text(text: string): void;
};
export type Harness = (input: HarnessInput, callbacks: HarnessCallbacks) => Promise<void>;

export function harnessPaths() {
  const root = resolve(import.meta.dir, '../../harness');
  const packaged = join(root, 'worker.jar');
  if (existsSync(packaged)) return { jar: packaged, java: join(root, `darwin-${process.arch}`, 'bin/java') };
  return { jar: process.env.MAGPIE_MOBILE_HARNESS_JAR || join(root, 'build/worker.jar'),
    java: process.env.MAGPIE_MOBILE_HARNESS_JAVA || 'java' };
}

export const runHarness: Harness = async (input, callbacks) => {
  const { jar, java } = harnessPaths();
  if (!existsSync(jar) || (java.startsWith('/') && !existsSync(java))) {
    throw new HostError('UNAVAILABLE', 'Mac 的管家运行时未就绪，请在 Mac 检查插件安装。');
  }
  callbacks.signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'magpie-harness-'));
  try {
    callbacks.signal.throwIfAborted();
    const child = Bun.spawn([java, '-Xmx160m', '-Dfile.encoding=UTF-8', `-Duser.home=${cwd}`, '-jar', resolve(jar)], {
      cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    });
    let finished = false;
    let failed = false;
    // A blocked JVM shutdown must not hold the task open. Bun owns writes and readback.
    const stop = () => child.kill('SIGKILL');
    const send = (packet: object) => {
      if (finished || callbacks.signal.aborted) return;
      try { child.stdin.write(`${JSON.stringify(packet)}\n`); child.stdin.flush(); }
      catch { stop(); }
    };
    callbacks.signal.addEventListener('abort', stop, { once: true });
    if (callbacks.signal.aborted) stop();
    send({ ...input, kind: 'run' });
    try {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 400_000) throw new Error('Invalid Harness frame');
        for (let end = buffer.indexOf('\n'); end >= 0 && !finished; end = buffer.indexOf('\n')) {
          const frame = frameSchema.parse(JSON.parse(buffer.slice(0, end)));
          buffer = buffer.slice(end + 1);
          switch (frame.kind) {
            case 'model':
              void callbacks.model(frame.body, value => send({ kind: 'modelPart', id: frame.id, value }), frame.attachmentIndex)
                .then(() => send({ kind: 'modelEnd', id: frame.id }), error => send({ kind: 'modelError', id: frame.id,
                  error: error instanceof HostError ? modelSafeText(error.message, 280) : '模型未返回可读取的答复' }));
              break;
            case 'tool':
              void callbacks.tool(frame.name, frame.input, frame.child)
                .then(value => send({ kind: 'toolResult', id: frame.id, value }), error => send({ kind: 'toolResult', id: frame.id,
                  value: { error: error instanceof HostError ? modelSafeText(error.message, 280) : '未能取得这一步的本机结果' } }));
              break;
            case 'plan': callbacks.plan(frame.input); break;
            case 'delegate': callbacks.delegate(frame.name); break;
            case 'thinking': callbacks.thinking?.(frame.text); break;
            case 'preamble': callbacks.preamble?.(); break;
            case 'text': callbacks.text(frame.text); break;
            case 'failed': failed = true; finished = true; break;
            case 'done': finished = true; break;
          }
        }
      }
      callbacks.signal.throwIfAborted();
      if (!finished || failed) throw new HostError('UNAVAILABLE', '管家本次没有完成任务，请检查模型或重试。');
    } finally {
      finished = true;
      callbacks.signal.removeEventListener('abort', stop);
      child.stdin.end();
      stop();
      await child.exited;
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
};
