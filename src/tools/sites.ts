import * as z from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Config } from '../config.ts';
import type { TokenProvider } from '../auth/session.ts';
import { normalizeOrigin } from '../banner-client.ts';
import { SITE_NAO_ENCONTRADO, SitesClient, SitesError, type Rodape, type SdkId, type SiteNoCatalogo } from '../sites-client.ts';

// O que está instalado nos sites da empresa e como está o rodapé de confiança.
// Só leitura: configurar é na tela do Guard, pelo link devolvido.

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
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'guard_list_site_sdks',
    {
      description:
        'Lista os sites da conta do HOC Guard e o que está instalado em cada um (banner de cookies, rodapé de confiança, escuta de formulários, selo, Central embutida): instalado, sem_sinal ou nao_instalado, com o próximo passo e o link para instalar. Para um site só, informe site. É o sinal que o Guard recebe, não garantia de que o site cumpre a lei. Exige guard_login.',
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
        'Mostra o rodapé de confiança de um site da conta do HOC Guard: formato, em que páginas aparece, os links que mostra, os que ficaram de fora e por quê, o último sinal recebido e o link para configurar. Só leitura: mudar o rodapé é na tela do Guard. Exige guard_login.',
      inputSchema: z.object({ site: campoSite }),
      annotations: { title: 'Ver o rodapé de confiança', ...ro },
    },
    async ({ site }) => {
      try {
        const achados = acharSites(await client.catalog(), site);
        if (achados.length > 1) {
          const opcoes = achados.map((s) => `${s.id} (${s.nome})`).join(', ');
          return failure(new SitesError(`Mais de um site com esse domínio. Informe o id: ${opcoes}.`));
        }
        const { id } = achados[0]!;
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
}
