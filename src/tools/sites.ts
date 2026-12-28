import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import * as z from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { exigeLogin, type Config } from '../config.ts';
import type { TokenProvider } from '../auth/session.ts';
import { normalizeOrigin } from '../banner-client.ts';
import { collect } from '../generate/collect.ts';
import { planFooter } from '../generate/footer.ts';
import { SITE_NAO_ENCONTRADO, SitesClient, SitesError, type Rodape, type SdkId, type SiteNoCatalogo } from '../sites-client.ts';

// O que está instalado nos sites da empresa, como está o rodapé de confiança e
// a instalação dele no projeto local. No Guard é só leitura: configurar é na
// tela, pelo link devolvido.

const NOME_SDK: Record<SdkId, string> = {
  banner: 'Banner de cookies',
  rodape: 'Rodapé de confiança',
  escuta: 'Escuta de formulários',
  selo: 'Selo de boas práticas',
  central: 'Central embutida',
};
const SDKS = Object.keys(NOME_SDK) as SdkId[];

const MOTIVO: Record<Rodape['deFora'][number]['motivo'], string> = {
  nao_publicado: 'Ainda não há nada publicado para o link levar.',
  sem_banner: 'O site está sem banner publicado.',
  sem_contato: 'Falta um contato publicado.',
};

function text(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
}

function failure(error: unknown) {
  const message = error instanceof SitesError ? error.message : `Falha inesperada: ${String(error)}`;
  return { content: [{ type: 'text' as const, text: message }], isError: true as const };
}

