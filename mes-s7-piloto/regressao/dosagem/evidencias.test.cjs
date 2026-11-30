const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { tarefasEvidenciasDosagem, avaliarConclusaoDosagem } = require('../../testes/dosagem/evidencias')

test('grava a falha original mesmo quando a pasta do diário ainda não existe', t => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'dosagem-evidencia-'))
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }))
  const { registrarEvidenciaDosagem: registrar } = tarefasEvidenciasDosagem(raiz)
  const dados = { lote: '1795637945808', tipo: 'resultado', resultado: 'failed', erro: 'Falha anterior ao primeiro comando.' }
  const arquivo = registrar(dados)
  const evento = JSON.parse(fs.readFileSync(path.join(raiz, arquivo), 'utf8'))
  assert.equal(evento.tipo, 'resultado')
  assert.equal(evento.dados.resultado, 'failed')
  assert.equal(evento.dados.erro, dados.erro)
  assert.throws(() => registrar({ ...dados, lote: '1795637945809', resultado: 'passed' }), { code: 'ENOENT' })
})

test('confirma o encerramento somente com finalização e todas as bateladas no silo', () => {
  const finalizadaEm = '2026-11-30T19:27:08Z'
  assert.equal(avaliarConclusaoDosagem(null, 1).estado, 'em-acompanhamento')
  assert.equal(avaliarConclusaoDosagem({ finalizadaEm, entregues: 0 }, 1).estado, 'entrega-pendente')
  assert.equal(avaliarConclusaoDosagem({ finalizadaEm, entregues: 1 }, 2).estado, 'entrega-pendente')
  assert.equal(avaliarConclusaoDosagem({ finalizadaEm, entregues: 1 }, 1).estado, 'confirmada')
})
