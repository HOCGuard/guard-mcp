import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.ts';
import { PURPOSES_LOGIN_SCOPE } from '../src/purposes-client.ts';
import { createRemoteServer, REMOTE_TOOL_SCOPES } from '../src/remote.ts';

type Resposta = { status: number; body?: unknown } | undefined;

let http: Server;
let base: string;
let chamadas: { method: string; url: string; auth: string | undefined }[] = [];
let rotas: (url: string) => Resposta = () => undefined;
let dir: string;
let credPath: string;

before(async () => {
  http = createHttpServer((req, res) => {
    chamadas.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers['authorization'] as string | undefined });
    const r = rotas(req.url ?? '') ?? { status: 404, body: { detail: 'rota não mockada' } };
    res.setHeader('content-type', 'application/json');
    res.writeHead(r.status);
    res.end(r.body === undefined ? '' : JSON.stringify(r.body));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const addr = http.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  dir = await mkdtemp(join(tmpdir(), 'hocguard-sites-'));
  credPath = join(dir, 'credentials.json');
});

after(async () => {
  http.close();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  chamadas = [];
  rotas = padrao;
  await login('read:gcc.sites:tenant');
});

async function login(scope: string) {
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt-do-usuario', expires_at: Date.now() + 3_600_000, scope }));
}

async function client() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0.0.0' });
  const server = createServer({
    apiUrl: 'http://127.0.0.1:1', tenant: 'public', requestTimeoutMs: 5000,
    sdkUrl: 'https://guard.test/sdk/banner.js', serviceToken: undefined,
    authUrl: base, credentialsPath: credPath,
  });
  await Promise.all([server.connect(b), c.connect(a)]);
  return c;
}

async function chamar(nome: string, args: Record<string, unknown> = {}) {
  const c = await client();
  const r = await c.callTool({ name: nome, arguments: args });
  await c.close();
  const texto = (r as { content: { text: string }[] }).content[0]!.text;
  return { texto, erro: (r as { isError?: boolean }).isError === true, json: () => JSON.parse(texto) as any };
}

const nao = { estado: 'nao_instalado' };
const LOJA = {
  id: 's-loja', nome: 'Loja', dominio: 'www.hocguard.com', tipo: 'site', chave: 'k1', chaves: {},
  sdks: {
    banner: { estado: 'instalado' }, rodape: { estado: 'instalado', paginas: 12 },
    escuta: { estado: 'instalado', desde: '2026-12-22T10:00:00.000Z' }, selo: nao, central: nao,
  },
};
const APP = {
  id: 's-app', nome: 'Portal', dominio: 'app.hocguard.com', tipo: 'app', chave: 'k2', chaves: {},
  sdks: { banner: nao, rodape: nao, escuta: nao, selo: nao, central: nao },
};

const RODAPE = {
  config: {
    modo: 'barra', alinhamento: 'direita', tema: 'claro', guard: ['termos', 'seguranca', 'preferencias'],
    empresa: [], ordem: [], iconeEscolhas: true, copyright: null,
    regra: { tipo: 'so', caminhos: ['', '/blog/*'] },
  },
  versao: 3,
  itens: [
    { id: 'g:termos', nome: 'Termos de uso', origem: 'guard', href: 'https://trust.hocguard.com/termos' },
    { id: 'g:preferencias', nome: 'Preferências de cookies', origem: 'guard', preferencias: true },
  ],
  deFora: [
    { chave: 'seguranca', nome: 'Relatar falha de segurança', motivo: 'sem_contato' },
    { chave: 'privacidade', nome: 'Política de privacidade', motivo: 'nao_publicado' },
    { chave: 'preferencias', nome: 'Preferências de cookies', motivo: 'sem_banner' },
  ],
  guard: [], temBanner: true, paginas: 12, ultimoSinal: '2026-12-22T10:00:00.000Z', trecho: '<script></script>', chave: 'k1',
};

function padrao(url: string): Resposta {
  if (url === '/api/v1/gcc/instalar') return { status: 200, body: { sites: [LOJA, APP] } };
  if (url === '/api/v1/gcc/sites/s-loja/rodape') return { status: 200, body: RODAPE };
  return undefined;
}

