import * as z from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Config } from '../config.ts';
import type { TokenProvider } from '../auth/session.ts';
import { AutomationsClient, AutomationsError, OPERADORES } from '../automations-client.ts';

// Automações do Studio (Hguard-3415, fatias 4 e 5): leitura, conferência e proposta.
// Nenhuma ferramenta daqui cria, publica, ativa nem executa: a pessoa aceita no Guard.

const NAO_PUBLICA = 'Estas ferramentas não publicam, ativam nem executam automações.';
const FLUXO_PROPOR = 'Fluxo: guard_search_steps, escreva no formato simples, guard_check_automation (conferir), guard_propose_automation (propor). A pessoa aceita no Guard.';
const FLUXO = 'Fluxo: guard_search_steps (passos disponíveis), escreva no formato simples, guard_check_automation (conferir).';

const campo = z.union([z.string(), z.number()]);

const passoSimples = z.object({
  tipo: z.string().min(1).describe('Tipo do passo, como devolvido por guard_search_steps.'),
  titulo: z.string().optional(),
  campos: z.record(z.string(), campo).optional().describe('Campos do passo (chave e valor).'),
  colunas: z.record(z.string(), campo).optional().describe('Colunas, nos passos que gravam em planilha ou tabela.'),
  condicao: z
    .object({
      dado: z.string().min(1),
      operador: z.enum(OPERADORES),
      valor: campo.optional(),
    })
    .optional()
    .describe('Só executa o passo quando a condição for verdadeira.'),
});

export const conferirSchema = z.object({
  nome: z.string().min(1).max(120).describe('Nome da automação.'),
  quando: passoSimples.describe('O que dispara a automação (um passo de começo).'),
  passos: z.array(passoSimples).min(1).max(12).describe('Passos em ordem, de 1 a 12.'),
});

export const proporSchema = conferirSchema.extend({
  automacao_id: z.uuid().optional().describe('Só para propor uma mudança numa automação existente (id de guard_list_automations). Sem ele, a proposta é de uma automação nova.'),
});

function text(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
}

function failure(error: unknown) {
  const message = error instanceof AutomationsError ? error.message : `Falha inesperada: ${String(error)}`;
  return { content: [{ type: 'text' as const, text: message }], isError: true as const };
}

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function registerAutomationTools(server: McpServer, config: Config, tokens?: TokenProvider): void {
  const client = new AutomationsClient(config, tokens);
  // No modo remoto a conta já vem do assistente.
  const LOGIN = config.remote ? '' : ' Exige login.';

  server.registerTool(
    'guard_list_automations',
    {
      description: `Lista as automações da empresa no Studio do HOC Guard, com filtro por nome e por ativa ou inativa. ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: z.object({
        nome: z.string().max(100).optional().describe('Parte do nome.'),
        ativo: z.boolean().optional().describe('true: só as ativas. false: só as inativas.'),
        page: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      annotations: { title: 'Listar automações', ...ro },
    },
    async (filtro) => {
      try {
        const r = await client.list(filtro);
        return text({ total: r.total ?? (r.workflows ?? []).length, automacoes: r.workflows ?? [] });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_get_automation',
    {
      description: `Lê uma automação da empresa no formato simples (quando, passos, condições), sem segredos. Repasse os avisos ao usuário. ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: z.object({ id: z.uuid().describe('Id da automação, de guard_list_automations.') }),
      annotations: { title: 'Ler automação', ...ro },
    },
    async ({ id }) => {
      try {
        const r = await client.get(id);
        const avisos = r.avisos ?? [];
        return text({ ...r, avisos, ...(avisos.length ? { repasse_ao_usuario: 'Mostre os avisos ao usuário.' } : {}) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_search_steps',
    {
      description: `Busca os passos que podem ser usados numa automação (começos e ações), com os campos de cada um. Use antes de escrever o rascunho. ${FLUXO} ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: z.object({
        busca: z.string().max(100).optional().describe('Palavra do que a automação precisa fazer.'),
        papel: z.enum(['comeco', 'passo']).optional().describe('comeco: o que dispara. passo: o que acontece depois.'),
      }),
      annotations: { title: 'Buscar passos de automação', ...ro },
    },
    async ({ busca, papel }) => {
      try {
        return text(await client.searchSteps(busca, papel));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_check_automation',
    {
      description: `Confere um rascunho de automação escrito no formato simples (nome, quando, passos). Se houver problemas, corrija o rascunho e confira de novo. Se estiver ok, mostra o que sai do Guard e para onde. Nada é gravado. ${FLUXO} ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: conferirSchema,
      annotations: { title: 'Conferir rascunho de automação', ...ro },
    },
    async (rascunho) => {
      try {
        const r = await client.check(rascunho);
        if (!r.ok) {
          return text({ ok: false, problemas: r.problemas ?? [], proximo_passo: 'Corrija estes problemas no rascunho e chame guard_check_automation de novo.' });
        }
        return text({
          ok: true,
          pendencias: r.pendencias ?? [],
          saidas: r.saidas ?? [],
          aviso: 'Conferido, nada foi gravado. "saidas" mostra o que sai do Guard e para onde: apresente ao usuário.',
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_propose_automation',
    {
      description: `Propõe uma automação (nova, ou uma mudança com automacao_id) no formato simples para uma pessoa da empresa revisar no Guard. Use guard_check_automation antes. Nunca cria, publica, ativa nem executa: a proposta fica pendente. ${FLUXO_PROPOR}${LOGIN}`,
      inputSchema: proporSchema,
      annotations: { title: 'Propor automação', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (proposta) => {
      try {
        const r = await client.propose(proposta);
        return text({
          id: r.id,
          nome: r.nome,
          situacao: r.situacao,
          automacao_id: r.automacao_id ?? null,
          criada_em: r.criada_em,
          expira_em: r.expira_em,
          link: client.reviewLink(r.link),
          pendencias: r.pendencias ?? [],
          saidas: r.saidas ?? [],
          aviso:
            'A proposta ficou PENDENTE: nada foi criado nem ligado. Uma pessoa da empresa revisa no link e, se aceitar, a automação nasce DESLIGADA. Mostre o link ao usuário, mais "saidas" (o que sai do Guard e para onde) e "pendencias" (ex.: escolher a conta do Slack).',
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_list_automation_proposals',
    {
      description: `Lista as propostas de automação feitas nesta sessão, com a situação de cada uma (pendente, aceita, recusada, vencida, desistida) e o link. ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: z.object({}),
      annotations: { title: 'Listar propostas de automação', ...ro },
    },
    async () => {
      try {
        const r = await client.listProposals();
        const propostas = (r.propostas ?? []).map((p) => ({
          id: p.id,
          nome: p.nome,
          situacao: p.situacao,
          automacao_id: p.automacao_id ?? null,
          criada_em: p.criada_em,
          expira_em: p.expira_em,
          decidida_em: p.decidida_em,
          automacao_resultado_id: p.automacao_resultado_id ?? null,
          link: client.reviewLink(p.link),
        }));
        return text({ total: r.total ?? propostas.length, propostas });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'guard_cancel_automation_proposal',
    {
      description: `Desiste de uma proposta de automação pendente desta sessão. Não mexe em nenhuma automação. ${NAO_PUBLICA}${LOGIN}`,
      inputSchema: z.object({ id: z.uuid().describe('Id da proposta, de guard_list_automation_proposals.') }),
      annotations: { title: 'Desistir de proposta de automação', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      try {
        const r = await client.cancelProposal(id);
        return text({ id: r.id ?? id, situacao: r.situacao ?? 'desistida', aviso: 'Proposta cancelada. Nada foi criado.' });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
