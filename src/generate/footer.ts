import { codeOf } from './ast.ts';
import { detectFramework } from './framework.ts';
import type { SourceFile } from './trackers.ts';

// Põe o rodapé de confiança (rodape.js) no projeto, a partir do trecho oficial
// do Guard. Só decide: quem grava é a ferramenta. Na dúvida, devolve 'manual'.

export interface PlanoDoRodape {
  arquivo: string | null;
  mudanca: 'inserido' | 'ja_estava' | 'manual';
  trecho: string;
  onde?: string;
  /** Conteúdo novo do arquivo, quando a mudança é 'inserido'. */
  conteudo?: string;
  /** As tags que entram, quando a mudança é 'inserido'. */
  previa?: string[];
}

const RODAPE_JS = '/sdk/rodape.js';
const SRC = `https://cdn.hocguard.com${RODAPE_JS}`;
// A única forma aceita da tag: é a do trechoDe do gcc, sem atributo a mais.
const TRECHO = /^(?:<!-- no rodapé do seu site -->\s*<div data-hoc-rodape><\/div>\s*)?<script src="([^"]*)" data-site="([A-Za-z0-9_-]{1,64})" async><\/script>$/;
const DIV = '<div data-hoc-rodape></div>';
// Atributo numa tag: um seletor [data-hoc-rodape] no CSS não conta.
const COM_DIV = /<[A-Za-z][^<>]*\sdata-hoc-rodape(?![-\w])/;
// Tag <script> ou <Script> inteira, mesmo com "=>" dentro de chaves do JSX.
const TAG_SCRIPT = /<[Ss]cript\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/g;
const DATA_SITE = /\bdata-site\s*=\s*\{?\s*["'`]([^"'`]*)/;
const DOCUMENTACAO = /\.mdx?$/;

const brancos = (m: string) => m.replace(/[^\n]/g, ' ');

/** Sem comentários, com as mesmas posições do original. */
function semComentarios(file: SourceFile): string {
  // Em marcação, "/*" é texto comum (accept="image/*"): só sai <!-- -->.
  return /\.(html?|astro|vue|svelte)$/.test(file.path) ? file.content.replace(/<!--[\s\S]*?-->/g, brancos) : codeOf(file);
}

/** Onde procurar tags de fechamento: fora também o que está dentro de script e style. */
function marcacao(file: SourceFile): string {
  const limpo = semComentarios(file);
  if (!/\.(html?|astro)$/.test(file.path)) return limpo;
  return limpo.replace(/(<(script|style)\b[^>]*(?<!\/)>)([\s\S]*?)(<\/\2>)/gi, (_m, abre: string, _t, meio: string, fecha: string) => abre + brancos(meio) + fecha);
}

/** Arquivos que podem receber o rodapé: o layout que fecha o <body>. */
function layouts(files: SourceFile[]): SourceFile[] {
  const comBody = files.filter((f) => marcacao(f).includes('</body>'));
  const casa = (re: RegExp) => comBody.filter((f) => re.test(f.path));
  const framework = detectFramework(files);
  const next = casa(/(^|\/)app\/(.*\/)?layout\.[jt]sx?$|(^|\/)pages\/_document\.[jt]sx?$/);
  if (next.length || framework === 'nextjs') return next;
  if (framework === 'remix') return casa(/(^|\/)app\/root\.[jt]sx$/);
  if (framework === 'astro') return casa(/(^|\/)src\/layouts\/.*\.astro$/);
  for (const path of ['index.html', 'src/index.html', 'src/app.html', 'public/index.html']) {
    const achado = comBody.find((f) => f.path === path);
    if (achado) return [achado];
  }
  return casa(/(^|\/)index\.html$/);
}

/** Uma linha nova antes do fechamento; na mesma linha quando há texto antes dele. */
function antesDe(conteudo: string, posicao: number, tag: string): string {
  const inicio = conteudo.lastIndexOf('\n', posicao) + 1;
  const recuo = conteudo.slice(inicio, posicao);
  if (recuo.trim()) return conteudo.slice(0, posicao) + tag + conteudo.slice(posicao);
  const fim = conteudo.includes('\r\n') ? '\r\n' : '\n';
  return `${conteudo.slice(0, inicio)}${recuo}  ${tag}${fim}${conteudo.slice(inicio)}`;
}

/** rodape.js que já está no projeto. A mesma chave vale mais que qualquer outra referência. */
function jaNoProjeto(files: SourceFile[], chave: string): { arquivo: string; chave: 'mesma' | 'outra' | 'ilegivel' } | null {
  let achado: { arquivo: string; chave: 'outra' | 'ilegivel' } | null = null;
  for (const f of files) {
    if (DOCUMENTACAO.test(f.path) || !f.content.includes(RODAPE_JS)) continue;
    const limpo = semComentarios(f);
    if (!limpo.includes(RODAPE_JS)) continue;
    const chaves = (limpo.match(TAG_SCRIPT) ?? []).filter((t) => t.includes(RODAPE_JS)).map((t) => DATA_SITE.exec(t)?.[1]);
    if (chaves.includes(chave)) return { arquivo: f.path, chave: 'mesma' };
    const outra = chaves.some(Boolean) ? 'outra' : 'ilegivel';
    if (!achado || outra === 'outra') achado = { arquivo: f.path, chave: outra };
  }
  return achado;
}

/**
 * O trecho vem do servidor e vai parar no código da pessoa: confere a forma e
 * remonta as tags aqui, sem copiar nada do texto recebido além da chave.
 */
function remontar(modo: 'barra' | 'encaixe', recebido: string): { chave: string; script: string; trecho: string } | null {
  const [, src, chave] = TRECHO.exec(recebido.trim()) ?? [];
  if (!src || !chave || !URL.canParse(src) || new URL(src).href !== SRC) return null;
  const script = `<script src="${SRC}" data-site="${chave}" async></script>`;
  return { chave, script, trecho: modo === 'encaixe' ? `<!-- no rodapé do seu site -->\n${DIV}\n\n${script}` : script };
}

/** Posição do `</footer>` quando há um só <footer> antes do `</body>`. */
function fimDoFooter(busca: string): number | null {
  const abre = busca.match(/<footer(?=[\s/>])/g)?.length ?? 0;
  const fecha = busca.indexOf('</footer>');
  if (abre !== 1 || fecha < 0 || fecha !== busca.lastIndexOf('</footer>') || fecha > busca.lastIndexOf('</body>')) return null;
  return fecha;
}

/** `null` quando o trecho recebido não é o do rodapé do Guard. */
export function planFooter(files: SourceFile[], modo: 'barra' | 'encaixe', recebido: string): PlanoDoRodape | null {
  const montado = remontar(modo, recebido);
  if (!montado) return null;
  const { chave, script, trecho } = montado;

  const encaixe = modo === 'encaixe';
  const colar = encaixe ? 'Cole dentro do rodapé do site' : 'Cole antes de </body> no layout do site';
  const temDiv = files.some((f) => !DOCUMENTACAO.test(f.path) && COM_DIV.test(semComentarios(f)));

  const ja = jaNoProjeto(files, chave);
  if (ja?.chave === 'mesma') {
    // Era barra e virou encaixe: falta só a div, se há onde pôr.
    if (encaixe && !temDiv) {
      const [layout, outro] = layouts(files);
      const fecha = layout && !outro ? fimDoFooter(marcacao(layout)) : null;
      if (layout && fecha !== null) {
        return { arquivo: layout.path, mudanca: 'inserido', trecho, conteudo: antesDe(layout.content, fecha, DIV), previa: [DIV] };
      }
    }
    return {
      arquivo: ja.arquivo, mudanca: 'ja_estava', trecho,
      ...(encaixe && !temDiv ? { onde: `Falta só o ${DIV} dentro do rodapé do site.` } : {}),
    };
  }
  if (ja) {
    const onde = ja.chave === 'outra'
      ? `Já há um rodapé de outro site em ${ja.arquivo}: troque a chave dele em vez de colar um segundo.`
      : `O rodape.js já aparece em ${ja.arquivo}: confira se é deste site antes de colar outro.`;
    return { arquivo: ja.arquivo, mudanca: 'manual', trecho, onde };
  }

  const alvos = layouts(files);
  const [alvo] = alvos;
  if (!alvo || alvos.length > 1) {
    const varios = alvo ? `. Há mais de um layout: ${alvos.map((a) => a.path).join(', ')}` : '';
    return { arquivo: null, mudanca: 'manual', trecho, onde: `${colar}${varios}` };
  }

  const busca = marcacao(alvo);
  const body = busca.lastIndexOf('</body>');
  let conteudo = antesDe(alvo.content, body, script);
  const previa = [script];
  if (encaixe && !temDiv) {
    const fecha = fimDoFooter(busca);
    if (fecha === null) {
      return { arquivo: alvo.path, mudanca: 'manual', trecho, onde: colar };
    }
    // O rodapé vem antes do </body>: a posição dele não mudou com o script.
    conteudo = antesDe(conteudo, fecha, DIV);
    previa.unshift(DIV);
  }

  const paginas = alvo.path.endsWith('.html')
    ? files.filter((f) => f !== alvo && f.path.endsWith('.html') && marcacao(f).includes('</body>')).map((f) => f.path)
    : [];
  return {
    arquivo: alvo.path, mudanca: 'inserido', trecho, conteudo, previa,
    ...(paginas.length ? { onde: `As outras páginas precisam do mesmo trecho: ${paginas.join(', ')}.` } : {}),
  };
}
