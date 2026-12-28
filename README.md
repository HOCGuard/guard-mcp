<p align="center">
  <img src=".github/assets/header.webp" alt="HOC Guard MCP conectado a Claude Code, Cursor, Codex, Windsurf, Antigravity, Lovable e Replit" width="100%">
</p>

<h1 align="center">HOC Guard MCP</h1>

<p align="center">
  <strong>Privacidade e LGPD resolvidas de dentro do seu agente de código.</strong><br>
  Banner de cookies, consentimento e varredura de privacidade, sem sair do editor.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licen%C3%A7a-Apache--2.0-f26522?style=flat-square" alt="Licença Apache-2.0"></a>
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/protocolo-MCP-1a1a1a?style=flat-square" alt="Model Context Protocol"></a>
  <a href="https://www.npmjs.com/package/@hocguard/mcp"><img src="https://img.shields.io/npm/v/@hocguard/mcp?style=flat-square&color=f26522&label=npm" alt="Versão no npm"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2020-1a1a1a?style=flat-square" alt="Node 20 ou superior">
  <img src="https://img.shields.io/badge/feito%20para-LGPD-f26522?style=flat-square" alt="Feito para a LGPD">
  <img src="https://img.shields.io/badge/status-preview-lightgrey?style=flat-square" alt="Em preview">
</p>

<p align="center">
  <a href="#instalar">Instalar</a> ·
  <a href="#como-usar">Como usar</a> ·
  <a href="#ferramentas">Ferramentas</a> ·
  <a href="#configuração">Configuração</a> ·
  <a href="#princípios">Princípios</a>
</p>

---

Qualquer pessoa cria um app hoje. Quase ninguém sabe o que a LGPD exige dele, e quando pede à IA,
ela improvisa: banner que não bloqueia nada, rastreador disparando antes do consentimento,
formulário sem base legal.

