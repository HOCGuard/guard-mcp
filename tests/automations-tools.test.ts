import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.ts';
import { conferirSchema } from '../src/tools/automations.ts';

type Chamada = { method: string; url: string; auth: string | undefined; body: any };
type Rota = (c: Chamada) => { status: number; body?: unknown; headers?: Record<string, string> } | undefined;

let http: Server;
let base: string;
let chamadas: Chamada[] = [];
let rotas: Rota = () => undefined;
let dir: string;
let credPath: string;

before(async () => {
  http = createHttpServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const chamada: Chamada = { method: req.method ?? 'GET', url: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined };
      chamadas.push(chamada);
      const r = rotas(chamada) ?? { status: 404, body: { detail: 'rota não mockada' } };
      res.setHeader('content-type', 'application/json');
      for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
      res.writeHead(r.status);
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const addr = http.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  dir = await mkdtemp(join(tmpdir(), 'hocguard-auto-'));
  credPath = join(dir, 'credentials.json');
});

after(async () => {
  http.close();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  chamadas = [];
  rotas = () => undefined;
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt-auto', expires_at: Date.now() + 3_600_000, scope: 'read:workflow:tenant propose:workflow:tenant' }));
});

async function client() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0.0.0' });
  const server = createServer({ apiUrl: 'http://127.0.0.1:1', tenant: 'public', requestTimeoutMs: 5000, sdkUrl: 'https://guard.test/sdk/banner.js', serviceToken: undefined, authUrl: base, credentialsPath: credPath });
  await Promise.all([server.connect(b), c.connect(a)]);
  return c;
}
const corpo = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const erro = (r: unknown) => (r as { isError?: boolean }).isError === true;

const ID = '3f2a1c9e-7b4d-4e8a-9c11-0a1b2c3d4e5f';
const PASSO = { tipo: 'enviar_email', campos: { para: 'a@b.com' } };
const RASCUNHO = { nome: 'Avisar DPO', quando: { tipo: 'consentimento_revogado' }, passos: [PASSO] };

