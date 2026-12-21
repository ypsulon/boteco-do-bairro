# Boteco do Bairro — Gestão de Bar & Comandas

Aplicação Web (PWA) **online e multiusuário** para controle de mesas, comandas, estoque, caixa, despesas, lucro e dashboard do Boteco do Bairro, com login individual e sincronização em tempo real entre celulares. Visual nas cores da logo: preto, dourado e creme.

## Funcionalidades

### Mesas e comandas
- Grade de mesas livres/ocupadas, comanda por mesa com nome do cliente, itens com +/-, total em tempo real.
- Cada item da comanda é lançado como **varejo** (padrão) ou **atacado**, guardando o preço e o custo do momento da venda.
- Fechamento com taxa de serviço opcional (10%), desconto em R$, forma de pagamento (Dinheiro, Pix, Cartão de crédito/débito, Fiado) e resumo antes de confirmar.

### Estoque (produto e fardo)
- Cadastro completo: nome, **custo por unidade**, **preço varejo**, **preço atacado**, estoque em unidades, **unidades por fardo/caixa** e **estoque mínimo em caixas**.
- **Margem de lucro** do varejo e do atacado em R$ e %.
- Estoque exibido em unidades e caixas equivalentes (ex: 50 un = 2 caixas de 24 + 2 un).
- **Alerta de estoque baixo** quando o estoque fica igual ou abaixo do mínimo em caixas, e selo de esgotado.
- Totais: nº de produtos, unidades, valor em estoque a custo e a varejo, produtos em alerta.
- Ajuste +1/-1, **entrada por fardo** ("entraram 3 fardos"), edição, busca e exclusão (bloqueada se o produto estiver em comanda aberta). Adicionar item na comanda baixa do estoque; remover devolve.

### Caixa, despesas e lucro
- **Despesas** com data, descrição, categoria (Aluguel, Funcionário, Fornecedor, Luz/Água, Outros) e valor; listar e excluir.
- **Entrada/saída manual de caixa**: Suprimento, Sangria, Retirada, Outra entrada, Outra saída, com data, descrição e valor; listar e excluir.
- **Lucro bruto** = receita − custo dos produtos vendidos (custo gravado na venda); **lucro líquido** = bruto − despesas.
- Receita, custo, despesas, lucro bruto e líquido de **hoje, da semana (seg a dom) e do mês**.
- **Filtro por data** aplicado a vendas, despesas e lançamentos de caixa, com resumo do período.
- **Fechamento de caixa diário**: vendas por forma de pagamento, entradas/saídas manuais, despesas do dia, **esperado em dinheiro** (vendas em dinheiro + entradas − saídas) vs **contado**, diferença, e **foto do estoque** no fechamento. Histórico de fechamentos; refazer o mesmo dia só com confirmação, substituindo o anterior.

### Dashboard
- Receita e lucro líquido de hoje, semana e mês; mesas abertas e valor em aberto; alertas de estoque; top 5 produtos do mês.
- **Tabela mensal** dos últimos 12 meses: receita, custo, despesas e lucro líquido.

### Login e papéis (dono x garçom)
- **Login individual** por e-mail + senha para cada pessoa; sem login, nada do app aparece. Cadastro público desligado: usuários são criados manualmente no painel do Supabase (ver `supabase/README.md` no repositório).
- **Dono (2 pessoas):** acesso total — Mesas, Estoque (com custo/margem), Caixa, Dashboard, fechar conta, desconto, cancelar item, entrada de fardo e fechamento do dia.
- **Garçom:** só **Mesas** — abre comanda, nome do cliente, adiciona item varejo/atacado e vê o total. Não vê custo, margem, lucro, despesas nem histórico; não cancela item nem fecha conta (a tela mostra "fechamento com o dono").
- A proteção é **no servidor** (RLS + funções RPC no Supabase), não só na tela: mesmo chamando a API por fora, o garçom não lê custo nem financeiro. Preço/custo do item vêm do cadastro, nunca do celular. Ações importantes ficam em **auditoria** (quem fez, o quê, quando).
- **Tempo real:** mesa aberta, item lançado e estoque baixado aparecem nos outros celulares em segundos.

### Geral
- Validações: preço aceita `16,50` ou `16.50`, quantidades inteiras, sem produto duplicado, textos escapados. Erros do servidor (estoque insuficiente, sem permissão) aparecem em português.
- **Dados online e compartilhados** no Supabase (não mais no aparelho): todos veem as mesmas mesas/estoque/caixa. O app abre offline (PWA instalável), mas carregar/salvar dados exige internet — um aviso aparece quando está sem conexão.
- Excluir produto = inativar: sai das listas, histórico e auditoria são mantidos.

## Arquivos do Projeto
- `index.html`: Interface (Login, Mesas, Estoque, Caixa, Dashboard e Modal de Comanda).
- `style.css`: Tema preto/dourado/creme da logo, responsivo (celular, tablet e desktop).
- `config.js`: **URL do projeto Supabase e publishable key** — é aqui que troca se o projeto mudar. A publishable key é pública por design; a `service_role` **nunca** vai neste arquivo nem no repositório.
- `app.js`: Lógica completa falando com o Supabase (Auth, tabelas, RPCs e realtime) via `supabase-js` v2 (UMD, CDN jsdelivr — sem etapa de build, combina com o PWA).
- `logo.png`, `manifest.json`, `icon-192.png`/`icon-512.png`: Logo e configuração para instalação na tela inicial do celular (Android/iOS).
- `sw.js`: Service Worker do shell offline (PWA). Nunca cacheia chamadas à API do Supabase; dados são sempre online.

## Como usar
1. **Online:** https://ypsulon.github.io/boteco-do-bairro/ — abra no celular, faça login com seu e-mail/senha e, para instalar, menu do Chrome → **"Adicionar à tela inicial" / "Instalar app"**.
2. **Usuários novos:** criados manualmente no painel do Supabase (Authentication → Users), nascem como garçom; dono promove pelo SQL do `supabase/README.md`.
3. **Trocar de projeto Supabase:** edite `config.js` (URL + publishable key) e aplique o `supabase/schema.sql` no projeto novo.
