import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer, type Server } from 'node:http';
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { parse } from '@babel/parser';
import { createServer } from '../src/server.ts';
import { createRemoteServer } from '../src/remote.ts';

// Trechos no formato que o gcc devolve (trechoDe).
const SCRIPT = '<script src="https://cdn.hocguard.com/sdk/rodape.js" data-site="k1" async></script>';
const DIV = '<div data-hoc-rodape></div>';
const BARRA = SCRIPT;
const ENCAIXE = `<!-- no rodapé do seu site -->\n${DIV}\n\n${SCRIPT}`;

let http: Server;
let base: string;
let dir: string;
let credPath: string;
let rodape: { modo: 'barra' | 'encaixe'; trecho: string | null };
const projetos: string[] = [];

before(async () => {
  http = createHttpServer((req, res) => {
    const body = req.url === '/api/v1/gcc/instalar'
      ? { sites: [{ id: 's1', nome: 'Loja', dominio: 'hocguard.com', tipo: 'site', sdks: {} }] }
      : { config: { modo: rodape.modo, regra: { tipo: 'todas' } }, itens: [], deFora: [], paginas: 0, ultimoSinal: null, trecho: rodape.trecho };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const addr = http.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  dir = await mkdtemp(join(tmpdir(), 'hocguard-footer-'));
  credPath = join(dir, 'credentials.json');
  await writeFile(credPath, JSON.stringify({ access_token: 'jwt', expires_at: Date.now() + 3_600_000, scope: 'read:gcc.sites:tenant' }));
});

after(async () => {
  http.close();
  await Promise.all([dir, ...projetos].map((p) => rm(p, { recursive: true, force: true })));
});

beforeEach(() => {
  rodape = { modo: 'barra', trecho: BARRA };
});

const encaixe = () => { rodape = { modo: 'encaixe', trecho: ENCAIXE }; };

const config = () => ({
  apiUrl: 'http://127.0.0.1:1', tenant: 'public', requestTimeoutMs: 5000,
  sdkUrl: 'https://guard.test/sdk/banner.js', serviceToken: undefined,
  authUrl: base, credentialsPath: credPath,
});

async function projeto(files: Record<string, string>) {
  const raiz = await mkdtemp(join(tmpdir(), 'hocguard-proj-'));
  projetos.push(raiz);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(raiz, path)), { recursive: true });
    await writeFile(join(raiz, path), content);
  }
  return raiz;
}

const ler = (raiz: string, path: string) => readFile(join(raiz, path), 'utf8');
const vezes = (s: string, parte: string) => s.split(parte).length - 1;
const parseia = (s: string) => parse(s, { sourceType: 'module', plugins: ['jsx', 'typescript'] });

async function instalar(project_path: string, extra: Record<string, unknown> = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([createServer(config()).connect(b), c.connect(a)]);
  const r = await c.callTool({ name: 'guard_install_footer', arguments: { site: 's1', project_path, ...extra } });
  await c.close();
  const texto = (r as { content: { text: string }[] }).content[0]!.text;
  return { texto, erro: (r as { isError?: boolean }).isError === true, json: () => JSON.parse(texto) as any };
}

const NEXT_PKG = '{"dependencies":{"next":"15.0.0"}}';
const LAYOUT = `export default function RootLayout({ children }) {
  return (
    <html lang="pt-BR">
      <body>
        {children}
      </body>
    </html>
  );
}
`;
const COM_FOOTER = LAYOUT.replace('{children}\n', '{children}\n        <footer className="pe">\n          <p>Loja</p>\n        </footer>\n');
const HTML = '<!doctype html>\n<html>\n  <head></head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n';
const HTML_FOOTER = HTML.replace('<div id="root"></div>', '<footer>\n      <p>Loja</p>\n    </footer>');

const PROJETOS: [string, string, Record<string, string>][] = [
  ['Next app router', 'app/layout.tsx', { 'package.json': NEXT_PKG, 'app/layout.tsx': LAYOUT }],
  ['Next com src/', 'src/app/layout.tsx', { 'package.json': NEXT_PKG, 'src/app/layout.tsx': LAYOUT }],
  ['Next pages router', 'pages/_document.tsx', { 'package.json': NEXT_PKG, 'pages/_app.tsx': 'export default () => null;', 'pages/_document.tsx': LAYOUT.replace('{children}', '<Main />\n        <NextScript />') }],
  ['Vite', 'index.html', { 'package.json': '{"devDependencies":{"vite":"7"}}', 'index.html': HTML, 'src/main.tsx': '' }],
  ['HTML puro', 'index.html', { 'index.html': HTML }],
];

