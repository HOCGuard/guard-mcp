import type { Config } from './config.ts';
import { hasScope, parseScopes } from './scopes.ts';
import { DEFAULT_AUTH_URL, RECONECTE } from './config.ts';
import { resolveCredentialsPath, loadCredentials } from './credentials.ts';
import { createTokenProvider, type TokenProvider } from './auth/session.ts';

// Automações do Studio na conta do usuário (Hguard-3415). Leitura, conferência e
// proposta: nada daqui cria, publica, ativa nem executa (a pessoa aceita no Guard). Mesmo Bearer do login.

export const AUTOMATIONS_READ_SCOPE = 'read:workflow:tenant';
export const AUTOMATIONS_PROPOSE_SCOPE = 'propose:workflow:tenant';

const LOGIN = 'Rode guard_login (sem argumento), autorize no navegador e conclua com guard_login_check.';
const NAO_LIBERADO = 'Automações pelo assistente não estão liberadas para esta empresa.';

export const OPERADORES = ['igual', 'diferente', 'contem', 'nao_contem', 'maior', 'menor', 'existe', 'nao_existe'] as const;

export interface PassoSimples {
  tipo: string;
  titulo?: string | undefined;
  campos?: Record<string, string | number> | undefined;
  colunas?: Record<string, string | number> | undefined;
  condicao?: { dado: string; operador: (typeof OPERADORES)[number]; valor?: string | number | undefined } | undefined;
}

export interface ListaAutomacoesFiltro {
  nome?: string | undefined;
  ativo?: boolean | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

export interface ResultadoConferencia {
  ok: boolean;
  problemas?: unknown[];
  pendencias?: unknown[];
  saidas?: unknown[];
}

export interface PropostaDeAutomacao {
  id?: string;
  nome?: string;
  situacao?: string;
  automacao_id?: string | null;
  criada_em?: string | null;
  expira_em?: string | null;
  decidida_em?: string | null;
  automacao_resultado_id?: string | null;
  link?: string;
  pendencias?: unknown[];
  saidas?: unknown[];
}

export class AutomationsError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'AutomationsError';
    this.status = status;
    this.code = code;
  }
}

export class AutomationsClient {
  readonly origin: string;
  readonly #credentialsPath: string;
  readonly #timeoutMs: number;
  readonly #tokens: TokenProvider;
  readonly #fetch: typeof fetch;
  readonly #login: string;

  constructor(config: Config, tokens?: TokenProvider) {
    this.origin = new URL(config.authUrl ?? DEFAULT_AUTH_URL).origin;
    this.#credentialsPath = resolveCredentialsPath(config);
    this.#timeoutMs = config.requestTimeoutMs;
    this.#tokens = tokens ?? createTokenProvider(config);
    this.#fetch = config.fetchImpl ?? fetch;
    this.#login = config.remote ? RECONECTE : LOGIN;
  }

