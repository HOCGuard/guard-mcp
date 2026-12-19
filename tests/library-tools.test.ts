import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.ts';
import { termoDoId } from '../src/tools/library.ts';

// Imita as rotas da biblioteca do gcc (Hguard-3964). Cada teste define `rotas`;
// tudo o que chega fica em `chamadas`. Os itens são cópias do acervo real.
type Chamada = { method: string; url: string; auth: string | undefined };
type Rota = (c: Chamada) => { status: number; body?: unknown } | undefined;

let http: Server;
let base: string;
let chamadas: Chamada[] = [];
let rotas: Rota = () => undefined;
let dir: string;
let credPath: string;

before(async () => {
  http = createHttpServer((req, res) => {
    const chamada: Chamada = { method: req.method ?? 'GET', url: decodeURIComponent(req.url ?? ''), auth: req.headers.authorization };
    chamadas.push(chamada);
    const r = rotas(chamada) ?? { status: 404, body: { type: 'urn:hoc:error:gcc:biblioteca-nao-encontrado', detail: 'Este item não está na biblioteca.' } };
    res.setHeader('content-type', 'application/json');
    res.writeHead(r.status);
    res.end(r.body === undefined ? '' : JSON.stringify(r.body));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const addr = http.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  dir = await mkdtemp(join(tmpdir(), 'hocguard-lex-'));
  credPath = join(dir, 'credentials.json');
});

after(async () => {
  http.close();
  await rm(dir, { recursive: true, force: true });
});

const login = (scope: string) => writeFile(credPath, JSON.stringify({ access_token: 'jwt', expires_at: Date.now() + 3_600_000, scope }));

beforeEach(async () => {
  chamadas = [];
  rotas = () => undefined;
  await login('read:gcc.policy:tenant read:gcc.audit:tenant');
});

async function client() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0.0.0' });
  const server = createServer({ apiUrl: 'http://127.0.0.1:1', tenant: 'public', requestTimeoutMs: 5000, sdkUrl: 'https://guard.test/sdk/banner.js', serviceToken: undefined, authUrl: base, credentialsPath: credPath });
  await Promise.all([server.connect(b), c.connect(a)]);
  return c;
}
const corpo = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const json = (r: unknown) => JSON.parse(corpo(r)) as Record<string, any>;
const erro = (r: unknown) => (r as { isError?: boolean }).isError === true;

const VIGENCIA = { tom: 'vale', rotulo: 'Em vigor desde 18/09/2020' };
const CAPUT = 'Os agentes de tratamento devem adotar medidas de segurança, técnicas e administrativas aptas a proteger os dados pessoais de acessos não autorizados e de situações acidentais ou ilícitas de destruição, perda, alteração, comunicação ou qualquer forma de tratamento inadequado ou ilícito.';
const PARA1 = 'A autoridade nacional poderá dispor sobre padrões técnicos mínimos para tornar aplicável o disposto no caput deste artigo.';
const ART46 = {
  id: 'lgpd:art_46', norma: 'lgpd', rotulo: 'art. 46', citacao: 'LGPD, art. 46', situacao: 'vigente', conferido: true,
  texto: `Art. 46. ${CAPUT} § 1º ${PARA1}`,
  fonte: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm#art46', vigencia: VIGENCIA,
  trechos: [
    { id: 'lgpd:art_46__caput', rotulo: 'caput', citacao: 'LGPD, art. 46, caput', situacao: 'vigente', texto: CAPUT, nivel: 0 },
    { id: 'lgpd:art_46__para_1', rotulo: '§ 1º', citacao: 'LGPD, art. 46, § 1º', situacao: 'vigente', texto: PARA1, nivel: 0 },
  ],
  redacoes: [{ texto: 'x', de: null, ate: null }],
  ligacoes: { controles: [], leis: [], cwe: [], owasp: [], testes: [] },
};
const CTRL = {
  id: 'hoc-27001:ctrl_5-31', norma: 'hoc-27001', rotulo: 'controle 5.31', titulo: 'Requisitos legais, estatutários, regulatórios e contratuais',
  tituloIso: 'Legal, statutory, regulatory and contractual requirements', citacao: 'HOC-27001, controle 5.31', situacao: 'vigente', conferido: false,
  texto: 'A empresa sabe quais leis, regras de órgãos reguladores e contratos tratam de segurança e de dados no seu caso, e acompanha o que precisa cumprir.',
  fonte: null, vigencia: { tom: 'vale', rotulo: 'Em vigor' }, trechos: [], redacoes: [], ligacoes: { controles: [], leis: [], cwe: [], owasp: [], testes: [] },
};
const OWASP = {
  id: 'owasp-2025:cat_A01', norma: 'owasp-2025', rotulo: 'A01:2025', titulo: 'Broken Access Control', citacao: 'OWASP Top 10:2025 A01', situacao: 'vigente',
  conferido: true, atribuicao: 'OWASP Foundation, CC BY-SA 4.0', texto: '', fonte: 'https://top10.owasp.org/2025/', vigencia: { tom: 'vale', rotulo: 'Em vigor' },
  trechos: [], redacoes: [], ligacoes: { controles: [], leis: [], cwe: [], owasp: [], testes: [] },
};
const CWE = {
  id: 'cwe:cwe_326', norma: 'cwe', rotulo: 'CWE-326', titulo: 'Inadequate Encryption Strength', citacao: 'CWE-326', situacao: 'vigente', conferido: true,
  usoNoMitre: 'com_revisao', ressalva: 'O MITRE aceita este CWE para classificar falhas só com revisão.',
  texto: 'The product stores or transmits sensitive data using an encryption scheme that is theoretically sound, but is not strong enough for the level of protection required.',
  fonte: 'https://cwe.mitre.org/data/definitions/326.html', vigencia: { tom: 'vale', rotulo: 'Em vigor' }, trechos: [], redacoes: [], ligacoes: { controles: [], leis: [], cwe: [], owasp: [], testes: [] },
};
const VETADO = {
  id: 'lgpd:art_28', norma: 'lgpd', rotulo: 'art. 28', citacao: 'LGPD, art. 28 (vetado)', situacao: 'vetado', conferido: true, texto: '',
  fonte: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm#art28', vigencia: { tom: 'nao_vale', rotulo: 'Vetado' },
  trechos: [{ id: 'lgpd:art_28__caput', rotulo: 'caput', citacao: 'LGPD, art. 28, caput (vetado)', situacao: 'vetado', texto: '', nivel: 0 }],
  redacoes: [], ligacoes: { controles: [], leis: [], cwe: [], owasp: [], testes: [] },
};
const DE_OUTRA = (id: string, citacao: string) => ({ total: 1, contagem: { todas: 1, leis: 1, guias: 0, tecnicas: 0, hoc: 0 }, resultados: [{ id, tipo: 'item', norma: id.split(':')[0], normaCurto: 'CDC', estante: 'leis', citacao, trecho: '...', situacao: 'vigente', conferido: true }] });
const VAZIA = { total: 0, contagem: { todas: 0, leis: 0, guias: 0, tecnicas: 0, hoc: 0 }, resultados: [] };

const itens: Record<string, unknown> = { 'lgpd:art_46': ART46, 'hoc-27001:ctrl_5-31': CTRL, 'owasp-2025:cat_A01': OWASP, 'cwe:cwe_326': CWE, 'lgpd:art_28': VETADO };
const rotaDoItem: Rota = (c) => {
  const m = c.url.match(/^\/api\/v1\/gcc\/biblioteca\/itens\/([^/?]+)$/);
  if (!m) return undefined;
  const pedido = m[1]!;
  const raiz = pedido.replace(/__.*$/, '');
  const item = itens[raiz];
  if (!item) return undefined;
  return { status: 200, body: pedido === raiz ? item : { ...(item as object), trechoPedido: pedido } };
};

test('as três ferramentas da biblioteca aparecem como só leitura', async () => {
  const c = await client();
  const { tools } = await c.listTools();
  for (const nome of ['guard_search_law', 'guard_cite_law', 'guard_law_in_company']) {
    const t = tools.find((x) => x.name === nome);
    assert.ok(t, nome);
    assert.equal(t!.annotations?.readOnlyHint, true, nome);
  }
  const cite = tools.find((x) => x.name === 'guard_cite_law')!;
  assert.match(cite.description ?? '', /nunca escreva "conforme a ISO"/);
  assert.match(cite.description ?? '', /atribuição/);
  assert.match(cite.description ?? '', /ressalva/);
  assert.match(c.getInstructions() ?? '', /guard_cite_law/);
  await c.close();
});

test('cita o artigo inteiro: citação pronta, texto literal, vigência, fonte e índice dos pedaços', async () => {
  rotas = rotaDoItem;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgpd:art_46' } }));
  assert.equal(r.existe, true);
  assert.equal(r.id, 'lgpd:art_46');
  assert.equal(r.citacao, 'LGPD, art. 46');
  assert.equal(r.texto, ART46.texto);
  assert.equal(r.vigencia, 'Em vigor desde 18/09/2020');
  assert.equal(r.conferido, true);
  assert.equal(r.fonte, ART46.fonte);
  assert.deepEqual(r.trechos, [{ id: 'lgpd:art_46__caput', citacao: 'LGPD, art. 46, caput' }, { id: 'lgpd:art_46__para_1', citacao: 'LGPD, art. 46, § 1º' }]);
  assert.deepEqual(r.avisos, []);
  // Sem histórico nem ligações: só o que o agente cita.
  assert.equal(r.redacoes, undefined);
  assert.equal(r.ligacoes, undefined);
  assert.equal(chamadas.at(-1)!.url, '/api/v1/gcc/biblioteca/itens/lgpd:art_46');
  assert.equal(chamadas.at(-1)!.auth, 'Bearer jwt');
  await c.close();
});

test('cita só o pedaço pedido, com a citação e o texto dele', async () => {
  rotas = rotaDoItem;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgpd:art_46__para_1' } }));
  assert.equal(r.id, 'lgpd:art_46__para_1');
  assert.equal(r.citacao, 'LGPD, art. 46, § 1º');
  assert.equal(r.texto, PARA1);
  assert.deepEqual(r.item, { id: 'lgpd:art_46', citacao: 'LGPD, art. 46' });
  assert.equal(r.trechos, undefined);
  await c.close();
});

test('norma HOC sai com conferido:false e o aviso de não dizer "conforme a ISO", sem o título da ISO', async () => {
  rotas = rotaDoItem;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'hoc-27001:ctrl_5-31' } }));
  assert.equal(r.conferido, false);
  assert.equal(r.citacao, 'HOC-27001, controle 5.31');
  assert.equal(r.texto, CTRL.texto);
  assert.equal(r.tituloIso, undefined);
  assert.ok(r.avisos.some((a: string) => /nunca escreva "conforme a ISO"/.test(a)));
  await c.close();
});

