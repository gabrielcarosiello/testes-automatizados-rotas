const sql = require('mssql')
const { existsSync, readFileSync } = require('node:fs')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')
const { createSecureContext } = require('node:tls')

const pastaNexxus = join(process.env.LOCALAPPDATA || homedir(), 'Nexxus')
const pastaAtual = join(pastaNexxus, 'cypress-clp')
const pastaAnterior = join(pastaNexxus, 'CypressCLP')
const pastaLocal = !existsSync(join(pastaAtual, 'sql.local.json')) &&
  existsSync(join(pastaAnterior, 'sql.local.json')) ? pastaAnterior : pastaAtual

function lerConfiguracaoLocal() {
  try {
    return JSON.parse(readFileSync(join(pastaLocal, 'sql.local.json'), 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error(`Confira o formato e a leitura de ${join(pastaLocal, 'sql.local.json')}.`)
  }
}

async function consultarBanco(consulta) {
  const local = lerConfiguracaoLocal()
  const user = process.env.FMS_SQL_USER || local.user
  const password = process.env.FMS_SQL_PASSWORD || local.password
  if (!user || !password) {
    throw new Error(`Informe user e password em ${join(pastaLocal, 'sql.local.json')}.`)
  }

  const valorPorta = process.env.FMS_SQL_PORT || local.port
  const port = valorPorta == null || valorPorta === '' ? null : Number(valorPorta)
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('A porta TCP do SQL Server deve ser um número válido.')
  }

  if (local.trustServerCertificate !== undefined && typeof local.trustServerCertificate !== 'boolean') {
    throw new Error('Use true ou false, sem aspas, em trustServerCertificate no sql.local.json.')
  }
  const trustServerCertificate = local.trustServerCertificate === true
  let ca
  if (!trustServerCertificate && local.caFile) {
    try {
      ca = readFileSync(resolve(pastaLocal, local.caFile))
      if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw new Error('PEM esperado')
      createSecureContext({ ca })
    } catch {
      throw new Error(`Confira o certificado PEM configurado em caFile, relativo a ${pastaLocal}.`)
    }
  }

  const pool = new sql.ConnectionPool({
    server: process.env.FMS_SQL_HOST || local.server || 'CL529PR1C1',
    database: process.env.FMS_SQL_DATABASE || local.database || 'NEXXUS-MES',
    user,
    password,
    ...(port === null ? {} : { port }),
    options: {
      encrypt: true,
      trustServerCertificate,
      ...(ca ? { cryptoCredentialsDetails: { ca } } : {}),
      ...(port === null ? { instanceName: process.env.FMS_SQL_INSTANCE || local.instance || 'SQLEXPRESS' } : {}),
    },
    connectionTimeout: 15000,
    requestTimeout: 20000,
  })

  try {
    await pool.connect()
    return await consulta(pool.request())
  } finally {
    await pool.close()
  }
}

async function consultarRota(codigoRota) {
  if (!Number.isInteger(codigoRota) || codigoRota < 1 || codigoRota > 32767) {
    throw new Error('Informe um código de rota inteiro entre 1 e 32767.')
  }
  return consultarBanco(async request => {
    const { recordset } = await request
      .input('CodRota', sql.SmallInt, codigoRota)
      .query(`
        SELECT rse.cod_rota, rse.cod_segmento,
               rse.cod_rota_segmento_equipamento AS id_vinculo,
               rse.num_ordem_equipamento, rse.cod_equipamento, e.des_tag,
               e.tip_equipamento, e.nom_equipamento, e.des_equipamento,
               e.des_string_conexao_espelho_entrada1 AS entrada1,
               e.des_string_conexao_espelho_entrada2 AS entrada2,
               rse.val_comando, rse.tip_fonte, rse.tip_intersecao
        FROM dbo.[Rota.Segmento.Equipamento] AS rse
        LEFT JOIN dbo.[Equipamento] AS e
          ON e.cod_equipamento = rse.cod_equipamento
        WHERE rse.cod_rota = @CodRota
        ORDER BY rse.cod_segmento, rse.num_ordem_equipamento,
                 rse.cod_rota_segmento_equipamento
      `)
    return recordset.map(({ entrada1, entrada2, ...vinculo }) => ({
      ...vinculo,
      espelhos_entrada: [entrada1?.trim() ?? '', entrada2?.trim() ?? ''],
    }))
  })
}

async function consultarSilo(destino) {
  const nome = destino.toUpperCase().replace(/[- ]/g, '')
  return consultarBanco(async request => {
    const { recordset } = await request.input('Destino', sql.NVarChar(128), nome).query(`
      SELECT TOP (2) cod_silo, nom_silo, num_silo_clp, des_string_conexao, val_peso_estoque
      FROM dbo.Silo
      WHERE REPLACE(REPLACE(UPPER(nom_silo), '-', ''), ' ', '') = @Destino
      ORDER BY cod_silo
    `)
    return recordset
  })
}

async function consultarRecebimentoNoSilo({ ordem, codigoRota, destino, codigoProduto }) {
  return consultarBanco(async request => {
    const { recordset } = await request
      .input('Ordem', sql.Int, Number(ordem))
      .input('Rota', sql.SmallInt, Number(codigoRota))
      .input('Destino', sql.NVarChar(128), destino)
      .input('Produto', sql.NVarChar(128), codigoProduto)
      .query(`
        SELECT TOP (1) v.num_item AS item, v.val_peso AS pesoRecebido, v.dat_final_ordem AS finalizadoEm, s.val_peso_estoque AS saldoSilo
        FROM dbo.[Recebimento.Ordem.Valor] AS v
        JOIN dbo.[Ordem.Recebimento.Produto] AS i ON i.cod_ordem_recebimento = v.cod_ordem_recebimento AND i.num_item = v.num_item
        JOIN dbo.Produto AS p ON p.cod_produto = i.cod_produto
        JOIN dbo.Silo AS s ON s.cod_silo = v.cod_destino AND s.cod_produto = i.cod_produto
        WHERE v.cod_ordem_recebimento = @Ordem AND v.cod_rota = @Rota
        AND s.nom_silo = @Destino AND p.nom_sigla_produto = @Produto
        AND v.dat_final_ordem IS NOT NULL AND v.val_peso > 0 AND s.val_peso_estoque > 0 AND i.tip_situacao = 4
        AND NOT EXISTS (SELECT 1 FROM dbo.Recebimento AS r WHERE r.cod_ordem_recebimento = @Ordem)
        ORDER BY v.dat_final_ordem DESC
      `)
    return recordset[0] ?? null
  })
}

async function consultarRecebimentoEnsacados({ numero, codigoProduto }) {
  return consultarBanco(async request => {
    const { recordset } = await request
      .input('Ordem', sql.Int, Number(numero))
      .input('Produto', sql.NVarChar(128), codigoProduto)
      .query(`
        SELECT i.num_item AS item, e.val_quantidade AS quantidadeRecebida, e.val_peso AS pesoRecebido,
               e.cod_armazem_destino AS armazem, e.dat_atualizacao AS recebidoEm
        FROM dbo.[Ordem.Recebimento] AS o
        JOIN dbo.[Ordem.Recebimento.Produto] AS i ON i.cod_ordem_recebimento = o.cod_ordem_recebimento
        JOIN dbo.Produto AS p ON p.cod_produto = i.cod_produto
        JOIN dbo.[Unidade.Carga.Estoque.Log] AS e ON e.num_primario = o.cod_ordem_recebimento AND e.num_secundario = i.num_item
        WHERE o.cod_ordem_recebimento = @Ordem AND o.tip_ensacados = 1
          AND p.nom_sigla_produto = @Produto AND i.tip_situacao = 4
          AND e.tip_lote = 1 AND e.tip_operacao = 1 AND e.val_quantidade > 0 AND e.val_peso > 0
          AND NOT EXISTS (
            SELECT 1 FROM dbo.[Ordem.Recebimento.Produto] AS pendente
            WHERE pendente.cod_ordem_recebimento = o.cod_ordem_recebimento
              AND (ISNULL(pendente.tip_situacao, 0) <> 4 OR ISNULL(pendente.val_quantidade_disponivel, 0) > 0)
          )
        ORDER BY e.dat_atualizacao DESC
      `)
    return recordset[0] ?? null
  })
}

function consultarDosagemAtiva({ producao, batelada, passo }) {
  const valores = [producao, batelada, passo].map(Number)
  if (valores.some(n => !Number.isInteger(n) || n < 1 || n > 2147483647)) throw new Error('Identidade de dosagem inválida.')
  return consultarBanco(async request => {
    const [numero, indice, codigo] = valores
    const { recordsets } = await request.input('Producao', sql.Int, numero)
      .input('Batelada', sql.Int, indice).input('Passo', sql.Int, codigo).query(`
        SELECT p.cod_rota_atual AS rota, p.cod_destino_atual AS destino, t.cod_origem_rota AS origemRota,
          t.cod_linha_producao AS linha, t.cod_linha_producao_trajeto AS trajeto
        FROM dbo.Passo p
        JOIN dbo.[Producao.Valor] a ON a.num_producao = p.num_primario
        JOIN dbo.[Linha.Producao.Trajeto] t ON t.cod_linha_producao_trajeto = a.cod_linha_producao_trajeto
          AND t.cod_linha_producao = a.cod_linha_producao
        WHERE p.cod_passo = @Passo AND p.num_primario = @Producao AND p.num_secundario = @Batelada;

        SELECT a.num_ordem AS ordem, o.nom_origem AS origem, b.nom_balanca AS balanca,
          sd.val_prioridade AS prioridade, sd.tip_bloqueado_descarga AS descargaBloqueada
        FROM dbo.[Producao.Batelada.Ordem.Atual] a
        JOIN dbo.Balanca b ON b.cod_balanca = a.cod_balanca AND b.cod_passo = @Passo
        JOIN dbo.[Producao.Valor] ag ON ag.num_producao = a.num_producao
        JOIN dbo.[Linha.Producao.Trajeto] t ON t.cod_linha_producao_trajeto = ag.cod_linha_producao_trajeto
          AND t.cod_linha_producao = ag.cod_linha_producao
        JOIN dbo.[Origem.Grupo.Origem] m ON m.cod_origem_grupo = t.cod_origem_grupo AND m.cod_origem = a.cod_origem
        JOIN dbo.Origem o ON o.cod_origem = a.cod_origem
        LEFT JOIN dbo.[Silo.Origem] so ON so.cod_origem = o.cod_origem
        LEFT JOIN dbo.[Silo.Dosagem] sd ON sd.cod_silo = so.cod_silo AND sd.cod_balanca = a.cod_balanca
        WHERE a.num_producao = @Producao AND a.num_batelada = @Batelada
          AND a.dat_inicial_ordem IS NOT NULL AND a.dat_final_ordem IS NULL AND ISNULL(a.tip_ordem_cancelada, 0) = 0
        ORDER BY a.num_ordem, o.nom_origem;

        SELECT DISTINCT s.cod_segmento AS segmento
        FROM dbo.Passo p
        JOIN dbo.[Producao.Valor] a ON a.num_producao = p.num_primario
        JOIN dbo.[Linha.Producao.Trajeto] t ON t.cod_linha_producao_trajeto = a.cod_linha_producao_trajeto
          AND t.cod_linha_producao = a.cod_linha_producao
        JOIN dbo.Rota r ON r.cod_rota = p.cod_rota_atual AND r.cod_destino = p.cod_destino_atual
          AND r.cod_origem = t.cod_origem_rota
        JOIN dbo.[Rota.Segmento.Equipamento] x ON x.cod_rota = r.cod_rota
        JOIN dbo.[Rota.Segmento] s ON s.cod_segmento = x.cod_segmento AND s.num_producao = @Producao
        WHERE p.cod_passo = @Passo AND p.num_primario = @Producao AND p.num_secundario = @Batelada
        ORDER BY s.cod_segmento;

        SELECT TOP (1) dat_final_ocupacao AS fim FROM dbo.[Passo.Ocupacao]
        WHERE cod_passo = @Passo AND num_primario = @Producao AND num_secundario = @Batelada
        ORDER BY dat_inicial_ocupacao DESC;
      `)
    return { passo: recordsets[0][0] || null, insumos: recordsets[1], segmentos: recordsets[2].map(linha => linha.segmento), fimOcupacao: recordsets[3][0]?.fim ?? null }
  })
}

async function consultarConclusaoDosagem({ producao, bateladas, rota, silo }) {
  const numeros = [producao, bateladas, rota].map(Number)
  if (numeros.some(n => !Number.isInteger(n) || n < 1 || n > 2147483647)) throw new Error('Identidade da conclusão inválida.')
  const [numero, total, codigo] = numeros
  return consultarBanco(async request => {
    const { recordset } = await request.input('Producao', sql.Int, numero).input('Bateladas', sql.Int, total)
      .input('Rota', sql.Int, codigo).input('Silo', sql.NVarChar(128), silo).query(`
        SELECT p.dat_final_producao AS finalizadaEm, COUNT(DISTINCT b.num_batelada) AS entregues
        FROM dbo.[Producao.Valor] p
        LEFT JOIN dbo.[Producao.Batelada.Valor] b ON b.num_producao = p.num_producao
          AND b.dat_final_batelada IS NOT NULL AND b.cod_rota = @Rota
          AND b.num_batelada BETWEEN 1 AND @Bateladas
          AND EXISTS (
            SELECT 1 FROM dbo.Destino d WHERE d.cod_destino = b.cod_destino AND d.nom_destino = @Silo
          )
          AND EXISTS (
            SELECT 1 FROM (
              SELECT cod_silo, tip_lote, num_primario, num_secundario FROM dbo.[Rastreabilidade.Silo.FIFO]
              UNION ALL
              SELECT cod_silo, tip_lote, num_primario, num_secundario FROM dbo.[Rastreabilidade.Silo.Completa]
              UNION ALL
              SELECT cod_silo, tip_lote, num_primario, num_secundario FROM dbo.[Rastreabilidade.Silo.Proporcional]
            ) l JOIN dbo.Silo s ON s.cod_silo = l.cod_silo
            WHERE l.tip_lote = 3 AND l.num_primario = b.num_producao
              AND l.num_secundario = b.num_batelada AND s.nom_silo = @Silo
          )
        WHERE p.num_producao = @Producao AND p.dat_final_producao IS NOT NULL
        GROUP BY p.dat_final_producao
      `)
    return recordset[0] || null
  })
}

async function consultarDosadoresRacoes() {
  return consultarBanco(async request => {
    const { recordset } = await request.query(`
      SELECT cod_equipamento, des_tag, tip_equipamento, des_string_conexao_espelho_entrada1 AS entrada1,
        des_string_conexao_espelho_entrada2 AS entrada2
      FROM dbo.Equipamento WHERE des_tag IN ('RC40', 'RC42')
    `)
    return recordset.map(({ entrada1, entrada2, ...equipamento }) => ({ ...equipamento, val_comando: 1,
      espelhos_entrada: [entrada1?.trim() ?? '', entrada2?.trim() ?? ''] }))
  })
}

module.exports = { consultarDosadoresRacoes, consultarConclusaoDosagem, consultarDosagemAtiva, consultarRota, consultarSilo, consultarRecebimentoNoSilo, consultarRecebimentoEnsacados }
