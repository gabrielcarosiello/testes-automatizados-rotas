const fs = require('node:fs')
const path = require('node:path')
const { criarClienteMonitor } = require('../../comum/s7/cliente-monitor')
const { mapear } = require('../../comum/s7/piloto')

const dosadoresRacoes = { RC04: 'RC40', RC06: 'RC42' }

function dosadoresEmUso(passo, insumos, codigoPasso) {
  if (codigoPasso !== 1 || passo.linha !== 1 || passo.trajeto !== 1) return []
  return insumos.flatMap(insumo => {
    const tag = Object.hasOwn(dosadoresRacoes, insumo.origem) ? dosadoresRacoes[insumo.origem] : null
    return insumo.balanca === 'RC49' && tag ? [{ ...insumo, tag }] : []
  })
}

const sinaisRacoesPorPasso = {
  4: [{ id: 'bal02_pronta', label: 'RC57 — BAL02 Pronta', address: 'DB31,X35.1' }],
  8: [
    { id: 'mistura_seca_pronta', label: 'RC59 — Mistura seca pronta', address: 'DB50,X268.2' },
    { id: 'mistura_umida_pronta', label: 'RC59 — Mistura úmida pronta', address: 'DB50,X268.3' },
    { id: 'mistura_total_pronta', label: 'RC59 — Mistura total pronta', address: 'DB50,X268.4' },
    { id: 'rc59_saida_intertravamento', label: 'RC59 — Saída de intertravamento', address: 'DB1366,X1.1' },
  ],
}

async function observarSinaisDoPasso(identidade, observacao, tags, { consultarDosagemAtiva, chamar, cpu }) {
  const resposta = await chamar('/api/diagnostico-dbs', { body: JSON.stringify({ ...cpu, tags }), timeout: 18000 })
  if (resposta.host !== cpu.host || !Array.isArray(resposta.tags)) throw new Error('Resposta de diagnóstico S7 inválida.')
  const atual = await consultarDosagemAtiva(identidade)
  if (JSON.stringify(atual.passo) !== JSON.stringify(observacao.passo)) return { situacao: 'passo-mudou-durante-a-leitura' }
  const sinais = tags.map(tag => {
    const lida = resposta.tags.find(item => item.id === tag.id && item.address === tag.address)
    const valor = lida?.good === true && typeof lida.value === 'boolean' ? lida.value : null
    return { ...tag, valor, situacao: valor === true ? 'ativo' : valor === false ? 'inativo' : 'leitura-indisponivel' }
  })
  return { situacao: 'sinais-do-passo-observados', sinais }
}

