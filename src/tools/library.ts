import * as z from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Config } from '../config.ts';
import type { TokenProvider } from '../auth/session.ts';
import { CHAVE, ID, LibraryClient, LibraryError, type Item, type Resultado } from '../library-client.ts';

// Biblioteca de leis e normas (Hguard-3964, Lex F4). O agente busca, cita pelo ID
// com o texto literal conferido e vê o que os testes do Scan dizem nos sites da
// empresa. Nada aqui inventa: ID que não existe volta com as sugestões da busca.

const SO_O_QUE_VEIO =
  'Cite só o que a ferramenta devolveu: a citação pronta e o texto literal, entre aspas, sem completar, resumir como se fosse citação nem trocar palavras.';
const HOC =
  'Norma HOC (HOC-27001, HOC-27701 e as demais "HOC-"): texto do Grupo HOC que só segue a numeração da ISO; vem com conferido:false. Cite como a citação devolvida (ex.: "HOC-27001, controle 8.24") e nunca escreva "conforme a ISO", "a ISO exige" nem apresente o texto como sendo da ISO.';
const OWASP = 'OWASP: o texto não vem na biblioteca; cite só o título, com a atribuição e o link da fonte.';
const CWE = 'CWE com ressalva: repita a ressalva junto da citação.';

const MAX_SUGESTOES = 5;

function text(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
}

function failure(error: unknown) {
  const message = error instanceof LibraryError ? error.message : `Falha inesperada: ${String(error)}`;
  return { content: [{ type: 'text' as const, text: message }], isError: true as const };
}

const ehHoc = (norma: string) => norma.startsWith('hoc-');
const naoEncontrado = (e: unknown) => e instanceof LibraryError && e.code === 'nao-encontrado';

/** Marcas que vão junto da citação: conferência, ressalva do CWE, atribuição do OWASP, comparação. */
function marcas(r: { norma: string; conferido: boolean; ressalva?: string; atribuicao?: string; comparado?: true }) {
  return {
    conferido: r.conferido,
    ...(r.ressalva ? { ressalva: r.ressalva } : {}),
    ...(r.atribuicao ? { atribuicao: r.atribuicao } : {}),
    ...(r.comparado ? { comparado: true } : {}),
  };
}

function sugestao(r: Resultado) {
  return {
    id: r.id,
    tipo: r.tipo,
    citacao: r.citacao,
    ...(r.titulo ? { titulo: r.titulo } : {}),
    situacao: r.situacao,
    ...marcas(r),
    // Só o começo do texto: para citar, chame guard_cite_law com o id.
    comeco: r.trecho,
  };
}

/** Como a busca entende o ID: "art_46__para_1" vira "art 46", "ctrl_8-24" vira "controle 8.24". */
export function termoDoId(id: string): { chave: string; termo: string } {
  const [chave = '', resto = ''] = id.split(':');
  const base = resto.replace(/__.*$/, '');
  let termo = base.replace(/_/g, ' ');
  let m: RegExpMatchArray | null;
  if ((m = base.match(/^art_(.+)$/))) termo = `art ${m[1]}`;
  else if ((m = base.match(/^ctrl_(.+)$/))) termo = `controle ${m[1]!.replace(/-/g, '.')}`;
  else if ((m = base.match(/^cwe_(\d+)$/))) termo = `cwe ${m[1]}`;
  else if ((m = base.match(/^cat_(A\d{2})$/i))) termo = m[1]!.toLowerCase();
  return { chave, termo: termo.trim() };
}

/**
 * O ID não está na biblioteca: o que a busca sugere no lugar, sem trocar de lei
 * por engano. Ordem: o mesmo dispositivo na mesma norma; a norma, se existe (com
 * a dica de que não tem esse item); com a chave errada ("lgdp"), o "você quis
 * dizer" e o mesmo item na norma certa; só no fim, o dispositivo em outras normas.
 */
export async function sugestoesParaId(client: LibraryClient, id: string) {
  const { chave, termo } = termoDoId(id);
  const busca = termo.length >= 2 ? await client.search(termo, { limite: 25 }).catch(() => undefined) : undefined;
  const achados = busca?.resultados ?? [];
  const daNorma = achados.filter((r) => r.norma === chave);
  if (daNorma.length) return { sugestoes: daNorma.slice(0, MAX_SUGESTOES).map(sugestao) };

  const norma = CHAVE.test(chave) ? await client.norma(chave).catch(() => undefined) : undefined;
  if (norma) {
    return {
      sugestoes: [],
      norma: { chave: norma.norma.chave, citacao: norma.norma.curto, nome: norma.norma.nome, itens: norma.itens.length },
      dica: `A norma ${norma.norma.curto} existe, mas não tem esse item. Não cite outra lei no lugar: procure com guard_search_law (ex.: "${norma.norma.curto} art 7" ou um assunto).`,
    };
  }

  const vqd = chave.length >= 3 ? (await client.search(chave, { limite: 1 }).catch(() => undefined))?.voceQuisDizer : undefined;
  if (vqd) {
    const outro = `${vqd.chave}:${id.slice(chave.length + 1)}`;
    const item = ID.test(outro) ? await client.item(outro).catch(() => undefined) : undefined;
    return {
      sugestoes: item ? [{ id: item.trechoPedido ?? item.id, tipo: 'item', citacao: citacaoPedida(item), ...(item.titulo ? { titulo: item.titulo } : {}), situacao: item.situacao, ...marcas(item) }] : [],
      voce_quis_dizer: { chave: vqd.chave, citacao: vqd.curto, nome: vqd.nome },
    };
  }
  return {
    sugestoes: achados.slice(0, MAX_SUGESTOES).map(sugestao),
    ...(achados.length ? { dica: `A norma "${chave}" não está na biblioteca. As sugestões são de outras normas: confira qual é a certa antes de citar.` } : {}),
  };
}

