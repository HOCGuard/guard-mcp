import type { Config } from './config.ts';
import { hasScope, parseScopes } from './scopes.ts';
import { DEFAULT_AUTH_URL, RECONECTE } from './config.ts';
import { resolveCredentialsPath, loadCredentials } from './credentials.ts';
import { createTokenProvider, type TokenProvider } from './auth/session.ts';

// Biblioteca de leis e normas do gcc (Hguard-3964, Lex F4): busca, item com a
// citação pronta e o texto em vigor, índice da norma e "na sua empresa". Mesmo
// Bearer do login; a empresa vem do token, nunca da ferramenta.

// O acervo é conteúdo público (decisão do dono, Hguard-3964): no gcc só pede login e no
// portão dos agentes é livre. Buscar e citar não conferem escopo antes de chamar.
/** "Na sua empresa" lê o resultado das análises dos sites: o escopo do relatório do Scan. */
export const LIBRARY_COMPANY_SCOPE = 'read:gcc.audit:tenant';
/** Ler as análises de todos os sites pode passar do tempo padrão das chamadas. */
export const COMPANY_TIMEOUT_MS = 25_000;
/** A frase do tempo esgotado, do 502, do 504 e do 503 "as análises demoraram" do gcc. */
export const DEMOROU = 'O Guard demorou para responder. Tente de novo em instantes.';
const NAO_ENCONTRADO = 'urn:hoc:error:gcc:biblioteca-nao-encontrado';
const EMPRESA_DEMOROU = 'urn:hoc:error:gcc:biblioteca-empresa-demorou';

/** Chave de norma e ID de item, iguais aos do gcc (há IDs com Ñ, como "cl-19496:art_54-Ñ"). */
export const CHAVE = /^[a-z0-9-]{1,40}$/;
export const ID = /^[a-z0-9-]{1,40}:[A-Za-z0-9_\-ÑñÇç]{1,120}$/;

export type SituacaoDoTexto = 'vigente' | 'revogado' | 'vetado' | 'derrogado';
export type Estante = 'leis' | 'guias' | 'tecnicas' | 'hoc';

export interface Vigencia {
  tom: 'vale' | 'futura' | 'nao_vale';
  rotulo: string;
}

export interface Trecho {
  id: string;
  rotulo: string;
  citacao: string;
  situacao: SituacaoDoTexto;
  texto: string;
  nivel?: number;
}

export interface Item {
  id: string;
  norma: string;
  rotulo: string;
  titulo?: string;
  citacao: string;
  situacao: SituacaoDoTexto;
  conferido: boolean;
  usoNoMitre?: string;
  ressalva?: string;
  atribuicao?: string;
  comparado?: true;
  texto: string;
  fonte: string | null;
  vigencia: Vigencia;
  trechos: Trecho[];
  trechoPedido?: string;
}

export interface Resultado {
  id: string;
  tipo: 'norma' | 'item';
  norma: string;
  normaCurto: string;
  estante: Estante;
  citacao: string;
  titulo?: string;
  trecho: string;
  situacao: SituacaoDoTexto;
  conferido: boolean;
  ressalva?: string;
  atribuicao?: string;
  comparado?: true;
}

export interface ResultadoDaBusca {
  termo?: string;
  total: number;
  contagem: Record<Estante | 'todas', number>;
  resultados: Resultado[];
  voceQuisDizer?: { chave: string; curto: string; nome: string };
}

export interface NormaComIndice {
  norma: { chave: string; curto: string; nome: string; assunto?: string; conferido: boolean; comparado?: true; partes?: number; unidade?: [string, string] };
  vigencia: Vigencia;
  itens: Array<{ id: string; citacao: string; titulo?: string; situacao: SituacaoDoTexto; texto?: string; conferido: boolean; ressalva?: string; atribuicao?: string }>;
}

export type Veredito = 'corrigir' | 'melhorar' | 'conferir' | 'sem_medir' | 'certo';

export interface ItemNaEmpresa {
  id: string;
  norma: string;
  conferido: boolean;
  ressalva?: string;
  atribuicao?: string;
  sites: Array<{ site: string; analises: Array<{ id: string; analisadaEm: string }> }>;
  testes: Array<{ teste: string; titulo: string; veredito: Veredito; detalhe?: string; sites: Array<{ site: string; veredito: Veredito; detalhe?: string }> }>;
  pior?: Veredito;
  contagem: Record<Veredito, number>;
  resumo: string;
}

export class LibraryError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'LibraryError';
    this.status = status;
    this.code = code;
  }
}

const LOGIN = `Rode guard_login (o padrão já pede "${LIBRARY_COMPANY_SCOPE}"), autorize no navegador e conclua com guard_login_check.`;

export class LibraryClient {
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

