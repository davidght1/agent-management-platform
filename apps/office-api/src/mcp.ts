import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { ApiFault, type OfficeHonoEnv } from './types.js';
import { OfficeStore } from './store.js';
import { callExternalTestTool, externalTestDescriptions, externalTestSchemas, type ExternalTestToolName } from './external-test.js';

const VERSION = '2026-07-28';
const SERVER = { name: 'Virtual Office Assisted Tests', version: '1.0.0' };
const capabilities = { tools: {} };
const rpcRequest = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string().max(160), z.number().int(), z.null()]).optional(), method: z.string().max(100), params: z.unknown().optional() }).strict();
const readonly = new Set<ExternalTestToolName>(['office_test_list', 'office_test_get_status', 'office_test_read_worker_context']);
const tools = Object.entries(externalTestSchemas).map(([name, schema]) => ({ name, description: externalTestDescriptions[name as ExternalTestToolName], inputSchema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }), annotations: { title: name.replaceAll('_', ' '), readOnlyHint: readonly.has(name as ExternalTestToolName), destructiveHint: false, idempotentHint: name !== 'office_test_create_task', openWorldHint: false } }));
const reply = (id: string | number | null, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
const fault = (id: string | number | null, code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } });

/** Stateless JSON-RPC. Only static discovery is available without Sites identity. */
export function registerMcpRoutes(app: Hono<OfficeHonoEnv>) {
  app.use('/mcp', bodyLimit({ maxSize: 400_000, onError: (c) => c.json(fault(null, -32600, 'The MCP request is too large.'), 413) }));
  app.post('/mcp', async (c) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff');
    if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) return c.json(fault(null, -32600, 'Send a JSON-RPC request.'), 400);
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return c.json(fault(null, -32700, 'Invalid JSON.'), 400); }
    const parsed = rpcRequest.safeParse(raw);
    if (!parsed.success) return c.json(fault(null, -32600, 'Invalid JSON-RPC request.'), 400);
    const request = parsed.data, requestId = request.id ?? null;
    if (request.method === 'notifications/initialized') return c.body(null, 202);
    if (request.id === undefined) return c.json(fault(null, -32600, 'This method requires a request ID.'), 400);
    if (request.method === 'server/discover') return c.json(reply(requestId, { supportedVersions: [VERSION], capabilities, serverInfo: SERVER }));
    if (request.method === 'initialize') return c.json(reply(requestId, { protocolVersion: VERSION, capabilities, serverInfo: SERVER, instructions: 'These tools act only in separate offices explicitly created for ChatGPT-assisted tests. They never access normal offices, invoke paid provider inference, or approve actions. Exact model identity is unverified.' }));
    if (request.method === 'ping') return c.json(reply(requestId, {}));
    if (request.method === 'tools/list') return c.json(reply(requestId, { tools }));
    if (request.method !== 'tools/call') return c.json(fault(requestId, -32601, 'Method not found.'));
    const ownerId = c.req.header('oai-authenticated-user-id');
    if (!ownerId || ownerId.length > 255) return c.json(fault(requestId, -32001, 'Sign in with ChatGPT to use your assisted-test offices.'), 401);
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.json(fault(requestId, -32003, 'This request must come from your connected office app.'), 403);
    const invocation = z.object({ name: z.enum(Object.keys(externalTestSchemas) as [ExternalTestToolName, ...ExternalTestToolName[]]), arguments: z.unknown().optional(), _meta: z.record(z.string(), z.unknown()).optional() }).strict().safeParse(request.params);
    if (!invocation.success) return c.json(fault(requestId, -32602, 'Unknown test tool or invalid tool-call arguments.'));
    try {
      const result = await callExternalTestTool(new OfficeStore(c.env.DB, ownerId), invocation.data.name, invocation.data.arguments ?? {});
      const serialized = JSON.stringify(result);
      if (new TextEncoder().encode(serialized).length > 350_000) throw new ApiFault(413, 'tool_output_too_large', 'This test context is too large. Shorten shared context or request a narrower view.');
      return c.json(reply(requestId, { content: [{ type: 'text', text: serialized }], structuredContent: result }));
    } catch (error) {
      const safe = error instanceof ApiFault ? { code: error.code, message: error.message, status: error.status } : { code: 'test_operation_failed', message: 'The assisted-test request could not be completed. Refresh its status and retry.', status: 409 };
      return c.json(reply(requestId, { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: safe }) }], structuredContent: { error: safe } }));
    }
  });
  app.get('/mcp', (c) => c.json({ error: { code: 'method_not_allowed', message: 'Use stateless JSON-RPC POST requests.' } }, 405));
}