  private async bearer(scope: string): Promise<string> {
    const token = await this.#tokens.currentToken();
    if (!token) throw new AutomationsError(`Você não está conectado ao HOC Guard (ou o login expirou). ${this.#login}`, 401);
    const granted = this.#tokens.currentScopes
      ? await this.#tokens.currentScopes()
      : parseScopes((await loadCredentials(this.#credentialsPath))?.scope);
    if (granted.length > 0 && !hasScope(granted, scope)) throw new AutomationsError(`Seu login não permite ${scope === AUTOMATIONS_PROPOSE_SCOPE ? 'propor' : 'consultar'} automações. ${this.#login}`, 403, 'missing-scope');
    return token;
  }

  private async doFetch(path: string, token: string, init?: { method?: string; body?: unknown }): Promise<Response> {
    try {
      return await this.#fetch(`${this.origin}${path}`, {
        method: init?.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new AutomationsError(`Não foi possível falar com o HOC Guard em ${this.origin}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private async request<T>(path: string, init?: { method?: string; body?: unknown; scope?: string }): Promise<T> {
    let token = await this.bearer(init?.scope ?? AUTOMATIONS_READ_SCOPE);
    let response = await this.doFetch(path, token, init);
    if (response.status === 401) {
      const renewed = await this.#tokens.forceRefresh();
      if (renewed) {
        token = renewed;
        response = await this.doFetch(path, token, init);
      }
    }
    const text = await response.text();
    if (!response.ok) throw erroHttp(response.status, text, this.#login, response.headers.get('retry-after'), path.includes('/agente/conferir') ? 'conferir' : path.includes('/agente/propostas') ? 'proposta' : undefined);
    const parsed = text ? (JSON.parse(text) as { data?: T }) : {};
    return (parsed.data ?? parsed) as T;
  }

  list(filtro: ListaAutomacoesFiltro = {}): Promise<{ workflows?: unknown[]; total?: number }> {
    const qs = new URLSearchParams();
    if (filtro.nome) qs.set('nome', filtro.nome);
    if (filtro.ativo !== undefined) qs.set('ativo', String(filtro.ativo));
    if (filtro.page !== undefined) qs.set('page', String(filtro.page));
    if (filtro.limit !== undefined) qs.set('limit', String(filtro.limit));
    const s = qs.toString();
    return this.request(`/api/v1/workflows${s ? `?${s}` : ''}`);
  }

  get(id: string): Promise<{ formato?: string; automacao?: unknown; passos?: unknown; avisos?: string[] }> {
    return this.request(`/api/v1/workflows/${encodeURIComponent(id)}/simples`);
  }

  searchSteps(busca?: string, papel?: 'comeco' | 'passo'): Promise<unknown> {
    const qs = new URLSearchParams();
    if (busca) qs.set('busca', busca);
    if (papel) qs.set('papel', papel);
    const s = qs.toString();
    return this.request(`/api/v1/workflows/agente/passos${s ? `?${s}` : ''}`);
  }

  check(rascunho: { nome: string; quando: PassoSimples; passos: PassoSimples[] }): Promise<ResultadoConferencia> {
    return this.request('/api/v1/workflows/agente/conferir', { method: 'POST', body: rascunho });
  }

  propose(proposta: { nome: string; quando: PassoSimples; passos: PassoSimples[]; automacao_id?: string | undefined }): Promise<PropostaDeAutomacao> {
    return this.request('/api/v1/workflows/agente/propostas', { method: 'POST', body: proposta, scope: AUTOMATIONS_PROPOSE_SCOPE });
  }

  listProposals(): Promise<{ propostas?: PropostaDeAutomacao[]; total?: number }> {
    return this.request('/api/v1/workflows/agente/propostas', { scope: AUTOMATIONS_PROPOSE_SCOPE });
  }

  cancelProposal(id: string): Promise<PropostaDeAutomacao> {
    return this.request(`/api/v1/workflows/agente/propostas/${encodeURIComponent(id)}/desistir`, { method: 'POST', body: {}, scope: AUTOMATIONS_PROPOSE_SCOPE });
  }

  /** Link absoluto do console: só caminho e query do valor do core; origem diferente da do console não vira link. */
  reviewLink(valor: string | undefined | null): string | undefined {
    if (!valor) return undefined;
    try {
      const u = new URL(valor, this.origin);
      if (u.origin !== this.origin) return undefined;
      return `${this.origin}${u.pathname}${u.search}`;
    } catch {
      return undefined;
    }
  }
}

function erroHttp(status: number, body: string, login: string, retryAfter?: string | null, ctx?: 'conferir' | 'proposta'): AutomationsError {
  let p: { type?: string; detail?: string; title?: string; motivo?: string; code?: string; problemas?: unknown[] } = {};
  try {
    p = JSON.parse(body) as typeof p;
  } catch {
    // corpo não JSON: fica só o status
  }
  const code = p.code ?? p.type?.split(/[:/]/).pop();
  if (status === 401) return new AutomationsError(`Seu login do Guard expirou ou foi revogado. ${login}`, status, code);
  if (status === 429 && ctx === 'proposta' && (code === 'limite-propostas' || p.motivo === 'limite-propostas')) {
    // O core manda o texto certo (o limite pausa a conexão por um tempo): ele vem primeiro.
    return new AutomationsError(p.detail ?? 'O limite de propostas desta conexão foi atingido. Espere uma pessoa decidir as pendentes.', status, 'limite-propostas');
  }
  if (p.type === 'urn:hoc:error:agent:blocked') return new AutomationsError(p.detail ?? NAO_LIBERADO, status, p.motivo);
  if (status === 403 && code === 'scope-missing') return new AutomationsError(`Seu login não tem a permissão para ${ctx === 'proposta' ? 'propor' : 'consultar'} automações. ${login}`, status, code);
  // Demais 403 (plano, pacote): mensagem curta, sem mecânica interna.
  if (status === 403) return new AutomationsError(NAO_LIBERADO, status, code ?? p.motivo);
  if (status === 404 && ctx === 'proposta') return new AutomationsError('Proposta ou automação não encontrada nesta empresa. Confira o id com guard_list_automation_proposals ou guard_list_automations.', status, code);
  if (status === 404) return new AutomationsError('Automação não encontrada nesta empresa. Confira o id com guard_list_automations.', status, code);
  if (status === 409) return new AutomationsError(code === 'proposta-ja-decidida' ? 'Essa proposta já foi decidida por uma pessoa. Não há mais o que desistir.' : (p.detail ?? 'O Guard não aceitou o pedido agora (conflito). Confira o estado da proposta.'), status, code);
  if (status === 410) return new AutomationsError('Essa proposta passou do prazo e venceu. Se ainda valer, proponha de novo.', status, code);
  if (status === 429) {
    const seg = Number(retryAfter);
    const espera = Number.isFinite(seg) && seg > 0 ? `${Math.ceil(seg)} segundos` : 'um minuto';
    return new AutomationsError(`${ctx === 'conferir' ? 'Muitas conferências seguidas' : 'Muitos pedidos seguidos'}. Espere ${espera} e tente de novo.`, status, code);
  }
  if (status === 413) return new AutomationsError('O rascunho é grande demais. Reduza o texto dos passos e confira de novo.', status, code);
  if (status === 400 && code === 'automacao-invalida') {
    const lista = (p.problemas ?? []).map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n');
    return new AutomationsError(`${p.detail ?? 'A automação tem problemas.'}${lista ? `\n${lista}` : ''}\nCorrija o rascunho, confira com guard_check_automation e proponha de novo.`, status, code);
  }
  if (status === 400 && code === 'automacao-avancada') return new AutomationsError('Essa automação é avançada (não cabe no editor em linha) e não recebe proposta de mudança. Proponha uma automação nova, sem automacao_id.', status, code);
  if (status === 400) return new AutomationsError(p.detail ?? 'O Guard não aceitou o pedido. Confira os dados enviados.', status, code);
  if (status === 503) return new AutomationsError('Automações estão indisponíveis agora. Tente de novo em instantes.', status, code);
  return new AutomationsError(p.detail ?? p.title ?? `O Guard respondeu ${status}.`, status, code);
}
