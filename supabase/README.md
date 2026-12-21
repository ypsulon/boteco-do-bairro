# Boteco do Bairro — backend no Supabase

Este é o "cofre com porteiro" do app: banco de dados online, login individual
para cada pessoa e regras de acesso valendo **no servidor** (não só na tela).

- **Dono (2 pessoas):** acesso total — custo, margem, lucro, despesas, caixa,
  histórico de vendas, fechamento, desconto, cancelamento e usuários.
- **Garçom:** só operação — mesas, comandas, adicionar item, produtos **sem
  custo**. Não fecha conta, não cancela item, não dá desconto e não enxerga
  nada do financeiro, nem chamando a API por fora do app.
- **Auditoria:** adicionar item, cancelar, fechar conta, entrada de fardo,
  fechamento do dia e troca de cliente ficam registrados com quem fez e quando.

O arquivo `schema.sql` cria tudo isso de uma vez. Ele pode ser rodado de novo
sem duplicar tabelas nem apagar dados.

---

## Passo a passo (quando a conta/projeto existirem)

### 1. Criar o projeto
1. Entrar em [supabase.com](https://supabase.com) e criar a conta (pode ser com o GitHub).
2. **New project** → nome sugerido: `boteco-do-bairro`.
3. Definir uma **senha do banco** forte e guardar no cofre de senhas (não vai no app nem no GitHub).
4. Região: a mais perto do Brasil disponível (ex.: South America / São Paulo, se aparecer).
5. Plano **Free** serve para começar.

### 2. Aplicar o schema
1. No painel do projeto, abrir **SQL Editor** (menu lateral).
2. **New query**, colar o conteúdo inteiro de `schema.sql` e clicar em **Run**.
3. Se der sucesso, as tabelas aparecem em **Table Editor** (perfis, produtos,
   mesas, comanda_itens, vendas, venda_itens, despesas, caixa_movimentos,
   fechamentos, auditoria), já com 8 mesas e 3 produtos de exemplo.

### 3. Fechar o cadastro público (importante)
Para ninguém criar conta sozinho e entrar no sistema:
**Authentication → Providers → Email** → desligar **"Allow new users to sign up"**
(cadastro só manual, pelo dono, no passo seguinte).

### 4. Criar os usuários (2 donos + garçons)
1. **Authentication → Users → Add user → Create new user**.
2. Um login **por pessoa**, com e-mail e senha próprios (nada de senha compartilhada).
   Marcar **Auto Confirm User** para não depender de e-mail de confirmação.
3. Todo usuário novo nasce com papel **garçom** automaticamente.
4. Para promover os 2 donos, rodar no **SQL Editor** (trocar os e-mails):

```sql
update public.perfis
set papel = 'dono'
where id in (select id from auth.users
             where email in ('dono1@email.com', 'dono2@email.com'));
```

5. Conferir quem é quem:

```sql
select u.email, p.nome, p.papel, p.ativo
from public.perfis p
join auth.users u on u.id = p.id
order by p.papel, p.nome;
```

6. Garçom saiu ou foi desligado: **desativar** sem apagar o histórico dele:

```sql
update public.perfis set ativo = false
where id = (select id from auth.users where email = 'garcom@email.com');
```

Usuário inativo perde o acesso na hora, mesmo com a senha certa.

### 5. Pegar as chaves para ligar o app
Em **Project Settings → API** (ou **Settings → API Keys**, conforme a versão do painel):

- **Project URL** — endereço do projeto (formato `https://SEU-PROJETO.supabase.co`).
- **Publishable key** (nos projetos antigos aparece como **anon key**) — é a chave
  pública que vai no app. Ela sozinha não abre nada: quem manda é o login + as
  regras de acesso deste schema.

> ⚠️ **service_role key NUNCA vai no app, no GitHub Pages nem no repositório.**
> Ela ignora todas as regras de acesso. Se vazar, qualquer pessoa vira "dono"
> do banco. Ela só é usada em servidor próprio ou no painel, e aqui a gente
> não precisa dela para nada.

Me passa só a **Project URL** e a **publishable/anon key** que eu ligo o app
(tela de login, sincronização em tempo real e telas por papel).

---

## Como a segurança funciona (resumo)

| Recurso | Dono | Garçom |
|---|---|---|
| Mesas e comandas (ver) | ✅ | ✅ |
| Adicionar item (baixa estoque) | ✅ | ✅ via função `adicionar_item` |
| Nome do cliente na mesa | ✅ | ✅ via função `definir_cliente_mesa` |
| Produtos com custo/margem | ✅ | ❌ (só a view `produtos_garcom`, sem custo) |
| Cancelar item / desconto | ✅ | ❌ |
| Fechar conta | ✅ | ❌ nesta v1 |
| Vendas, despesas, caixa, fechamentos | ✅ | ❌ |
| Auditoria (ver) | ✅ | ❌ |
| Gerenciar usuários/papéis | ✅ | ❌ |

Detalhes que importam:

- **RLS ligada em todas as tabelas.** Sem login, nada é acessível.
- O garçom **não lê a tabela `produtos`** (que tem custo): ele lê a view
  `produtos_garcom`, sem custo/margem. Idem itens da comanda: view
  `comanda_itens_garcom`, sem `custo_unit`.
- **Preço e custo do item vêm do cadastro**, gravados pela função no servidor —
  o celular do garçom não consegue inventar preço.
- **Estoque baixa de forma atômica** (linha travada na transação): dois garçons
  lançando a última cerveja ao mesmo tempo, um ganha e o outro recebe
  "estoque insuficiente".
- **Tempo real:** mesas, itens e produtos estão na publicação realtime.
  O app do garçom assina `mesas` e recarrega as views quando algo muda
  (trigger `comanda_itens_toca_mesa` avisa a mesa a cada item lançado).
- **Auditoria não pode ser forjada nem editada pela API:** só as funções do
  servidor escrevem nela; dono só lê.

## Decisões assumidas nesta v1

1. **Garçom não fecha conta** (só dono). Se o fluxo do bar precisar, dá para
   liberar depois com registro em auditoria — é uma mudança pequena na função
   `fechar_conta`.
2. **Desconto e cancelamento só dono**, sem senha extra: o próprio login de
   dono já é a autorização, e fica registrado quem fez.
3. **Login por e-mail + senha individual**, cadastro público desligado,
   usuário criado manualmente pelo dono. Todo usuário novo nasce garçom.
4. **Atacado escolhido por item** na comanda (padrão varejo), compra por
   fardo e venda por unidade, alerta de estoque mínimo em caixas por produto
   (padrão 2) — igual ao app atual.
5. **Fechamento do dia:** esperado em dinheiro = vendas em Dinheiro +
   suprimentos/outras entradas − sangrias/retiradas/outras saídas. Despesas
   do dia não abatem o esperado (mesma regra do app atual). Refazer o
   fechamento substitui o anterior e fica na auditoria.
6. **Fuso America/Sao_Paulo** para decidir o "dia" das vendas no fechamento.
7. Produtos de exemplo e 8 mesas vêm semeados; custo dos exemplos = 0
   (dono cadastra o custo real depois).

## O que falta decidir com o Yago / donos

- Garçom pode fechar conta e receber pagamento, ou só dono mesmo?
- Garçom pode ver o total da mesa e o histórico de itens cancelados?
- Precisa de um terceiro papel (ex.: caixa/gerente) entre garçom e dono?
- Login por e-mail serve, ou preferem usuário simples/PIN por garçom?
- Quem fica dono da conta Supabase (um dos donos do bar, idealmente) e quem
  guarda a senha do banco?
- Backup: o plano Free não tem backup automático — definir rotina de
  exportação (ex.: semanal) ou avaliar o plano pago quando o bar depender
  do sistema todo dia.