test('OWASP vai com a atribuição e sem texto; CWE com a ressalva', async () => {
  rotas = rotaDoItem;
  const c = await client();
  const o = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'owasp-2025:cat_A01' } }));
  assert.equal(o.atribuicao, 'OWASP Foundation, CC BY-SA 4.0');
  assert.equal(o.texto, '');
  assert.equal(o.titulo, 'Broken Access Control');
  assert.ok(o.avisos.some((a: string) => a.includes('OWASP Foundation, CC BY-SA 4.0')));
  const w = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'cwe:cwe_326' } }));
  assert.equal(w.ressalva, CWE.ressalva);
  assert.ok(w.avisos.includes(CWE.ressalva));
  await c.close();
});

test('dispositivo vetado: sem texto e com o aviso de que não vale', async () => {
  rotas = rotaDoItem;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgpd:art_28' } }));
  assert.equal(r.situacao, 'vetado');
  assert.equal(r.texto, '');
  assert.equal(r.vigencia, 'Vetado');
  assert.ok(r.avisos.some((a: string) => /não vale \(vetado\)/.test(a)));
  await c.close();
});

test('ID que não existe: não inventa nem troca de lei, devolve a norma e a dica da busca', async () => {
  rotas = (c) => {
    // Como no acervo real: o art. 100 existe em outras leis (CDC, ECA...), não na LGPD.
    if (c.url.startsWith('/api/v1/gcc/biblioteca/busca')) return { status: 200, body: DE_OUTRA('cdc:art_100', 'CDC, art. 100') };
    if (c.url === '/api/v1/gcc/biblioteca/normas/lgpd') return { status: 200, body: { norma: { chave: 'lgpd', curto: 'LGPD', nome: 'Lei 13.709/2018', conferido: true }, vigencia: VIGENCIA, itens: [{ id: 'lgpd:art_1' }, { id: 'lgpd:art_2' }] } };
    return rotaDoItem(c);
  };
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgpd:art_100' } }));
  assert.equal(r.existe, false);
  assert.equal(r.texto, undefined);
  assert.equal(r.citacao, undefined);
  assert.match(r.mensagem, /Não cite nada/);
  assert.deepEqual(r.sugestoes, []);
  assert.match(r.dica, /Não cite outra lei no lugar/);
  assert.deepEqual(r.norma, { chave: 'lgpd', citacao: 'LGPD', nome: 'Lei 13.709/2018', itens: 2 });
  // A busca foi pelo dispositivo legível, não pelo ID cru.
  assert.ok(chamadas.some((ch) => ch.url.startsWith('/api/v1/gcc/biblioteca/busca?q=art+100')));
  await c.close();
});

