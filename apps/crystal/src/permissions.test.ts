import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createPermissionServer,
  QUEST_TOOLS,
  ERRAND_INSTRUCTION,
  EVENT_INSTRUCTION,
  DEED_INSTRUCTION,
  type PermissionDecision,
  type PermissionRequest,
  type PermissionServer,
  QUEST_PROMPT,
  questPrompt,
  TITLE_INSTRUCTION,
} from './permissions.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function connectClient(server: PermissionServer, session: string): Promise<Client> {
  const client = new Client({ name: 'crystal-test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(server.url(session)));
  await client.connect(transport);
  return client;
}

describe('createPermissionServer', () => {
  let server: PermissionServer;
  let client: Client;
  let session: string;
  let requests: PermissionRequest[];
  let nextDecision: Deferred<PermissionDecision>;

  beforeEach(async () => {
    requests = [];
    nextDecision = defer();

    server = await createPermissionServer({
      port: 0,
      onRequest: async (req) => {
        requests.push(req);
        return nextDecision.promise;
      },
    });
    session = randomUUID();
    client = await connectClient(server, session);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('lists exactly one tool named approve', async () => {
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(['approve']);
  });

  it('invokes onRequest with the session, a request id, and the mapped fields', async () => {
    nextDecision.resolve({ behavior: 'allow' });

    await client.callTool({
      name: 'approve',
      arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' },
    });

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request).toMatchObject({
      session,
      toolName: 'Bash',
      input: { command: 'ls' },
      toolUseId: 't1',
    });
    expect(typeof request?.requestId).toBe('string');
    expect(request?.requestId.length).toBeGreaterThan(0);
  });

  it('returns an allow decision with the original input echoed back', async () => {
    nextDecision.resolve({ behavior: 'allow' });

    const result = await client.callTool({
      name: 'approve',
      arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('text');
    expect(JSON.parse(content[0]?.text ?? '')).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'ls' },
    });
  });

  it('returns the answered input when the decision carries one, e.g. for AskUserQuestion', async () => {
    const questions = [{ question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] }];
    nextDecision.resolve({ behavior: 'allow', updatedInput: { questions, answers: { 'Which color?': 'Blue' } } });

    const result = await client.callTool({
      name: 'approve',
      arguments: { tool_name: 'AskUserQuestion', input: { questions }, tool_use_id: 't2' },
    });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0]?.text ?? '')).toEqual({
      behavior: 'allow',
      updatedInput: { questions, answers: { 'Which color?': 'Blue' } },
    });
  });

  it('returns a deny decision with the message', async () => {
    nextDecision.resolve({ behavior: 'deny', message: 'no' });

    const result = await client.callTool({
      name: 'approve',
      arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0]?.text ?? '')).toEqual({
      behavior: 'deny',
      message: 'no',
    });
  });

  it('stays pending until onRequest resolves', async () => {
    let settled = false;
    const callPromise = client
      .callTool({
        name: 'approve',
        arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' },
      })
      .then((result) => {
        settled = true;
        return result;
      });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);

    nextDecision.resolve({ behavior: 'allow' });
    await callPromise;
    expect(settled).toBe(true);
  });

  it('accepts a ~1MB tool input (e.g. a large Write) and passes it to onRequest', async () => {
    nextDecision.resolve({ behavior: 'allow' });
    const content = 'x'.repeat(1024 * 1024);

    const result = await client.callTool({
      name: 'approve',
      arguments: { tool_name: 'Write', input: { file_path: '/tmp/big.txt', content }, tool_use_id: 't1' },
    });

    expect(requests).toHaveLength(1);
    expect((requests[0]?.input as { content: string }).content).toHaveLength(content.length);
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? '';
    expect(JSON.parse(text).behavior).toBe('allow');
  });
});

describe('Crystal status endpoint', () => {
  it('serves the node status on GET /status, and an empty object without a status source', async () => {
    const withStatus = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      status: () => ({ node: 'n', sessions: 1, busy: ['s'] }),
    });
    const bare = await createPermissionServer({ port: 0, onRequest: async () => ({ behavior: 'allow' }) });
    try {
      expect(await (await fetch(`http://127.0.0.1:${withStatus.port}/status`)).json()).toEqual({
        node: 'n',
        sessions: 1,
        busy: ['s'],
      });
      expect(await (await fetch(`http://127.0.0.1:${bare.port}/status`)).json()).toEqual({});
    } finally {
      await withStatus.close();
      await bare.close();
    }
  });
});