async function observarEquipamentosDosagem(identidade, { consultarDosagemAtiva, consultarRota, consultarDosadoresRacoes, chamar, cpu, perfis, modo }) {
  const observacao = await consultarDosagemAtiva(identidade)
  const { passo, insumos, segmentos } = observacao
  if (!passo) return { situacao: observacao.fimOcupacao ? 'passo-ja-desocupado' : 'passo-sem-vinculo-sql' }
  const base = { rota: passo.rota, insumos, segmentos }
  const sinais = passo.linha === 1 && passo.trajeto === 1 ? sinaisRacoesPorPasso[identidade.passo] : null
  if (sinais) return { ...base, ...await observarSinaisDoPasso(identidade, observacao, sinais, { consultarDosagemAtiva, chamar, cpu }) }
  const dosadores = dosadoresEmUso(passo, insumos, identidade.passo)
  const descarga = [9, 10].includes(identidade.passo)
  let vinculos
  if (dosadores.length) {
    const cadastrados = await consultarDosadoresRacoes()
    vinculos = dosadores.flatMap(insumo => {
      const candidatos = cadastrados.filter(e => e.des_tag === insumo.tag)
      return candidatos.length === 1 ? [{ ...candidatos[0], origem: insumo.origem }] : []
    })
    if (vinculos.length !== dosadores.length) return { ...base, situacao: 'dosador-sem-cadastro-unico' }
  } else if (insumos.length) {
    return { ...base, situacao: 'insumo-identificado-sem-mapa-de-retorno' }
  } else if (!descarga) {
    return { ...base, situacao: 'etapa-sem-validacao-s7-configurada' }
  } else {
    if (passo.rota !== 324) return { ...base, situacao: 'rota-de-descarga-divergente' }
    if (!segmentos.length) return { ...base, situacao: 'descarga-sem-segmentos-vinculados' }
    vinculos = (await consultarRota(passo.rota)).filter(v => segmentos.includes(v.cod_segmento) && v.val_comando !== 0)
    if (!vinculos.length) return { ...base, situacao: 'segmentos-sem-equipamentos-mapeados' }
  }
  const { arrays, catalogo } = await chamar('/api/tia/catalogo')
  if (!Array.isArray(arrays) || !arrays.length) return { ...base, situacao: 'catalogo-indisponivel' }
  const equipamentos = vinculos.map(v => {
    const dados = { segmento: v.cod_segmento ?? null, origem: v.origem ?? null, equipamento: v.des_tag || v.cod_equipamento, comandoCadastrado: v.val_comando }
    try {
      const [tag] = mapear([v], arrays, perfis, modo)
      return { ...dados, retorno: tag.espelho, address: tag.address }
    } catch (erro) {
      return { ...dados, situacao: 'sem-mapa-de-retorno', detalhe: erro.message }
    }
  })
  const enderecos = [...new Set(equipamentos.map(e => e.address).filter(Boolean))]
  if (!enderecos.length) return { ...base, situacao: 'sem-mapa-de-retorno', equipamentos }
  const tags = enderecos.map((address, i) => ({ id: 'dosagem_' + i, address, label: address }))
  const resposta = await chamar('/api/diagnostico-dbs', { body: JSON.stringify({ ...cpu, tags }), timeout: 18000 })
  if (resposta.host !== cpu.host || !Array.isArray(resposta.tags)) throw new Error('Resposta de diagnóstico S7 inválida.')
  const atual = await consultarDosagemAtiva(identidade)
  if (JSON.stringify(atual.passo) !== JSON.stringify(passo) || JSON.stringify(atual.segmentos) !== JSON.stringify(segmentos) ||
      JSON.stringify(atual.insumos) !== JSON.stringify(insumos)) {
    return { ...base, situacao: 'passo-mudou-durante-a-leitura' }
  }
  const valores = new Map(tags.map(tag => {
    const lida = resposta.tags.find(item => item.id === tag.id && item.address === tag.address)
    return [tag.address, lida?.good === true && typeof lida.value === 'boolean' ? lida.value : null]
  }))
  return { ...base, situacao: descarga ? 'descarga-observada' : 'dosagem-observada', catalogoId: catalogo?.id ?? null,
    equipamentos: equipamentos.map(e => {
      if (!e.address) return e
      const valor = valores.get(e.address)
      return { ...e, valor, situacao: valor === true ? 'retorno-ativo' : valor === false ? 'retorno-inativo' : 'leitura-indisponivel' }
    }),
  }
}

function tarefasEquipamentosDosagem(raiz) {
  return {
    async observarEquipamentosDosagem({ producao, batelada, passo }) {
      try {
        const local = JSON.parse(fs.readFileSync(path.join(raiz, 's7.local.json'), 'utf8').replace(/^\uFEFF/, ''))
        if (local.habilitado !== true) return { situacao: 's7-desabilitado' }
        const url = new URL(local.monitor)
        if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.protocol !== 'http:') {
          return { situacao: 'monitor-local-nao-configurado' }
        }
        const { consultarDosagemAtiva, consultarRota, consultarDosadoresRacoes } = require('../../comum/s7/consultarRota')
        const perfis = JSON.parse(fs.readFileSync(path.join(raiz, 'perfis-s7.json'), 'utf8').replace(/^\uFEFF/, ''))
        return await observarEquipamentosDosagem({ producao, batelada, passo }, {
          consultarDosagemAtiva, consultarRota, consultarDosadoresRacoes, chamar: criarClienteMonitor(url), perfis, modo: local.modoValidacao ?? 'sql',
          cpu: { host: local.host, rack: local.rack, slot: local.slot },
        })
      } catch {
        return { situacao: 'leitura-indisponivel', detalhe: 'Confira a configuração local, o SQL e a API de diagnóstico do Monitor.' }
      }
    },
  }
}

module.exports = { observarEquipamentosDosagem, tarefasEquipamentosDosagem }