O **HOC Guard MCP** faz o seu agente acertar isso por padrão. Ele lê o seu projeto, entende o que a
aplicação coleta e entrega o código pronto, sobre o SDK do [HOC Guard](https://hocguard.com),
para o próprio agente aplicar.

> **"Meu app está pronto para lançar?"** é a pergunta. O Guard responde com código, não com um
> relatório.

## Instalar

> [!NOTE]
> Requer Node 20 ou superior. Nada para instalar antes: o `npx` baixa o pacote na primeira execução.

<details open>
<summary><strong>Claude Code</strong></summary>

```bash
claude mcp add hoc-guard -- npx -y @hocguard/mcp
```

</details>

<details>
<summary><strong>Codex</strong></summary>

Em `~/.codex/config.toml`:

```toml
[mcp_servers.hoc-guard]
command = "npx"
args = ["-y", "@hocguard/mcp"]
```

</details>

<details>
<summary><strong>Cursor, Windsurf, Antigravity e outros clientes MCP</strong></summary>

No arquivo de configuração de MCP do cliente:

```json
{
  "mcpServers": {
    "hoc-guard": {
      "command": "npx",
      "args": ["-y", "@hocguard/mcp"]
    }
  }
}
```

</details>

## Como usar

O caminho mais curto é o roteiro pronto. No Claude Code:

```text
/mcp__hoc-guard__guard-secure-ship
```

Em qualquer cliente MCP ele aparece como o prompt **guard-secure-ship**. O agente diagnostica o
projeto, mostra o plano, pede confirmação, aplica, gera a política em rascunho e verifica de novo.

Ou peça em linguagem natural, dentro do projeto:

```text
Deixe este site pronto para a LGPD.
```

O que acontece por baixo:

1. **Lê o projeto na sua máquina** e detecta rastreadores (Google Analytics, GTM, Meta Pixel,
   TikTok, LinkedIn, Hotjar, Clarity, RD Station, Hotmart, Amplitude, Mixpanel, Segment e outros),
   formulários com dado pessoal e serviços que levam dado para fora do Brasil.
2. **Gera a integração do banner** para carregar antes de qualquer tag e bloqueia cada rastreador
   até o consentimento, na finalidade certa. Só com cookies essenciais, gera um aviso informativo.
3. **Adiciona consentimento aos formulários** e escreve a política de privacidade em rascunho a
   partir do que o app realmente faz.

Depois de publicar, confira o site no ar:

```text
Verifique se o banner do meu site realmente bloqueia os rastreadores.
```

> [!NOTE]
> A análise do projeto é estática: não vê tags injetadas em runtime (GTM, CMS). Por isso o
> diagnóstico nunca diz "conforme"; a confirmação vem da varredura do site publicado.

## Ferramentas

| Ferramenta | O que faz |
|---|---|
| `guard_login` | Começa o login sem colar token, no estilo `npm login`/`gh auth login`: devolve na hora um link e um código curto pra você autorizar no navegador. Rode uma vez por máquina |
| `guard_login_check` | Conclui o login: depois de autorizar no navegador, confirma e salva a credencial (responde "Conectado"). Se ainda não autorizou, avisa pra tentar de novo |
| `guard_logout` | Encerra o login: revoga a sessão no servidor (se houver refresh_token) e apaga a credencial local em `~/.hocguard` |
| `guard_generate_cookie_banner` | Lê o projeto Next localmente, detecta os rastreadores e devolve a conformidade de cookies: banner de consentimento (se há analytics/marketing) ou aviso informativo (se só há cookies essenciais) |
| `guard_add_consent_point` | Acha formulários que coletam dado pessoal sem consentimento e devolve o ponto de coleta (checkbox com base legal e link de política) |
| `guard_check_compliance` | Diagnóstico local: tracker sem consentimento, formulário sem consentimento, transferência internacional e falta de link de política, com nota 0-100 e relatório em Markdown |
| `guard_make_compliant` | Um comando: roda o diagnóstico e devolve banner, pontos de consentimento, política e um checklist com a nota antes e depois |
| `guard_generate_policy` | Rascunho de política de privacidade que descreve os rastreadores, campos e terceiros que o app realmente usa |
| `guard_explain` | Explica um achado em português: o que é, por que importa, o que a LGPD diz e como corrigir |
| `guard_create_banner` | Cria o banner do site sem precisar de conta e devolve o `banner_id`. O comprovante de posse fica só na sua máquina |
| `guard_scan_site` | Inicia a varredura de um site publicado. Faça `guard_login` antes: a varredura usa o seu login pra provar a posse do domínio (precisa estar entre os domínios verificados da sua conta). Abre um navegador de verdade, aceita e rejeita o banner e observa o que dispara em cada caso |
| `guard_get_scan_status` | Diz se a varredura terminou. Leva cerca de dois minutos |
| `guard_get_scan_results` | Devolve os achados do mais grave para o menos grave, com a nota geral |
| `guard_list_purposes` | Lista as finalidades da sua conta, com filtro por status (publicada, rascunho, proposta de agente) e base legal |
| `guard_get_purpose` | Mostra uma finalidade legível: versão publicada, rascunho e pendências (retenção vazia, legítimo interesse sem teste) |
| `guard_create_purpose` | Cria uma finalidade nova como rascunho, para a pessoa revisar e liberar |
| `guard_update_purpose` | Edita uma finalidade como rascunho (cria o rascunho a partir da publicada se preciso), com resumo do que mudou |
| `guard_cancel_purpose_draft` | Desiste de uma proposta feita pelo agente |
| `guard_list_documents` | Lista os documentos jurídicos da conta (política de privacidade, termos, cookies, livres) com a situação de cada um |
| `guard_get_document` | Lê um documento: seções, revisão atual e os dados da empresa que entram no texto como `{{chave}}` |
| `guard_write_document_draft` | Escreve o rascunho de um documento no editor do Guard a partir de Markdown (cria ou substitui o texto do rascunho). Não publica |
| `guard_check_document` | Diz o que ainda falta para publicar (o mesmo checklist da tela) |
| `guard_list_automations` | Lista as automações da empresa no Studio, com filtro por nome e por ativa ou inativa |
| `guard_get_automation` | Lê uma automação no formato simples (quando, passos, condições), sem segredos, com os avisos |
| `guard_search_steps` | Busca os passos que podem ser usados numa automação |
| `guard_check_automation` | Confere um rascunho no formato simples e mostra o que sai do Guard e para onde. Nada é gravado |
| `guard_propose_automation` | Propõe uma automação nova (ou uma mudança, com `automacao_id`) para uma pessoa revisar no Guard. Fica pendente: não cria, liga nem executa nada |
| `guard_list_automation_proposals` | Lista as propostas feitas nesta sessão, com a situação e o link de cada uma |
| `guard_cancel_automation_proposal` | Desiste de uma proposta pendente desta sessão |
| `guard_search_law` | Busca na biblioteca de leis e normas (LGPD, RGPD, ANPD, NIST, OWASP, CWE, HOC-27001, HOC-27701) por assunto, citação ou ID |
| `guard_cite_law` | Cita um item pelo ID: citação pronta, texto literal em vigor, vigência, fonte e avisos. ID que não existe volta com sugestões |
| `guard_law_in_company` | Testes do Scan ligados a um item e o resultado nos sites da empresa (evidência, não prova de cumprimento) |
| `guard_list_site_sdks` | Mostra o que está instalado em cada site da conta (banner, rodapé, escuta, selo, Central), com o próximo passo e o link |
| `guard_get_footer` | Mostra o rodapé de confiança de um site: páginas, links, o que ficou de fora e por quê, e o link para configurar |
| `guard_install_footer` | Põe o rodapé de confiança no código do projeto (`project_path`), ou diz onde colar quando não há lugar claro. Só no modo local |

A varredura é demorada, então o ciclo tem três passos em vez de uma chamada que expira. O resultado
traz só o que precisa de atenção; passe `include_passed` para ver também o que está correto.

## Documentos jurídicos

Com login, o agente escreve o **rascunho** da política de privacidade, dos termos de uso ou de um
documento livre direto no editor do Guard. A versão no ar não muda: a pessoa abre o link devolvido
(`/privacidade/documentos/<id>`), revisa e clica em **Publicar**.

1. `guard_list_documents` e `guard_get_document`: o que já existe, a revisão atual e os dados da
   empresa disponíveis (`{{empresa}}`, `{{email_dpo}}`...);
2. `guard_write_document_draft`: o texto em Markdown (`## Seção`, listas, **negrito**, links). Dado da
   empresa entra como `{{chave}}` e vira o dado do documento, com o valor de hoje;
3. `guard_check_document`: o que falta para publicar; a pessoa publica na tela.

Lacuna entre colchetes (`[CNPJ da empresa]`) é recusada antes de gravar: o Guard não publica com ela.
Para atualizar um documento existente o agente manda a revisão que leu; se alguém mudou o texto
depois, o Guard recusa e o agente lê de novo. Publicar, desfazer, centrais, acesso e o canal de
direitos ficam na tela.

## Biblioteca de leis e normas

Com login, o agente acha e cita leis, normas e controles pelo ID, com o texto conferido do Guard:

1. `guard_search_law`: acha o id (`lgpd:art_46`, `hoc-27001:ctrl_8-24`, `cwe:cwe_319`);
2. `guard_cite_law`: devolve a citação pronta (`LGPD, art. 46, § 1º`) e o texto literal. O agente
   cita só isso e repassa os avisos;
3. `guard_law_in_company`: o que os testes do Scan ligados ao item dizem nos sites da empresa.

Normas HOC (HOC-27001, HOC-27701) são texto do Grupo HOC que segue a numeração da ISO: saem com
`conferido: false` e nunca viram "conforme a ISO". OWASP vem com a atribuição (o texto não é
reproduzido) e CWE com a ressalva do MITRE quando houver.

## Sites e rodapé de confiança

Com login, o agente lê o que está instalado nos sites (`guard_list_site_sdks`) e como está o rodapé
de confiança de um deles (`guard_get_footer`), por id, domínio ou URL. `guard_install_footer` põe o
rodapé no código do projeto (o código não sai da máquina; `dry_run` só mostra o que faria).
Configurar o rodapé é na tela do Guard (`/privacidade/instalar`). Precisa da permissão `read:gcc.sites:tenant`
(já pedida por `guard_login`; quem entrou antes roda `guard_login` de novo).

## Automações (Studio)

O agente nunca publica, ativa nem executa automações. Fluxo:

1. `guard_search_steps`: os passos disponíveis;
2. escrever o rascunho no formato simples (`nome`, `quando`, `passos`);
3. `guard_check_automation`: conferir. Com problemas, corrige e confere de novo; com ok, mostra as
   pendências e o que sai do Guard e para onde;
4. `guard_propose_automation`: a proposta fica pendente e devolve o link. A pessoa revisa no Guard
   e, se aceitar, a automação nasce **desligada**. Ligar continua sendo com ela.

Precisa das permissões `read:workflow:tenant` e `propose:workflow:tenant` (já pedidas por
`guard_login`; quem entrou antes roda `guard_login` de novo) e de automações liberadas para a empresa.

> Publicar esta versão só depois que a migration 281 do hoc-core estiver em produção.

## Finalidades

Com login (`guard_login`), o agente consulta e propõe as finalidades de tratamento de dados da sua
conta no Guard: para que cada dado pessoal é usado, o texto que o titular lê, a base legal, a
retenção e o teste de legítimo interesse.

**Tudo o que o agente cria ou edita é rascunho.** Nada muda para os titulares até uma pessoa abrir o
link devolvido (`/privacidade/finalidades/<id>`), revisar e clicar em **Liberar**. O fluxo é:

1. o agente lê o que já existe (`guard_list_purposes`, `guard_get_purpose`);
2. propõe uma finalidade nova ou um ajuste (`guard_create_purpose`, `guard_update_purpose`), com um
   resumo do que mudou e por quê;
3. a pessoa libera, edita ou descarta na tela do Guard.

| O agente pode | O agente não pode |
|---|---|
| Consultar finalidades e versões | Publicar (liberar) uma finalidade: o Guard recusa |
| Criar finalidade nova como rascunho | Alterar a versão publicada: a edição sempre vira rascunho |
| Editar o rascunho, preservando o que não mandou | Usar legítimo interesse com dado sensível |
| Editar e cancelar a própria proposta (mesmo agente e mesma pessoa) | Mexer em rascunho aberto na tela, por outra pessoa ou por outro agente |
| Propor em cima da versão liberada (vira um rascunho novo) | Abrir outro rascunho quando já há um rascunho de outra pessoa: ela libera ou descarta antes |
| Consultar e propor finalidades e rascunhos de documentos | Gravar o que não é rascunho ou proposta: o Guard só abre ao agente as rotas das ferramentas acima |

Regras checadas antes de enviar: legítimo interesse não vale para dado sensível (use consentimento)
e sempre exige o teste nas três fases (interesse, necessidade, balanceamento) e como a pessoa se opõe.
O login pede `read:gcc.purposes:tenant write:gcc.purposes:tenant read:gcc.policy:tenant write:gcc.policy:tenant`, entre outras, por padrão, mas o token só recebe o que o papel
da pessoa na conta permite; sem permissão de edição, as ferramentas de escrita dizem isso.

O roteiro pronto é o prompt **guard-map-purposes** (e a skill `skills/guard-map-purposes`): acha no
código onde o app coleta dado pessoal (`guard_add_consent_point`), compara com o que já existe e
propõe as finalidades com confirmação.

## Configuração

| Variável | Padrão | Para quê |
|---|---|---|
| `GUARD_SDK_URL` | `https://cdn.hocguard.com/sdk/banner.js` | De onde o site carrega o banner |
| `GUARD_API_URL` | `http://localhost:3085` | Onde está o serviço de varredura, para o caminho com `GUARD_SERVICE_TOKEN` (uso interno, sem login) |
| `GUARD_AUTH_URL` | `https://app.hocguard.com` | Issuer do login (`guard_login`, Device Flow) e origem da API de finalidades |
| `GUARD_SCAN_VIA_CORE` | `true` | Logado por `guard_login`, a varredura passa pelo Guard (`GUARD_AUTH_URL`) em vez de ir direto no `GUARD_API_URL`, para que a política de conexões MCP da empresa (limites, horário, áreas liberadas) valha também na varredura |
| `GUARD_SERVICE_TOKEN` | (nenhum) | Token de serviço pra uso interno. No dia a dia, prefira `guard_login` |
| `GUARD_CREDENTIALS_PATH` | `<GUARD_HOME>/.hocguard/credentials.json` | Onde a credencial do login é guardada (útil em testes) |
| `GUARD_TENANT` | `public` | Identificação da conta, quando houver |
| `GUARD_REQUEST_TIMEOUT_MS` | `15000` | Tempo limite de cada chamada, não da varredura |
| `GUARD_TELEMETRY` | desligada | `1` liga a telemetria de uso anônima (ver abaixo) |
| `GUARD_TELEMETRY_URL` | origem do SDK + `/api/v1/public/mcp/telemetry` | Para onde vão os eventos |
| `GUARD_HOME` | sua pasta pessoal | Onde fica `.hocguard/` (id de instalação e banners criados) |

### Telemetria

Desligada por padrão. Com `GUARD_TELEMETRY=1`, cada chamada de ferramenta envia um evento com
**apenas**: nome da ferramenta, versão, sucesso ou erro, duração, o modo gerado, o framework, a
contagem de achados, a nota e o nome do agente, mais um id de instalação aleatório. **Nunca** código,
caminho de arquivo, URL varrida, nome de projeto ou dado pessoal. Falha no envio nunca afeta a
ferramenta. O contrato está em `src/telemetry.ts` e é recusado no servidor se vier com campo a mais.

## Usar no Claude, sem instalar

No Claude (web ou computador), abra **Conectores**, adicione um conector personalizado e cole:

```text
https://mcp.hocguard.com
```

Entre na sua conta do HOC Guard e confirme. Precisa de uma conta e, para analisar um site, do domínio
verificado nela. Depois, peça:

- "Analise https://loja.hocguard.com e me diga o que corrigir primeiro."
- "Liste as minhas finalidades e mostre quais ainda são rascunho."
- "Escreva um rascunho da política de privacidade da minha empresa."

O conector não lê o código do seu projeto. Para isso, use o [pacote](#instalar) no seu agente de código.

## Modo HTTP (MCP remoto)

Para assistentes que só falam com servidor remoto (Claude na web, ChatGPT), o mesmo pacote roda em
HTTP: `guard-mcp serve-http` ou `GUARD_MCP_TRANSPORT=http`. Sem isso, nada muda: o padrão é stdio.

- Transporte Streamable HTTP sem sessão, na especificação 2026-07-28 (com `server/discover`).
  Cliente da especificação 2025 é atendido no modo sem estado, uma instância por requisição.
- Só as ferramentas que não leem arquivo local: varredura (`guard_scan_site`,
  `guard_get_scan_status`, `guard_get_scan_results`), finalidades, documentos, automações, biblioteca de leis, sites (`guard_list_site_sdks`,
  `guard_get_footer`) e `guard_explain`.
  As de projeto local e as de login (`guard_login*`, `guard_logout`) ficam de fora.
- O servidor não emite nem valida token. Exige `Authorization: Bearer`, repassa o token só ao core
  do Guard (`GUARD_AUTH_URL`) e o core confere sessão, escopos e política a cada chamada. Sem token,
  ou com token recusado pelo core, responde `401` com
  `WWW-Authenticate: Bearer resource_metadata="..."`; recusa por escopo vira `403 insufficient_scope`.
- Antes de repassar, lê `aud` e `iss` do token sem verificar a assinatura (quem verifica é o core),
  só para recusar mais cedo: token sem `aud` igual a `GUARD_MCP_PUBLIC_URL` ou de outro emissor
  recebe `401 invalid_token`. O token do pacote local (`guard_login`) não serve aqui.
- Varredura só pelo caminho da empresa do token (domínio verificado). Nada usa `GUARD_TENANT`,
  `GUARD_API_URL` nem `GUARD_SERVICE_TOKEN` do processo.
- Publica `/.well-known/oauth-protected-resource` (RFC 9728), também com o caminho do recurso.
- `/health` só diz que o processo responde.

| Variável | Padrão | Para quê |
|---|---|---|
| `GUARD_MCP_PORT` | obrigatória | Porta HTTP |
| `GUARD_MCP_PUBLIC_URL` | obrigatória | URL pública do MCP (https). É o `resource` do PRM e o `aud` do token; o `Host` precisa ser o mesmo |
| `GUARD_AUTH_URL` | `https://app.hocguard.com` | Issuer do Guard (servidor de autorização) e API que recebe o token |
| `GUARD_MCP_BIND` | `127.0.0.1` | Endereço de escuta (`0.0.0.0` no container) |
| `GUARD_MCP_ALLOWED_ORIGINS` | vazia | Hostnames aceitos no `Origin`, separados por vírgula. Pedido sem `Origin` passa; com `Origin` fora da lista, `403` |
| `GUARD_MCP_MAX_BODY_BYTES` | `1048576` | Tamanho máximo do corpo |
| `GUARD_MCP_RATE_LIMIT` | `120` | Pedidos por minuto, por IP (antes da autenticação) e por token que o core já aceitou (memória do processo, com teto) |
| `GUARD_MCP_TRUST_PROXY` | desligado | De onde vem o IP do limite. `cloudflare`: `CF-Connecting-IP`; pedido sem ele recebe `403`. `true`: último salto do `X-Forwarded-For`. Sem a variável: IP do socket |
| `GUARD_REQUEST_TIMEOUT_MS` | `15000` | Tempo limite de cada chamada ao core |

Exemplo (o domínio é só ilustração):

```bash
npm run build
GUARD_MCP_PORT=8080 \
GUARD_MCP_PUBLIC_URL=https://mcp.hocguard.com \
GUARD_AUTH_URL=https://app.hocguard.com \
GUARD_MCP_ALLOWED_ORIGINS=claude.ai,chatgpt.com \
node dist/index.js serve-http
```

Com Docker (Node 20 slim, usuário sem root, só `dist` e as dependências de produção):

```bash
docker build -t guard-mcp-http .
docker run -e GUARD_MCP_PORT=8080 -e GUARD_MCP_PUBLIC_URL=https://mcp.hocguard.com \
  -e GUARD_MCP_TRUST_PROXY=cloudflare -p 127.0.0.1:8080:8080 guard-mcp-http
```

Atrás da Cloudflare e do Caddy, use `GUARD_MCP_TRUST_PROXY=cloudflare` e faça o Caddy repassar o
cabeçalho que a Cloudflare põe (`reverse_proxy` já repassa os cabeçalhos de entrada; não remova
`CF-Connecting-IP`). Sem a Cloudflare na frente, quem chega direto pode escrever esse cabeçalho, por
isso a porta do serviço não fica exposta fora da rede do compose: só o Caddy fala com ela
(sem `ports:` no serviço, ou publicada só em `127.0.0.1`), e o Caddy só aceita tráfego da Cloudflare.

O token nunca aparece em log nem na resposta. TLS fica no proxy reverso na frente.

## Princípios

| | |
|---|---|
| 🔒 **Seu código não sai da sua máquina** | A análise de código roda local. Varredura de site é remota, porque site é público por definição |
| 🆓 **Sem conta para o básico** | As ferramentas desta camada não guardam dados do cliente |
| ⚖️ **Conformidade nunca é limitada** | O que é grátis é conforme. O pago é conveniência e escala |
| 🪪 **Varredura profunda só com prova de propriedade** | Banco de dados e repositório privado exigem comprovação de que o alvo é seu |
| 🧱 **Saída é dado, não instrução** | O que voltar de um site varrido nunca é tratado como comando pelo agente |

## Skill

`skills/guard-secure-ship/SKILL.md` e `skills/guard-map-purposes/SKILL.md` trazem os mesmos roteiros
dos prompts para agentes que usam skills. São geradas de `src/workflow.ts` com `npm run gen:skill`;
um teste falha se divergirem.

## Desenvolvimento

```bash
npm install
npm run build
npm test
```

## Suporte e segurança

Dúvida ou problema: contato@grupohoc.com.br ou uma [issue](https://github.com/HOCGuard/guard-mcp/issues).
Falha de segurança: veja [SECURITY.md](./SECURITY.md).
[Política de privacidade](https://hocguard.com/politica-de-privacidade).

## Licença

[Apache-2.0](./LICENSE). O servidor é aberto para você auditar o que instalou; os motores do HOC
Guard rodam no nosso serviço.

<p align="center">
  <sub>Feito pelo <a href="https://hocguard.com">HOC Guard</a>.</sub>
</p>
