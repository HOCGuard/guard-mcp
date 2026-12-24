import type { Config } from './config.ts';
import { DEFAULT_AUTH_URL, RECONECTE } from './config.ts';
import { resolveCredentialsPath, loadCredentials } from './credentials.ts';
import { createTokenProvider, type TokenProvider } from './auth/session.ts';
import { loginHint, SITES_READ_SCOPE } from './purposes-client.ts';
import { hasScope, parseScopes } from './scopes.ts';

// "Instalar no site" e rodapé de confiança do gcc (Hguard-4004). Só leitura no
// Guard: o agente não muda o rodapé, isso é feito na tela do Guard.

export type SdkId = 'banner' | 'rodape' | 'escuta' | 'selo' | 'central';

export interface EstadoDoSdk {
  estado: 'instalado' | 'sem_sinal' | 'nao_instalado';
  desde?: string;
  paginas?: number;
}

export interface SiteNoCatalogo {
  id: string;
  nome: string;
  dominio: string;
  tipo: 'site' | 'app';
  sdks: Record<SdkId, EstadoDoSdk>;
}

export interface Rodape {
  config: {
    modo: 'barra' | 'encaixe';
    regra: { tipo: 'todas' } | { tipo: 'so' | 'exceto'; caminhos: string[] };
  };
  itens: { nome: string; href?: string; preferencias?: boolean }[];
  deFora: { nome: string; motivo: 'nao_publicado' | 'sem_banner' | 'sem_contato' }[];
  paginas: number;
  ultimoSinal: string | null;
  /** Trecho oficial de instalação; `null` quando o site ainda não tem chave. */
  trecho: string | null;
}

export class SitesError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'SitesError';
    this.status = status;
    this.code = code;
  }
}

export const SITE_NAO_ENCONTRADO = 'Site não encontrado na conta. Veja os sites com guard_list_site_sdks.';

export class SitesClient {
  readonly origin: string;
  readonly #credentialsPath: string;
  readonly #timeoutMs: number;
  readonly #tokens: TokenProvider;
  readonly #fetch: typeof fetch;
  readonly #login: string;
  readonly #remote: boolean;

  constructor(config: Config, tokens?: TokenProvider) {
    this.origin = new URL(config.authUrl ?? DEFAULT_AUTH_URL).origin;
    this.#credentialsPath = resolveCredentialsPath(config);
    this.#timeoutMs = config.requestTimeoutMs;
    this.#tokens = tokens ?? createTokenProvider(config);
    this.#fetch = config.fetchImpl ?? fetch;
    this.#remote = config.remote === true;
    this.#login = this.#remote ? RECONECTE : loginHint();
  }

  catalogLink(): string {
    return `${this.origin}/privacidade/instalar`;
  }

  footerLink(siteId: string): string {
    return `${this.catalogLink()}/${encodeURIComponent(siteId)}/rodape`;
  }

  async catalog(): Promise<SiteNoCatalogo[]> {
    const res = await this.request<{ sites?: SiteNoCatalogo[] }>('/api/v1/gcc/instalar');
    return res.sites ?? [];
  }

  footer(siteId: string): Promise<Rodape> {
    return this.request(`/api/v1/gcc/sites/${encodeURIComponent(siteId)}/rodape`);
  }

  private async bearer(): Promise<string> {
    const token = await this.#tokens.currentToken();
    if (!token) throw new SitesError(`Você não está conectado ao HOC Guard (ou o login expirou). ${this.#login}`, 401);
    const granted = await this.escopos();
    if (granted.length > 0 && !hasScope(granted, SITES_READ_SCOPE)) {
      throw new SitesError(await this.semAcesso(), 403, 'missing-scope');
    }
    return token;
  }

  /** Sem o scope: só manda entrar de novo quem ainda não o pediu, para a pessoa não ficar em loop. */
  private async semAcesso(): Promise<string> {
    const sites = this.#remote ? undefined : (await loadCredentials(this.#credentialsPath))?.sites;
    if (sites === 'pedido') return SEM_PERMISSAO;
    if (sites === 'recusado') {
      return `Ver os sites por aqui ainda não está liberado no seu login. Veja na tela: ${this.catalogLink()} Se a liberação for recente, entre de novo com guard_login.`;
    }
    return `Seu login não permite ver os sites da empresa. ${this.#login} Se continuar sem acesso, peça a um administrador.`;
  }

  /** O servidor recusou um login que já tem o scope: o que falta é permissão na conta. */
  private async recusado(): Promise<string> {
    return hasScope(await this.escopos(), SITES_READ_SCOPE) ? SEM_PERMISSAO : this.semAcesso();
  }

  /** Com currentScopes (modo remoto) o escopo vem do provedor, nunca do disco. */
  private async escopos(): Promise<readonly string[]> {
    return this.#tokens.currentScopes
      ? this.#tokens.currentScopes()
      : parseScopes((await loadCredentials(this.#credentialsPath))?.scope);
  }

  private async doFetch(path: string, token: string): Promise<Response> {
    try {
      return await this.#fetch(`${this.origin}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new SitesError(`Não foi possível falar com o HOC Guard em ${this.origin}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private async request<T>(path: string): Promise<T> {
    let response = await this.doFetch(path, await this.bearer());
    if (response.status === 401) {
      const renewed = await this.#tokens.forceRefresh();
      if (renewed) response = await this.doFetch(path, renewed);
    }
    const text = await response.text();
    if (!response.ok) {
      const erro = httpError(response.status, text, this.#login);
      throw erro.code === 'forbidden' ? new SitesError(await this.recusado(), 403, erro.code) : erro;
    }
    return JSON.parse(text) as T;
  }
}

const SEM_PERMISSAO = 'Sua conta no Guard não tem permissão para ver os sites da empresa. Peça a um administrador e, depois de liberado, entre de novo.';

function httpError(status: number, body: string, login: string): SitesError {
  let p: { type?: string; detail?: string; title?: string; motivo?: string } = {};
  try {
    p = JSON.parse(body) as typeof p;
  } catch {
    // corpo não JSON: fica só o status
  }
  // Portão de guardrails do core: `detail` já vem pronto para repassar.
  if (p.type === 'urn:hoc:error:agent:blocked') return new SitesError(p.detail ?? 'O Guard bloqueou esta consulta para conexões MCP.', status, p.motivo);
  const code = p.type?.split(':').pop();
  if (status === 401) return new SitesError(`Seu login do Guard expirou ou foi revogado. ${login}`, status, code);
  if (code === 'agent-route-not-allowed' || code === 'oauth-client-route-not-allowed') {
    return new SitesError('O Guard não libera essa consulta para conexões MCP. Peça para a pessoa ver na tela do Guard.', status, code);
  }
  if (status === 403) return new SitesError(SEM_PERMISSAO, status, 'forbidden');
  if (status === 404 && code === 'rodape-site-nao-encontrado') return new SitesError(SITE_NAO_ENCONTRADO, status, code);
  const detail = p.detail ?? p.title;
  return new SitesError(detail ? `O Guard recusou (${status}): ${detail}` : `O Guard respondeu ${status}.`, status, code);
}