/** Texto que não é ID ("LGPD art. 46"): o que a busca acha com ele. */
async function sugestoesParaTexto(client: LibraryClient, texto: string) {
  const r = await client.search(texto, { limite: MAX_SUGESTOES }).catch(() => undefined);
  return {
    sugestoes: (r?.resultados ?? []).map(sugestao),
    ...(r?.voceQuisDizer ? { voce_quis_dizer: { chave: r.voceQuisDizer.chave, citacao: r.voceQuisDizer.curto, nome: r.voceQuisDizer.nome } } : {}),
  };
}

function trechoPedidoDe(item: Item) {
  return item.trechoPedido ? item.trechos.find((t) => t.id === item.trechoPedido) : undefined;
}

function citacaoPedida(item: Item): string {
  return trechoPedidoDe(item)?.citacao ?? item.citacao;
}

/** O que o agente precisa saber antes de repetir a citação ao usuário. */
function avisos(item: Item, situacao: string, texto: string): string[] {
  const out: string[] = [];
  if (ehHoc(item.norma)) out.push('Norma HOC: texto do Grupo HOC que segue a numeração da ISO, não o texto da ISO, e não conferido por terceiros. Cite pela citação devolvida e nunca escreva "conforme a ISO".');
  else if (!item.conferido) out.push('Texto ainda não conferido: diga isso ao citar.');
  if (situacao !== 'vigente') out.push(`Este dispositivo não vale (${situacao}): não o cite como regra em vigor.`);
  else if (item.vigencia.tom === 'futura') out.push(`Ainda não vale: ${item.vigencia.rotulo}.`);
  if (item.atribuicao) out.push(`Texto do OWASP não reproduzido: cite o título com "${item.atribuicao}" e o link da fonte.`);
  if (item.ressalva) out.push(item.ressalva);
  if (item.comparado) out.push('Lei de fora do Brasil: serve de comparação, não vale como regra no Brasil.');
  if (!texto && situacao === 'vigente' && !item.atribuicao) out.push('Sem texto para este item na biblioteca: não escreva texto como se fosse citação.');
  return out;
}

/** A resposta de guard_cite_law: o pedaço pedido ou o item inteiro, com o texto literal em vigor. */
export function citacaoDoItem(item: Item, pedido: string) {
  const trecho = trechoPedidoDe(item);
  const situacao = trecho?.situacao ?? item.situacao;
  const texto = trecho ? trecho.texto : item.texto;
  return {
    existe: true,
    id: trecho?.id ?? item.id,
    ...(pedido !== (trecho?.id ?? item.id) ? { pedido } : {}),
    citacao: trecho?.citacao ?? item.citacao,
    texto,
    ...(item.titulo ? { titulo: item.titulo } : {}),
    situacao,
    vigencia: item.vigencia.rotulo,
    ...marcas(item),
    fonte: item.fonte,
    ...(trecho ? { item: { id: item.id, citacao: item.citacao } } : {}),
    // Índice dos pedaços (caput, parágrafos, incisos) para citar um só: chame de novo com o id dele.
    ...(!trecho && item.trechos.length ? { trechos: item.trechos.map((t) => ({ id: t.id, citacao: t.citacao, ...(t.situacao !== 'vigente' ? { situacao: t.situacao } : {}) })) } : {}),
    avisos: avisos(item, situacao, texto),
  };
}