test('as duas ferramentas aparecem como só leitura, no stdio e no remoto', async () => {
  const c = await client();
  const { tools } = await c.listTools();
  for (const nome of ['guard_list_site_sdks', 'guard_get_footer']) {
    const t = tools.find((x) => x.name === nome);
    assert.ok(t, nome);
    assert.equal(t!.annotations?.readOnlyHint, true, nome);
    assert.equal(t!.annotations?.destructiveHint, false, nome);
    assert.deepEqual(REMOTE_TOOL_SCOPES[nome], ['scan', 'read:gcc.sites:tenant'], nome);
  }
  await c.close();
  assert.ok(PURPOSES_LOGIN_SCOPE.split(' ').includes('read:gcc.sites:tenant'));
});

test('lista os dois sites com contagem, próximo passo e link', async () => {
  const r = (await chamar('guard_list_site_sdks')).json();
  assert.equal(r.total, 2);
  assert.deepEqual(r.sites[0], {
    site: 's-loja', nome: 'Loja', dominio: 'www.hocguard.com', tipo: 'site', instalados: '3 de 5',
    sdks: LOJA.sdks, proximo_passo: null, link: `${base}/privacidade/instalar`,
  });
  assert.equal(r.sites[1].instalados, '0 de 5');
  assert.match(r.sites[1].proximo_passo, /Banner de cookies/);
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0]!.auth, 'Bearer jwt-do-usuario');
});

test('sem sinal vem antes do banner que falta no próximo passo', async () => {
  const semSinal = { ...APP, sdks: { ...APP.sdks, selo: nao, rodape: { estado: 'sem_sinal', desde: '2026-11-01T00:00:00.000Z' } } };
  rotas = () => ({ status: 200, body: { sites: [semSinal] } });
  const r = (await chamar('guard_list_site_sdks')).json();
  assert.match(r.sites[0].proximo_passo, /Rodapé de confiança/);
  assert.match(r.sites[0].proximo_passo, /sinal/);
});

test('filtra por id, domínio e URL (com www, http e caminho)', async () => {
  for (const site of ['s-loja', 'hocguard.com', 'WWW.HocGuard.com', 'http://hocguard.com/produtos?x=1', 'https://www.hocguard.com']) {
    const r = (await chamar('guard_list_site_sdks', { site })).json();
    assert.equal(r.total, 1, site);
    assert.equal(r.sites[0].site, 's-loja', site);
  }
});

test('site inexistente ou texto inválido: erro "Site não encontrado na conta"', async () => {
  for (const site of ['blog.hocguard.com', 'isso não é site', '../purposes']) {
    for (const nome of ['guard_list_site_sdks', 'guard_get_footer']) {
      const r = await chamar(nome, { site });
      assert.ok(r.erro, `${nome} ${site}`);
      assert.match(r.texto, /Site não encontrado na conta/);
    }
  }
  assert.ok(chamadas.every((c) => c.url === '/api/v1/gcc/instalar'));
});

test('rodapé: formato legível a partir do domínio', async () => {
  const r = (await chamar('guard_get_footer', { site: 'https://hocguard.com' })).json();
  assert.deepEqual(r, {
    modo: 'barra',
    regra_na_frase: 'Só em /blog/*',
    links: [
      { nome: 'Termos de uso', endereco: 'https://trust.hocguard.com/termos' },
      { nome: 'Preferências de cookies', abre: 'as preferências do banner' },
    ],
    de_fora: [
      { nome: 'Relatar falha de segurança', motivo: 'Falta um contato publicado.' },
      { nome: 'Política de privacidade', motivo: 'Ainda não há nada publicado para o link levar.' },
      { nome: 'Preferências de cookies', motivo: 'O site está sem banner publicado.' },
    ],
    paginas: 12,
    ultimo_sinal: '2026-12-22T10:00:00.000Z',
    link_configurar: `${base}/privacidade/instalar/s-loja/rodape`,
  });
});

test('regra de páginas em frase', async () => {
  const casos: [unknown, string][] = [
    [{ tipo: 'todas' }, 'Em todas as páginas'],
    [{ tipo: 'so', caminhos: ['/a', '/b'] }, 'Só em 2 páginas'],
    [{ tipo: 'so', caminhos: [] }, 'Em nenhuma página'],
    [{ tipo: 'exceto', caminhos: ['/a'] }, 'Em todas, menos /a'],
    [{ tipo: 'exceto', caminhos: ['/a', '/b'] }, 'Em todas, menos 2 páginas'],
    [{ tipo: 'exceto', caminhos: [] }, 'Em todas as páginas'],
  ];
  for (const [regra, frase] of casos) {
    rotas = (url) => (url.endsWith('/rodape') ? { status: 200, body: { ...RODAPE, config: { ...RODAPE.config, regra } } } : padrao(url));
    assert.equal((await chamar('guard_get_footer', { site: 's-loja' })).json().regra_na_frase, frase);
  }
});

