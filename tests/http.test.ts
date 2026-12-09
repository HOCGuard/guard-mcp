import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createNodeServer, request as httpRequest, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createHttpApp, loadHttpConfig, type HttpApp } from '../src/http.ts';
import { coreOnlyFetch, CoreOnlyError, REMOTE_SCOPES, REMOTE_TOOL_SCOPES, type RemoteRequestScope } from '../src/remote.ts';

// Core falso: grava o que chega (com o Authorization) e responde pela rota do teste.
type Chamada = { method: string; url: string; auth: string | undefined; servico: unknown };
type Rota = (c: Chamada) => Promise<{ status: number; body?: unknown }> | { status: number; body?: unknown } | undefined;

let core: Server;
let coreBase: string;
let chamadas: Chamada[] = [];
let rotas: Rota = () => undefined;

let mcp: Server;
let app: HttpApp;
let mcpUrl: string;
let port: number;

const LOCAIS = ['guard_check_compliance', 'guard_add_consent_point', 'guard_generate_cookie_banner', 'guard_create_banner', 'guard_generate_policy', 'guard_make_compliant', 'guard_login', 'guard_login_check', 'guard_logout'];

before(async () => {
  core = createNodeServer((req, res) => {
    req.resume();
    req.on('end', async () => {
      const chamada: Chamada = { method: req.method ?? 'GET', url: req.url ?? '', auth: req.headers.authorization, servico: req.headers['x-service-token'] };
      chamadas.push(chamada);
      const r = (await rotas(chamada)) ?? { status: 404, body: { detail: 'rota não mockada' } };
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => core.listen(0, '127.0.0.1', r));
  const ca = core.address();
  coreBase = `http://127.0.0.1:${typeof ca === 'object' && ca ? ca.port : 0}`;

  const cfg = loadHttpConfig({
    GUARD_MCP_PORT: '1',
    GUARD_MCP_PUBLIC_URL: 'http://127.0.0.1/mcp',
    GUARD_AUTH_URL: coreBase,
    GUARD_MCP_ALLOWED_ORIGINS: 'claude.ai',
    GUARD_MCP_MAX_BODY_BYTES: '20000',
    GUARD_REQUEST_TIMEOUT_MS: '5000',
    // Valor que NÃO pode ir para fora: o modo remoto descarta.
    GUARD_SERVICE_TOKEN: 'interno',
  });
  app = createHttpApp(cfg, { onError: () => {} });
  mcp = createNodeServer(app.handle);
  await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', r));
  const ma = mcp.address();
  port = typeof ma === 'object' && ma ? ma.port : 0;
  mcpUrl = `http://127.0.0.1:${port}/mcp`;
});

after(async () => {
  await app.close();
  mcp.close();
  core.close();
});

beforeEach(() => {
  chamadas = [];
  rotas = () => undefined;
});

/** Cliente MCP com Bearer; guarda a última resposta HTTP para conferir status e cabeçalhos. */
async function cliente(token: string | undefined, modo: 'moderno' | 'legado' = 'moderno') {
  const ultima: { status?: number; www?: string | null } = {};
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    ...(token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {}),
    fetch: async (url, init) => {
      const r = await fetch(url, init);
      ultima.status = r.status;
      ultima.www = r.headers.get('www-authenticate');
      return r;
    },
  });
  const c = new Client(
    { name: 'test', version: '0.0.0' },
    modo === 'moderno' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  await c.connect(transport);
  return { c, ultima };
}

function hostRequest(path: string, headers: Record<string, string>, method = 'POST', body = '{}'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('PRM (RFC 9728) na raiz e na variante com caminho', async () => {
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const r = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(r.status, 200, path);
    const prm = (await r.json()) as Record<string, unknown>;
    assert.equal(prm['resource'], 'http://127.0.0.1/mcp');
    assert.deepEqual(prm['authorization_servers'], [coreBase]);
    assert.deepEqual(prm['bearer_methods_supported'], ['header']);
    assert.deepEqual(prm['scopes_supported'], [...REMOTE_SCOPES]);
  }
});

test('/health responde sem dado', async () => {
  const r = await hostRequest('/health', { host: 'qualquer.interno' }, 'GET', '');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { status: 'ok' });
});

test('sem Bearer: 401 com WWW-Authenticate apontando o PRM e o escopo', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
  assert.equal(r.status, 401);
  const www = r.headers.get('www-authenticate') ?? '';
  assert.match(www, /^Bearer /);
  assert.match(www, /resource_metadata="http:\/\/127\.0\.0\.1\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(www, /scope="[^"]*write:gcc\.audit:tenant/);
  assert.equal(chamadas.length, 0);
});

test('Bearer malformado: 401 invalid_token sem chamar o core', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { authorization: 'Bearer não é token', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  assert.equal(chamadas.length, 0);
});

test('lista só as ferramentas remotas (sem as locais nem as de login) na 2026-07-28', async () => {
  const { c } = await cliente('tok-lista');
  const { tools } = await c.listTools();
  const nomes = tools.map((t) => t.name).sort();
  assert.deepEqual(nomes, Object.keys(REMOTE_TOOL_SCOPES).sort());
  for (const local of LOCAIS) assert.ok(!nomes.includes(local), local);
  await c.close();
});

test('cliente 2025 (legado, sem estado) também lista as remotas', async () => {
  const { c } = await cliente('tok-legado', 'legado');
  const { tools } = await c.listTools();
  assert.ok(tools.some((t) => t.name === 'guard_scan_site'));
  assert.ok(!tools.some((t) => t.name === 'guard_login'));
  await c.close();
});

test('repassa o Bearer da requisição só ao core, sem o token de serviço', async () => {
  rotas = (ch) => (ch.url.startsWith('/api/v1/gcc/purposes') ? { status: 200, body: { data: [{ id: 'p1', name: 'Newsletter' }] } } : undefined);
  const { c } = await cliente('tok-A');
  const r = await c.callTool({ name: 'guard_list_purposes', arguments: {} });
  assert.ok(!r.isError, JSON.stringify(r.content));
  assert.ok(chamadas.length > 0);
  for (const ch of chamadas) {
    assert.equal(ch.auth, 'Bearer tok-A');
    assert.equal(ch.servico, undefined);
  }
  await c.close();
});

test('coreOnlyFetch não envia nada para fora do core', async () => {
  let chamou = false;
  const f = coreOnlyFetch('https://core.exemplo', {}, (async () => {
    chamou = true;
    return new Response('{}');
  }) as typeof fetch);
  await assert.rejects(f('https://outro.exemplo/api', { headers: { authorization: 'Bearer x' } }), CoreOnlyError);
  assert.equal(chamou, false);
});

test('coreOnlyFetch anota recusa e limpa depois de um sucesso', async () => {
  const scope: RemoteRequestScope = {};
  const respostas = [
    new Response(JSON.stringify({ type: 'urn:hoc:error:auth:insufficient-scope' }), { status: 403 }),
    new Response('{}', { status: 200 }),
  ];
  const f = coreOnlyFetch('https://core.exemplo', scope, (async () => respostas.shift()!) as typeof fetch);
  await f('https://core.exemplo/a');
  assert.deepEqual(scope.challenge, { error: 'insufficient_scope' });
  await f('https://core.exemplo/b');
  assert.equal(scope.challenge, undefined);
});

test('core recusa o token (401): resposta HTTP 401 invalid_token com resource_metadata', async () => {
  rotas = () => ({ status: 401, body: { error: 'invalid_token' } });
  const { c, ultima } = await cliente('tok-morto');
  await assert.rejects(c.callTool({ name: 'guard_list_purposes', arguments: {} }));
  assert.equal(ultima.status, 401);
  assert.match(ultima.www ?? '', /error="invalid_token"/);
  assert.match(ultima.www ?? '', /resource_metadata="/);
  await c.close().catch(() => {});
});

test('core recusa por escopo (403): resposta HTTP 403 insufficient_scope com o escopo da ferramenta', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:auth:insufficient-scope', detail: 'sem escopo' } });
  const { c, ultima } = await cliente('tok-curto');
  await assert.rejects(c.callTool({ name: 'guard_write_document_draft', arguments: { tipo: 'privacy', titulo: 'Política', markdown: '## Quem somos\n\nTexto.' } }));
  assert.equal(ultima.status, 403);
  assert.match(ultima.www ?? '', /error="insufficient_scope"/);
  assert.match(ultima.www ?? '', /scope="[^"]*write:gcc\.policy:tenant/);
  await c.close().catch(() => {});
});

test('requisições concorrentes não trocam o token', async () => {
  rotas = async (ch) => {
    // A demora mais que B: as duas ficam em voo ao mesmo tempo.
    if (ch.auth === 'Bearer tok-A') await new Promise((r) => setTimeout(r, 150));
    return { status: 200, body: { data: [{ id: 'p', name: `de ${ch.auth}` }] } };
  };
  const [a, b] = await Promise.all([cliente('tok-A'), cliente('tok-B')]);
  const [ra, rb] = await Promise.all([
    a.c.callTool({ name: 'guard_list_purposes', arguments: {} }),
    b.c.callTool({ name: 'guard_list_purposes', arguments: {} }),
  ]);
  const texto = (r: typeof ra) => JSON.stringify(r.content);
  assert.match(texto(ra), /de Bearer tok-A/);
  assert.match(texto(rb), /de Bearer tok-B/);
  assert.doesNotMatch(texto(ra), /tok-B/);
  assert.doesNotMatch(texto(rb), /tok-A/);
  await a.c.close();
  await b.c.close();
});

test('Origin fora da lista: 403', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { origin: 'https://malicioso.exemplo', authorization: 'Bearer tok', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  assert.equal(chamadas.length, 0);
});

test('Host diferente do público: recusado', async () => {
  const r = await hostRequest('/mcp', { host: 'malicioso.exemplo', authorization: 'Bearer tok', 'content-type': 'application/json' });
  assert.equal(r.status, 421);
  const prm = await hostRequest('/.well-known/oauth-protected-resource', { host: 'malicioso.exemplo' }, 'GET', '');
  assert.equal(prm.status, 421);
});

test('corpo acima do limite: 413', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: 'x'.repeat(30_000) });
  assert.equal(r.status, 413);
});

test('stdio intacto: sem o modo HTTP, responde initialize e lista as ferramentas locais', async () => {
  const child = spawn(process.execPath, ['src/index.ts'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, GUARD_MCP_TRANSPORT: '' } });
  let buf = '';
  const linhas: any[] = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      linhas.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const espera = async (id: number) => {
    for (let t = 0; t < 100; t++) {
      const l = linhas.find((x) => x.id === id);
      if (l) return l;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`sem resposta ${id}`);
  };
  const envia = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
  envia({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
  const init = await espera(1);
  assert.equal(init.result.serverInfo.name, 'hoc-guard');
  envia({ jsonrpc: '2.0', method: 'notifications/initialized' });
  envia({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const lista = await espera(2);
  const nomes = lista.result.tools.map((t: { name: string }) => t.name);
  assert.ok(nomes.includes('guard_login'));
  assert.ok(nomes.includes('guard_check_compliance'));
  child.kill();
  await once(child, 'exit');
});