export function registerLibraryTools(server: McpServer, config: Config, tokens?: TokenProvider): void {
  const client = new LibraryClient(config, tokens);
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'guard_search_law',
    {
      description: [
        'Busca na biblioteca de leis e normas do HOC Guard (LGPD, RGPD, Marco Civil, guias da ANPD, leis de outros países, NIST, OWASP, CWE e as normas HOC-27001 e HOC-27701) por assunto, citação ("LGPD art 46", "controle 8.24", "CWE-319", "A01") ou ID ("lgpd:art_46").',
        'Devolve o id, a citação e só o começo do texto: para citar, chame guard_cite_law com o id.',
        'Sem resultado, traz voce_quis_dizer quando o nome da norma parece digitado errado. Não invente artigo, controle nem número que a busca não trouxe.',
        HOC,
        'Exige login.',
      ].join(' '),
      inputSchema: z.object({
        consulta: z.string().trim().min(3).max(120).describe('Assunto, citação ou ID. Ao menos 3 letras.'),
        estante: z.enum(['leis', 'guias', 'tecnicas', 'hoc']).optional().describe('leis (leis e regulamentos), guias (ANPD), tecnicas (NIST, OWASP, CWE) ou hoc (normas HOC).'),
        limite: z.number().int().min(1).max(25).optional().describe('Quantos resultados (padrão 10).'),
      }),
      annotations: { title: 'Buscar lei ou norma', ...ro },
    },
    async ({ consulta, estante, limite }) => {
      try {
        const r = await client.search(consulta, { ...(estante ? { estante } : {}), limite: limite ?? 10 });
        return text({
          consulta,
          total: r.total,
          por_estante: r.contagem,
          resultados: r.resultados.map(sugestao),
          ...(r.voceQuisDizer ? { voce_quis_dizer: { chave: r.voceQuisDizer.chave, citacao: r.voceQuisDizer.curto, nome: r.voceQuisDizer.nome } } : {}),
          ...(r.total === 0 ? { aviso: 'Nada na biblioteca com isso. Não cite de memória: tente outras palavras ou a citação ("LGPD art 7").' } : {}),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_cite_law',
    {
      description: [
        'Cita um item da biblioteca de leis e normas pelo ID (ex.: "lgpd:art_46", um pedaço como "lgpd:art_46__para_1", "hoc-27001:ctrl_8-24", "cwe:cwe_319"): devolve a citação pronta, o texto literal em vigor, a vigência, a fonte oficial e os avisos.',
        SO_O_QUE_VEIO,
        'Repasse os avisos ao usuário. Se o ID não existir, volta existe:false com as sugestões da busca: não cite nada com esse ID.',
        HOC,
        OWASP,
        CWE,
        'Exige login.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().trim().min(3).max(170).describe('ID do item, como guard_search_law devolve.'),
      }),
      annotations: { title: 'Citar lei ou norma', ...ro },
    },
    async ({ id }) => {
      try {
        if (ID.test(id)) {
          try {
            return text(citacaoDoItem(await client.item(id), id));
          } catch (error) {
            if (!naoEncontrado(error)) throw error;
          }
        }
        return text({
          existe: false,
          id,
          mensagem: ID.test(id) ? 'Este ID não está na biblioteca. Não cite nada com ele.' : 'Isto não é um ID da biblioteca (formato "lgpd:art_46"). Use um id das sugestões ou guard_search_law.',
          ...(ID.test(id) ? await sugestoesParaId(client, id) : await sugestoesParaTexto(client, id)),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_law_in_company',
    {
      description: [
        'Na sua empresa: para um item da biblioteca (ID, ex.: "lgpd:art_46" ou "hoc-27001:ctrl_8-24"), mostra os testes do Scan ligados a ele e o resultado de cada um na última análise de cada site da empresa (corrigir, melhorar, conferir, sem medir, certo).',
        'O resultado é dos testes, nunca do item: é evidência relacionada, não prova de que a lei ou o controle foi cumprido. Nunca diga que a empresa "cumpre" ou "descumpre" o artigo.',
        'Exige login com permissão de ler as análises dos sites; sem ela o Guard recusa.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().trim().min(3).max(170).describe('ID do item, como guard_search_law devolve.'),
      }),
      annotations: { title: 'Lei ou norma na empresa', ...ro },
    },
    async ({ id }) => {
      try {
        if (!ID.test(id)) return text({ existe: false, id, mensagem: 'Isto não é um ID da biblioteca (formato "lgpd:art_46"). Use guard_search_law.', ...(await sugestoesParaTexto(client, id)) });
        let r;
        try {
          r = await client.itemNaEmpresa(id);
        } catch (error) {
          if (!naoEncontrado(error)) throw error;
          return text({ existe: false, id, mensagem: 'Este ID não está na biblioteca.', ...(await sugestoesParaId(client, id)) });
        }
        return text({
          existe: true,
          id: r.id,
          ...marcas(r),
          resumo: r.resumo || (r.sites.length ? 'Nenhum teste ligado a este item foi medido nos sites.' : 'Nenhum site da empresa foi analisado ainda.'),
          ...(r.pior ? { pior: r.pior } : {}),
          contagem: r.contagem,
          sites: r.sites.map((s) => s.site),
          testes: r.testes.map((t) => ({
            teste: t.teste,
            titulo: t.titulo,
            veredito: t.veredito,
            ...(t.detalhe ? { detalhe: t.detalhe } : {}),
            sites: t.sites.map((s) => ({ site: s.site, veredito: s.veredito, ...(s.detalhe ? { detalhe: s.detalhe } : {}) })),
          })),
          aviso: 'Resultado dos testes do Scan ligados ao item: evidência relacionada, não prova de cumprimento. Para citar o item, use guard_cite_law.',
        });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
