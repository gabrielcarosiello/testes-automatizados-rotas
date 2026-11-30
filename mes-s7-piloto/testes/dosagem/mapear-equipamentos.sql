-- Consulta de leitura para mapear a Dosagem. Informe a produção e a batelada quando houver uma execução.
DECLARE @Linha int = 1, @Trajeto int = 1, @Rota int = 324;
DECLARE @Producao int = NULL, @Batelada int = NULL;

-- Origens do trajeto e condições cadastrais de descarga.
SELECT l.nom_linha_producao, t.nom_linha_producao_trajeto, g.cod_origem_grupo, g.nom_origem_grupo,
       l.tip_libera_linha_producao_automatica, l.tip_libera_linha_producao_manual,
       o.cod_origem, o.nom_origem, o.tip_origem, s.cod_silo, s.cod_produto, s.val_peso_estoque,
       b.nom_balanca, b.cod_passo, sd.tip_bloqueado_descarga, sd.val_prioridade
FROM dbo.[Linha.Producao] l
JOIN dbo.[Linha.Producao.Trajeto] t ON t.cod_linha_producao = l.cod_linha_producao
JOIN dbo.[Origem.Grupo] g ON g.cod_origem_grupo = t.cod_origem_grupo
JOIN dbo.[Origem.Grupo.Origem] m ON m.cod_origem_grupo = g.cod_origem_grupo
JOIN dbo.Origem o ON o.cod_origem = m.cod_origem
LEFT JOIN dbo.[Silo.Origem] so ON so.cod_origem = o.cod_origem
LEFT JOIN dbo.Silo s ON s.cod_silo = so.cod_silo
LEFT JOIN dbo.[Silo.Dosagem] sd ON sd.cod_silo = s.cod_silo
LEFT JOIN dbo.Balanca b ON b.cod_balanca = sd.cod_balanca
WHERE l.cod_linha_producao = @Linha AND t.cod_linha_producao_trajeto = @Trajeto
ORDER BY o.cod_origem, b.cod_balanca;

-- Ordem de dosagem em execução, com origem escolhida pelo MES e passo da balança.
SELECT a.num_producao, a.num_batelada, a.num_ordem, a.cod_produto, a.cod_origem, o.nom_origem,
       b.nom_balanca, b.cod_passo, a.val_peso_requisitado, a.val_peso_realizado,
       a.dat_inicial_ordem, a.dat_final_ordem, a.tip_ordem_cancelada,
       CASE WHEN m.cod_origem IS NULL THEN 0 ELSE 1 END AS origem_no_grupo
FROM dbo.[Producao.Batelada.Ordem.Atual] a
JOIN dbo.[Producao.Valor] ag ON ag.num_producao = a.num_producao
JOIN dbo.[Linha.Producao.Trajeto] t
  ON t.cod_linha_producao = ag.cod_linha_producao
 AND t.cod_linha_producao_trajeto = ag.cod_linha_producao_trajeto
LEFT JOIN dbo.Origem o ON o.cod_origem = a.cod_origem
LEFT JOIN dbo.Balanca b ON b.cod_balanca = a.cod_balanca
LEFT JOIN dbo.[Origem.Grupo.Origem] m ON m.cod_origem_grupo = t.cod_origem_grupo AND m.cod_origem = a.cod_origem
WHERE a.num_producao = @Producao AND a.num_batelada = @Batelada
  AND t.cod_linha_producao = @Linha AND t.cod_linha_producao_trajeto = @Trajeto
ORDER BY a.num_ordem;

-- Equipamentos e comandos configurados para a rota de descarga.
SELECT r.cod_rota, r.nom_rota, d.nom_destino, s.cod_segmento,
       s.des_string_conexao AS conexao_segmento, x.num_ordem_equipamento,
       e.cod_equipamento, e.des_tag, e.tip_equipamento, x.val_comando
FROM dbo.[Linha.Producao.Trajeto] t
JOIN dbo.Rota r ON r.cod_origem = t.cod_origem_rota
JOIN dbo.Destino d ON d.cod_destino = r.cod_destino
JOIN dbo.[Rota.Segmento.Equipamento] x ON x.cod_rota = r.cod_rota
JOIN dbo.[Rota.Segmento] s ON s.cod_segmento = x.cod_segmento
JOIN dbo.Equipamento e ON e.cod_equipamento = x.cod_equipamento
WHERE t.cod_linha_producao = @Linha AND t.cod_linha_producao_trajeto = @Trajeto AND r.cod_rota = @Rota
ORDER BY s.cod_segmento, x.num_ordem_equipamento;