test('ID com a norma digitada errada: "você quis dizer" e o mesmo item na norma certa', async () => {
  rotas = (c) => {
    if (c.url.startsWith('/api/v1/gcc/biblioteca/busca?q=lgdp')) return { status: 200, body: { ...VAZIA, voceQuisDizer: { chave: 'lgpd', curto: 'LGPD', nome: 'Lei 13.709/2018' } } };
    // "art 46" sozinho acha o art. 46 de outras leis: a sugestão não pode ser uma delas.
    if (c.url.startsWith('/api/v1/gcc/biblioteca/busca')) return { status: 200, body: DE_OUTRA('cdc:art_46', 'CDC, art. 46') };
    return rotaDoItem(c);
  };
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgdp:art_46' } }));
  assert.equal(r.sugestoes.length, 1);
  assert.equal(r.existe, false);
  assert.deepEqual(r.voce_quis_dizer, { chave: 'lgpd', citacao: 'LGPD', nome: 'Lei 13.709/2018' });
  assert.equal(r.sugestoes[0].id, 'lgpd:art_46');
  assert.equal(r.sugestoes[0].citacao, 'LGPD, art. 46');
  await c.close();
});

test('chave que não é norma nenhuma: só então sugere de outras normas, avisando', async () => {
  rotas = (c) => (c.url.startsWith('/api/v1/gcc/biblioteca/busca?q=art') ? { status: 200, body: DE_OUTRA('cdc:art_46', 'CDC, art. 46') } : c.url.startsWith('/api/v1/gcc/biblioteca/busca') ? { status: 200, body: VAZIA } : undefined);
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'xyzw:art_46' } }));
  assert.equal(r.sugestoes[0].id, 'cdc:art_46');
  assert.match(r.dica, /outras normas/);
  await c.close();
});

