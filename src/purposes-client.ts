import type { Config } from './config.ts';
import { DEFAULT_AUTH_URL, RECONECTE } from './config.ts';
import { resolveCredentialsPath, loadCredentials } from './credentials.ts';
import { createTokenProvider, type TokenProvider } from './auth/session.ts';

// Cliente das finalidades do gcc na conta do usuário. Usa o Bearer do login
// (guard_login) contra a mesma origem do issuer. Nunca publica: publicar é
// ação humana na tela do Guard (o gcc recusa com publish-human-only).

import { SCOPE_PAIRS, hasScope, parseScopes } from './scopes.ts';

export const PURPOSES_READ_SCOPE = 'read:gcc.purposes:tenant';
export const PURPOSES_WRITE_SCOPE = 'write:gcc.purposes:tenant';
// Documentos jurídicos (políticas e termos) entram no padrão: rascunho (Hguard-2015).
/** Varredura em Scan, com o relatório do Guard (Hguard-2582). */
export const AUDIT_SCOPES = ['read:gcc.audit:tenant', 'write:gcc.audit:tenant'] as const;
/** Ver o que está instalado nos sites e o rodapé de confiança (Hguard-4004). */
export const SITES_READ_SCOPE = 'read:gcc.sites:tenant';
export const PURPOSES_LOGIN_SCOPE = `scan generate ${PURPOSES_READ_SCOPE} ${PURPOSES_WRITE_SCOPE} read:gcc.policy:tenant write:gcc.policy:tenant ${AUDIT_SCOPES.join(' ')} ${SITES_READ_SCOPE} read:workflow:tenant propose:workflow:tenant`;
/** Servidor antigo recusa o nome canônico com invalid_scope: pedido de antes, com os nomes antigos. */
export const LEGACY_FULL_LOGIN_SCOPE = `scan generate ${SCOPE_PAIRS.map((p) => p.legacy).join(' ')}`;
/** Login de antes da Hguard-2582: sem gcc:audit:*. */
export const LEGACY_LOGIN_SCOPE = 'scan generate gcc:purposes:read gcc:purposes:write gcc:policy:read gcc:policy:write';

export type LegalBasis = 'consent' | 'legitimate_interest' | 'contract' | 'legal_obligation';

export interface PurposeSummary {
  published_version?: number | null;
  published_legal_basis?: string | null;
  published_at?: string | null;
  draft_version_id?: string | null;
  draft_legal_basis?: string | null;
  draft_created_at?: string | null;
  draft_proposta?: { agente?: string; resumo?: string } | null;
}

export interface PurposeListItem {
  id: string;
  name: string;
  description?: string | null;
  summary?: PurposeSummary | null;
}

export interface Lia {
  interest?: string;
  necessity?: string;
  balance?: string;
  safeguards?: string;
  /**
   * Hguard-2345: no gcc é booleano (a pessoa pode se opor; padrão true). Texto
   * só aparece em rascunho antigo gravado por MCP anterior à correção.
   */
  opt_out?: boolean | string;
  conclusion?: string;
}

export interface StudioContext {
  law?: string;
  basis?: string;
  scope?: string;
  rationale?: string;
  retention?: number | string | null;
  starts?: string;
  points?: unknown;
  sensitive?: boolean;
  minors?: boolean;
  lia?: Lia;
  [key: string]: unknown;
}

export interface PurposeStudio {
  title?: string;
  description?: string;
  text?: string;
  identifier?: string;
  contexts?: StudioContext[];
  [key: string]: unknown;
}

export interface PurposeVersion {
  id: string;
  version_number?: number;
  status: 'draft' | 'published' | 'superseded';
  legal_basis?: string | null;
  retention_days?: number | null;
  grouping_identifier?: string | null;
  consent_text?: string | null;
  config?: { purpose_studio?: PurposeStudio; proposta?: unknown; [key: string]: unknown } | null;
  published_at?: string | null;
}

export class PurposesError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'PurposesError';
    this.status = status;
    this.code = code;
  }
}

export function loginHint(): string {
  return `Rode guard_login com scope "${PURPOSES_LOGIN_SCOPE}", autorize no navegador e conclua com guard_login_check.`;
}

