# Boteco do Bairro — Gestão de Bar & Comandas

Aplicação Web (PWA) leve e offline para controle de mesas, comandas, estoque, caixa, despesas, lucro e dashboard do Boteco do Bairro. Visual nas cores da logo: preto, dourado e creme.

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

### Geral
- Validações: preço aceita `16,50` ou `16.50`, quantidades inteiras, sem produto duplicado, textos escapados.
- Dados antigos são migrados automaticamente (custo 0, atacado = varejo, 1 un/fardo, mínimo 2 caixas).
- Persistência automática no navegador (`localStorage`), funciona offline como PWA instalável.

## Arquivos do Projeto
- `index.html`: Interface (Mesas, Estoque, Caixa, Dashboard e Modal de Comanda).
- `style.css`: Tema preto/dourado/creme da logo, responsivo (celular, tablet e desktop).
- `app.js`: Lógica completa com persistência no navegador (`localStorage`).
- `logo.png`, `manifest.json`, `icon-192.png`/`icon-512.png`: Logo e configuração para instalação na tela inicial do celular (Android/iOS).
- `sw.js`: Service Worker para funcionamento offline (PWA), rede primeiro para atualizações chegarem.

## Como usar
1. **Localmente:** Basta abrir o arquivo `index.html` em qualquer navegador (Chrome, Edge, Safari).
2. **Como App Instalável (PWA):** Suba esta pasta gratuitamente no **GitHub Pages**, **Vercel** ou **Netlify**. Depois, abra o link no celular e clique em **"Adicionar à tela inicial"**.