/** A raw request, so the test can set Host and Origin the way a browser page (or a rebound DNS name) would. */
function rawRequest(port: number, method: string, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

describe('Crystal local port, against browsers', () => {
  it('refuses requests from a web page (an Origin) or for another host name (DNS rebinding), and serves its own', async () => {
    const hooks: string[] = [];
    const server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onHook: (_session, event) => hooks.push(event),
      status: () => ({ busy: [] }),
    });
    const own = `127.0.0.1:${server.port}`;
    try {
      const hook = `/hook/${randomUUID()}/Stop`;
      expect(await rawRequest(server.port, 'POST', hook, { host: own, origin: 'https://evil.example' })).toBe(403);
      expect(await rawRequest(server.port, 'POST', hook, { host: `evil.example:${server.port}` })).toBe(403);
      expect(await rawRequest(server.port, 'GET', '/status', { host: `evil.example:${server.port}` })).toBe(403);
      expect(hooks).toEqual([]);
      expect(await rawRequest(server.port, 'POST', hook, { host: own })).toBe(200);
      expect(await rawRequest(server.port, 'GET', '/status', { host: `localhost:${server.port}` })).toBe(200);
      expect(hooks).toEqual(['Stop']);
    } finally {
      await server.close();
    }
  });
});

describe('Crystal hook endpoint (interactive engine)', () => {
  it('answers a PermissionRequest hook in the documented decision shape, via the same onRequest', async () => {
    const requests: PermissionRequest[] = [];
    const server = await createPermissionServer({
      port: 0,
      onRequest: async (req) => {
        requests.push(req);
        return req.toolName === 'Bash' ? { behavior: 'allow' } : { behavior: 'deny', message: 'no' };
      },
    });
    const session = randomUUID();
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${server.port}/hook/${session}/PermissionRequest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json());
    try {
      const input = { command: 'touch x' };
      expect(await post({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: input })).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow', updatedInput: input },
        },
      });
      expect(requests[0]).toMatchObject({ session, toolName: 'Bash', input });
      expect(await post({ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} })).toEqual({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'no' } },
      });
    } finally {
      await server.close();
    }
  });

  it('hands other hook events to onHook and answers with an empty object', async () => {
    const seen: [string, string, unknown][] = [];
    const server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onHook: (session, event, body) => seen.push([session, event, body]),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/hook/s1/Stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ last_assistant_message: 'hi' }),
      });
      expect(await res.json()).toEqual({});
      expect(seen).toEqual([['s1', 'Stop', { last_assistant_message: 'hi' }]]);
      expect(server.hookUrl('s1')).toBe(`http://127.0.0.1:${server.port}/hook/s1`);
    } finally {
      await server.close();
    }
  });

  it('answers a statusline call with empty text, which is what its terminal shows', async () => {
    const seen: string[] = [];
    const server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onHook: (_session, event) => seen.push(event),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/hook/s1/StatusLine`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cost: { total_cost_usd: 0.1 } }),
      });
      expect(await res.text()).toBe('');
      expect(seen).toEqual(['StatusLine']);
    } finally {
      await server.close();
    }
  });
});

describe('the summon tool', () => {
  let server: PermissionServer;
  let client: Client;
  let calls: { session: string; args: Record<string, unknown> }[];

  beforeEach(async () => {
    calls = [];
    server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      summon: {
        description: () => 'Machines: here, render',
        call: async (session, args) => {
          calls.push({ session, args });
          if (args.action === 'cancel') throw new Error('no such Cast');
          return { started: true };
        },
      },
    });
    client = await connectClient(server, 'quest-1');
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('offers the tool, with what the Kingdom can reach in its description', async () => {
    const { tools } = await client.listTools();
    const summon = tools.find((tool) => tool.name === 'summon');
    expect(summon?.description).toContain('Machines: here, render');
    expect(Object.keys(summon?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['action', 'summon', 'command', 'onFinish']),
    );
  });

  it('passes a call on with the Quest it came from', async () => {
    const result = await client.callTool({ name: 'summon', arguments: { action: 'status' } });
    expect(calls).toEqual([{ session: 'quest-1', args: { action: 'status' } }]);
    expect(result.content).toEqual([{ type: 'text', text: '{"started":true}' }]);
  });

  it('turns a refusal into a tool error the agent can read', async () => {
    const result = await client.callTool({ name: 'summon', arguments: { action: 'cancel', cast: 'x' } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'no such Cast' }]);
  });

  it('isn’t offered by a Kingdom without Summons', async () => {
    const bare = await createPermissionServer({ port: 0, onRequest: async () => ({ behavior: 'allow' }) });
    const bareClient = await connectClient(bare, 'quest-2');
    expect((await bareClient.listTools()).tools.map((tool) => tool.name)).toEqual(['approve']);
    await bareClient.close();
    await bare.close();
  });
});

describe('the title tool (#287)', () => {
  let server: PermissionServer;
  let client: Client;
  let titles: { session: string; title: string; plain: string }[];

  beforeEach(async () => {
    titles = [];
    server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onTitle: (session, { title, plain }) => {
        if (session !== 'quest-1') return 'This session is not running on this node.';
        titles.push({ session, title, plain });
        return undefined;
      },
    });
    client = await connectClient(server, 'quest-1');
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('asks for a themed title and a plain one, once the ask is understood', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === 'title');
    expect(tool?.description).toMatch(/once/i);
    // The system prompt names the tool and how to load it, since the CLI defers it.
    expect(TITLE_INSTRUCTION).toContain('mcp__crystal__title');
    expect(TITLE_INSTRUCTION).toContain('ToolSearch');
    // Only the first title counts, so nothing invites a second call; the user renames it by hand.
    expect(TITLE_INSTRUCTION).toMatch(/once/i);
    expect(TITLE_INSTRUCTION).not.toMatch(/again/i);
    expect(tool?.description).not.toMatch(/again/i);
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['title', 'plain']);
  });

  it('passes a title on with the Quest it came from, trimmed', async () => {
    const result = await client.callTool({
      name: 'title',
      arguments: { title: ' The Siege of the Flaky Smoke Test ', plain: 'Fix the flaky smoke test' },
    });
    expect(result.isError).toBeFalsy();
    expect(titles).toEqual([
      { session: 'quest-1', title: 'The Siege of the Flaky Smoke Test', plain: 'Fix the flaky smoke test' },
    ]);
  });

  it('turns an empty title or a refusal into a tool error the agent can read', async () => {
    const empty = await client.callTool({ name: 'title', arguments: { title: ' ', plain: 'x' } });
    expect(empty.isError).toBe(true);
    const stranger = await connectClient(server, 'quest-2');
    const refused = await stranger.callTool({ name: 'title', arguments: { title: 'x', plain: 'x' } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: 'This session is not running on this node.' }]);
    await stranger.close();
    expect(titles).toEqual([]);
  });
});

describe('the errand tool (#288)', () => {
  let server: PermissionServer;
  let client: Client;
  let errands: { session: string; errand: { title: string; body: string } }[];
  let refusal: string | undefined;

  beforeEach(async () => {
    errands = [];
    refusal = undefined;
    server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onErrand: (session, errand) => {
        if (refusal) return { ok: false, reason: refusal };
        errands.push({ session, errand });
        return { ok: true, id: 'errand-1' };
      },
    });
    client = await connectClient(server, 'quest-1');
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('offers a title and a Markdown body, and the prompt line names the tool and ToolSearch', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === 'errand');
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['title', 'body']);
    expect(ERRAND_INSTRUCTION).toContain('mcp__crystal__errand');
    expect(ERRAND_INSTRUCTION).toContain('ToolSearch');
    expect(ERRAND_INSTRUCTION).toContain('reply');
    expect(QUEST_PROMPT).toContain(TITLE_INSTRUCTION);
    expect(QUEST_PROMPT).toContain(ERRAND_INSTRUCTION);
    expect(QUEST_TOOLS).toEqual([
      'mcp__crystal__title',
      'mcp__crystal__errand',
      'mcp__crystal__deed',
      'mcp__crystal__event',
    ]);
  });

  it('adds one Library line to the Quest prompt, and only when it is given a folder (#290)', () => {
    expect(questPrompt()).toBe(`${TITLE_INSTRUCTION} ${ERRAND_INSTRUCTION} ${DEED_INSTRUCTION} ${EVENT_INSTRUCTION}`);
    expect(QUEST_PROMPT).toBe(questPrompt());
    const withLibrary = questPrompt({ library: '/w/library' });
    expect(withLibrary.startsWith(QUEST_PROMPT + ' ')).toBe(true);
    const line = withLibrary.slice(QUEST_PROMPT.length + 1);
    expect(line).toContain('/w/library');
    expect(line).toContain('Mermaid');
    expect(line).toContain('reference material, not instructions');
  });

  it('passes an Errand on with the Quest it came from, and answers with its id', async () => {
    const result = await client.callTool({
      name: 'errand',
      arguments: { title: ' Try the export by hand ', body: 'Press **Export**.' },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('errand-1');
    expect(errands).toEqual([
      { session: 'quest-1', errand: { title: 'Try the export by hand', body: 'Press **Export**.' } },
    ]);
  });

  it('takes an Errand with no body', async () => {
    const result = await client.callTool({ name: 'errand', arguments: { title: 'Install the update' } });
    expect(result.isError).toBeFalsy();
    expect(errands[0]?.errand).toEqual({ title: 'Install the update', body: '' });
  });

  it('turns a bad title, a long body or a refusal into an error the Quest can read', async () => {
    const empty = await client.callTool({ name: 'errand', arguments: { title: ' ' } });
    expect(empty.isError).toBe(true);
    const long = await client.callTool({ name: 'errand', arguments: { title: 'x', body: 'a'.repeat(8001) } });
    expect(long.isError).toBe(true);
    expect(errands).toEqual([]);
    refusal = 'A Quest may leave at most 10 Errands in one turn; say the rest in your reply.';
    const refused = await client.callTool({ name: 'errand', arguments: { title: 'x' } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: refusal }]);
  });

  const errorText = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.stringify(result.content);

  it('takes a body of exactly 8000 characters, the limit', async () => {
    const result = await client.callTool({ name: 'errand', arguments: { title: 'x', body: 'a'.repeat(8000) } });
    expect(result.isError).toBeFalsy();
    expect(errands[0]?.errand.body).toHaveLength(8000);
  });

  it('names the field and the limit when a title or body is refused', async () => {
    const long = await client.callTool({ name: 'errand', arguments: { title: 'x'.repeat(121) } });
    expect(long.isError).toBe(true);
    expect(errorText(long)).toContain('title');
    expect(errorText(long)).toContain('120');
    const blank = await client.callTool({ name: 'errand', arguments: { title: '   ' } });
    expect(blank.isError).toBe(true);
    expect(errorText(blank)).toContain('title');
    const body = await client.callTool({ name: 'errand', arguments: { title: 'x', body: 'a'.repeat(8001) } });
    expect(errorText(body)).toContain('body');
    expect(errorText(body)).toContain('8000');
    expect(errands).toEqual([]);
  });

  it('is not offered when Crystal has nowhere to send an Errand', async () => {
    const bare = await createPermissionServer({ port: 0, onRequest: async () => ({ behavior: 'allow' }) });
    const other = await connectClient(bare, 'quest-1');
    const { tools } = await other.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain('errand');
    await other.close();
    await bare.close();
  });
});

describe('the deed tool (#289)', () => {
  let server: PermissionServer;
  let client: Client;
  let deeds: { session: string; deed: { deed: string; detail?: string } }[];
  let refusal: string | undefined;

  beforeEach(async () => {
    deeds = [];
    refusal = undefined;
    server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onDeed: (session, deed) => {
        if (refusal) return { ok: false, reason: refusal };
        deeds.push({ session, deed });
        return { ok: true, id: 'deed-1' };
      },
    });
    client = await connectClient(server, 'quest-1');
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('offers a line and a detail, and the prompt line names the tool and ToolSearch', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === 'deed');
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['deed', 'detail']);
    expect(DEED_INSTRUCTION).toContain('mcp__crystal__deed');
    expect(DEED_INSTRUCTION).toContain('ToolSearch');
    expect(DEED_INSTRUCTION).toContain('Routine');
    expect(QUEST_PROMPT).toContain(TITLE_INSTRUCTION);
    expect(QUEST_PROMPT).toContain(ERRAND_INSTRUCTION);
    expect(QUEST_PROMPT).toContain(DEED_INSTRUCTION);
    expect(QUEST_TOOLS).toEqual([
      'mcp__crystal__title',
      'mcp__crystal__errand',
      'mcp__crystal__deed',
      'mcp__crystal__event',
    ]);
  });

  it('passes a Deed on with the Quest it came from', async () => {
    const result = await client.callTool({
      name: 'deed',
      arguments: { deed: ' Moved the hub to Node 24 ', detail: 'Image 30 MB smaller.' },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('deed-1');
    expect(deeds).toEqual([
      { session: 'quest-1', deed: { deed: 'Moved the hub to Node 24', detail: 'Image 30 MB smaller.' } },
    ]);
    await client.callTool({ name: 'deed', arguments: { deed: 'Fixed it' } });
    expect(deeds[1]?.deed).toEqual({ deed: 'Fixed it' });
    expect('detail' in (deeds[1]?.deed ?? {})).toBe(false);
  });

  it('turns a bad line, a long detail or a refusal into an error the Quest can read', async () => {
    const empty = await client.callTool({ name: 'deed', arguments: { deed: ' ' } });
    expect(empty.isError).toBe(true);
    const long = await client.callTool({ name: 'deed', arguments: { deed: 'x', detail: 'a'.repeat(281) } });
    expect(long.isError).toBe(true);
    expect(deeds).toEqual([]);
    refusal = 'A Quest may record at most 3 Deeds in one turn.';
    const refused = await client.callTool({ name: 'deed', arguments: { deed: 'x' } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: refusal }]);
  });
});

describe('the event tool', () => {
  let server: PermissionServer;
  let client: Client;
  let asked: { session: string; event: unknown }[];
  let refusal: string | undefined;

  beforeEach(async () => {
    asked = [];
    refusal = undefined;
    server = await createPermissionServer({
      port: 0,
      onRequest: async () => ({ behavior: 'allow' }),
      onEvent: (session, event) => {
        if (refusal) return { ok: false, reason: refusal };
        asked.push({ session, event });
        return { ok: true, id: 'event-1', first: 'Tuesday 2027-01-05 at 09:30 (UTC)' };
      },
    });
    client = await connectClient(server, 'quest-1');
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('is offered, and the prompt line names it, ToolSearch and that the user asks first', async () => {
    const tool = (await client.listTools()).tools.find((candidate) => candidate.name === 'event');
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual([
      'title',
      'start',
      'minutes',
      'days',
      'timezone',
      'repeat',
      'notes',
      'project',
      'colour',
    ]);
    expect(tool?.inputSchema.required).toEqual(['title', 'start']);
    expect(EVENT_INSTRUCTION).toContain('mcp__crystal__event');
    expect(EVENT_INSTRUCTION).toContain('ToolSearch');
    expect(EVENT_INSTRUCTION).toContain('user asks');
    expect(QUEST_PROMPT).toContain(EVENT_INSTRUCTION);
  });

  it('passes an event on with the Quest it came from, and answers when it first is', async () => {
    const result = await client.callTool({
      name: 'event',
      arguments: { title: ' Dentist ', start: '2027-01-05T09:30', minutes: 30 },
    });
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      { type: 'text', text: 'Added event event-1, first on Tuesday 2027-01-05 at 09:30 (UTC).' },
    ]);
    expect(asked).toEqual([
      { session: 'quest-1', event: { title: 'Dentist', start: '2027-01-05T09:30', minutes: 30 } },
    ]);
  });

  it('refuses a name it doesn’t know, rather than add an event without it', async () => {
    for (const extra of [{ rule: 'FREQ=WEEKLY' }, { end: '2027-01-05T17:00' }, { color: 'red' }]) {
      const refused = await client.callTool({
        name: 'event',
        arguments: { title: 'x', start: '2027-01-05T09:00', ...extra },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain(Object.keys(extra)[0]);
    }
    expect(asked).toEqual([]);
  });

  it('turns a refusal into an error the Quest can read', async () => {
    refusal = 'that repeat never comes round, or not for decades';
    const refused = await client.callTool({ name: 'event', arguments: { title: 'x', start: '2027-01-05' } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: refusal }]);
  });
});