test('listar: monta a query, manda o token e devolve workflows e total', async () => {
  rotas = () => ({ status: 200, body: { data: { workflows: [{ cod_workflow: ID, nome: 'A', ativo: true, comeco: { tipo: 'gcc.consentimento.revogado', nome: 'Consentimento revogado' } }], total: 1 } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: { nome: 'avis o', ativo: true, page: 2, limit: 10 } });
  assert.ok(!erro(r));
  assert.equal(chamadas[0]!.method, 'GET');
  const u = new URL(chamadas[0]!.url, 'http://x');
  assert.equal(u.pathname, '/api/v1/workflows');
  assert.equal(u.searchParams.get('nome'), 'avis o');
  assert.equal(u.searchParams.get('ativo'), 'true');
  assert.equal(u.searchParams.get('page'), '2');
  assert.equal(u.searchParams.get('limit'), '10');
  assert.equal(chamadas[0]!.auth, 'Bearer jwt-auto');
  const out = JSON.parse(corpo(r));
  assert.equal(out.total, 1);
  assert.equal(out.automacoes[0].comeco.tipo, 'gcc.consentimento.revogado');
  await c.close();
});

test('listar sem filtro: sem query', async () => {
  rotas = () => ({ status: 200, body: { data: { workflows: [], total: 0 } } });
  const c = await client();
  await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.equal(chamadas[0]!.url, '/api/v1/workflows');
  await c.close();
});

test('ler: chama /simples e repassa os avisos', async () => {
  rotas = () => ({ status: 200, body: { data: { cod_workflow: ID, nome: 'A', ativo: true, nr_versao_atual: 3, comeco: { tipo: 'x', nome: 'X' }, formato: 'simples', automacao: { nome: 'A', quando: { tipo: 'x' }, passos: [] }, avisos: ['Tem um passo que o formato simples não mostra.'] } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_get_automation', arguments: { id: ID } });
  assert.equal(chamadas[0]!.url, `/api/v1/workflows/${ID}/simples`);
  const out = JSON.parse(corpo(r));
  assert.equal(out.formato, 'simples');
  assert.deepEqual(out.avisos, ['Tem um passo que o formato simples não mostra.']);
  await c.close();
});

test('ler: 404 vira mensagem útil e 503 pede nova tentativa', async () => {
  const c = await client();
  rotas = () => ({ status: 404, body: {} });
  let r = await c.callTool({ name: 'guard_get_automation', arguments: { id: ID } });
  assert.ok(erro(r));
  assert.match(corpo(r), /não encontrada.*guard_list_automations/);
  rotas = () => ({ status: 503, body: {} });
  r = await c.callTool({ name: 'guard_get_automation', arguments: { id: ID } });
  assert.ok(erro(r));
  assert.match(corpo(r), /indisponíveis agora/);
  await c.close();
});

test('403 de plano ou pacote: mensagem curta, sem mecânica interna', async () => {
  rotas = () => ({ status: 403, body: { type: 'https://docs.haganah.com/problems/forbidden', title: 'Forbidden' } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.ok(erro(r));
  assert.equal(corpo(r), 'Automações pelo assistente não estão liberadas para esta empresa.');
  await c.close();
});

test('429 pede para esperar (usa retry-after), 413 e 400 têm mensagem própria', async () => {
  const c = await client();
  const respostas = [
    { status: 429, headers: { 'retry-after': '60' }, body: {} },
    { status: 429, body: {} },
    { status: 413, body: {} },
    { status: 400, body: { title: 'Bad Request', detail: 'O id da automação precisa ser um UUID.' } },
  ];
  rotas = () => respostas[chamadas.length - 1];
  let r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.ok(erro(r));
  assert.match(corpo(r), /Espere 60 segundos e tente de novo/);
  r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.match(corpo(r), /Espere um minuto/);
  assert.match(corpo(r), /Muitas conferências/);
  r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.match(corpo(r), /grande demais/);
  r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.match(corpo(r), /precisa ser um UUID/);
  await c.close();
});

test('403 do portão do agente: repassa o detail do core', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:agent:blocked', motivo: 'area-fora-do-plano', detail: 'Automações pelo assistente não estão liberadas para esta empresa.' } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_get_automation', arguments: { id: ID } });
  assert.ok(erro(r));
  assert.equal(corpo(r), 'Automações pelo assistente não estão liberadas para esta empresa.');
  await c.close();
});

test('403 scope-missing: login sem a permissão, manda rodar guard_login sem argumento', async () => {
  rotas = () => ({ status: 403, body: { type: 'https://docs.haganah.com/problems/scope-missing', title: 'Forbidden', detail: 'faltou read:workflow:tenant' } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.ok(erro(r));
  assert.match(corpo(r), /não tem a permissão.*Rode guard_login \(sem argumento\)/);
  assert.doesNotMatch(corpo(r), /read:workflow/);
  await c.close();
});

test('buscar passos: query com busca e papel', async () => {
  rotas = () => ({ status: 200, body: { data: { passos: [{ tipo: 'enviar_email', papel: 'passo', nome: 'Enviar e-mail', paraQue: 'Avisa alguém', campos: [] }], total: 1 } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_search_steps', arguments: { busca: 'e-mail', papel: 'passo' } });
  const u = new URL(chamadas[0]!.url, 'http://x');
  assert.equal(u.pathname, '/api/v1/workflows/agente/passos');
  assert.equal(u.searchParams.get('busca'), 'e-mail');
  assert.equal(u.searchParams.get('papel'), 'passo');
  const ps = JSON.parse(corpo(r));
  assert.equal(ps.total, 1);
  assert.equal(ps.passos[0].tipo, 'enviar_email');
  await c.close();
});

test('conferir ok: POST com o rascunho, mostra pendências e saídas, diz que nada foi gravado', async () => {
  rotas = () => ({ status: 200, body: { data: { ok: true, pendencias: ['Falta o destinatário'], saidas: [{ passo: 'Avisar', para: 'e-mail', destino: 'a@b.com' }] } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.equal(chamadas[0]!.method, 'POST');
  assert.equal(chamadas[0]!.url, '/api/v1/workflows/agente/conferir');
  assert.equal(chamadas[0]!.auth, 'Bearer jwt-auto');
  assert.deepEqual(chamadas[0]!.body, RASCUNHO);
  const out = JSON.parse(corpo(r));
  assert.equal(out.ok, true);
  assert.deepEqual(out.pendencias, ['Falta o destinatário']);
  assert.equal(out.saidas.length, 1);
  assert.match(out.aviso, /nada foi gravado/);
  await c.close();
});

test('conferir com problemas: não é erro, devolve os problemas para corrigir', async () => {
  rotas = () => ({ status: 200, body: { data: { ok: false, problemas: ['Passo 1: tipo desconhecido'] } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_check_automation', arguments: RASCUNHO });
  assert.ok(!erro(r));
  const out = JSON.parse(corpo(r));
  assert.equal(out.ok, false);
  assert.deepEqual(out.problemas, ['Passo 1: tipo desconhecido']);
  assert.match(out.proximo_passo, /Corrija/);
  assert.equal(out.saidas, undefined);
  await c.close();
});

test('sem login: pede guard_login e não chama o core', async () => {
  await rm(credPath, { force: true });
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.ok(erro(r));
  assert.match(corpo(r), /guard_login/);
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('login sem a permissão de automações: recusa antes de chamar o core', async () => {
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt', expires_at: Date.now() + 3_600_000, scope: 'read:gcc.policy:tenant' }));
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.ok(erro(r));
  assert.match(corpo(r), /não permite consultar automações/);
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('schemas recusam entrada inválida', async () => {
  const c = await client();
  const invalidas: Array<[string, Record<string, unknown>]> = [
    ['guard_list_automations', { page: 0 }],
    ['guard_list_automations', { limit: 101 }],
    ['guard_get_automation', { id: 'não-é-uuid' }],
    ['guard_search_steps', { papel: 'fim' }],
    ['guard_search_steps', { busca: 'x'.repeat(101) }],
    ['guard_check_automation', { ...RASCUNHO, passos: [] }],
    ['guard_check_automation', { ...RASCUNHO, nome: 'n'.repeat(121) }],
  ];
  for (const [name, args] of invalidas) {
    const r = await c.callTool({ name, arguments: args }).catch(() => ({ isError: true }));
    assert.ok(erro(r), `${name} ${JSON.stringify(args).slice(0, 40)}`);
  }
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('conferirSchema: máximo de 12 passos, operador e valor da condição', () => {
  assert.ok(conferirSchema.safeParse({ ...RASCUNHO, passos: Array(12).fill(PASSO) }).success);
  assert.ok(!conferirSchema.safeParse({ ...RASCUNHO, passos: Array(13).fill(PASSO) }).success);
  assert.ok(!conferirSchema.safeParse({ ...RASCUNHO, passos: [{ ...PASSO, condicao: { dado: 'x', operador: 'parecido' } }] }).success);
  assert.ok(conferirSchema.safeParse({ ...RASCUNHO, passos: [{ ...PASSO, condicao: { dado: 'x', operador: 'existe' } }] }).success);
});

test('429 fora do conferir: texto neutro', async () => {
  rotas = () => ({ status: 429, body: {} });
  const c = await client();
  const r = await c.callTool({ name: 'guard_list_automations', arguments: {} });
  assert.match(corpo(r), /Muitos pedidos seguidos\. Espere um minuto/);
  assert.doesNotMatch(corpo(r), /conferências/);
  await c.close();
});

const PROPOSTA = {
  id: ID,
  nome: 'Avisar DPO',
  situacao: 'pendente',
  automacao_id: null,
  criada_em: '2026-12-10T10:00:00.000Z',
  expira_em: '2026-12-17T10:00:00.000Z',
  decidida_em: null,
  automacao_resultado_id: null,
  link: `/privacidade/propostas-agentes?id=${ID}`,
  pendencias: ['Escolher a conta do Slack'],
  saidas: [{ passo: 'Avisar', para: 'slack', destino: '#dpo' }],
};

test('propor ok: POST no core, link absoluto, texto de pendente e desligada, saídas e pendências', async () => {
  rotas = () => ({ status: 201, body: { data: PROPOSTA } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_propose_automation', arguments: { ...RASCUNHO, automacao_id: ID } });
  assert.ok(!erro(r));
  assert.equal(chamadas[0]!.method, 'POST');
  assert.equal(chamadas[0]!.url, '/api/v1/workflows/agente/propostas');
  assert.equal(chamadas[0]!.auth, 'Bearer jwt-auto');
  assert.deepEqual(chamadas[0]!.body, { ...RASCUNHO, automacao_id: ID });
  const out = JSON.parse(corpo(r));
  assert.equal(out.link, `${base}/privacidade/propostas-agentes?id=${ID}`);
  assert.equal(out.situacao, 'pendente');
  assert.match(out.aviso, /PENDENTE: nada foi criado nem ligado/);
  assert.match(out.aviso, /DESLIGADA/);
  assert.deepEqual(out.pendencias, ['Escolher a conta do Slack']);
  assert.equal(out.saidas.length, 1);
  await c.close();
});

test('propor com problemas: mostra os problemas para corrigir', async () => {
  rotas = () => ({ status: 400, body: { type: 'https://docs.haganah.com/problems/automacao-invalida', code: 'automacao-invalida', detail: 'A automação tem problemas. Corrija e mande de novo.', problemas: ['Passo 1: tipo desconhecido'] } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO });
  assert.ok(erro(r));
  assert.match(corpo(r), /- Passo 1: tipo desconhecido/);
  assert.match(corpo(r), /guard_check_automation/);
  await c.close();
});

test('propor mudança em automação avançada: manda propor uma nova', async () => {
  rotas = () => ({ status: 400, body: { type: 'https://docs.haganah.com/problems/automacao-avancada', code: 'automacao-avancada', detail: 'x' } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_propose_automation', arguments: { ...RASCUNHO, automacao_id: ID } });
  assert.ok(erro(r));
  assert.match(corpo(r), /avançada.*Proponha uma automação nova/);
  await c.close();
});

test('propor: 404 do alvo, 429 limite-propostas, 403 scope-missing', async () => {
  const c = await client();
  rotas = () => ({ status: 404, body: { code: 'workflow-nao-encontrado' } });
  assert.match(corpo(await c.callTool({ name: 'guard_propose_automation', arguments: { ...RASCUNHO, automacao_id: ID } })), /não encontrada/);
  rotas = () => ({ status: 429, body: { type: 'urn:hoc:error:agent:blocked', status: 429, motivo: 'limite-propostas', detail: 'A conexão Claude chegou a 10 propostas e ficou pausada por 1 hora.' } });
  assert.match(corpo(await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO })), /ficou pausada por 1 hora/);
  rotas = () => ({ status: 429, body: { code: 'limite-propostas' } });
  assert.match(corpo(await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO })), /limite de propostas/);
  rotas = () => ({ status: 403, body: { type: 'https://docs.haganah.com/problems/scope-missing', title: 'Forbidden' } });
  const r = await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO });
  assert.match(corpo(r), /não tem a permissão.*guard_login/);
  assert.doesNotMatch(corpo(r), /propose:workflow/);
  await c.close();
});

test('propor sem a permissão no login guardado: nem chama o core', async () => {
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt-auto', expires_at: Date.now() + 3_600_000, scope: 'read:workflow:tenant' }));
  const c = await client();
  const r = await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO });
  assert.ok(erro(r));
  assert.match(corpo(r), /não permite propor/);
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('listar propostas: GET, links absolutos', async () => {
  rotas = () => ({ status: 200, body: { data: { propostas: [PROPOSTA], total: 1 } } });
  const c = await client();
  const out = JSON.parse(corpo(await c.callTool({ name: 'guard_list_automation_proposals', arguments: {} })));
  assert.equal(chamadas[0]!.method, 'GET');
  assert.equal(chamadas[0]!.url, '/api/v1/workflows/agente/propostas');
  assert.equal(out.total, 1);
  assert.equal(out.propostas[0].link, `${base}/privacidade/propostas-agentes?id=${ID}`);
  await c.close();
});

test('desistir: POST no id, 409 já decidida e 410 vencida', async () => {
  rotas = () => ({ status: 200, body: { data: { ...PROPOSTA, situacao: 'desistida' } } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: ID } });
  assert.ok(!erro(r));
  assert.equal(chamadas[0]!.method, 'POST');
  assert.equal(chamadas[0]!.url, `/api/v1/workflows/agente/propostas/${ID}/desistir`);
  assert.equal(JSON.parse(corpo(r)).situacao, 'desistida');
  rotas = () => ({ status: 409, body: { code: 'proposta-ja-decidida' } });
  const r409 = await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: ID } });
  assert.ok(erro(r409));
  assert.match(corpo(r409), /já foi decidida/);
  rotas = () => ({ status: 410, body: { code: 'proposta-expirada' } });
  assert.match(corpo(await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: ID } })), /passou do prazo/);
  rotas = () => ({ status: 404, body: {} });
  assert.match(corpo(await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: ID } })), /Proposta ou automação não encontrada/);
  const inval = await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: 'x' } }).catch(() => ({ isError: true }));
  assert.ok(erro(inval));
  await c.close();
});

test('link de outra origem não vira link (propor e listar); listar só mostra os campos conhecidos', async () => {
  const c = await client();
  for (const ruim of ['https://evil.exemplo/x', '//evil.exemplo/x']) {
    rotas = () => ({ status: 201, body: { data: { ...PROPOSTA, link: ruim } } });
    const out = JSON.parse(corpo(await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO })));
    assert.equal(out.link, undefined, ruim);
  }
  rotas = () => ({ status: 200, body: { data: { propostas: [{ ...PROPOSTA, link: 'https://evil.exemplo/x', segredo: 'x' }], total: 1 } } });
  const l = JSON.parse(corpo(await c.callTool({ name: 'guard_list_automation_proposals', arguments: {} })));
  assert.equal(l.propostas[0].link, undefined);
  assert.equal(l.propostas[0].segredo, undefined);
  assert.equal(l.propostas[0].id, ID);
  await c.close();
});

test('403 scope-missing ao propor diz propor; 409 que não é já-decidida mostra o detail do core', async () => {
  const c = await client();
  rotas = () => ({ status: 403, body: { type: 'https://docs.haganah.com/problems/scope-missing' } });
  assert.match(corpo(await c.callTool({ name: 'guard_propose_automation', arguments: RASCUNHO })), /permissão para propor automações/);
  assert.match(corpo(await c.callTool({ name: 'guard_list_automations', arguments: {} })), /permissão para consultar automações/);
  rotas = () => ({ status: 409, body: { code: 'outro-conflito', detail: 'Conflito X do core.' } });
  const r = await c.callTool({ name: 'guard_cancel_automation_proposal', arguments: { id: ID } });
  assert.equal(corpo(r), 'Conflito X do core.');
  await c.close();
});