test('dois sites no mesmo domínio: o rodapé pede o id', async () => {
  const gemeo = { ...APP, id: 's-loja-app', nome: 'Loja app', dominio: 'hocguard.com' };
  rotas = (url) => (url === '/api/v1/gcc/instalar' ? { status: 200, body: { sites: [LOJA, gemeo] } } : padrao(url));
  const r = await chamar('guard_get_footer', { site: 'hocguard.com' });
  assert.ok(r.erro);
  assert.match(r.texto, /s-loja\b.*s-loja-app/s);
  assert.equal(chamadas.length, 1);
  assert.equal((await chamar('guard_list_site_sdks', { site: 'hocguard.com' })).json().total, 2);
  assert.equal((await chamar('guard_get_footer', { site: 's-loja' })).json().modo, 'barra');
});

test('sem login e sem scope local: pede guard_login sem chamar a API', async () => {
  for (const preparar of [() => rm(credPath, { force: true }), () => login('scan generate')]) {
    await preparar();
    const r = await chamar('guard_list_site_sdks');
    assert.ok(r.erro);
    assert.match(r.texto, /guard_login/);
    assert.match(r.texto, /read:gcc\.sites:tenant/);
  }
  assert.equal(chamadas.length, 0);
});

test('403 com o scope no login: falta permissão na conta, sem mandar entrar de novo', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:auth:insufficient-scope', detail: 'sem escopo' } });
  for (const nome of ['guard_list_site_sdks', 'guard_get_footer']) {
    const r = await chamar(nome, { site: 's-loja' });
    assert.ok(r.erro, nome);
    assert.match(r.texto, /não tem permissão.*administrador/);
    assert.doesNotMatch(r.texto, /guard_login/);
  }
});

test('remoto: 403 com o scope no token é falta de permissão, sem mandar reconectar', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:auth:insufficient-scope', detail: 'sem escopo' } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0.0.0' });
  const server = createRemoteServer(
    { apiUrl: 'http://127.0.0.1:1', tenant: 'public', requestTimeoutMs: 5000, sdkUrl: 'https://guard.test/sdk/banner.js', serviceToken: undefined, authUrl: base, credentialsPath: credPath },
    { token: 'jwt-remoto', clientId: 'x', scopes: [] },
  );
  await Promise.all([server.connect(b), c.connect(a)]);
  const r = await c.callTool({ name: 'guard_list_site_sdks', arguments: {} });
  await c.close();
  const texto = (r as { content: { text: string }[] }).content[0]!.text;
  assert.match(texto, /não tem permissão.*administrador/);
  assert.doesNotMatch(texto, /[Rr]econecte/);
});

test('login que já pediu o scope e não o recebeu: falta permissão na conta', async () => {
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt', expires_at: Date.now() + 3_600_000, scope: 'scan generate', sites: 'pedido' }));
  const r = await chamar('guard_list_site_sdks');
  assert.match(r.texto, /não tem permissão.*administrador/);
  assert.doesNotMatch(r.texto, /guard_login/);
  assert.equal(chamadas.length, 0);
});

test('login antigo sem o scope: frase pedindo para entrar de novo', async () => {
  await login('scan generate');
  const r = await chamar('guard_list_site_sdks');
  assert.match(r.texto, /^Seu login não permite ver os sites da empresa\. Rode guard_login/);
});

test('outros erros do Guard viram mensagem própria', async () => {
  const casos: [Resposta, RegExp][] = [
    [{ status: 403, body: { type: 'urn:hoc:error:gcc:agent-route-not-allowed' } }, /não libera/],
    [{ status: 403, body: { type: 'urn:hoc:error:agent:blocked', detail: 'Fora do horário liberado.' } }, /Fora do horário liberado\./],
    [{ status: 404, body: { type: 'urn:hoc:error:gcc:rodape-site-nao-encontrado' } }, /Site não encontrado na conta/],
    [{ status: 404, body: { message: 'Route not found' } }, /404/],
    [{ status: 500 }, /500/],
  ];
  for (const [resposta, esperado] of casos) {
    rotas = (url) => (url.endsWith('/rodape') ? resposta : padrao(url));
    const r = await chamar('guard_get_footer', { site: 's-loja' });
    assert.ok(r.erro);
    assert.match(r.texto, esperado);
  }
});
