import type { Catalog } from '..'

export const agentKeys: Catalog['agentKeys'] = {
  loadFailed: 'Não foi possível carregar suas chaves',
  createFailed: 'Não foi possível criar essa chave',
  revokeFailed: 'Não foi possível revogar essa chave',

  title: 'Chaves de agente',
  description:
    'Credenciais bearer para o endpoint MCP, para agentes que não conseguem abrir um navegador para entrar — um workflow do Mastra, n8n, CI. Uma chave age como você: tudo o que ela desenha é atribuído a você, e ela alcança exatamente os canvases que você alcança. Revogar corta o acesso na hora.',
  newKeyRow: 'Nova chave',
  creating: 'Criando…',
  createKey: 'Criar chave',
  namePlaceholder: 'O que vai usá-la, ex.: mastra-prod',
  nameAria: 'Nome da chave de agente',

  yourNewKey: 'Sua nova chave',
  copyNow: 'Copie agora — ela é mostrada uma única vez e guardada como hash.',
  headlessConfigLabel: 'Configuração MCP para um cliente sem interface',

  revokeAria: 'Revogar {name}',
  revoke: 'Revogar',
  createdLastUsed: 'criada {created} · usada por último {used}',
  createdNeverUsed: 'criada {created} · nunca usada',
  noKeysRow: 'Nenhuma chave ainda',
  noKeysNote: 'Clientes interativos (Claude Code, Codex) não precisam de uma — eles entram com OAuth.',

  revokeConfirmTitle: 'Revogar “{name}”?',
  revokeConfirmDescription: 'Os agentes que a usam perdem o acesso na hora.',
  revokeConfirm: 'Revogar chave',

  connectedTitle: 'Agentes conectados',
  connectedDescription:
    'Agentes que você conectou pelo navegador, como Claude Code, Codex ou Cursor. Cada um age como você até ser desconectado. Desconectar encerra o acesso na hora; ele pode se conectar de novo pedindo a sua aprovação.',
  connectedLoadFailed: 'Não foi possível carregar seus agentes conectados',
  connectedDisconnectFailed: 'Não foi possível desconectar esse agente',
  connectedUsed: 'conectado {connected} · último uso {used}',
  disconnect: 'Desconectar',
  disconnectAria: 'Desconectar {name}',
  noConnectedRow: 'Nenhum conectado',
  noConnectedNote: 'Um agente aparece aqui depois que você o aprova no navegador.',
  disconnectConfirmTitle: 'Desconectar “{name}”?',
  disconnectConfirmDescription:
    'Os tokens de acesso e de atualização dele deixam de funcionar na hora. Para usá-lo de novo, conecte-o e aprove outra vez.',
  disconnectConfirm: 'Desconectar',
}
