import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { createServer as createNodeServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createMcpHandler, validateHostHeader, validateOriginHeader, type McpHttpHandler } from '@modelcontextprotocol/server';
import { loadConfig, type Config, DEFAULT_AUTH_URL } from './config.ts';
import { createRemoteServer, REMOTE_SCOPES, REMOTE_TOOL_SCOPES, type Challenge, type RemoteRequestScope } from './remote.ts';

// Modo HTTP do guard-mcp (MCP remoto, Hguard-3440). Streamable HTTP sem sessão
// (especificação 2026-07-28, com server/discover; clientes 2025 caem no modo
// sem estado do SDK). Este servidor NÃO valida permissão nem emite token: exige
// um Bearer, repassa ao core em cada chamada e deixa o core decidir.

const PRM_PATH = '/.well-known/oauth-protected-resource';
const MAX_TOKEN_LENGTH = 8192;
// b64token da RFC 6750: recusa cedo o que nem tem forma de token.
const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;
const RATE_WINDOW_MS = 60_000;
// Tetos rígidos dos mapas em memória: passou, sai o mais antigo.
const RATE_MAX_KEYS = 20_000;
const ACCEPTED_MAX = 10_000;
const RATE_PRUNE_STEPS = 64;
const ACCEPTED_TTL_MS = 60 * 60_000;

/**
 * De onde vem o IP do cliente. `cloudflare`: CF-Connecting-IP (o Caddy repassa);
 * `xff`: último salto do X-Forwarded-For; `off`: IP do socket.
 */
export type TrustProxy = 'cloudflare' | 'xff' | 'off';

export interface HttpConfig {
  port: number;
  bindHost: string;
  /** URL pública do MCP: é o `resource` do PRM e o `aud` que o core confere. */
  resource: string;
  publicHostname: string;
  mcpPath: string;
  prmUrl: string;
  issuer: string;
  allowedOrigins: string[];
  maxBodyBytes: number;
  rateLimitPerMinute: number;
  trustProxy: TrustProxy;
  core: Config;
}

