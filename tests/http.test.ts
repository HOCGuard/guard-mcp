import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createNodeServer, request as httpRequest, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { AutomationsClient } from '../src/automations-client.ts';
import { loadConfig } from '../src/config.ts';
import { clientIp, createHttpApp, ExpiringMap, ipRateKey, loadHttpConfig, RateLimiter, tokenFitsResource, type HttpApp } from '../src/http.ts';
import { coreOnlyFetch, CoreOnlyError, REMOTE_SCOPES, REMOTE_TOOL_SCOPES, type RemoteRequestScope } from '../src/remote.ts';
import { SitesClient } from '../src/sites-client.ts';

// Core falso: grava o que chega (com o Authorization) e responde pela rota do teste.
type Chamada = { method: string; url: string; auth: string | undefined; servico: unknown };
type Resposta = { status: number; body?: unknown; headers?: Record<string, string> };
type Rota = (c: Chamada) => Promise<Resposta> | Resposta | undefined;

let core: Server;
let coreBase: string;
let chamadas: Chamada[] = [];
let rotas: Rota = () => undefined;

let mcp: Server;
let app: HttpApp;
let mcpUrl: string;
let port: number;

const RECURSO = 'http://127.0.0.1/mcp';

/** JWT de teste (assinatura falsa: o MCP não verifica, quem verifica é o core). */
function jwt(sub: string, claims: Record<string, unknown> = {}): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ sub, iss: coreBase, aud: RECURSO, ...claims })}.assinatura`;
}

const LOCAIS = ['guard_check_compliance', 'guard_add_consent_point', 'guard_generate_cookie_banner', 'guard_create_banner', 'guard_generate_policy', 'guard_make_compliant', 'guard_login', 'guard_login_check', 'guard_logout'];

before(async () => {
  core = createNodeServer((req, res) => {
    req.resume();
    req.on('end', async () => {
      const chamada: Chamada = { method: req.method ?? 'GET', url: req.url ?? '', auth: req.headers.authorization, servico: req.headers['x-service-token'] };
      chamadas.push(chamada);
      const r = (await rotas(chamada)) ?? { status: 404, body: { detail: 'rota não mockada' } };
      res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers });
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
async function cliente(token: string | undefined, modo: 'moderno' | 'legado' = 'moderno', base = mcpUrl, extra: () => Record<string, string> = () => ({})) {
  const ultima: { status?: number; www?: string | null } = {};
  const transport = new StreamableHTTPClientTransport(new URL(base), {
    ...(token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {}),
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      for (const [k, v] of Object.entries(extra())) headers.set(k, v);
      const r = await fetch(url, { ...init, headers });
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
  const { c } = await cliente(jwt('tok-lista'));
  const { tools } = await c.listTools();
  const nomes = tools.map((t) => t.name).sort();
  assert.deepEqual(nomes, Object.keys(REMOTE_TOOL_SCOPES).sort());
  for (const local of LOCAIS) assert.ok(!nomes.includes(local), local);
  await c.close();
});

test('remoto: nada do que o servidor anuncia cita ferramenta que ele não tem', async () => {
  const { c } = await cliente(jwt('tok-textos'));
  const { tools } = await c.listTools();
  const remotas = new Set(Object.keys(REMOTE_TOOL_SCOPES));
  const citadas = (t: string) => [...t.matchAll(/guard_[a-z][a-z_]*[a-z]/g)].map((m) => m[0]).filter((n) => !remotas.has(n));
  for (const t of tools) assert.deepEqual(citadas(JSON.stringify(t)), [], t.name);
  // O conector não lê código, e a declaração exigida pelo Google vai inteira.
  assert.ok(tools.every((t) => !/(no|do|seu) código/.test(JSON.stringify(t))));
  assert.match(tools.find((t) => t.name === 'guard_write_document_draft')!.description ?? '', /treinar IA.*requisitos de Uso Limitado/);
  const instrucoes = c.getInstructions() ?? '';
  assert.match(instrucoes, /guard_scan_site/);
  assert.deepEqual(citadas(instrucoes), []);
  // Os códigos vêm da própria ferramenta: código novo sem versão remota falha aqui.
  const lista = await c.callTool({ name: 'guard_explain', arguments: {} });
  const { codes } = JSON.parse((lista.content as Array<{ text: string }>)[0]!.text) as { codes: string[] };
  assert.ok(codes.length >= 4);
  for (const code of codes) {
    const r = await c.callTool({ name: 'guard_explain', arguments: { finding_code: code } });
    assert.match(JSON.stringify(r.content), /comoCorrigir/);
    assert.deepEqual(citadas(JSON.stringify(r.content)), [], code);
  }
  await c.close();
});

test('remoto: toda ferramenta tem título e diz se só lê ou se muda dados', async () => {
  const { c } = await cliente(jwt('tok-anotacoes'));
  const { tools } = await c.listTools();
  for (const t of tools) {
    assert.ok(t.name.length <= 64, t.name);
    assert.ok(t.annotations?.title, `${t.name} sem título`);
    assert.notEqual(t.annotations?.readOnlyHint === true, t.annotations?.destructiveHint === true, `${t.name}: marque uma das duas`);
  }
  await c.close();
});

test('remoto: quem lê sites pede também scan, senão o Guard não oferece a permissão', () => {
  for (const [nome, escopos] of Object.entries(REMOTE_TOOL_SCOPES)) {
    if (escopos.some((e) => /gcc\.(audit|sites):/.test(e))) assert.ok(escopos.includes('scan'), nome);
  }
  assert.ok(REMOTE_SCOPES.includes('scan'));
});

test('cliente 2025 (legado, sem estado) também lista as remotas', async () => {
  const { c } = await cliente(jwt('tok-legado'), 'legado');
  const { tools } = await c.listTools();
  assert.ok(tools.some((t) => t.name === 'guard_scan_site'));
  assert.ok(!tools.some((t) => t.name === 'guard_login'));
  await c.close();
});

test('repassa o Bearer da requisição só ao core, sem o token de serviço', async () => {
  rotas = (ch) => (ch.url.startsWith('/api/v1/gcc/purposes') ? { status: 200, body: { data: [{ id: 'p1', name: 'Newsletter' }] } } : undefined);
  const tokA = jwt('tok-A');
  const { c } = await cliente(tokA);
  const r = await c.callTool({ name: 'guard_list_purposes', arguments: {} });
  assert.ok(!r.isError, JSON.stringify(r.content));
  assert.ok(chamadas.length > 0);
  for (const ch of chamadas) {
    assert.equal(ch.auth, `Bearer ${tokA}`);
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
  const { c, ultima } = await cliente(jwt('tok-morto'));
  await assert.rejects(c.callTool({ name: 'guard_list_purposes', arguments: {} }));
  assert.equal(ultima.status, 401);
  assert.match(ultima.www ?? '', /error="invalid_token"/);
  assert.match(ultima.www ?? '', /resource_metadata="/);
  await c.close().catch(() => {});
});

test('core recusa por escopo (403): resposta HTTP 403 insufficient_scope com o escopo da ferramenta', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:auth:insufficient-scope', detail: 'sem escopo' } });
  const { c, ultima } = await cliente(jwt('tok-curto'));
  await assert.rejects(c.callTool({ name: 'guard_write_document_draft', arguments: { tipo: 'privacy', titulo: 'Política', markdown: '## Quem somos\n\nTexto.' } }));
  assert.equal(ultima.status, 403);
  assert.match(ultima.www ?? '', /error="insufficient_scope"/);
  assert.match(ultima.www ?? '', /scope="[^"]*write:gcc\.policy:tenant/);
  await c.close().catch(() => {});
});

test('remoto: as 4 ferramentas de automações usam o Bearer, só falam com o core e o 403 scope-missing vira desafio', async () => {
  const novas = ['guard_list_automations', 'guard_get_automation', 'guard_search_steps', 'guard_check_automation'];
  for (const n of novas) assert.deepEqual(REMOTE_TOOL_SCOPES[n], ['read:workflow:tenant'], n);
  assert.ok(REMOTE_SCOPES.includes('read:workflow:tenant'));
  for (const n of ['guard_propose_automation', 'guard_list_automation_proposals', 'guard_cancel_automation_proposal']) assert.deepEqual(REMOTE_TOOL_SCOPES[n], ['propose:workflow:tenant'], n);
  assert.ok(REMOTE_SCOPES.includes('propose:workflow:tenant'));
  const tok = jwt('tok-auto');
  const { c } = await cliente(tok);
  const { tools } = await c.listTools();
  for (const n of novas) assert.ok(tools.some((t) => t.name === n), n);
  rotas = () => ({ status: 200, body: { data: { workflows: [], total: 0 } } });
  const ok = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.ok(!(ok as { isError?: boolean }).isError);
  assert.equal(chamadas.at(-1)!.url, '/api/v1/workflows');
  assert.equal(chamadas.at(-1)!.auth, `Bearer ${tok}`);
  await c.close();
  // scope-missing do core: o servidor devolve 403 insufficient_scope com o escopo da ferramenta.
  rotas = () => ({ status: 403, body: { type: 'https://docs.haganah.com/problems/scope-missing', title: 'Forbidden' } });
  const { c: c2, ultima } = await cliente(jwt('tok-auto2'));
  await assert.rejects(c2.callTool({ name: 'guard_search_steps', arguments: {} }));
  assert.equal(ultima.status, 403);
  assert.match(ultima.www ?? '', /error="insufficient_scope"/);
  assert.match(ultima.www ?? '', /scope="[^"]*read:workflow:tenant/);
  await c2.close().catch(() => {});
  // Propor: o desafio de step-up pede propose:workflow:tenant.
  const { c: c3, ultima: ultima3 } = await cliente(jwt('tok-auto3'));
  await assert.rejects(c3.callTool({ name: 'guard_propose_automation', arguments: { nome: 'A', quando: { tipo: 'x' }, passos: [{ tipo: 'y' }] } }));
  assert.equal(ultima3.status, 403);
  assert.match(ultima3.www ?? '', /scope="[^"]*propose:workflow:tenant/);
  await c3.close().catch(() => {});
  // Fora do core: nunca sai o Bearer.
  const f = coreOnlyFetch('https://core.exemplo', {}, (async () => new Response('{}')) as typeof fetch);
  await assert.rejects(f('https://outro.exemplo/api/v1/workflows', { headers: { authorization: 'Bearer x' } }), CoreOnlyError);
});

test('requisições concorrentes não trocam o token', async () => {
  const [tokA, tokB] = [jwt('tok-A'), jwt('tok-B')];
  const nome = (auth: string | undefined) => (auth === `Bearer ${tokA}` ? 'tok-A' : auth === `Bearer ${tokB}` ? 'tok-B' : 'outro');
  rotas = async (ch) => {
    // A demora mais que B: as duas ficam em voo ao mesmo tempo.
    if (nome(ch.auth) === 'tok-A') await new Promise((r) => setTimeout(r, 150));
    return { status: 200, body: { data: [{ id: 'p', name: `de ${nome(ch.auth)}` }] } };
  };
  const [a, b] = await Promise.all([cliente(tokA), cliente(tokB)]);
  const [ra, rb] = await Promise.all([
    a.c.callTool({ name: 'guard_list_purposes', arguments: {} }),
    b.c.callTool({ name: 'guard_list_purposes', arguments: {} }),
  ]);
  const texto = (r: typeof ra) => JSON.stringify(r.content);
  assert.match(texto(ra), /de tok-A/);
  assert.match(texto(rb), /de tok-B/);
  assert.doesNotMatch(texto(ra), /tok-B/);
  assert.doesNotMatch(texto(rb), /tok-A/);
  await a.c.close();
  await b.c.close();
});

test('Origin fora da lista: 403', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { origin: 'https://malicioso.exemplo', authorization: `Bearer ${jwt('tok')}`, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  assert.equal(chamadas.length, 0);
});

test('Host diferente do público: recusado', async () => {
  const r = await hostRequest('/mcp', { host: 'malicioso.exemplo', authorization: `Bearer ${jwt('tok')}`, 'content-type': 'application/json' });
  assert.equal(r.status, 421);
  const prm = await hostRequest('/.well-known/oauth-protected-resource', { host: 'malicioso.exemplo' }, 'GET', '');
  assert.equal(prm.status, 421);
});

test('corpo acima do limite: 413', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { authorization: `Bearer ${jwt('tok')}`, 'content-type': 'application/json' }, body: 'x'.repeat(30_000) });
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

// --- recusas da revisão de segurança (Hguard-3440) ------------------------

/** Outra instância do app com env própria (limite de taxa, proxy). */
async function subir(env: Record<string, string>): Promise<{ url: string; port: number; fechar: () => Promise<void> }> {
  const cfg = loadHttpConfig({
    GUARD_MCP_PORT: '1',
    GUARD_MCP_PUBLIC_URL: RECURSO,
    GUARD_AUTH_URL: coreBase,
    GUARD_REQUEST_TIMEOUT_MS: '5000',
    ...env,
  });
  const outro = createHttpApp(cfg, { onError: () => {} });
  const srv = createNodeServer(outro.handle);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const a = srv.address();
  const p = typeof a === 'object' && a ? a.port : 0;
  return {
    url: `http://127.0.0.1:${p}/mcp`,
    port: p,
    fechar: async () => {
      await outro.close();
      srv.close();
    },
  };
}