/** Domínio para comparar: sem esquema, caminho nem `www.`. `null` quando o texto não é um endereço. */
function dominio(valor: string): string | null {
  try {
    return new URL(normalizeOrigin(valor.trim().replace(/^http:\/\//i, 'https://'))).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Id exato; sem ele, os sites com o mesmo domínio. */
function acharSites(sites: SiteNoCatalogo[], site: string): SiteNoCatalogo[] {
  const porId = sites.filter((s) => s.id === site);
  if (porId.length) return porId;
  const alvo = dominio(site);
  const achados = alvo ? sites.filter((s) => dominio(s.dominio) === alvo) : [];
  if (!achados.length) throw new SitesError(SITE_NAO_ENCONTRADO, 404);
  return achados;
}

/** O único site que casa; com dois no mesmo domínio, pede o id. */
function umSite(sites: SiteNoCatalogo[], site: string): SiteNoCatalogo {
  const achados = acharSites(sites, site);
  if (achados.length > 1) {
    const opcoes = achados.map((s) => `${s.id} (${s.nome})`).join(', ');
    throw new SitesError(`Mais de um site com esse domínio. Informe o id: ${opcoes}.`);
  }
  return achados[0]!;
}

/** O alvo é um link, ou o caminho real dele sai da pasta do projeto. */
async function ehLink(raiz: string, alvo: string): Promise<boolean> {
  if ((await lstat(alvo)).isSymbolicLink()) return true;
  const dentro = relative(await realpath(raiz), await realpath(alvo));
  return dentro.startsWith('..') || isAbsolute(dentro);
}

/** Sem sinal primeiro, depois o banner que falta (base dos outros). Mesma ordem da tela. */
function proximoPasso(site: SiteNoCatalogo): string | null {
  const semSinal = SDKS.find((s) => site.sdks[s]?.estado === 'sem_sinal');
  if (semSinal) return `Sem sinal recente de ${NOME_SDK[semSinal]}: confira se o trecho está no site.`;
  if (site.sdks.banner?.estado === 'nao_instalado') return `Instalar o ${NOME_SDK.banner}.`;
  return null;
}

/** A mesma frase que a tela mostra para a regra de páginas. */
function regraNaFrase(regra: Rodape['config']['regra']): string {
  if (regra.tipo === 'todas') return 'Em todas as páginas';
  const caminhos = regra.caminhos.filter((c) => c.trim());
  const [primeiro] = caminhos;
  const quantos = caminhos.length === 1 ? primeiro : `${caminhos.length} páginas`;
  if (regra.tipo === 'so') return caminhos.length ? `Só em ${quantos}` : 'Em nenhuma página';
  return caminhos.length ? `Em todas, menos ${quantos}` : 'Em todas as páginas';
}

const campoSite = z.string().trim().min(1).max(500).describe('Id, domínio ou URL do site.');

export function registerSiteTools(server: McpServer, config: Config, tokens?: TokenProvider): void {
  const client = new SitesClient(config, tokens);
  const ACESSO = exigeLogin(config);
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'guard_list_site_sdks',
    {
      description:
        `Lista os sites da conta do HOC Guard e o que está instalado em cada um (banner de cookies, rodapé de confiança, escuta de formulários, selo, Central embutida): instalado, sem_sinal ou nao_instalado, com o próximo passo e o link para instalar. Para um site só, informe site. Banner, rodapé e escuta contam pelo que o Guard viu no site; selo e Central embutida, pelo que está configurado. Não é garantia de que o site cumpre a lei.${ACESSO}`,
      inputSchema: z.object({ site: campoSite.optional() }),
      annotations: { title: 'Ver o que está instalado nos sites', ...ro },
    },
    async ({ site }) => {
      try {
        const todos = await client.catalog();
        const sites = site ? acharSites(todos, site) : todos;
        return text({
          total: sites.length,
          sites: sites.map((s) => ({
            site: s.id,
            nome: s.nome,
            dominio: s.dominio,
            tipo: s.tipo,
            instalados: `${SDKS.filter((sdk) => s.sdks[sdk]?.estado === 'instalado').length} de ${SDKS.length}`,
            sdks: s.sdks,
            proximo_passo: proximoPasso(s),
            link: client.catalogLink(),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_get_footer',
    {
      description:
        `Mostra o rodapé de confiança de um site da conta do HOC Guard: formato, em que páginas aparece, os links que mostra, os que ficaram de fora e por quê, o último sinal recebido e o link para configurar. Só leitura: mudar o rodapé é na tela do Guard.${ACESSO}`,
      inputSchema: z.object({ site: campoSite }),
      annotations: { title: 'Ver o rodapé de confiança', ...ro },
    },
    async ({ site }) => {
      try {
        const { id } = umSite(await client.catalog(), site);
        const r = await client.footer(id);
        return text({
          modo: r.config.modo,
          regra_na_frase: regraNaFrase(r.config.regra),
          links: r.itens.map((i) => (i.preferencias ? { nome: i.nome, abre: 'as preferências do banner' } : { nome: i.nome, endereco: i.href })),
          de_fora: r.deFora.map((f) => ({ nome: f.nome, motivo: MOTIVO[f.motivo] ?? f.motivo })),
          paginas: r.paginas,
          ultimo_sinal: r.ultimoSinal,
          link_configurar: client.footerLink(id),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  // Lê e grava o projeto no disco: no modo remoto o disco seria o do servidor.
  if (config.remote) return;

  server.registerTool(
    'guard_install_footer',
    {
      description:
        'Põe o rodapé de confiança de um site da conta do HOC Guard no código do projeto, em project_path (o código não sai da máquina). Grava o trecho oficial no layout: antes de </body> e, no formato encaixe, também a marca dentro do <footer>. Devolve arquivo, mudanca (inserido, ja_estava ou manual), trecho e, se houver, onde. Em manual nada é gravado: cole o trecho como indicado em onde. Com dry_run, só diz o que faria e, em previa, as linhas que entrariam. Exige guard_login.',
      inputSchema: z.object({ site: campoSite, project_path: z.string().min(1).describe('Pasta raiz do projeto do site.'), dry_run: z.boolean().optional() }),
      annotations: { title: 'Instalar o rodapé de confiança', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ site, project_path, dry_run }) => {
      try {
        if (!(await stat(project_path).catch(() => null))?.isDirectory()) {
          return failure(new SitesError(`Não achei a pasta do projeto: ${project_path}.`));
        }
        const { id } = umSite(await client.catalog(), site);
        const r = await client.footer(id);
        if (!r.trecho) {
          return failure(new SitesError(`Este site ainda não tem chave, por isso não há trecho para instalar. Abra o rodapé no Guard: ${client.footerLink(id)}`));
        }
        const { files, truncated } = await collect(project_path);
        const plano = planFooter(files, r.config.modo, r.trecho);
        if (!plano) {
          return failure(new SitesError(`Não reconheci o trecho deste site. Copie pela tela do Guard: ${client.footerLink(id)}`));
        }
        let { conteudo, previa, ...saida } = plano;
        if (conteudo !== undefined) {
          const arquivo = saida.arquivo!;
          const alvo = join(project_path, arquivo);
          const colar = r.config.modo === 'encaixe' ? 'dentro do rodapé do site' : 'antes de </body>';
          let recusa: string | undefined;
          if (await ehLink(project_path, alvo)) {
            recusa = 'Não alterei este arquivo porque ele é um link para outro lugar. Cole o trecho no layout.';
          } else if (truncated) {
            recusa = `Não alterei nada porque o projeto é grande e não li tudo: pode haver outro layout. Cole o trecho ${colar}.`;
          } else if (!(await readFile(alvo)).equals(Buffer.from(files.find((f) => f.path === arquivo)!.content, 'utf8'))) {
            // Regravar um arquivo que não é UTF-8 estragaria os acentos dele.
            recusa = `${arquivo} não está em UTF-8: cole o trecho ${colar}, pelo seu editor.`;
          }
          if (recusa) saida = { ...saida, mudanca: 'manual', onde: recusa };
          else if (!dry_run) await writeFile(alvo, conteudo);
        }
        return text({ ...saida, ...(dry_run ? { dry_run, ...(saida.mudanca === 'inserido' ? { previa } : {}) } : {}) });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