function isLocal(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function trustProxyOf(raw: string | undefined): TrustProxy {
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') return 'off';
  if (raw === 'cloudflare') return 'cloudflare';
  if (raw === '1' || raw === 'true') return 'xff';
  throw new Error('GUARD_MCP_TRUST_PROXY aceita cloudflare, true ou nada.');
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} precisa ser um inteiro positivo.`);
  return n;
}

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const portRaw = env['GUARD_MCP_PORT'] ?? env['PORT'];
  if (!portRaw) throw new Error('Defina GUARD_MCP_PORT (porta do modo HTTP).');
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('GUARD_MCP_PORT inválida.');

  const publicRaw = env['GUARD_MCP_PUBLIC_URL'];
  if (!publicRaw) throw new Error('Defina GUARD_MCP_PUBLIC_URL (URL pública do MCP, com https://).');
  const pub = new URL(publicRaw);
  if (pub.protocol !== 'https:' && !isLocal(pub.hostname)) throw new Error('GUARD_MCP_PUBLIC_URL precisa ser https.');
  const mcpPath = pub.pathname.replace(/\/+$/, '') || '/';
  const resource = `${pub.origin}${mcpPath === '/' ? '' : mcpPath}`;

  const core = loadConfig(env);
  const issuer = (core.authUrl ?? DEFAULT_AUTH_URL).replace(/\/$/, '');
  const iss = new URL(issuer);
  if (iss.protocol !== 'https:' && !isLocal(iss.hostname)) throw new Error('GUARD_AUTH_URL precisa ser https.');

  return {
    port,
    bindHost: env['GUARD_MCP_BIND'] ?? '127.0.0.1',
    resource,
    publicHostname: pub.hostname,
    mcpPath,
    prmUrl: `${pub.origin}${PRM_PATH}${mcpPath === '/' ? '' : mcpPath}`,
    issuer,
    allowedOrigins: (env['GUARD_MCP_ALLOWED_ORIGINS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    maxBodyBytes: positiveInt(env, 'GUARD_MCP_MAX_BODY_BYTES', 1_048_576),
    rateLimitPerMinute: positiveInt(env, 'GUARD_MCP_RATE_LIMIT', 120),
    trustProxy: trustProxyOf(env['GUARD_MCP_TRUST_PROXY']),
    core: { ...core, authUrl: issuer },
  };
}

export function protectedResourceMetadata(cfg: HttpConfig) {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    scopes_supported: [...REMOTE_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'HOC Guard',
  };
}

/**
 * Mapa com prazo e teto. Todo item do mesmo mapa vive o mesmo tempo, então a
 * ordem de inserção é a ordem de vencimento: limpar e descartar é só olhar o
 * começo, nunca varrer o mapa inteiro.
 */
export class ExpiringMap<V> {
  readonly #max: number;
  readonly #items = new Map<string, { value: V; until: number }>();
  constructor(max: number) {
    this.#max = max;
  }
  get size(): number {
    return this.#items.size;
  }
  get(key: string, now = Date.now()): V | undefined {
    this.#prune(now);
    return this.#items.get(key)?.value;
  }
  set(key: string, value: V, until: number): void {
    this.#items.delete(key);
    this.#items.set(key, { value, until });
    while (this.#items.size > this.#max) {
      const oldest = this.#items.keys().next().value as string;
      this.#items.delete(oldest);
    }
  }
  delete(key: string): void {
    this.#items.delete(key);
  }
  #prune(now: number): void {
    for (const [k, item] of this.#items) {
      if (item.until > now) return;
      this.#items.delete(k);
    }
  }
}

/**
 * Janela fixa em memória. A chave do token é um hash: o token cru não fica
 * guardado. Nunca descarta contador vivo: com o mapa cheio, tira só vencidos
 * (custo limitado, do começo, que é a ordem de vencimento) e, se continuar
 * cheio, recusa a chave NOVA (falha fechada), mantendo as existentes.
 */
export class RateLimiter {
  readonly #limit: number;
  readonly #maxKeys: number;
  readonly #hits = new Map<string, { count: number; resetAt: number }>();
  readonly #onFull: (() => void) | undefined;
  constructor(limit: number, maxKeys = RATE_MAX_KEYS, onFull?: () => void) {
    this.#limit = limit;
    this.#maxKeys = maxKeys;
    this.#onFull = onFull;
  }
  get size(): number {
    return this.#hits.size;
  }
  /**
   * Segundos até liberar, ou 0 se pode seguir.
   */
  take(key: string, now = Date.now()): number {
    const cur = this.#hits.get(key);
    if (cur && cur.resetAt > now) {
      cur.count += 1;
      return cur.count > this.#limit ? Math.ceil((cur.resetAt - now) / 1000) : 0;
    }
    this.#hits.delete(key);
    if (this.#hits.size >= this.#maxKeys) {
      let n = 0;
      for (const [k, v] of this.#hits) {
        if (v.resetAt > now || n++ >= RATE_PRUNE_STEPS) break;
        this.#hits.delete(k);
      }
      if (this.#hits.size >= this.#maxKeys) {
        this.#onFull?.();
        return Math.ceil(RATE_WINDOW_MS / 1000);
      }
    }
    this.#hits.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return 0;
  }
}

/**
 * Chave do limite por IP. IPv4 mapeado em IPv6 vale como IPv4; IPv6 agrupa
 * pelo prefixo /48 (uma /48 tem 65 mil /64, que encheriam o mapa), senão um atacante com um bloco inteiro teria cota infinita.
 */
export function ipRateKey(ip: string): string {
  const bare = ip.split('%')[0]!.toLowerCase();
  if (isIP(bare) !== 6) return bare;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (mapped) return mapped[1]!;
  let text = bare;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const o = v4[1]!.split('.').map(Number);
    text = text.slice(0, -v4[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ':' + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const [head = '', tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  const hex = groups.map((g) => parseInt(g, 16));
  if (hex[4] === 0 && hex[5] === 0xffff && hex.slice(0, 4).every((g) => g === 0)) {
    return `${hex[6]! >> 8}.${hex[6]! & 255}.${hex[7]! >> 8}.${hex[7]! & 255}`;
  }
  return `${hex.slice(0, 3).map((g) => g.toString(16)).join(':')}::/48`;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  for await (const chunk of response.body) res.write(chunk);
  res.end();
}

/**
 * IP do cliente para o limite de taxa. `undefined`: recusar o pedido.
 * Com `cloudflare`, pedido sem CF-Connecting-IP válido não passou pela
 * Cloudflare (ou o proxy está mal configurado): recusa em vez de cair no IP do
 * socket, que seria o do Caddy e juntaria todo mundo num balde só.
 */
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy: TrustProxy): string | undefined {
  if (trustProxy === 'cloudflare') {
    const cf = req.headers['cf-connecting-ip'];
    const ip = typeof cf === 'string' ? cf.trim() : undefined;
    return ip && isIP(ip) ? ip : undefined;
  }
  if (trustProxy === 'xff') {
    // Atrás do proxy (Caddy), o último salto é o que o proxy viu.
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const last = xff.at(-1);
    if (last && isIP(last)) return last;
  }
  return req.socket.remoteAddress ?? 'desconhecido';
}

function b64urlJson(part: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const semBarra = (s: string) => s.replace(/\/+$/, '');

/**
 * Lê `aud` e `iss` do JWT SEM verificar a assinatura (quem verifica é o core).
 * Serve só para recusar mais cedo um token feito para outro recurso (ex.: o do
 * pacote local, com aud = guard-mcp) ou de outro emissor. Nunca dá acesso.
 */
export function tokenFitsResource(token: string, resource: string, issuer: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const claims = b64urlJson(parts[1]!);
  if (!claims) return false;
  if (typeof claims['iss'] !== 'string' || semBarra(claims['iss']) !== semBarra(issuer)) return false;
  const aud = claims['aud'];
  const auds = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  return auds.some((a) => typeof a === 'string' && semBarra(a) === semBarra(resource));
}

function readBody(req: IncomingMessage, max: number): Promise<Buffer | 'grande'> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > max) {
      resolve('grande');
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > max) {
        done = true;
        resolve('grande');
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function toolNameOf(body: Buffer): string | undefined {
  try {
    const msg = JSON.parse(body.toString('utf8')) as { method?: unknown; params?: { name?: unknown } };
    return msg.method === 'tools/call' && typeof msg.params?.name === 'string' ? msg.params.name : undefined;
  } catch {
    return undefined;
  }
}

export interface HttpAppOptions {
  /** fetch de baixo das chamadas ao core (testes). */
  baseFetch?: typeof fetch;
  onError?: (error: Error) => void;
}

export interface HttpApp {
  handle: (req: IncomingMessage, res: ServerResponse) => void;
  close: () => Promise<void>;
}

export function createHttpApp(cfg: HttpConfig, opts: HttpAppOptions = {}): HttpApp {
  const onError = opts.onError ?? ((e: Error) => process.stderr.write(`guard-mcp http: ${e.message}\n`));
  const handler: McpHttpHandler = createMcpHandler(
    (ctx) => createRemoteServer(cfg.core, ctx.authInfo, opts.baseFetch ? { baseFetch: opts.baseFetch } : {}),
    { responseMode: 'auto', maxRequestBodySize: cfg.maxBodyBytes, onerror: onError },
  );
  // Mapas separados: IP não autenticado não consegue encher o mapa dos tokens.
  let lastFullLog = 0;
  const ipLimiter = new RateLimiter(cfg.rateLimitPerMinute, RATE_MAX_KEYS, () => {
    const t = Date.now();
    if (t - lastFullLog < 60_000) return;
    lastFullLog = t;
    onError(new Error('limitador de IP cheio: chaves novas sem token aceito estão sendo recusadas'));
  });
  const tokLimiter = new RateLimiter(cfg.rateLimitPerMinute);
  // Hashes de token que o core já aceitou. Só eles têm cota própria: token
  // inventado não cria cota nova nem gasta a de ninguém (fica no limite por IP).
  const accepted = new ExpiringMap<true>(ACCEPTED_MAX);
  const prmPaths = new Set([PRM_PATH, `${PRM_PATH}${cfg.mcpPath === '/' ? '' : cfg.mcpPath}`]);

  function challenge(res: ServerResponse, status: 401 | 403, error: Challenge['error'] | undefined, scopes: readonly string[]): void {
    const parts = [`resource_metadata="${cfg.prmUrl}"`];
    if (error) parts.push(`error="${error}"`);
    if (scopes.length) parts.push(`scope="${scopes.join(' ')}"`);
    const description =
      error === 'insufficient_scope'
        ? 'A conexão com o Guard não tem permissão para esta ação. Autorize de novo com as permissões pedidas.'
        : 'Conecte o HOC Guard de novo: o acesso expirou ou foi revogado.';
    sendJson(res, status, error ? { error, error_description: description } : { error: 'unauthorized', error_description: 'Conecte o HOC Guard para usar estas ferramentas.' }, {
      'www-authenticate': `Bearer ${parts.join(', ')}`,
    });
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const origin = validateOriginHeader(req.headers.origin, cfg.allowedOrigins);
    if (!origin.ok) {
      sendJson(res, 403, { error: 'forbidden', error_description: 'Origem não permitida.' });
      return;
    }
    const ip = clientIp(req, cfg.trustProxy);
    if (ip === undefined) {
      sendJson(res, 403, { error: 'forbidden', error_description: 'Pedido fora do caminho esperado.' });
      return;
    }
    // Troca deliberada: token que o core já aceitou NÃO passa pelo limite por
    // IP, só pelo tokLimiter. Assim um balde de IP (/48) cheio por outra pessoa
    // da mesma rede não bloqueia quem já está autenticado. O limite por IP vale
    // só para token ainda não aceito (que só chega a 401, ao PRM ou à primeira
    // chamada ao core).
    const preMatch = typeof req.headers.authorization === 'string' && req.headers.authorization.length <= MAX_TOKEN_LENGTH + 7 ? BEARER.exec(req.headers.authorization) : null;
    const preKey = preMatch?.[1] ? createHash('sha256').update(preMatch[1]).digest('hex').slice(0, 32) : undefined;
    const waitIp = preKey !== undefined && accepted.get(preKey) === true ? 0 : ipLimiter.take(ipRateKey(ip));
    if (waitIp) {
      sendJson(res, 429, { error: 'rate_limited' }, { 'retry-after': String(waitIp) });
      return;
    }

    const auth = req.headers.authorization;
    if (!auth) {
      challenge(res, 401, undefined, REMOTE_SCOPES);
      return;
    }
    const match = auth.length <= MAX_TOKEN_LENGTH + 7 ? BEARER.exec(auth) : null;
    const token = match?.[1];
    if (!token || !tokenFitsResource(token, cfg.resource, cfg.issuer)) {
      challenge(res, 401, 'invalid_token', []);
      return;
    }
    const tokenKey = createHash('sha256').update(token).digest('hex').slice(0, 32);
    if (accepted.get(tokenKey)) {
      const waitTok = tokLimiter.take(tokenKey);
      if (waitTok) {
        sendJson(res, 429, { error: 'rate_limited' }, { 'retry-after': String(waitTok) });
        return;
      }
    }

    let body: Buffer | undefined;
    if (req.method === 'POST') {
      const read = await readBody(req, cfg.maxBodyBytes);
      if (read === 'grande') {
        sendJson(res, 413, { error: 'payload_too_large' }, { connection: 'close' });
        req.resume();
        return;
      }
      body = read;
    }

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const request = new Request(url, {
      method: req.method ?? 'GET',
      headers,
      signal: abort.signal,
      ...(body ? { body } : {}),
    });

    const scope: RemoteRequestScope = {};
    const response = await handler.fetch(request, {
      authInfo: { token, clientId: 'guard-mcp-remote', scopes: [], extra: { scope } },
    });

    const tool = body ? toolNameOf(body) : undefined;
    if (!tool) {
      await sendResponse(res, response);
      return;
    }
    // Chamada de ferramenta: espera o fim para saber se o core recusou o token.
    const text = await response.text();
    if (scope.challenge?.error === 'invalid_token') accepted.delete(tokenKey);
    else if (scope.accepted) accepted.set(tokenKey, true, Date.now() + ACCEPTED_TTL_MS);
    if (scope.challenge) {
      const scopes = REMOTE_TOOL_SCOPES[tool] ?? [];
      challenge(res, scope.challenge.error === 'insufficient_scope' ? 403 : 401, scope.challenge.error, scopes);
      return;
    }
    await sendResponse(res, new Response(text, { status: response.status, headers: response.headers }));
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `${cfg.resource.split('/').slice(0, 3).join('/')}`);
    const path = url.pathname;

    // Sem dado: só diz que o processo responde. Fica fora da checagem de Host
    // para o healthcheck do container.
    if (path === '/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    const host = validateHostHeader(req.headers.host, [cfg.publicHostname]);
    if (!host.ok) {
      sendJson(res, 421, { error: 'misdirected_request', error_description: 'Host não atendido por este servidor.' });
      return;
    }

    if (prmPaths.has(path)) {
      const cors = { 'access-control-allow-origin': '*' };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'mcp-protocol-version' });
        res.end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { allow: 'GET', ...cors });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', ...cors });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(protectedResourceMetadata(cfg)));
      return;
    }

    if (path === cfg.mcpPath) {
      await handleMcp(req, res, url);
      return;
    }
    sendJson(res, 404, { error: 'not_found' });
  }

  return {
    handle(req, res) {
      route(req, res).catch((error: unknown) => {
        onError(error instanceof Error ? error : new Error(String(error)));
        if (!res.headersSent) sendJson(res, 500, { error: 'server_error' });
        else res.end();
      });
    },
    close: () => handler.close(),
  };
}

export async function serveHttp(env: NodeJS.ProcessEnv = process.env): Promise<Server> {
  const cfg = loadHttpConfig(env);
  const app = createHttpApp(cfg);
  const server = createNodeServer(app.handle);
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.bindHost, resolve));
  process.stderr.write(`guard-mcp http: ouvindo em ${cfg.bindHost}:${cfg.port}, recurso ${cfg.resource}\n`);
  const stop = () => {
    server.close();
    void app.close();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return server;
}