test('texto que não é ID vira sugestões da busca, preferindo a mesma norma', async () => {
  rotas = (c) =>
    c.url.startsWith('/api/v1/gcc/biblioteca/busca')
      ? { status: 200, body: { total: 1, contagem: { todas: 1, leis: 1, guias: 0, tecnicas: 0, hoc: 0 }, resultados: [{ id: 'lgpd:art_46', tipo: 'item', norma: 'lgpd', normaCurto: 'LGPD', estante: 'leis', citacao: 'LGPD, art. 46', trecho: 'Os agentes de tratamento devem adotar medidas de segurança...', situacao: 'vigente', conferido: true }] } }
      : undefined;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_cite_law', arguments: { id: 'LGPD art. 46' } }));
  assert.equal(r.existe, false);
  assert.equal(r.sugestoes[0].id, 'lgpd:art_46');
  assert.equal(chamadas.filter((ch) => ch.url.includes('/itens/')).length, 0);
  await c.close();
});

test('busca devolve id, citação e só o começo do texto, com as marcas', async () => {
  rotas = (c) =>
    c.url.startsWith('/api/v1/gcc/biblioteca/busca')
      ? {
          status: 200,
          body: {
            termo: 'criptografia', total: 2, contagem: { todas: 2, leis: 0, guias: 0, tecnicas: 1, hoc: 1 },
            resultados: [
              { id: 'hoc-27001:ctrl_8-24', tipo: 'item', norma: 'hoc-27001', normaCurto: 'HOC-27001', estante: 'hoc', citacao: 'HOC-27001, controle 8.24', titulo: 'Uso de criptografia', trecho: 'Dado sensível guardado...', situacao: 'vigente', conferido: false },
              { id: 'cwe:cwe_326', tipo: 'item', norma: 'cwe', normaCurto: 'CWE', estante: 'tecnicas', citacao: 'CWE-326', trecho: 'The product stores...', situacao: 'vigente', conferido: true, usoNoMitre: 'com_revisao', ressalva: CWE.ressalva },
            ],
          },
        }
      : undefined;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_search_law', arguments: { consulta: 'criptografia', estante: 'hoc', limite: 5 } }));
  assert.equal(r.total, 2);
  assert.equal(r.resultados[0].conferido, false);
  assert.equal(r.resultados[0].comeco, 'Dado sensível guardado...');
  assert.equal(r.resultados[1].ressalva, CWE.ressalva);
  assert.equal(chamadas.at(-1)!.url, '/api/v1/gcc/biblioteca/busca?q=criptografia&limite=5&estante=hoc');
  await c.close();
});