export class PurposesClient {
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
    this.#login = config.remote ? RECONECTE : loginHint();
  }

  reviewLink(purposeId: string): string {
    return `${this.origin}/privacidade/finalidades/${encodeURIComponent(purposeId)}`;
  }

  // Token via TokenProvider (renova sozinho se expirou). Credencial lida de
  // novo só pra checar scope com o que ficou salvo (pode ter mudado numa
  // renovação concorrente). Se o token declara scopes e falta o necessário,
  // recusa antes de chamar a API.
  private async bearer(scope: string): Promise<string> {
    const token = await this.#tokens.currentToken();
    if (!token) {
      throw new PurposesError(`Você não está conectado ao HOC Guard (ou o login expirou). ${this.#login}`, 401);
    }
    // Com currentScopes (modo remoto) o escopo vem do provedor, nunca do disco.
    const granted = this.#tokens.currentScopes
      ? await this.#tokens.currentScopes()
      : parseScopes((await loadCredentials(this.#credentialsPath))?.scope);
    if (granted.length > 0 && !hasScope(granted, scope)) {
      throw new PurposesError(missingScopeMessage(scope, this.#login), 403, 'missing-scope');
    }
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
      throw new PurposesError(
        `Não foi possível falar com o HOC Guard em ${this.origin}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  private async request<T>(scope: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    let token = await this.bearer(scope);
    let response = await this.doFetch(path, token, init);

    // Retry único em 401: token local parecia válido, servidor recusou (sessão
    // revogada, ou perdeu a corrida de uma renovação concorrente).
    if (response.status === 401) {
      const renewed = await this.#tokens.forceRefresh();
      if (renewed) {
        token = renewed;
        response = await this.doFetch(path, token, init);
      }
    }

    const text = await response.text();
    if (!response.ok) throw httpError(response.status, text, scope, this.#login);
    return text ? (JSON.parse(text) as T) : ({} as T);
  }

  async list(params: { page: number; per_page: number; search?: string | undefined }): Promise<{ data: PurposeListItem[]; meta?: Record<string, unknown> }> {
    const qs = new URLSearchParams({ page: String(params.page), per_page: String(params.per_page) });
    if (params.search) qs.set('search', params.search);
    return this.request(PURPOSES_READ_SCOPE, `/api/v1/gcc/purposes?${qs}`);
  }

  async get(id: string): Promise<PurposeListItem & Record<string, unknown>> {
    const res = await this.request<{ data: PurposeListItem & Record<string, unknown> }>(PURPOSES_READ_SCOPE, `/api/v1/gcc/purposes/${encodeURIComponent(id)}`);
    return res.data;
  }

  async versions(id: string): Promise<PurposeVersion[]> {
    const res = await this.request<{ data: PurposeVersion[] }>(PURPOSES_READ_SCOPE, `/api/v1/gcc/purposes/${encodeURIComponent(id)}/versions`);
    return res.data ?? [];
  }

  async createAssisted(body: Record<string, unknown>): Promise<{ id: string; name: string; draft_version_id: string }> {
    const res = await this.request<{ data: { id: string; name: string; draft_version_id: string } }>(
      PURPOSES_WRITE_SCOPE,
      '/api/v1/gcc/purposes/assisted',
      { method: 'POST', body },
    );
    return res.data;
  }

  async duplicate(versionId: string): Promise<Partial<PurposeVersion> & { id: string }> {
    const res = await this.request<{ data: Partial<PurposeVersion> & { id: string } }>(
      PURPOSES_WRITE_SCOPE,
      `/api/v1/gcc/purpose-versions/${encodeURIComponent(versionId)}/duplicate`,
      { method: 'POST', body: {} },
    );
    return res.data;
  }

  async patchVersion(versionId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request(PURPOSES_WRITE_SCOPE, `/api/v1/gcc/purpose-versions/${encodeURIComponent(versionId)}`, { method: 'PATCH', body });
  }

  async deleteVersion(versionId: string): Promise<{ purpose_removida?: boolean }> {
    const res = await this.request<{ data?: { purpose_removida?: boolean } }>(
      PURPOSES_WRITE_SCOPE,
      `/api/v1/gcc/purpose-versions/${encodeURIComponent(versionId)}`,
      { method: 'DELETE' },
    );
    return res.data ?? {};
  }
}

function missingScopeMessage(scope: string, login: string): string {
  return scope === PURPOSES_WRITE_SCOPE
    ? `Seu login não permite editar finalidades. Se você entrou antes desta versão, ${login} Se já fez isso, o papel da sua conta no Guard não permite editar finalidades: peça a um administrador.`
    : `Seu login não permite consultar finalidades. Se você entrou antes desta versão, ${login} Se já fez isso, o papel da sua conta no Guard não dá acesso às finalidades: peça a um administrador.`;
}

// Erros RFC 7807 com type = urn:hoc:error:<...>:<code>. `code` fica só com o
// último segmento (ex: purpose-has-other-draft) para as ferramentas compararem.
function httpError(status: number, body: string, scope: string, login: string): PurposesError {
  let parsed: { type?: string; code?: string; error?: string; detail?: string; message?: string; title?: string; motivo?: string } = {};
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    // corpo não JSON: fica só o status
  }

  // Contrato Agentes de IA (Etapas 2-4), D2/4.2: portão de guardrails do core
  // (tenant-auth), antes até do gcc ver a requisição. Mesmo corpo para bloqueio
  // reversível (403: fora do horário, área sem acesso, cliente não permitido...)
  // e limite diário estourado (429): "detail" já é o texto de negócio em PT-BR
  // (motivos.ts) pronto para o agente repassar; "motivo" é o código estável.
  // Sem retry (só há retry em 401, ver request()).
  if (parsed.type === 'urn:hoc:error:agent:blocked') {
    return new PurposesError(parsed.detail ?? 'O Guard bloqueou esta ação para conexões MCP.', status, parsed.motivo);
  }

  const raw = [parsed.type, parsed.code, parsed.error].find((v) => typeof v === 'string' && v.includes(':')) ?? parsed.code ?? parsed.type;
  const code = raw?.split(':').pop();
  const detail = parsed.detail ?? parsed.message ?? parsed.title ?? (parsed.error && !parsed.error.includes(':') ? parsed.error : undefined);

  if (status === 401) {
    return new PurposesError(`Seu login do Guard expirou ou foi revogado. ${login}`, status, code);
  }
  // gcc, fail-closed (D4): sem o header de política que o proxy do core injeta,
  // não há como saber se o agente pode propor. Transitório: normalmente some no
  // próximo request.
  if (status === 503 && code === 'agent-policy-unavailable') {
    return new PurposesError('O Guard não conseguiu confirmar a política de conexões MCP da empresa agora. Tente de novo em instantes.', status, code);
  }
  if (code === 'oauth-client-route-not-allowed' || code === 'agent-route-not-allowed') {
    return new PurposesError(
      'O Guard não libera essa ação para conexões MCP: só dá para consultar finalidades e propor rascunhos. Peça para a pessoa fazer isso na tela do Guard.',
      status,
      code,
    );
  }
  if (code === 'publish-human-only') {
    return new PurposesError('A liberação é feita por uma pessoa na tela do Guard. O agente só propõe rascunhos.', status, code);
  }
  if (code === 'purpose-version-not-own-proposal') {
    return new PurposesError(
      'Esse rascunho não é proposta sua (foi aberto na tela, por outra pessoa ou por outro agente). O agente só edita ou cancela a própria proposta.',
      status,
      code,
    );
  }
  if (status === 403) {
    return new PurposesError(missingScopeMessage(scope, login), status, code);
  }
  if (status === 404) {
    return new PurposesError('Finalidade ou versão não encontrada nesta conta. Confira o id com guard_list_purposes.', status, code);
  }
  if (code === 'legitimate-interest-sensitive-data') {
    return new PurposesError(
      'O Guard recusou: legítimo interesse não pode ser usado com dado pessoal sensível (LGPD art. 11). Use consentimento como base legal.',
      status,
      code,
    );
  }
  if (code === 'purpose-version-not-draft') {
    return new PurposesError('Essa versão já foi liberada: não é mais rascunho e não pode ser cancelada pelo agente.', status, code);
  }
  return new PurposesError(detail ? `O Guard recusou (${status}): ${detail}` : `O Guard respondeu ${status}.`, status, code);
}