for (const [nome, alvo, files] of PROJETOS) {
  test(`${nome}: barra insere uma vez antes de </body>; a segunda chamada diz ja_estava`, async () => {
    const raiz = await projeto(files);
    const r = (await instalar(raiz)).json();
    assert.deepEqual(r, { arquivo: alvo, mudanca: 'inserido', trecho: BARRA });
    const depois = await ler(raiz, alvo);
    assert.equal(vezes(depois, SCRIPT), 1);
    assert.match(depois, /rodape\.js"[^\n]*\n\s*<\/body>/);
    if (alvo.endsWith('.tsx')) parseia(depois);
    const deNovo = (await instalar(raiz)).json();
    assert.equal(deNovo.mudanca, 'ja_estava');
    assert.equal(deNovo.arquivo, alvo);
    assert.equal(await ler(raiz, alvo), depois);
  });
}

test('dry_run diz o que faria e não grava', async () => {
  const raiz = await projeto({ 'index.html': HTML });
  const r = (await instalar(raiz, { dry_run: true })).json();
  assert.deepEqual(r, { arquivo: 'index.html', mudanca: 'inserido', trecho: BARRA, dry_run: true, previa: [SCRIPT] });
  assert.equal(await ler(raiz, 'index.html'), HTML);
});

test('encaixe com <footer>: div dentro do rodapé e script antes de </body>, sem comentário HTML no JSX', async () => {
  encaixe();
  for (const [alvo, files] of [
    ['app/layout.tsx', { 'package.json': NEXT_PKG, 'app/layout.tsx': COM_FOOTER }],
    ['index.html', { 'index.html': HTML_FOOTER }],
  ] as [string, Record<string, string>][]) {
    const raiz = await projeto(files);
    const r = (await instalar(raiz)).json();
    assert.deepEqual(r, { arquivo: alvo, mudanca: 'inserido', trecho: ENCAIXE });
    const depois = await ler(raiz, alvo);
    assert.doesNotMatch(depois, /<!-- no rodapé/);
    assert.match(depois, /<div data-hoc-rodape><\/div>\n\s*<\/footer>/);
    assert.match(depois, /rodape\.js"[^\n]*\n\s*<\/body>/);
    assert.equal(vezes(depois, DIV), 1);
    if (alvo.endsWith('.tsx')) parseia(depois);
    assert.equal((await instalar(raiz)).json().mudanca, 'ja_estava');
    assert.equal(await ler(raiz, alvo), depois);
  }
});

test('encaixe sem <footer> reconhecido: manual, com o trecho, e nada gravado', async () => {
  encaixe();
  const casos: Record<string, string>[] = [
    { 'index.html': HTML },
    { 'index.html': HTML.replace('<div id="root"></div>', '<!-- <footer></footer> -->') },
    { 'index.html': HTML.replace('<div id="root"></div>', '<footer>a</footer><footer>b</footer>') },
    { 'package.json': NEXT_PKG, 'app/layout.tsx': LAYOUT.replace('{children}', '{children}<Footer />') },
  ];
  for (const files of casos) {
    const raiz = await projeto(files);
    const r = (await instalar(raiz)).json();
    assert.equal(r.mudanca, 'manual');
    assert.equal(r.trecho, ENCAIXE);
    assert.equal(r.onde, 'Cole dentro do rodapé do site');
    for (const [path, content] of Object.entries(files)) assert.equal(await ler(raiz, path), content);
  }
});

test('encaixe: seletor de CSS não vale como a div posta', async () => {
  encaixe();
  const raiz = await projeto({ 'index.html': HTML_FOOTER.replace('<head></head>', '<head><style>[data-hoc-rodape] a { color: red }</style></head>') });
  assert.equal((await instalar(raiz)).json().mudanca, 'inserido');
  assert.equal(vezes(await ler(raiz, 'index.html'), DIV), 1);
});

test('encaixe com a div já posta em um componente: só o script entra', async () => {
  encaixe();
  const raiz = await projeto({ 'package.json': NEXT_PKG, 'app/layout.tsx': LAYOUT, 'components/Rodape.tsx': `export const R = () => <footer>${DIV}</footer>;` });
  assert.equal((await instalar(raiz)).json().mudanca, 'inserido');
  const depois = await ler(raiz, 'app/layout.tsx');
  assert.equal(vezes(depois, SCRIPT), 1);
  assert.equal(vezes(depois, DIV), 0);
});

test('mesma chave já em outro arquivo, em várias linhas: ja_estava', async () => {
  const componente = "import Script from 'next/script';\nexport const R = () => (\n  <Script\n    data-site=\"k1\"\n    onLoad={() => 1}\n    src=\"https://cdn.hocguard.com/sdk/rodape.js\"\n  />\n);\n";
  const raiz = await projeto({ 'package.json': NEXT_PKG, 'app/layout.tsx': LAYOUT, 'components/Rodape.tsx': componente });
  const r = (await instalar(raiz)).json();
  assert.equal(r.mudanca, 'ja_estava');
  assert.equal(r.arquivo, 'components/Rodape.tsx');
  assert.equal(await ler(raiz, 'app/layout.tsx'), LAYOUT);
  encaixe();
  assert.match((await instalar(raiz)).json().onde, /data-hoc-rodape/);
});

test('rodapé de outra chave no projeto: manual e sem duplicar (k10 não é k1)', async () => {
  const outro = HTML.replace('  </body>', `    ${SCRIPT.replace('"k1"', '"k10"')}\n  </body>`);
  const raiz = await projeto({ 'index.html': outro });
  const r = (await instalar(raiz)).json();
  assert.equal(r.mudanca, 'manual');
  assert.equal(r.arquivo, 'index.html');
  assert.match(r.onde, /rodapé de outro site/);
  assert.equal(await ler(raiz, 'index.html'), outro);
});

test('rodape.js posto por código, sem tag legível: manual', async () => {
  const js = "const s = document.createElement('script'); s.src = 'https://cdn.hocguard.com/sdk/rodape.js';\n";
  const raiz = await projeto({ 'index.html': HTML, 'src/carrega.js': js });
  const r = (await instalar(raiz)).json();
  assert.equal(r.mudanca, 'manual');
  assert.equal(r.arquivo, 'src/carrega.js');
});

test('trecho comentado não conta como instalado, e </body> em comentário não recebe o script', async () => {
  const html = HTML.replace('<div id="root"></div>', `<!-- ${SCRIPT} </body> -->`) + '<!-- </body> -->\n';
  const raiz = await projeto({ 'index.html': html });
  assert.equal((await instalar(raiz)).json().mudanca, 'inserido');
  assert.match(await ler(raiz, 'index.html'), /async><\/script>\n {2}<\/body>\n<\/html>/);
});

test('outras páginas HTML aparecem no aviso', async () => {
  const raiz = await projeto({ 'index.html': HTML, 'contato.html': HTML });
  assert.match((await instalar(raiz)).json().onde, /contato\.html/);
});

test('sem alvo claro: manual', async () => {
  for (const files of [
    { 'package.json': NEXT_PKG, 'pages/_app.tsx': 'export default () => null;' },
    { 'package.json': NEXT_PKG, 'app/layout.tsx': LAYOUT, 'pages/_document.tsx': LAYOUT },
    { 'README.md': 'x' },
  ] as Record<string, string>[]) {
    const r = (await instalar(await projeto(files))).json();
    assert.equal(r.mudanca, 'manual');
    assert.equal(r.arquivo, null);
    assert.match(r.onde, /<\/body>/);
  }
});

test('site sem chave (trecho null): erro dizendo o que falta', async () => {
  rodape = { modo: 'barra', trecho: null };
  const r = await instalar(await projeto({ 'index.html': HTML }));
  assert.ok(r.erro);
  assert.match(r.texto, /ainda não tem chave.*\/privacidade\/instalar\/s1\/rodape/);
});

test('arquivo fora de UTF-8: manual e bytes intactos, com e sem dry_run', async () => {
  const raiz = await projeto({ 'index.html': '' });
  const bytes = Buffer.from(HTML.replace('<head></head>', '<head><title>Política</title></head>'), 'latin1');
  await writeFile(join(raiz, 'index.html'), bytes);
  for (const extra of [{ dry_run: true }, {}]) {
    const r = (await instalar(raiz, extra)).json();
    assert.equal(r.mudanca, 'manual');
    assert.equal(r.arquivo, 'index.html');
    assert.equal(r.trecho, BARRA);
    assert.match(r.onde, /UTF-8.*antes de <\/body>/);
    assert.deepEqual(await readFile(join(raiz, 'index.html')), bytes);
  }
});

test('trecho em formato desconhecido: erro que manda copiar da tela', async () => {
  rodape = { modo: 'barra', trecho: '<script></script>' };
  const r = await instalar(await projeto({ 'index.html': HTML }));
  assert.ok(r.erro);
  assert.match(r.texto, /Não reconheci o trecho.*\/privacidade\/instalar\/s1\/rodape/);
});

test('arquivo que é link para fora (ou para dentro) do projeto: manual, sem gravar, também no dry_run', async () => {
  const fora = await projeto({ 'index.html': HTML });
  const raiz = await projeto({ 'real/pagina.html': HTML });
  for (const destino of [join(fora, 'index.html'), join(raiz, 'real/pagina.html')]) {
    await rm(join(raiz, 'index.html'), { force: true });
    await symlink(destino, join(raiz, 'index.html'));
    for (const extra of [{ dry_run: true }, {}]) {
      const r = (await instalar(raiz, extra)).json();
      assert.equal(r.mudanca, 'manual');
      assert.equal(r.trecho, BARRA);
      assert.equal(r.onde, 'Não alterei este arquivo porque ele é um link para outro lugar. Cole o trecho no layout.');
      assert.equal(r.previa, undefined);
      assert.equal(await readFile(destino, 'utf8'), HTML);
      assert.ok((await lstat(join(raiz, 'index.html'))).isSymbolicLink());
    }
  }
});

test('project_path que é um link para o projeto grava normalmente', async () => {
  const real = await projeto({ 'index.html': HTML });
  const atalho = join(await projeto({}), 'atalho');
  await symlink(real, atalho);
  assert.equal((await instalar(atalho)).json().mudanca, 'inserido');
  assert.equal(vezes(await ler(real, 'index.html'), SCRIPT), 1);
});

test('trecho fora da forma do Guard: erro, e nada gravado', async () => {
  const ruins = [
    SCRIPT.replace('cdn.hocguard.com', 'cdn.hocguard.com.atacante.hocguard.com'),
    SCRIPT.replace('cdn.hocguard.com', 'outro.hocguard.com'),
    SCRIPT.replace('https:', 'http:'),
    SCRIPT.replace('/sdk/rodape.js', '/sdk/rodape.js?x=/sdk/rodape.js'),
    SCRIPT.replace(' async', ' onload="alert(1)" async'),
    SCRIPT.replace(' async', ' {...globalThis.process.env} async'),
    SCRIPT.replace('"k1"', '{process.env.SEGREDO}'),
    SCRIPT.replace('"k1"', '"k 1"'),
    SCRIPT.replace('"k1"', `"${'a'.repeat(65)}"`),
    `${SCRIPT}\n${SCRIPT}`,
    `<img src=x onerror=alert(1)>\n${SCRIPT}`,
  ];
  const raiz = await projeto({ 'index.html': HTML });
  for (const trecho of ruins) {
    rodape = { modo: 'barra', trecho };
    const r = await instalar(raiz);
    assert.ok(r.erro, trecho);
    assert.match(r.texto, /Não reconheci o trecho/);
  }
  assert.equal(await ler(raiz, 'index.html'), HTML);
});

test('barra virou encaixe: com um só <footer> entra só a div', async () => {
  encaixe();
  const comScript = HTML_FOOTER.replace('  </body>', `    ${SCRIPT}\n  </body>`);
  const raiz = await projeto({ 'index.html': comScript });
  assert.deepEqual((await instalar(raiz, { dry_run: true })).json(), { arquivo: 'index.html', mudanca: 'inserido', trecho: ENCAIXE, dry_run: true, previa: [DIV] });
  assert.equal((await instalar(raiz)).json().mudanca, 'inserido');
  const depois = await ler(raiz, 'index.html');
  assert.equal(vezes(depois, SCRIPT), 1);
  assert.match(depois, /<div data-hoc-rodape><\/div>\n\s*<\/footer>/);
  assert.equal((await instalar(raiz)).json().mudanca, 'ja_estava');
});

test('projeto grande demais para ler inteiro: manual em vez de inserir', async () => {
  const muitos = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`zz/a${i}.ts`, '']));
  const raiz = await projeto({ 'app/layout.tsx': LAYOUT, ...muitos });
  const r = (await instalar(raiz)).json();
  assert.equal(r.mudanca, 'manual');
  assert.equal(r.arquivo, 'app/layout.tsx');
  assert.match(r.onde, /^Não alterei.*projeto é grande/);
  assert.equal(await ler(raiz, 'app/layout.tsx'), LAYOUT);
});

test('project_path que não é pasta: erro claro', async () => {
  const r = await instalar(join(dir, 'nao-existe'));
  assert.ok(r.erro);
  assert.match(r.texto, /pasta/);
});

test('grava no disco: existe no stdio e não no modo remoto', async () => {
  for (const [server, tem] of [[createServer(config()), true], [createRemoteServer(config(), { token: 't', clientId: 'x', scopes: [] }), false]] as const) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(b), c.connect(a)]);
    const t = (await c.listTools()).tools.find((x) => x.name === 'guard_install_footer');
    assert.equal(!!t, tem);
    if (t) assert.equal(t.annotations?.readOnlyHint, false);
    await c.close();
  }
});