test('busca com menos de 3 letras é recusada sem chamar o Guard', async () => {
  const c = await client();
  const r = await c.callTool({ name: 'guard_search_law', arguments: { consulta: 'lg' } });
  assert.ok(erro(r));
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('busca sem resultado traz o "você quis dizer" e o aviso de não citar de memória', async () => {
  rotas = () => ({ status: 200, body: { termo: 'lgdp', ...VAZIA, voceQuisDizer: { chave: 'lgpd', curto: 'LGPD', nome: 'Lei 13.709/2018' } } });
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_search_law', arguments: { consulta: 'lgdp' } }));
  assert.deepEqual(r.voce_quis_dizer, { chave: 'lgpd', citacao: 'LGPD', nome: 'Lei 13.709/2018' });
  assert.match(r.aviso, /Não cite de memória/);
  await c.close();
});

test('na sua empresa: testes ligados e resultado por site, sem dizer que a lei foi cumprida', async () => {
  rotas = (c) =>
    c.url === '/api/v1/gcc/biblioteca/itens/lgpd:art_46/empresa'
      ? {
          status: 200,
          body: {
            id: 'lgpd:art_46', norma: 'lgpd', conferido: true,
            sites: [{ site: 'hocguard.com', analises: [{ id: 'a1', analisadaEm: '2026-12-18T10:00:00Z' }] }],
            testes: [{ teste: 'tls', titulo: 'Conexão segura', cwe: [], owasp: [], veredito: 'corrigir', detalhe: 'TLS 1.0 aceito', sites: [{ site: 'hocguard.com', veredito: 'corrigir', detalhe: 'TLS 1.0 aceito' }] }],
            pior: 'corrigir', contagem: { corrigir: 1, melhorar: 0, conferir: 0, sem_medir: 0, certo: 0 }, resumo: '1 teste para corrigir',
          },
        }
      : undefined;
  const c = await client();
  const r = json(await c.callTool({ name: 'guard_law_in_company', arguments: { id: 'lgpd:art_46' } }));
  assert.equal(r.resumo, '1 teste para corrigir');
  assert.deepEqual(r.sites, ['hocguard.com']);
  assert.deepEqual(r.testes[0], { teste: 'tls', titulo: 'Conexão segura', veredito: 'corrigir', detalhe: 'TLS 1.0 aceito', sites: [{ site: 'hocguard.com', veredito: 'corrigir', detalhe: 'TLS 1.0 aceito' }] });
  assert.match(r.aviso, /não prova de cumprimento/);
  await c.close();
});

test('na sua empresa sem a permissão de ler análises: recusa antes de chamar o Guard', async () => {
  await login('read:gcc.policy:tenant');
  const c = await client();
  const r = await c.callTool({ name: 'guard_law_in_company', arguments: { id: 'lgpd:art_46' } });
  assert.ok(erro(r));
  assert.match(corpo(r), /não permite ler o resultado das análises/);
  assert.equal(chamadas.length, 0);
  await c.close();
});

test('portão do Guard bloqueia (área sem acesso): a frase do Guard chega ao agente', async () => {
  rotas = () => ({ status: 403, body: { type: 'urn:hoc:error:agent:blocked', motivo: 'area-sem-acesso', detail: 'A política da empresa não libera documentos para agentes.' } });
  const c = await client();
  const r = await c.callTool({ name: 'guard_cite_law', arguments: { id: 'lgpd:art_46' } });
  assert.ok(erro(r));
  assert.equal(corpo(r), 'A política da empresa não libera documentos para agentes.');
  await c.close();
});

test('termoDoId: o ID vira o atalho que a busca entende', () => {
  assert.deepEqual(termoDoId('lgpd:art_46__para_1'), { chave: 'lgpd', termo: 'art 46' });
  assert.deepEqual(termoDoId('hoc-27001:ctrl_8-24'), { chave: 'hoc-27001', termo: 'controle 8.24' });
  assert.deepEqual(termoDoId('cwe:cwe_319'), { chave: 'cwe', termo: 'cwe 319' });
  assert.deepEqual(termoDoId('owasp-2025:cat_A01'), { chave: 'owasp-2025', termo: 'a01' });
});
