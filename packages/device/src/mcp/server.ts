/**
 * A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0): initialize, tools/list, tools/call, ping.
 * Enough for Claude Code and Codex, with no SDK dependency so the bundled script stays small.
 */
import { createInterface } from 'node:readline';
import type { DeviceTool, McpResult } from './tools';

interface Rpc {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const SERVER_INFO = { name: 'shipwright-device', version: '1.0.0' };

/** Answers one JSON-RPC message; null for notifications. Tool errors come back as results so the agent can adapt. */
export async function handleRpc(
  msg: Rpc,
  tools: DeviceTool[],
  onCall?: (name: string, args: Record<string, unknown>, r: McpResult, ms: number) => void,
): Promise<Record<string, unknown> | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return null; // notification (initialized, cancelled…)
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const tool = tools.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Unknown tool ${name}`);
      const t0 = Date.now();
      let r: McpResult;
      try {
        r = await tool.handler(args);
      } catch (e) {
        r = { isError: true, content: [{ type: 'text', text: `Error: ${(e as Error).message}` }] };
      }
      onCall?.(name, args, r, Date.now() - t0);
      return reply(r);
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

/** Serves the tools on stdin/stdout until stdin closes. */
export function serveStdio(
  tools: DeviceTool[],
  opts: { onCall?: Parameters<typeof handleRpc>[2]; onClose?: () => void } = {},
): void {
  const rl = createInterface({ input: process.stdin });
  const write = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    void handleRpc(msg, tools, opts.onCall).then((r) => r && write(r));
  });
  rl.on('close', () => {
    opts.onClose?.();
    process.exit(0);
  });
}