  /** `scopes` null: conteúdo público, sem conferir escopo antes (o Guard decide). */
  private async bearer(scopes: readonly string[] | null): Promise<string> {
    const token = await this.#tokens.currentToken();
    if (!token) throw new LibraryError(`Você não está conectado ao HOC Guard (ou o login expirou). ${this.#login}`, 401);
    if (!scopes) return token;
    // Com currentScopes (modo remoto) o escopo vem do provedor, nunca do disco.
    const granted = this.#tokens.currentScopes
      ? await this.#tokens.currentScopes()
      : parseScopes((await loadCredentials(this.#credentialsPath))?.scope);
    if (granted.length > 0 && !scopes.some((s) => hasScope(granted, s))) throw new LibraryError(semPermissao(scopes, this.#login), 403, 'missing-scope');
    return token;
  }

  private async doFetch(path: string, token: string, signal: AbortSignal): Promise<Response> {
    try {
      return await this.#fetch(`${this.origin}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, accept: 'application/json' },
        signal,
      });
    } catch (cause) {
      if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw new LibraryError(DEMOROU, undefined, 'demorou');
      throw new LibraryError(`Não foi possível falar com o HOC Guard em ${this.origin}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private async request<T>(scopes: readonly string[] | null, path: string, timeoutMs = this.#timeoutMs): Promise<T> {
    // Um prazo só para a operação inteira, inclusive a renovação por 401.
    const signal = AbortSignal.timeout(timeoutMs);
    let token = await this.bearer(scopes);
    let response = await this.doFetch(path, token, signal);
    if (response.status === 401) {
      const renewed = await this.#tokens.forceRefresh();
      if (signal.aborted) throw new LibraryError(DEMOROU, undefined, 'demorou');
      if (renewed) {
        token = renewed;
        response = await this.doFetch(path, token, signal);
      }
    }
    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw new LibraryError(DEMOROU, undefined, 'demorou');
      throw cause;
    }
    if (!response.ok) throw erroHttp(response.status, text, scopes, this.#login);
    return text ? (JSON.parse(text) as T) : ({} as T);
  }

  search(q: string, opcoes: { estante?: Estante; limite?: number } = {}): Promise<ResultadoDaBusca> {
    const qs = new URLSearchParams({ q, limite: String(opcoes.limite ?? 10) });
    if (opcoes.estante) qs.set('estante', opcoes.estante);
    return this.request(null, `/api/v1/gcc/biblioteca/busca?${qs}`);
  }

  item(id: string): Promise<Item> {
    return this.request(null, `/api/v1/gcc/biblioteca/itens/${encodeURIComponent(id)}`);
  }

  norma(chave: string): Promise<NormaComIndice> {
    return this.request(null, `/api/v1/gcc/biblioteca/normas/${encodeURIComponent(chave)}`);
  }

  itemNaEmpresa(id: string): Promise<ItemNaEmpresa> {
    return this.request([LIBRARY_COMPANY_SCOPE], `/api/v1/gcc/biblioteca/itens/${encodeURIComponent(id)}/empresa`, Math.max(COMPANY_TIMEOUT_MS, this.#timeoutMs));
  }
}

function semPermissao(scopes: readonly string[] | null, login: string): string {
  const acao = scopes?.length === 1 && scopes[0] === LIBRARY_COMPANY_SCOPE ? 'ler o resultado das análises dos sites da empresa' : 'consultar a biblioteca de leis';
  return `Seu login não permite ${acao}. Se você entrou antes desta versão, ${login} Se já fez isso, o papel da sua conta no Guard não permite: peça a um administrador.`;
}

function erroHttp(status: number, body: string, scopes: readonly string[] | null, login: string): LibraryError {
  let p: { type?: string; detail?: string; title?: string; motivo?: string } = {};
  try {
    p = JSON.parse(body) as typeof p;
  } catch {
    // corpo não JSON: fica só o status
  }
  if (p.type === 'urn:hoc:error:agent:blocked') return new LibraryError(p.detail ?? 'O Guard bloqueou esta consulta para conexões MCP.', status, p.motivo);
  const code = p.type?.split(':').pop();
  if (status === 401) return new LibraryError(`Seu login do Guard expirou ou foi revogado. ${login}`, status, code);
  if (code === 'agent-route-not-allowed') return new LibraryError(p.detail ?? 'O Guard não libera essa consulta para conexões MCP.', status, code);
  if (status === 403) return new LibraryError(p.detail ?? semPermissao(scopes, login), status, code);
  // Só o 404 da biblioteca quer dizer "não existe"; outro 404 (rota, proxy) é erro.
  if (status === 404 && p.type === NAO_ENCONTRADO) return new LibraryError('Não está na biblioteca.', status, 'nao-encontrado');
  if (status === 404) return new LibraryError('O Guard não achou a biblioteca neste endereço (404). Tente de novo mais tarde.', status, code ?? 'rota-404');
  if (status === 502 || status === 504 || p.type === EMPRESA_DEMOROU) return new LibraryError(DEMOROU, status, 'demorou');
  if (status === 503) return new LibraryError('O Guard está fora do ar agora. Tente de novo mais tarde.', status, code);
  return new LibraryError(p.detail ?? p.title ?? `O Guard respondeu ${status}.`, status, code);
}
