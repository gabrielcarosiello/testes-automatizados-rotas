const fs = require('node:fs')
const path = require('node:path')
const { tarefasEquipamentosDosagem } = require('./equipamentos-dosagem')
const { gravarEvento } = require('../../comum/registro-execucao')

function avaliarConclusaoDosagem(registro, bateladas) {
  if (!registro?.finalizadaEm) return { estado: 'em-acompanhamento' }
  return { ...registro, estado: registro.entregues === bateladas ? 'confirmada' : 'entrega-pendente' }
}

function tarefasEvidenciasDosagem(raiz) {
  return {
    ...tarefasEquipamentosDosagem(raiz),
    async verificarConclusaoDosagem(identidade) {
      try {
        const { consultarConclusaoDosagem } = require('../../comum/s7/consultarRota')
        const registro = await consultarConclusaoDosagem(identidade)
        return avaliarConclusaoDosagem(registro, identidade.bateladas)
      } catch {
        return { estado: 'consulta-indisponivel' }
      }
    },
    registrarEvidenciaDosagem({ lote, tipo, etapa, resultado, erro, producao, diagnostico, partida, acompanhamento, observacaoS7, conclusao }) {
      if (typeof lote !== 'string' || !/^\d{13}$/.test(lote)) throw new Error('Lote inválido para evidência de Dosagem.')
      if (!['inicio', 'etapa', 'diagnostico', 'partida', 'acompanhamento', 'equipamentos-s7', 'conclusao', 'resultado'].includes(tipo)) throw new Error('Tipo de evidência de Dosagem inválido.')
      const pasta = 'Dosagem_' + lote
      if (tipo === 'inicio' || (tipo === 'resultado' && resultado === 'failed')) {
        fs.mkdirSync(path.join(raiz, 'resultados', pasta), { recursive: true })
      }
      gravarEvento(raiz, pasta, tipo, { lote, etapa, resultado, erro, producao, diagnostico, partida, acompanhamento, observacaoS7, conclusao })
      return 'resultados/' + pasta + '/eventos.jsonl'
    },
  }
}

module.exports = { tarefasEvidenciasDosagem, avaliarConclusaoDosagem }
