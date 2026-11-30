const assert = require('node:assert/strict')
const { test } = require('node:test')
const { observarEquipamentosDosagem } = require('../../testes/dosagem/equipamentos-dosagem')

const id = { producao: '76966', batelada: '1', passo: 10 }
const vinculo = { cod_segmento: 73, cod_equipamento: 167, tip_equipamento: 3, des_tag: 'RG25',
  val_comando: 1, espelhos_entrada: ['DB1166,X1.5', 'DB1166,X1.6'] }
const catalogo = { arrays: [
  { block: 'EQP166_RG25', dbNumber: 1166, type: 'Bool', name: 'Eqp.EquipamentoDWord1.EspelhoEntrada1', offsetBits: 13 },
] }
const cpu = { host: '127.0.0.1', rack: 0, slot: 1 }
const descarga = { passo: { rota: 324 }, insumos: [], segmentos: [73] }

function dependencias(observar = async () => descarga, valor = true) {
  return {
    consultarDosagemAtiva: observar,
    consultarRota: async codigo => {
      assert.equal(codigo, 324)
      return [vinculo, { ...vinculo, cod_segmento: 75 }, { ...vinculo, val_comando: 0 }]
    },
    cpu,
    chamar: async (caminho, opcoes) => {
      if (caminho === '/api/tia/catalogo') return catalogo
      assert.equal(caminho, '/api/diagnostico-dbs')
      const corpo = JSON.parse(opcoes.body)
      assert.equal(corpo.tags.length, 1)
      assert.equal(corpo.tags[0].address, 'DB1166,X1.5')
      assert.equal(corpo.tags[0].writable, undefined)
      return { host: cpu.host, tags: [{ ...corpo.tags[0], good: true, value: valor }] }
    },
  }
}

test('lê o retorno apenas dos equipamentos comandados no segmento da produção', async () => {
  const resultado = await observarEquipamentosDosagem(id, dependencias())
  assert.equal(resultado.equipamentos.length, 1)
  assert.equal(resultado.equipamentos[0].situacao, 'retorno-ativo')
  const inativo = await observarEquipamentosDosagem(id, dependencias(undefined, false))
  assert.equal(inativo.equipamentos[0].situacao, 'retorno-inativo')
})

test('descarta a amostra quando o passo ou segmento muda durante a leitura', async () => {
  let leituras = 0
  const resultado = await observarEquipamentosDosagem(id, dependencias(async () =>
    ++leituras === 1 ? descarga : { ...descarga, segmentos: [] }))
  assert.equal(resultado.situacao, 'passo-mudou-durante-a-leitura')
  assert.equal(resultado.equipamentos, undefined)
})

test('registra a origem de dosagem sem deduzir o retorno do dosador', async () => {
  const insumos = [{ origem: 'RC06', balanca: 'RC49' }]
  const resultado = await observarEquipamentosDosagem(id, {
    consultarDosagemAtiva: async () => ({ passo: { rota: null }, insumos, segmentos: [] }),
  })
  assert.equal(resultado.situacao, 'insumo-identificado-sem-mapa-de-retorno')
  assert.deepEqual(resultado.insumos, insumos)
})


test('consulta o retorno do dosador associado à origem ativa na RC49', async () => {
  const insumos = [{ ordem: 1, origem: 'RC06', balanca: 'RC49' }]
  const resultado = await observarEquipamentosDosagem({ ...id, passo: 1 }, {
    consultarDosagemAtiva: async () => ({ passo: { rota: 324, linha: 1, trajeto: 1 }, insumos, segmentos: [] }),
    consultarDosadoresRacoes: async () => [{
      cod_equipamento: 5, des_tag: 'RC42', tip_equipamento: 1, val_comando: 1,
      espelhos_entrada: ['DB1004,X1.5', 'DB1004,X1.6'],
    }],
    modo: 'entradas',
    cpu,
    chamar: async (caminho, opcoes) => {
      if (caminho === '/api/tia/catalogo') return { arrays: [
        { block: 'EQP004_RC42', dbNumber: 1004, type: 'Bool', name: 'Eqp.EquipamentoDWord1.EspelhoEntrada1', offsetBits: 13 },
      ] }
      assert.equal(caminho, '/api/diagnostico-dbs')
      const [tag] = JSON.parse(opcoes.body).tags
      assert.equal(tag.address, 'DB1004,X1.5')
      return { host: cpu.host, tags: [{ ...tag, good: true, value: true }] }
    },
  })
  assert.equal(resultado.situacao, 'dosagem-observada')
  assert.equal(resultado.equipamentos[0].equipamento, 'RC42')
  assert.equal(resultado.equipamentos[0].origem, 'RC06')
  assert.equal(resultado.equipamentos[0].situacao, 'retorno-ativo')
})

test('distingue passo já desocupado, etapa intermediária e descarga sem segmentos', async () => {
  const consultar = observacao => ({ consultarDosagemAtiva: async () => observacao })
  assert.equal((await observarEquipamentosDosagem(id, consultar({ passo: null, fimOcupacao: 'fim' }))).situacao, 'passo-ja-desocupado')
  const semSegmentos = consultar({ ...descarga, segmentos: [] })
  assert.equal((await observarEquipamentosDosagem({ ...id, passo: 8 }, semSegmentos)).situacao, 'etapa-sem-validacao-s7-configurada')
  assert.equal((await observarEquipamentosDosagem(id, semSegmentos)).situacao, 'descarga-sem-segmentos-vinculados')
})


test('lê Pronta da RC57 e os três bits de pronto da mistura pelo passo correspondente', async () => {
  for (const [passo, enderecos] of [[4, ['DB31,X35.1']], [8, ['DB50,X268.2', 'DB50,X268.3', 'DB50,X268.4', 'DB1366,X1.1']]]) {
    const resultado = await observarEquipamentosDosagem({ ...id, passo }, {
      consultarDosagemAtiva: async () => ({ passo: { linha: 1, trajeto: 1 }, insumos: [], segmentos: [] }),
      cpu,
      chamar: async (caminho, opcoes) => {
        assert.equal(caminho, '/api/diagnostico-dbs')
        const { tags } = JSON.parse(opcoes.body)
        assert.deepEqual(tags.map(tag => tag.address), enderecos)
        assert.ok(tags.every(tag => !tag.writable))
        return { host: cpu.host, tags: tags.map((tag, i) => ({ ...tag, good: true, value: i === 0 })) }
      },
    })
    assert.equal(resultado.situacao, 'sinais-do-passo-observados')
    assert.equal(resultado.sinais[0].situacao, 'ativo')
    assert.ok(resultado.sinais.slice(1).every(sinal => sinal.situacao === 'inativo'))
  }
})