const POST_MCP = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

test('429 por IP antes da autenticação', async () => {
  const s = await subir({ GUARD_MCP_RATE_LIMIT: '2' });
  const st = [];
  for (let i = 0; i < 3; i++) st.push((await fetch(s.url, { method: 'POST', headers: POST_MCP, body: '{}' })).status);
  assert.deepEqual(st, [401, 401, 429]);
  await s.fechar();
});

test('429 por token só depois que o core aceitou o token; token recusado não ganha cota', async () => {
  const s = await subir({ GUARD_MCP_RATE_LIMIT: '3', GUARD_MCP_TRUST_PROXY: 'true' });
  let n = 0;
  const ipNovo = () => ({ 'x-forwarded-for': `10.0.0.${++n}` });

  // Token que o core recusa: IPs diferentes, nunca 429 (só 401).
  rotas = () => ({ status: 401, body: { error: 'invalid_token' } });
  const inventado = jwt('inventado');
  for (let i = 0; i < 6; i++) {
    const r = await fetch(s.url, {
      method: 'POST',
      headers: { ...POST_MCP, ...ipNovo(), authorization: `Bearer ${inventado}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'guard_list_purposes', arguments: {} } }),
    });
    assert.notEqual(r.status, 429);
  }

  // Token aceito: a partir do aceite, a cota dele conta mesmo trocando de IP.
  rotas = () => ({ status: 200, body: { data: [] } });
  const bom = jwt('bom');
  const { c, ultima } = await cliente(bom, 'moderno', s.url, ipNovo);
  await c.callTool({ name: 'guard_list_purposes', arguments: {} });
  let recusado = false;
  for (let i = 0; i < 5 && !recusado; i++) {
    try {
      await c.callTool({ name: 'guard_list_purposes', arguments: {} });
    } catch {
      recusado = true;
    }
  }
  assert.ok(recusado);
  assert.equal(ultima.status, 429);
  await c.close().catch(() => {});
  await s.fechar();
});

test('balde de IP esgotado: token aceito passa, desconhecido leva 429, aceito acima da cota leva 429', async () => {
  const s = await subir({ GUARD_MCP_RATE_LIMIT: '3' });
  const chama = (token: string) =>
    fetch(s.url, {
      method: 'POST',
      headers: { ...POST_MCP, authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'guard_list_purposes', arguments: {} } }),
    });
  rotas = () => ({ status: 200, body: { data: [] } });
  const bom = jwt('bom-ip');
  // Primeira chamada: o core aceita o token (consome 1 do balde de IP).
  const { c } = await cliente(bom, 'moderno', s.url);
  await c.callTool({ name: 'guard_list_purposes', arguments: {} });
  await c.close().catch(() => {});
  // Esgota o balde de IP com token desconhecido (core recusa).
  rotas = () => ({ status: 401, body: { error: 'invalid_token' } });
  const desconhecido = jwt('desconhecido-ip');
  const st: number[] = [];
  for (let i = 0; i < 6; i++) st.push((await chama(desconhecido)).status);
  assert.equal(st[st.length - 1], 429);
  // Balde esgotado: desconhecido segue 429, aceito passa.
  assert.equal((await chama(desconhecido)).status, 429);
  rotas = () => ({ status: 200, body: { data: [] } });
  assert.notEqual((await chama(bom)).status, 429);
  // Aceito acima da própria cota: 429 pelo tokLimiter.
  const sts: number[] = [];
  for (let i = 0; i < 6; i++) sts.push((await chama(bom)).status);
  assert.ok(sts.includes(429));
  await s.fechar();
});

test('IP do cliente: X-Forwarded-For e CF-Connecting-IP com e sem a env', () => {
  const req = (headers: Record<string, string>) => ({ headers, socket: { remoteAddress: '172.18.0.5' } }) as never;
  const ambos = { 'x-forwarded-for': '1.1.1.1, 2.2.2.2', 'cf-connecting-ip': '3.3.3.3' };
  assert.equal(clientIp(req(ambos), 'off'), '172.18.0.5');
  assert.equal(clientIp(req(ambos), 'xff'), '2.2.2.2');
  assert.equal(clientIp(req({ 'x-forwarded-for': 'lixo' }), 'xff'), '172.18.0.5');
  assert.equal(clientIp(req(ambos), 'cloudflare'), '3.3.3.3');
  assert.equal(clientIp(req({ 'x-forwarded-for': '1.1.1.1' }), 'cloudflare'), undefined);
  assert.equal(clientIp(req({ 'cf-connecting-ip': 'não é ip' }), 'cloudflare'), undefined);
  assert.throws(() => loadHttpConfig({ GUARD_MCP_PORT: '1', GUARD_MCP_PUBLIC_URL: RECURSO, GUARD_MCP_TRUST_PROXY: 'sim' }));
});

test('cloudflare: sem CF-Connecting-IP recusa; com ele segue para a autenticação', async () => {
  const s = await subir({ GUARD_MCP_TRUST_PROXY: 'cloudflare' });
  const sem = await fetch(s.url, { method: 'POST', headers: { ...POST_MCP, 'x-forwarded-for': '1.1.1.1' }, body: '{}' });
  assert.equal(sem.status, 403);
  const com = await fetch(s.url, { method: 'POST', headers: { ...POST_MCP, 'cf-connecting-ip': '1.1.1.1' }, body: '{}' });
  assert.equal(com.status, 401);
  await s.fechar();
});

test('core responde 3xx: não segue o redirecionamento', async () => {
  rotas = (ch) => (ch.url.startsWith('/seguiu') ? { status: 200, body: { data: [] } } : { status: 302, headers: { location: `${coreBase}/seguiu` } });
  const { c } = await cliente(jwt('tok-redir'));
  const r = await c.callTool({ name: 'guard_list_purposes', arguments: {} });
  assert.ok(r.isError);
  assert.ok(chamadas.length > 0);
  assert.ok(chamadas.every((ch) => !ch.url.startsWith('/seguiu')));
  await c.close();
});

test('413 com corpo chunked sem Content-Length', async () => {
  const status = await new Promise<number>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt('tok')}`, 'transfer-encoding': 'chunked' } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    for (let i = 0; i < 4; i++) req.write('x'.repeat(10_000));
    req.end();
  });
  assert.equal(status, 413);
  assert.equal(chamadas.length, 0);
});

test('405 em método não permitido no PRM', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/.well-known/oauth-protected-resource`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('allow'), 'GET');
});

test('Bearer com mais de 8192 caracteres: 401 invalid_token sem chamar o core', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { ...POST_MCP, authorization: `Bearer ${'a'.repeat(9000)}` }, body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  assert.equal(chamadas.length, 0);
});

test('Origin: null é recusado', async () => {
  const r = await fetch(mcpUrl, { method: 'POST', headers: { ...POST_MCP, origin: 'null', authorization: `Bearer ${jwt('tok')}` }, body: '{}' });
  assert.equal(r.status, 403);
  assert.equal(chamadas.length, 0);
});

test('token do pacote local (aud = guard-mcp) ou de outro emissor: 401 invalid_token sem chamar o core', async () => {
  const casos = [jwt('local', { aud: 'guard-mcp' }), jwt('outro-iss', { iss: 'https://outro.exemplo' }), 'opaco-sem-pontos', jwt('sem-aud', { aud: undefined })];
  for (const tok of casos) {
    const r = await fetch(mcpUrl, { method: 'POST', headers: { ...POST_MCP, authorization: `Bearer ${tok}` }, body: '{}' });
    assert.equal(r.status, 401, tok);
    const www = r.headers.get('www-authenticate') ?? '';
    assert.match(www, /error="invalid_token"/);
    assert.match(www, /resource_metadata="/);
  }
  assert.equal(chamadas.length, 0);
  assert.ok(tokenFitsResource(jwt('ok', { aud: ['guard-mcp', RECURSO] }), RECURSO, coreBase));
});

test('remoto: guard_scan_site não cai no /api/v1/consent/audit quando o gcc recusa', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:agent:blocked', motivo: 'agent-route-not-allowed', detail: 'Rota fechada.' } });
  const { c } = await cliente(jwt('tok-scan'));
  const r = await c.callTool({ name: 'guard_scan_site', arguments: { url: 'https://site.exemplo' } });
  assert.ok(r.isError);
  assert.ok(chamadas.length > 0);
  assert.ok(chamadas.every((ch) => !ch.url.includes('/consent/audit')), JSON.stringify(chamadas));
  await c.close();
});

test('remoto: mensagens de erro não mandam rodar guard_login', async () => {
  rotas = () => ({ status: 403, body: {} });
  const { c } = await cliente(jwt('tok-msg'));
  for (const [name, args] of [
    ['guard_list_documents', {}],
    ['guard_get_scan_status', { scan_id: 'gcc:01ABC' }],
    ['guard_list_purposes', {}],
    ['guard_search_law', { consulta: 'consentimento' }],
  ] as const) {
    const r = await c.callTool({ name, arguments: args });
    assert.doesNotMatch(JSON.stringify(r.content), /guard_login/, name);
    assert.match(JSON.stringify(r.content), /Reconecte o Guard no seu assistente/, name);
    assert.doesNotMatch(JSON.stringify(r.content), /antes desta versão/, name);
  }
  await c.close();
});

test('remoto: automações e sites sem conexão mandam reconectar, não rodar guard_login', async () => {
  const config = { ...loadConfig({}), remote: true };
  const semToken = { currentToken: async () => null, forceRefresh: async () => null };
  for (const pedido of [() => new AutomationsClient(config, semToken).list(), () => new SitesClient(config, semToken).catalog()]) {
    await assert.rejects(pedido(), (e: Error) => /Reconecte o Guard no seu assistente/.test(e.message) && !/guard_login/.test(e.message));
  }
});

test('mapa com prazo: teto rígido descarta o mais antigo', () => {
  const m = new ExpiringMap<number>(3);
  for (let i = 0; i < 5; i++) m.set(`k${i}`, i, Date.now() + 60_000);
  assert.equal(m.size, 3);
  assert.equal(m.get('k0'), undefined);
  assert.equal(m.get('k4'), 4);
  const venc = new ExpiringMap<number>(10);
  venc.set('a', 1, 1000);
  venc.set('b', 2, 5000);
  assert.equal(venc.get('b', 2000), 2);
  assert.equal(venc.size, 1);
});

test('limitador: encher o mapa com IPs novos não zera quem está no limite', () => {
  const rl = new RateLimiter(2, 5);
  const now = 1_000_000;
  assert.equal(rl.take('alvo', now), 0);
  assert.equal(rl.take('alvo', now), 0);
  assert.ok(rl.take('alvo', now) > 0);
  for (let i = 0; i < 50; i++) rl.take(`novo${i}`, now);
  assert.ok(rl.take('alvo', now) > 0);
  assert.ok(rl.size <= 5);
});

test('limitador: mapa cheio de vivas recusa a chave nova, e libera após vencer', () => {
  const rl = new RateLimiter(10, 3);
  const now = 1_000_000;
  for (const k of ['a', 'b', 'c']) assert.equal(rl.take(k, now), 0);
  assert.ok(rl.take('d', now) > 0);
  assert.equal(rl.take('a', now), 0);
  assert.equal(rl.take('d', now + 61_000), 0);
});

test('limite por IP: IPv6 da mesma /48 divide a cota; IPv4 mapeado vale como IPv4', () => {
  assert.equal(ipRateKey('2001:db8:1:2::1'), ipRateKey('2001:db8:1:ffff:aaaa:bbbb:cccc:dddd'));
  assert.notEqual(ipRateKey('2001:db8:1:2::1'), ipRateKey('2001:db8:2:2::1'));
  assert.equal(ipRateKey('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(ipRateKey('::ffff:102:304'), '1.2.3.4');
  assert.equal(ipRateKey('1.2.3.4'), '1.2.3.4');
  const rl = new RateLimiter(1);
  assert.equal(rl.take(ipRateKey('2001:db8::1')), 0);
  assert.ok(rl.take(ipRateKey('2001:db8::ffff')) > 0);
});

test('limitador cheio: chave nova recebe recusa e loga', () => {
  let avisos = 0;
  const rl = new RateLimiter(10, 2, () => avisos++);
  const now = 1_000_000;
  rl.take('a', now);
  rl.take('b', now);
  assert.equal(rl.size, 2);
  assert.ok(rl.take('desconhecido', now) > 0);
  assert.ok(avisos >= 1);
});

test('limitadores separados: IPs não enchem o mapa dos tokens', () => {
  const ips = new RateLimiter(5, 3);
  const toks = new RateLimiter(5, 3);
  toks.take('tokA');
  for (let i = 0; i < 20; i++) ips.take(`ip${i}`);
  assert.equal(toks.size, 1);
  assert.equal(toks.take('tokB'), 0);
  assert.equal(toks.size, 2);
});
