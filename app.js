// ===== Boteco do Bairro — app online (Supabase) =====
// Dados compartilhados em tempo real; login individual por pessoa.
// Papéis: dono (tudo) e garçom (mesas/comandas, sem financeiro).
// A segurança de verdade está no servidor (RLS + RPCs); aqui a tela
// só reflete o papel. Configuração em config.js.

const CONFIG = (typeof window !== 'undefined' && window.BOTECO_CONFIG) || {};
let sb = null;
try {
    if (typeof window !== 'undefined' && window.supabase && CONFIG.SUPABASE_URL) {
        sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY);
    }
} catch (e) {
    sb = null;
}

// ===== Estado em memória (espelho do banco) =====
let usuario = null;      // { id, email }
let perfil = null;       // { nome, papel: 'dono'|'garcom', ativo }
let estoque = [];        // produtos (dono: com custo; garçom: view sem custo)
let mesas = [];          // { id, numero, cliente, status, itens: [...] }
let historico = [];      // vendas (só dono)
let despesas = [];       // só dono
let movimentos = [];     // caixa_movimentos (só dono)
let fechamentos = [];    // só dono
let mesaAtualIndex = null;
let editandoProdutoId = null;
let abaAtual = 'mesas';
let canalRealtime = null;
let recarregarTimer = null;
let clienteTimer = null;

const ehDono = () => !!perfil && perfil.papel === 'dono';

// ===== Utilidades =====
function numero(valor, padrao = 0) {
    const n = Number(valor);
    return Number.isFinite(n) ? n : padrao;
}

function inteiro(valor, padrao = 0) {
    const n = Number(valor);
    return Number.isInteger(n) ? n : padrao;
}

function formatarMoeda(valor) {
    return (Number(valor) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatarPercentual(valor) {
    return (Number(valor) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';
}

// Aceita "16,50" e "16.50"; retorna NaN se inválido
function parseMoeda(texto) {
    if (typeof texto !== 'string') return NaN;
    const bruto = texto.trim();
    const limpo = bruto.includes(',')
        ? bruto.replace(/\./g, '').replace(',', '.')
        : bruto;
    if (!/^\d+(\.\d{1,2})?$/.test(limpo)) return NaN;
    return parseFloat(limpo);
}

function escaparHtml(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function traduzirErro(erro) {
    const msg = String((erro && erro.message) || erro || 'Erro desconhecido.');
    if (/failed to fetch|network|load failed/i.test(msg)) {
        return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
    }
    if (/duplicate key|produtos_nome_unico/i.test(msg)) {
        return 'Já existe um produto ativo com esse nome. Edite o existente em vez de duplicar.';
    }
    if (/row-level security|permission denied|not authorized/i.test(msg)) {
        return 'Seu usuário não tem permissão para isso. Fale com um dos donos.';
    }
    if (/foreign key/i.test(msg)) {
        return 'Este registro está ligado a outros dados e não pode ser excluído.';
    }
    if (/invalid login credentials/i.test(msg)) {
        return 'E-mail ou senha incorretos.';
    }
    if (/email not confirmed/i.test(msg)) {
        return 'E-mail ainda não confirmado. Fale com um dos donos.';
    }
    if (/password should be at least|password.*too short/i.test(msg)) {
        return 'A nova senha precisa ter pelo menos 8 caracteres.';
    }
    if (/same.*password|different from the old/i.test(msg)) {
        return 'A nova senha precisa ser diferente da senha atual.';
    }
    if (/weak password|password.*weak/i.test(msg)) {
        return 'Senha fraca demais. Use uma senha mais forte, com letras e números.';
    }
    return msg;
}

function mostrarErro(erro) {
    alert(traduzirErro(erro));
}

// ===== Datas (fuso local, chave YYYY-MM-DD) =====
function chaveData(data) {
    const d = data instanceof Date ? data : new Date(data);
    if (Number.isNaN(d.getTime())) return '';
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mes}-${dia}`;
}

function hojeChave() { return chaveData(new Date()); }

function dataDaChave(chave) {
    const [ano, mes, dia] = String(chave).split('-').map(Number);
    return new Date(ano, (mes || 1) - 1, dia || 1);
}

function formatarDataChave(chave) {
    return chave ? dataDaChave(chave).toLocaleDateString('pt-BR') : '';
}

function periodoHoje() {
    const hoje = hojeChave();
    return { inicio: hoje, fim: hoje };
}

function periodoSemana() {
    const agora = new Date();
    const diaSemana = (agora.getDay() + 6) % 7; // segunda = 0
    const segunda = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - diaSemana);
    const domingo = new Date(segunda.getFullYear(), segunda.getMonth(), segunda.getDate() + 6);
    return { inicio: chaveData(segunda), fim: chaveData(domingo) };
}

function periodoMes(referencia = new Date()) {
    const inicio = new Date(referencia.getFullYear(), referencia.getMonth(), 1);
    const fim = new Date(referencia.getFullYear(), referencia.getMonth() + 1, 0);
    return { inicio: chaveData(inicio), fim: chaveData(fim) };
}

function dentroDoPeriodo(chave, inicio, fim) {
    if (!chave) return false;
    if (inicio && chave < inicio) return false;
    if (fim && chave > fim) return false;
    return true;
}

// ===== Cálculos =====
function custoVenda(venda) {
    return (venda.itens || []).reduce((acc, item) => acc + numero(item.custo) * inteiro(item.qtd), 0);
}

function resumoPeriodo(inicio, fim) {
    const vendas = historico.filter(v => dentroDoPeriodo(chaveData(v.data), inicio, fim));
    const receita = vendas.reduce((acc, v) => acc + numero(v.total), 0);
    const custo = vendas.reduce((acc, v) => acc + custoVenda(v), 0);
    const totalDespesas = despesas
        .filter(d => dentroDoPeriodo(d.data, inicio, fim))
        .reduce((acc, d) => acc + numero(d.valor), 0);
    const bruto = receita - custo;
    return { vendas: vendas.length, receita, custo, despesas: totalDespesas, bruto, liquido: bruto - totalDespesas };
}

function margem(precoVenda, custo) {
    const valor = precoVenda - custo;
    return { valor, percentual: precoVenda > 0 ? (valor / precoVenda) * 100 : 0 };
}

function textoCaixas(prod) {
    if (prod.unFardo <= 1) return `${prod.qtd} un`;
    const caixas = Math.floor(prod.qtd / prod.unFardo);
    const resto = prod.qtd % prod.unFardo;
    const parteCaixas = `${caixas} ${caixas === 1 ? 'caixa' : 'caixas'} de ${prod.unFardo}`;
    return resto > 0 ? `${prod.qtd} un (${parteCaixas} + ${resto} un)` : `${prod.qtd} un (${parteCaixas})`;
}

function emAlerta(prod) {
    return prod.qtd <= prod.minimoCaixas * prod.unFardo;
}

// ===== Foto e promoção por quantidade =====
// Promoção (só varejo): a cada promoQtd unidades cobra promoPreco,
// o resto sai pelo preço unitário. Ex.: 1x4, 3 por 10 -> 3=10, 4=14, 6=20.
// O servidor (fechar_conta) usa a mesma regra; aqui é só espelho p/ tela.
function temPromo(prod) {
    return !!prod && inteiro(prod.promoQtd) > 1 &&
        prod.promoPreco !== null && prod.promoPreco !== undefined &&
        Number.isFinite(Number(prod.promoPreco)) && Number(prod.promoPreco) >= 0;
}

function textoPromo(prod) {
    return temPromo(prod) ? `${inteiro(prod.promoQtd)} por ${formatarMoeda(prod.promoPreco)}` : '';
}

function seloPromo(prod) {
    return temPromo(prod)
        ? ` <span class="badge badge-promo" title="Promoção no varejo">${escaparHtml(textoPromo(prod))}</span>`
        : '';
}

// ===== Produto sem preço (trava também no servidor) =====
// O servidor recusa adicionar_item com preço <= 0 no tipo escolhido;
// aqui a tela avisa em vermelho e bloqueia antes de tentar.
function semPrecoVarejo(prod) {
    return !prod || numero(prod.preco) <= 0;
}

function semPrecoAtacado(prod) {
    return !prod || numero(prod.precoAtacado) <= 0;
}

function semPrecoNoTipo(prod, tipo) {
    return tipo === 'atacado' ? semPrecoAtacado(prod) : semPrecoVarejo(prod);
}

// Selo curto p/ seletor da comanda; no estoque vai o texto completo.
function seloSemPreco(prod, tipo) {
    if (semPrecoVarejo(prod)) {
        return ' <span class="badge badge-sem-preco">⚠️ SEM PREÇO</span>';
    }
    if (tipo === 'atacado' && semPrecoAtacado(prod)) {
        return ' <span class="badge badge-sem-preco">⚠️ SEM PREÇO ATACADO</span>';
    }
    return '';
}

function mensagemSemPreco(prod, tipo) {
    const rotuloTipo = tipo === 'atacado' ? 'de atacado' : 'de varejo';
    return `⚠️ "${prod ? prod.nome : 'Produto'}" está sem preço ${rotuloTipo}. ` +
        'É preciso cadastrar o preço do produto (dono: aba Estoque > Editar) antes de lançar na comanda.';
}

function arredondarCentavos(valor) {
    return Math.round((Number(valor) || 0) * 100) / 100;
}

// Total de um grupo (produto+tipo+preço) já com promoção, se houver.
function totalGrupoComPromo(qtd, precoUnit, tipo, prod) {
    const bruto = arredondarCentavos(qtd * precoUnit);
    if (tipo !== 'varejo' || !temPromo(prod)) return { bruto, total: bruto, economia: 0 };
    const combos = Math.floor(qtd / inteiro(prod.promoQtd));
    const resto = qtd % inteiro(prod.promoQtd);
    const total = arredondarCentavos(combos * numero(prod.promoPreco) + resto * precoUnit);
    return { bruto, total, economia: arredondarCentavos(bruto - total) };
}

function produtoPorId(id) {
    return estoque.find(p => p.id === id) || null;
}

// Miniatura com fallback (sem foto ou foto quebrada = marcador neutro).
function htmlFotoProduto(prod, classe = 'produto-foto') {
    const nome = escaparHtml((prod && prod.nome) || 'Produto');
    if (prod && prod.fotoUrl) {
        return `<img class="${classe}" src="${escaparHtml(prod.fotoUrl)}" alt="${nome}" loading="lazy" onerror="this.outerHTML='<span class=\\'${classe} foto-placeholder\\' aria-hidden=\\'true\\'>🍺</span>'">`;
    }
    return `<span class="${classe} foto-placeholder" aria-hidden="true">🍺</span>`;
}

// ===== Mapeamento banco -> tela =====
function mapearProduto(p) {
    return {
        id: p.id,
        nome: String(p.nome ?? ''),
        custo: numero(p.custo), // garçom: view não traz custo -> 0, nunca exibido
        preco: numero(p.preco_varejo),
        precoAtacado: numero(p.preco_atacado),
        unFardo: Math.max(1, inteiro(p.un_por_fardo, 1)),
        minimoCaixas: Math.max(0, inteiro(p.estoque_min_caixas, 2)),
        qtd: Math.max(0, inteiro(p.estoque_un)),
        fotoUrl: p.foto_url ? String(p.foto_url) : null,
        promoQtd: p.promo_qtd === null || p.promo_qtd === undefined ? null : inteiro(p.promo_qtd),
        promoPreco: p.promo_preco === null || p.promo_preco === undefined ? null : numero(p.promo_preco)
    };
}

const ROTULOS_MOVIMENTO = {
    suprimento: 'Suprimento',
    sangria: 'Sangria',
    retirada: 'Retirada',
    outra_entrada: 'Outra entrada',
    outra_saida: 'Outra saída'
};
const TIPOS_MOVIMENTO = Object.fromEntries(
    Object.entries(ROTULOS_MOVIMENTO).map(([db, rotulo]) => [rotulo, db]));

// ===== Carga de dados =====
async function consultar(promessa) {
    const { data, error } = await promessa;
    if (error) throw error;
    return data || [];
}

async function carregarDados() {
    if (!sb || !perfil) return;
    const dono = ehDono();

    const [produtos, mesasDb, itensDb] = await Promise.all([
        consultar(sb.from(dono ? 'produtos' : 'produtos_garcom')
            .select('*').order('nome')),
        consultar(sb.from('mesas').select('*').order('numero')),
        consultar(sb.from(dono ? 'comanda_itens' : 'comanda_itens_garcom')
            .select('*').is('cancelado_em', null).order('criado_em'))
    ]);

    estoque = produtos
        .filter(p => p.ativo !== false)
        .map(mapearProduto);
    const nomeProduto = id => (estoque.find(p => p.id === id) || {}).nome || 'Produto';

    // Agrupa linhas iguais (produto+tipo+preço) para exibição e para a
    // promoção por quantidade; guarda os ids das linhas p/ cancelar.
    const itensPorMesa = {};
    itensDb.forEach(i => {
        const lista = itensPorMesa[i.mesa_id] || (itensPorMesa[i.mesa_id] = []);
        const preco = numero(i.preco_unit);
        const custo = numero(i.custo_unit);
        const grupo = lista.find(g =>
            g.id === i.produto_id && g.tipo === i.tipo && g.preco === preco);
        if (grupo) {
            grupo.qtd += inteiro(i.qtd);
            grupo.linhas.push({ rowId: i.id, qtd: inteiro(i.qtd) });
        } else {
            lista.push({
                id: i.produto_id,
                nome: nomeProduto(i.produto_id),
                preco,
                custo,
                tipo: i.tipo === 'atacado' ? 'atacado' : 'varejo',
                qtd: inteiro(i.qtd),
                linhas: [{ rowId: i.id, qtd: inteiro(i.qtd) }]
            });
        }
    });

    mesas = mesasDb.map(m => ({
        id: m.id,
        numero: inteiro(m.numero, 1),
        cliente: String(m.cliente ?? ''),
        status: m.status,
        itens: itensPorMesa[m.id] || []
    }));

    if (!dono) {
        historico = []; despesas = []; movimentos = []; fechamentos = [];
        return;
    }

    const [vendas, vendaItens, despesasDb, movimentosDb, fechamentosDb] = await Promise.all([
        consultar(sb.from('vendas').select('*').order('criado_em', { ascending: false }).limit(5000)),
        consultar(sb.from('venda_itens').select('*').limit(20000)),
        consultar(sb.from('despesas').select('*').order('data', { ascending: false })),
        consultar(sb.from('caixa_movimentos').select('*').order('data', { ascending: false })),
        consultar(sb.from('fechamentos').select('*').order('data', { ascending: false }))
    ]);

    const itensPorVenda = {};
    vendaItens.forEach(i => {
        (itensPorVenda[i.venda_id] || (itensPorVenda[i.venda_id] = [])).push({
            nome: i.nome,
            qtd: inteiro(i.qtd),
            preco: numero(i.preco_unit),
            custo: numero(i.custo_unit),
            tipo: i.tipo
        });
    });

    historico = vendas.map(v => ({
        id: v.id,
        data: v.criado_em,
        mesa: v.mesa_numero,
        cliente: v.cliente || '',
        itens: itensPorVenda[v.id] || [],
        subtotal: numero(v.subtotal),
        taxa: numero(v.taxa),
        desconto: numero(v.desconto),
        total: numero(v.total),
        pagamento: v.pagamento
    }));

    despesas = despesasDb.map(d => ({
        id: d.id, data: d.data, categoria: d.categoria,
        descricao: d.descricao, valor: numero(d.valor)
    }));

    movimentos = movimentosDb.map(m => ({
        id: m.id, data: m.data,
        tipo: ROTULOS_MOVIMENTO[m.tipo] || m.tipo,
        descricao: m.descricao || '', valor: numero(m.valor)
    }));

    fechamentos = fechamentosDb.map(f => ({
        id: f.id,
        data: f.data,
        esperadoDinheiro: numero(f.esperado_dinheiro),
        contado: numero(f.contado),
        diferenca: numero(f.diferenca),
        porPagamento: f.por_pagamento || {},
        estoqueFoto: (f.foto_estoque || []).map(p => ({
            nome: p.nome, qtd: inteiro(p.estoque_un), unFardo: inteiro(p.un_por_fardo, 1)
        }))
    }));
}

// Recarrega e redesenha preservando o que está sendo digitado no modal.
async function atualizarTela() {
    const camposModal = {};
    ['mesa-cliente', 'select-produto', 'produto-busca', 'pedido-tipo', 'pedido-qtd',
     'fechar-taxa', 'fechar-desconto', 'fechar-pagamento'].forEach(id => {
        const el = document.getElementById(id);
        if (el) camposModal[id] = el.type === 'checkbox' ? el.checked : el.value;
    });
    const clienteFocado = document.activeElement &&
        document.activeElement.id === 'mesa-cliente';
    const mesaAbertaId = mesaAtualIndex !== null && mesas[mesaAtualIndex]
        ? mesas[mesaAtualIndex].id : null;

    await carregarDados();

    if (mesaAbertaId) {
        const idx = mesas.findIndex(m => m.id === mesaAbertaId);
        mesaAtualIndex = idx >= 0 ? idx : null;
        if (mesaAtualIndex === null) {
            document.getElementById('modal-mesa').classList.add('hidden');
        }
    }

    renderMesas();
    if (abaAtual === 'inventario' && ehDono()) renderInventario();
    if (abaAtual === 'historico' && ehDono()) renderHistorico();
    if (abaAtual === 'dashboard' && ehDono()) renderDashboard();

    if (mesaAtualIndex !== null &&
        !document.getElementById('modal-mesa').classList.contains('hidden')) {
        preencherSelectProdutos();
        renderItensMesa();
        // Restaura campos do formulário (não atropela digitação)
        Object.entries(camposModal).forEach(([id, valor]) => {
            if (id === 'mesa-cliente' && !clienteFocado) return;
            const el = document.getElementById(id);
            if (!el) return;
            if (el.type === 'checkbox') el.checked = !!valor;
            else if (valor !== undefined && valor !== '') el.value = valor;
        });
        if (!clienteFocado) {
            document.getElementById('mesa-cliente').value = mesas[mesaAtualIndex].cliente;
        }
        renderResumoFechamento();
    }
}

function agendarAtualizacao() {
    clearTimeout(recarregarTimer);
    recarregarTimer = setTimeout(() => {
        atualizarTela().catch(() => {});
    }, 350);
}

// ===== Realtime =====
function assinarRealtime() {
    if (!sb || canalRealtime) return;
    canalRealtime = sb.channel('boteco-mudancas');
    canalRealtime.on('postgres_changes',
        { event: '*', schema: 'public', table: 'mesas' }, agendarAtualizacao);
    if (ehDono()) {
        canalRealtime.on('postgres_changes',
            { event: '*', schema: 'public', table: 'comanda_itens' }, agendarAtualizacao);
        canalRealtime.on('postgres_changes',
            { event: '*', schema: 'public', table: 'produtos' }, agendarAtualizacao);
    }
    canalRealtime.subscribe();
}

function cancelarRealtime() {
    if (sb && canalRealtime) sb.removeChannel(canalRealtime);
    canalRealtime = null;
}

// ===== Login / sessão / papéis =====
function mostrarLogin(mensagem) {
    document.getElementById('view-login').classList.remove('hidden');
    document.getElementById('app').classList.add('hidden');
    document.getElementById('nav-principal').classList.add('hidden');
    document.getElementById('usuario-info').classList.add('hidden');
    const erro = document.getElementById('login-erro');
    if (mensagem) {
        erro.textContent = mensagem;
        erro.classList.remove('hidden');
    } else {
        erro.classList.add('hidden');
    }
}

function aplicarPapelNaTela() {
    const dono = ehDono();
    document.getElementById('usuario-nome').innerHTML =
        `${escaparHtml(perfil.nome || usuario.email)} • <strong>${dono ? 'Dono' : 'Garçom'}</strong>`;
    document.getElementById('usuario-info').classList.remove('hidden');
    ['tab-inventario', 'tab-historico', 'tab-dashboard'].forEach(id =>
        document.getElementById(id).classList.toggle('hidden', !dono));
    document.getElementById('btn-nova-mesa').classList.toggle('hidden', !dono);
    document.getElementById('secao-fechamento').classList.toggle('hidden', !dono);
    document.getElementById('btn-fechar-conta').classList.toggle('hidden', !dono);
    document.getElementById('aviso-fechamento-garcom').classList.toggle('hidden', dono);
    if (!dono && abaAtual !== 'mesas') abaAtual = 'mesas';
}

async function entrar() {
    if (!sb) {
        mostrarLogin('Não foi possível carregar o sistema. Confira a internet e recarregue a página.');
        return;
    }
    const email = document.getElementById('login-email').value.trim();
    const senha = document.getElementById('login-senha').value;
    if (!email || !senha) {
        mostrarLogin('Informe e-mail e senha.');
        return;
    }
    const btn = document.getElementById('login-btn');
    btn.disabled = true;
    btn.textContent = 'Entrando...';
    try {
        const { error } = await sb.auth.signInWithPassword({ email, password: senha });
        if (error) throw error;
        // onAuthStateChange cuida do resto
    } catch (e) {
        mostrarLogin(traduzirErro(e));
    } finally {
        btn.disabled = false;
        btn.textContent = 'Entrar';
    }
}

async function sair() {
    cancelarRealtime();
    if (sb) await sb.auth.signOut().catch(() => {});
    usuario = null;
    perfil = null;
    mesaAtualIndex = null;
    document.getElementById('modal-mesa').classList.add('hidden');
    document.getElementById('modal-senha').classList.add('hidden');
    mostrarLogin();
}

// ===== Trocar senha (dono e garçom) =====
// Donos/garçons recebem senha temporária e trocam aqui pela própria.
function validarNovaSenha(nova, confirma) {
    if (!nova || nova.length < 8) return 'A nova senha precisa ter pelo menos 8 caracteres.';
    if (nova !== confirma) return 'A confirmação não bate com a nova senha. Digite as duas iguais.';
    return null;
}

function mostrarFeedbackSenha(mensagem, sucesso = false) {
    const feedback = document.getElementById('senha-feedback');
    feedback.textContent = mensagem;
    feedback.className = `senha-feedback ${sucesso ? 'senha-sucesso' : 'senha-erro'}`;
}

function abrirModalSenha() {
    if (!usuario) return;
    document.getElementById('senha-nova').value = '';
    document.getElementById('senha-confirma').value = '';
    document.getElementById('senha-feedback').className = 'senha-feedback hidden';
    document.getElementById('modal-senha').classList.remove('hidden');
    document.getElementById('senha-nova').focus();
}

function fecharModalSenha() {
    document.getElementById('modal-senha').classList.add('hidden');
    document.getElementById('senha-nova').value = '';
    document.getElementById('senha-confirma').value = '';
}

async function trocarSenha() {
    if (!sb || !usuario) return;
    const nova = document.getElementById('senha-nova').value;
    const confirma = document.getElementById('senha-confirma').value;
    const erroValidacao = validarNovaSenha(nova, confirma);
    if (erroValidacao) {
        mostrarFeedbackSenha(erroValidacao);
        return;
    }
    const btn = document.getElementById('senha-salvar-btn');
    btn.disabled = true;
    btn.textContent = 'Salvando...';
    try {
        const { error } = await sb.auth.updateUser({ password: nova });
        if (error) throw error;
        document.getElementById('senha-nova').value = '';
        document.getElementById('senha-confirma').value = '';
        mostrarFeedbackSenha('✅ Senha trocada com sucesso. Use a nova senha no próximo login.', true);
    } catch (e) {
        mostrarFeedbackSenha(traduzirErro(e));
    } finally {
        btn.disabled = false;
        btn.textContent = 'Salvar nova senha';
    }
}

async function aoMudarSessao(session) {
    if (!session || !session.user) {
        usuario = null;
        perfil = null;
        cancelarRealtime();
        mostrarLogin();
        return;
    }
    usuario = { id: session.user.id, email: session.user.email || '' };
    try {
        const { data, error } = await sb.from('perfis')
            .select('nome, papel, ativo').eq('id', usuario.id).single();
        if (error) throw error;
        if (!data || !data.ativo) {
            await sb.auth.signOut().catch(() => {});
            mostrarLogin('Seu acesso está desativado. Fale com um dos donos.');
            return;
        }
        perfil = data;
        document.getElementById('view-login').classList.add('hidden');
        document.getElementById('app').classList.remove('hidden');
        document.getElementById('nav-principal').classList.remove('hidden');
        aplicarPapelNaTela();
        mudarAba(ehDono() ? abaAtual : 'mesas');
        await carregarDados();
        renderMesas();
        if (abaAtual === 'inventario' && ehDono()) renderInventario();
        if (abaAtual === 'historico' && ehDono()) renderHistorico();
        if (abaAtual === 'dashboard' && ehDono()) renderDashboard();
        assinarRealtime();
    } catch (e) {
        mostrarLogin(traduzirErro(e));
    }
}

// ===== Navegação =====
function mudarAba(aba) {
    if (!ehDono() && aba !== 'mesas') aba = 'mesas';
    abaAtual = aba;
    ['mesas', 'inventario', 'historico', 'dashboard'].forEach(nome => {
        document.getElementById('view-' + nome).classList.toggle('hidden', aba !== nome);
        document.getElementById('tab-' + nome).classList.toggle('active', aba === nome);
    });
    if (aba === 'mesas') renderMesas();
    if (aba === 'inventario') renderInventario();
    if (aba === 'historico') renderHistorico();
    if (aba === 'dashboard') renderDashboard();
}

// ===== Mesas e comanda =====
// Resumo da mesa com promoção aplicada por grupo (produto+tipo+preço).
function resumoMesa(mesa) {
    let bruto = 0, total = 0, economia = 0;
    mesa.itens.forEach(item => {
        const calc = totalGrupoComPromo(item.qtd, item.preco, item.tipo, produtoPorId(item.id));
        bruto += calc.bruto;
        total += calc.total;
        economia += calc.economia;
    });
    return {
        bruto: arredondarCentavos(bruto),
        total: arredondarCentavos(total),
        economia: arredondarCentavos(economia)
    };
}

function totalMesa(mesa) {
    return resumoMesa(mesa).total;
}

function renderMesas() {
    const container = document.getElementById('mesas-container');
    if (!container) return;
    container.innerHTML = '';

    mesas.forEach((mesa, index) => {
        const total = totalMesa(mesa);
        const ocupada = mesa.cliente.trim() !== '' || mesa.itens.length > 0;
        const qtdItens = mesa.itens.reduce((acc, item) => acc + item.qtd, 0);

        const card = document.createElement('div');
        card.className = `mesa-card ${ocupada ? 'ocupada' : ''}`;
        card.onclick = () => abrirModalMesa(index);
        card.innerHTML = `
            <h3>Mesa ${mesa.numero}</h3>
            <p>${escaparHtml(mesa.cliente) || (ocupada ? 'Sem nome' : 'Livre')}</p>
            ${qtdItens > 0 ? `<p>${qtdItens} ${qtdItens === 1 ? 'item' : 'itens'}</p>` : ''}
            <div class="total">${formatarMoeda(total)}</div>
        `;
        container.appendChild(card);
    });
}

async function adicionarMesa() {
    if (!ehDono()) return;
    const proximoNumero = mesas.length > 0 ? Math.max(...mesas.map(m => m.numero)) + 1 : 1;
    try {
        const { error } = await sb.from('mesas').insert({ numero: proximoNumero });
        if (error) throw error;
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

function tipoPedidoAtual() {
    return document.getElementById('pedido-tipo')?.value === 'atacado' ? 'atacado' : 'varejo';
}

// Bloqueado p/ lançar: esgotado ou sem preço no tipo escolhido.
// O botão continua tocável (aria-disabled) só para explicar o motivo.
function produtoBloqueado(prod, tipo) {
    if (!prod || semPrecoNoTipo(prod, tipo)) return true;
    // Atacado e fardo fechado: precisa ter o fardo inteiro em estoque.
    return tipo === 'atacado' ? prod.qtd < prod.unFardo : prod.qtd <= 0;
}

function selecionarProduto(id) {
    const prod = produtoPorId(id);
    if (!prod) return;
    const tipo = tipoPedidoAtual();
    if (prod.qtd <= 0) {
        alert(`"${prod.nome}" está esgotado no estoque.`);
        return;
    }
    if (tipo === 'atacado' && prod.qtd < prod.unFardo) {
        alert(`"${prod.nome}" no atacado é fardo fechado de ${prod.unFardo} un, mas só há ${prod.qtd} un em estoque.`);
        return;
    }
    if (semPrecoNoTipo(prod, tipo)) {
        alert(mensagemSemPreco(prod, tipo));
        return;
    }
    document.getElementById('select-produto').value = id;
    preencherSelectProdutos();
}

// Aviso + botão Adicionar conforme o produto selecionado e o tipo.
function atualizarEstadoAdicionar() {
    const aviso = document.getElementById('aviso-produto-sem-preco');
    const btn = document.getElementById('btn-adicionar-item');
    if (!aviso || !btn) return;
    const prod = produtoPorId(document.getElementById('select-produto')?.value);
    const tipo = tipoPedidoAtual();
    if (prod && semPrecoNoTipo(prod, tipo)) {
        aviso.textContent = mensagemSemPreco(prod, tipo);
        aviso.classList.remove('hidden');
        btn.disabled = true;
    } else {
        aviso.classList.add('hidden');
        btn.disabled = false;
    }
}

// Seletor visual com foto (o <select> oculto guarda o id escolhido).
function preencherSelectProdutos() {
    const select = document.getElementById('select-produto');
    if (!select) return;
    const tipo = tipoPedidoAtual();
    const selecionado = select.value;
    select.innerHTML = estoque.length === 0
        ? '<option value="">Nenhum produto cadastrado</option>'
        : estoque.map(p =>
            `<option value="${p.id}" ${produtoBloqueado(p, tipo) ? 'disabled' : ''}>${escaparHtml(p.nome)}</option>`
        ).join('');
    if (selecionado && estoque.some(p => p.id === selecionado)) select.value = selecionado;

    const seletor = document.getElementById('produto-seletor');
    if (!seletor) return;
    const busca = (document.getElementById('produto-busca')?.value || '').trim().toLowerCase();
    const visiveis = estoque.filter(p => p.nome.toLowerCase().includes(busca));
    seletor.innerHTML = visiveis.length === 0
        ? '<p class="seletor-vazio">Nenhum produto encontrado.</p>'
        : visiveis.map(p => {
            const bloqueado = produtoBloqueado(p, tipo);
            const semPreco = semPrecoNoTipo(p, tipo);
            return `
            <button type="button" role="option" aria-selected="${select.value === p.id}"
                aria-disabled="${bloqueado}"
                class="produto-opcao ${select.value === p.id ? 'selecionado' : ''} ${bloqueado ? 'bloqueado' : ''} ${semPreco ? 'sem-preco' : ''}"
                onclick="selecionarProduto('${p.id}')">
                ${htmlFotoProduto(p, 'produto-foto item-foto')}
                <span class="produto-opcao-info">
                    <strong>${escaparHtml(p.nome)}</strong>${seloPromo(p)}${seloSemPreco(p, tipo)}<br>
                    <small>Varejo ${formatarMoeda(p.preco)} • Atacado/fardo (${p.unFardo} un) ${formatarMoeda(p.precoAtacado)} • Disp: ${p.qtd} un${p.qtd <= 0 ? ' — ESGOTADO' : ''}</small>
                    ${semPreco ? `<br><small class="texto-sem-preco">⚠️ Sem preço ${tipo === 'atacado' && !semPrecoVarejo(p) ? 'de atacado' : 'de varejo'} — cadastre o preço do produto para lançar.</small>` : ''}
                </span>
            </button>`;
        }).join('');
    atualizarEstadoAdicionar();
}

function abrirModalMesa(index) {
    mesaAtualIndex = index;
    const mesa = mesas[index];
    document.getElementById('modal-titulo').innerText = `Mesa ${mesa.numero}`;
    document.getElementById('mesa-cliente').value = mesa.cliente;
    preencherSelectProdutos();
    renderItensMesa();
    document.getElementById('modal-mesa').classList.remove('hidden');
}

function fecharModal() {
    document.getElementById('modal-mesa').classList.add('hidden');
    mesaAtualIndex = null;
    renderMesas();
}

function atualizarCliente() {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    const nome = document.getElementById('mesa-cliente').value.trim();
    mesa.cliente = nome;
    clearTimeout(clienteTimer);
    clienteTimer = setTimeout(async () => {
        try {
            const { error } = await sb.rpc('definir_cliente_mesa',
                { p_mesa_id: mesa.id, p_cliente: nome });
            if (error) throw error;
            renderMesas();
        } catch (e) {
            mostrarErro(e);
        }
    }, 600);
}

async function adicionarItemMesa() {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    const prodId = document.getElementById('select-produto').value;
    const tipo = document.getElementById('pedido-tipo').value === 'atacado' ? 'atacado' : 'varejo';
    const qtd = Number(document.getElementById('pedido-qtd').value);
    if (!prodId || !Number.isInteger(qtd) || qtd < 1) {
        alert('Informe uma quantidade válida (número inteiro a partir de 1).');
        return;
    }
    const prodSelecionado = produtoPorId(prodId);
    if (prodSelecionado && semPrecoNoTipo(prodSelecionado, tipo)) {
        alert(mensagemSemPreco(prodSelecionado, tipo));
        atualizarEstadoAdicionar();
        return;
    }
    try {
        const { error } = await sb.rpc('adicionar_item', {
            p_mesa_id: mesa.id, p_produto_id: prodId, p_qtd: qtd, p_tipo: tipo
        });
        if (error) throw error;
        document.getElementById('pedido-qtd').value = '1';
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

// Só dono: "+" lança mais 1 via RPC; "−" cancela a última linha lançada
// (devolve ao estoque e fica na auditoria). Linha com qtd > 1 cancela inteira.
async function alterarQtdItemMesa(itemIndex, delta) {
    if (mesaAtualIndex === null || !ehDono()) return;
    const mesa = mesas[mesaAtualIndex];
    const item = mesa.itens[itemIndex];
    if (!item) return;
    try {
        if (delta > 0) {
            const { error } = await sb.rpc('adicionar_item', {
                p_mesa_id: mesa.id, p_produto_id: item.id, p_qtd: 1, p_tipo: item.tipo
            });
            if (error) throw error;
        } else {
            const linha = item.linhas[item.linhas.length - 1];
            if (linha.qtd > 1 && !confirm(
                `Cancelar a linha inteira de ${linha.qtd}x ${item.nome}? O estoque volta e fica registrado.`)) {
                return;
            }
            const { error } = await sb.rpc('cancelar_item', { p_item_id: linha.rowId });
            if (error) throw error;
        }
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

function renderItensMesa() {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    const lista = document.getElementById('mesa-itens-lista');
    lista.innerHTML = '';

    if (mesa.itens.length === 0) {
        lista.innerHTML = '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum item consumido.</p>';
    }

    mesa.itens.forEach((item, index) => {
        const prod = produtoPorId(item.id);
        const calc = totalGrupoComPromo(item.qtd, item.preco, item.tipo, prod);
        const subtotalHtml = calc.economia > 0
            ? `<s>${formatarMoeda(calc.bruto)}</s> <strong class="text-primary">${formatarMoeda(calc.total)}</strong>`
            : formatarMoeda(calc.total);
        const controles = ehDono() ? `
                <div class="qty-controls">
                    <button class="btn btn-danger btn-sm" title="Cancelar última linha lançada" onclick="alterarQtdItemMesa(${index}, -1)">-</button>
                    <span>${item.qtd}</span>
                    <button class="btn btn-success btn-sm" onclick="alterarQtdItemMesa(${index}, 1)">+</button>
                </div>` : `<div class="qty-controls"><span>${item.qtd} un</span></div>`;
        lista.innerHTML += `
            <div class="item-row">
                <div class="item-com-foto">
                    ${htmlFotoProduto(prod, 'produto-foto item-foto')}
                    <div>
                        <strong>${escaparHtml(item.nome)}</strong>
                        <span class="badge ${item.tipo === 'atacado' ? 'badge-warning' : 'badge-neutra'}">${item.tipo === 'atacado' ? 'ATACADO (FARDO)' : 'VAREJO'}</span>${item.tipo === 'varejo' ? seloPromo(prod) : ''}<br>
                        <small style="color: var(--text-muted);">${formatarMoeda(item.preco)} ${item.tipo === 'atacado' ? 'fardo' : 'un.'} | Sub: ${subtotalHtml}</small>
                    </div>
                </div>
                ${controles}
            </div>
        `;
    });

    const resumo = resumoMesa(mesa);
    const resumoPromo = document.getElementById('mesa-resumo-promo');
    if (resumoPromo) {
        resumoPromo.innerHTML = resumo.economia > 0 ? `
            <div class="resumo-row"><span>Subtotal</span><span>${formatarMoeda(resumo.bruto)}</span></div>
            <div class="resumo-row promo-economia"><span>Promoção</span><span>−${formatarMoeda(resumo.economia)}</span></div>
            <div class="resumo-row total-row"><span>Total com promoção</span><span>${formatarMoeda(resumo.total)}</span></div>` : '';
    }

    renderResumoFechamento();
}

// ===== Fechamento da conta (só dono) =====
function calcularFechamento() {
    const mesa = mesas[mesaAtualIndex];
    const { bruto, economia, total: subtotal } = resumoMesa(mesa); // subtotal já com promoção, igual ao servidor
    const taxa = document.getElementById('fechar-taxa').checked ? subtotal * 0.10 : 0;
    const descontoTexto = document.getElementById('fechar-desconto').value.trim();
    const desconto = descontoTexto === '' ? 0 : parseMoeda(descontoTexto);
    const total = Number.isNaN(desconto) ? subtotal + taxa : Math.max(0, subtotal + taxa - desconto);
    return { bruto, economia, subtotal, taxa, desconto, total };
}

function renderResumoFechamento() {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    if (!ehDono()) {
        document.getElementById('mesa-total').innerText = formatarMoeda(totalMesa(mesa));
        return;
    }
    const { bruto, economia, subtotal, taxa, desconto, total } = calcularFechamento();
    const linhas = economia > 0
        ? [`<div class="resumo-row"><span>Subtotal</span><span>${formatarMoeda(bruto)}</span></div>`,
           `<div class="resumo-row promo-economia"><span>Promoção</span><span>−${formatarMoeda(economia)}</span></div>`,
           `<div class="resumo-row"><span>Subtotal com promoção</span><span>${formatarMoeda(subtotal)}</span></div>`]
        : [`<div class="resumo-row"><span>Subtotal</span><span>${formatarMoeda(subtotal)}</span></div>`];
    if (taxa > 0) linhas.push(`<div class="resumo-row"><span>Taxa de serviço (10%)</span><span>${formatarMoeda(taxa)}</span></div>`);
    if (!Number.isNaN(desconto) && desconto > 0) linhas.push(`<div class="resumo-row"><span>Desconto</span><span>- ${formatarMoeda(desconto)}</span></div>`);
    if (Number.isNaN(desconto)) linhas.push('<div class="resumo-row text-danger"><span>Desconto inválido</span><span>—</span></div>');
    document.getElementById('fechar-resumo').innerHTML = linhas.join('');
    document.getElementById('mesa-total').innerText = formatarMoeda(total);
}

async function fecharConta() {
    if (mesaAtualIndex === null || !ehDono()) return;
    const mesa = mesas[mesaAtualIndex];
    if (mesa.itens.length === 0) {
        alert('Esta mesa não tem consumo para fechar.');
        return;
    }

    const { bruto, economia, subtotal, taxa, desconto, total } = calcularFechamento();
    if (Number.isNaN(desconto) || desconto < 0 || desconto > subtotal + taxa) {
        alert('Desconto inválido: confira o valor (não pode passar do total da conta).');
        return;
    }
    const pagamento = document.getElementById('fechar-pagamento').value;

    const resumo = [
        `Fechar a conta da Mesa ${mesa.numero}${mesa.cliente ? ' (' + mesa.cliente + ')' : ''}?`,
        `Subtotal: ${formatarMoeda(bruto)}`,
        economia > 0 ? `Promoção: −${formatarMoeda(economia)}` : null,
        economia > 0 ? `Subtotal com promoção: ${formatarMoeda(subtotal)}` : null,
        taxa > 0 ? `Taxa de serviço: ${formatarMoeda(taxa)}` : null,
        desconto > 0 ? `Desconto: - ${formatarMoeda(desconto)}` : null,
        `Total: ${formatarMoeda(total)}`,
        `Pagamento: ${pagamento}`
    ].filter(Boolean).join('\n');

    if (!confirm(resumo)) return;

    try {
        const { error } = await sb.rpc('fechar_conta', {
            p_mesa_id: mesa.id,
            p_taxa: document.getElementById('fechar-taxa').checked,
            p_desconto: desconto,
            p_pagamento: pagamento
        });
        if (error) throw error;
        document.getElementById('fechar-taxa').checked = false;
        document.getElementById('fechar-desconto').value = '';
        fecharModal();
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

// ===== Caixa: resumos, filtro, vendas, despesas, movimentos, fechamento =====
function linhasResumo(rotulo, resumo) {
    return `
        <div class="resumo-row total-row"><span>${rotulo} (${resumo.vendas} ${resumo.vendas === 1 ? 'conta' : 'contas'})</span><span>${formatarMoeda(resumo.receita)}</span></div>
        <div class="resumo-row"><span>Custo dos produtos vendidos</span><span>- ${formatarMoeda(resumo.custo)}</span></div>
        <div class="resumo-row"><span>Lucro bruto</span><span>${formatarMoeda(resumo.bruto)}</span></div>
        <div class="resumo-row"><span>Despesas</span><span>- ${formatarMoeda(resumo.despesas)}</span></div>
        <div class="resumo-row total-row"><span>Lucro líquido</span><span class="${resumo.liquido < 0 ? 'text-danger' : 'text-primary'}">${formatarMoeda(resumo.liquido)}</span></div>
    `;
}

function filtroAtual() {
    return {
        inicio: document.getElementById('filtro-inicio')?.value || '',
        fim: document.getElementById('filtro-fim')?.value || ''
    };
}

function limparFiltroData() {
    document.getElementById('filtro-inicio').value = '';
    document.getElementById('filtro-fim').value = '';
    renderHistorico();
}

function garantirDatasPadrao() {
    ['despesa-data', 'movimento-data', 'fechamento-data'].forEach(id => {
        const campo = document.getElementById(id);
        if (campo && !campo.value) campo.value = hojeChave();
    });
}

function renderHistorico() {
    if (!ehDono()) return;
    garantirDatasPadrao();
    const hoje = periodoHoje();
    const semana = periodoSemana();
    const mes = periodoMes();
    document.getElementById('caixa-resumo').innerHTML =
        linhasResumo('Hoje', resumoPeriodo(hoje.inicio, hoje.fim)) +
        linhasResumo('Semana (seg a dom)', resumoPeriodo(semana.inicio, semana.fim)) +
        linhasResumo('Mês', resumoPeriodo(mes.inicio, mes.fim));

    const { inicio, fim } = filtroAtual();
    document.getElementById('filtro-resumo').innerHTML = (inicio || fim)
        ? linhasResumo(`Período filtrado${inicio ? ' de ' + formatarDataChave(inicio) : ''}${fim ? ' até ' + formatarDataChave(fim) : ''}`,
            resumoPeriodo(inicio, fim))
        : '';

    const vendas = historico.filter(v => dentroDoPeriodo(chaveData(v.data), inicio, fim));
    const lista = document.getElementById('historico-lista');
    lista.innerHTML = vendas.length === 0
        ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhuma conta fechada no período.</p>'
        : vendas.map(v => {
            const quando = new Date(v.data).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
            const itens = (v.itens || []).map(i =>
                `${i.qtd}x ${escaparHtml(i.nome)}${i.tipo === 'atacado' ? ' (atacado)' : ''} (${formatarMoeda(numero(i.preco) * inteiro(i.qtd))})`).join('<br>');
            return `
                <details class="item-row historico-item">
                    <summary>
                        <strong>Mesa ${v.mesa}${v.cliente ? ' — ' + escaparHtml(v.cliente) : ''}</strong>
                        <span>${quando} • ${escaparHtml(v.pagamento)} • <strong class="text-primary">${formatarMoeda(v.total)}</strong></span>
                    </summary>
                    <div class="historico-detalhe">
                        ${itens}<br>
                        <small>Subtotal ${formatarMoeda(v.subtotal)}${numero(v.taxa) > 0 ? ' • Taxa ' + formatarMoeda(v.taxa) : ''}${numero(v.desconto) > 0 ? ' • Desconto -' + formatarMoeda(v.desconto) : ''} • Custo ${formatarMoeda(custoVenda(v))}</small>
                    </div>
                </details>
            `;
        }).join('');

    renderDespesas();
    renderMovimentos();
    renderFechamentoPreview();
    renderFechamentos();
}

// --- Despesas ---
async function salvarDespesa() {
    if (!ehDono()) return;
    const data = document.getElementById('despesa-data').value;
    const categoria = document.getElementById('despesa-categoria').value;
    const descricao = document.getElementById('despesa-descricao').value.trim();
    const valor = parseMoeda(document.getElementById('despesa-valor').value);
    if (!data) { alert('Informe a data da despesa.'); return; }
    if (!descricao) { alert('Informe a descrição da despesa.'); return; }
    if (Number.isNaN(valor) || valor <= 0) { alert('Valor inválido. Use por exemplo 350,00.'); return; }

    try {
        const { error } = await sb.from('despesas').insert({
            data, categoria, descricao, valor, criado_por: usuario.id
        });
        if (error) throw error;
        document.getElementById('despesa-descricao').value = '';
        document.getElementById('despesa-valor').value = '';
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

async function excluirDespesa(id) {
    if (!ehDono() || !confirm('Excluir esta despesa?')) return;
    try {
        const { error } = await sb.from('despesas').delete().eq('id', id);
        if (error) throw error;
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

function renderDespesas() {
    const { inicio, fim } = filtroAtual();
    const visiveis = despesas.filter(d => dentroDoPeriodo(d.data, inicio, fim));
    const lista = document.getElementById('despesas-lista');
    if (!lista) return;
    const total = visiveis.reduce((acc, d) => acc + numero(d.valor), 0);
    lista.innerHTML = visiveis.length === 0
        ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhuma despesa no período.</p>'
        : `<div class="resumo-row total-row"><span>Total de despesas</span><span>${formatarMoeda(total)}</span></div>` +
            visiveis.map(d => `
                <div class="item-row">
                    <div>
                        <strong>${escaparHtml(d.descricao)}</strong><br>
                        <small style="color: var(--text-muted);">${formatarDataChave(d.data)} • ${escaparHtml(d.categoria)}</small>
                    </div>
                    <div class="qty-controls">
                        <strong class="text-danger">- ${formatarMoeda(d.valor)}</strong>
                        <button class="btn btn-danger btn-sm" onclick="excluirDespesa('${d.id}')">Excluir</button>
                    </div>
                </div>
            `).join('');
}

// --- Entrada/saída manual ---
const TIPOS_ENTRADA = ['Suprimento', 'Outra entrada'];
function ehEntrada(movimento) { return TIPOS_ENTRADA.includes(movimento.tipo); }

async function salvarMovimento() {
    if (!ehDono()) return;
    const data = document.getElementById('movimento-data').value;
    const tipoRotulo = document.getElementById('movimento-tipo').value;
    const descricao = document.getElementById('movimento-descricao').value.trim();
    const valor = parseMoeda(document.getElementById('movimento-valor').value);
    if (!data) { alert('Informe a data do lançamento.'); return; }
    if (!descricao) { alert('Informe a descrição do lançamento.'); return; }
    if (Number.isNaN(valor) || valor <= 0) { alert('Valor inválido. Use por exemplo 100,00.'); return; }

    try {
        const { error } = await sb.from('caixa_movimentos').insert({
            data, tipo: TIPOS_MOVIMENTO[tipoRotulo], descricao, valor,
            criado_por: usuario.id
        });
        if (error) throw error;
        document.getElementById('movimento-descricao').value = '';
        document.getElementById('movimento-valor').value = '';
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

async function excluirMovimento(id) {
    if (!ehDono() || !confirm('Excluir este lançamento de caixa?')) return;
    try {
        const { error } = await sb.from('caixa_movimentos').delete().eq('id', id);
        if (error) throw error;
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

function renderMovimentos() {
    const { inicio, fim } = filtroAtual();
    const visiveis = movimentos.filter(m => dentroDoPeriodo(m.data, inicio, fim));
    const lista = document.getElementById('movimentos-lista');
    if (!lista) return;
    const entradas = visiveis.filter(ehEntrada).reduce((acc, m) => acc + numero(m.valor), 0);
    const saidas = visiveis.filter(m => !ehEntrada(m)).reduce((acc, m) => acc + numero(m.valor), 0);
    lista.innerHTML = visiveis.length === 0
        ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum lançamento manual no período.</p>'
        : `<div class="resumo-row"><span>Entradas manuais</span><span>${formatarMoeda(entradas)}</span></div>
           <div class="resumo-row"><span>Saídas manuais</span><span>- ${formatarMoeda(saidas)}</span></div>` +
            visiveis.map(m => `
                <div class="item-row">
                    <div>
                        <strong>${escaparHtml(m.descricao)}</strong><br>
                        <small style="color: var(--text-muted);">${formatarDataChave(m.data)} • ${escaparHtml(m.tipo)}</small>
                    </div>
                    <div class="qty-controls">
                        <strong class="${ehEntrada(m) ? 'text-primary' : 'text-danger'}">${ehEntrada(m) ? '+' : '-'} ${formatarMoeda(m.valor)}</strong>
                        <button class="btn btn-danger btn-sm" onclick="excluirMovimento('${m.id}')">Excluir</button>
                    </div>
                </div>
            `).join('');
}

// --- Fechamento diário ---
function calcularFechamentoDia(dataChave) {
    const vendasDia = historico.filter(v => chaveData(v.data) === dataChave);
    const porPagamento = {};
    vendasDia.forEach(v => { porPagamento[v.pagamento] = (porPagamento[v.pagamento] || 0) + numero(v.total); });
    const movimentosDia = movimentos.filter(m => m.data === dataChave);
    const entradas = movimentosDia.filter(ehEntrada).reduce((acc, m) => acc + numero(m.valor), 0);
    const saidas = movimentosDia.filter(m => !ehEntrada(m)).reduce((acc, m) => acc + numero(m.valor), 0);
    const totalDespesas = despesas.filter(d => d.data === dataChave)
        .reduce((acc, d) => acc + numero(d.valor), 0);
    return {
        data: dataChave,
        vendas: vendasDia.length,
        totalVendas: vendasDia.reduce((acc, v) => acc + numero(v.total), 0),
        porPagamento,
        entradas,
        saidas,
        despesas: totalDespesas,
        esperadoDinheiro: numero(porPagamento['Dinheiro']) + entradas - saidas
    };
}

function renderFechamentoPreview() {
    const preview = document.getElementById('fechamento-preview');
    if (!preview || !ehDono()) return;
    garantirDatasPadrao();
    const dataChave = document.getElementById('fechamento-data').value || hojeChave();
    const calc = calcularFechamentoDia(dataChave);
    const contadoTexto = document.getElementById('fechamento-contado').value.trim();
    const contado = contadoTexto === '' ? null : parseMoeda(contadoTexto);

    const linhas = [
        `<div class="resumo-row total-row"><span>Vendas do dia (${calc.vendas} ${calc.vendas === 1 ? 'conta' : 'contas'})</span><span>${formatarMoeda(calc.totalVendas)}</span></div>`,
        ...Object.entries(calc.porPagamento).map(([forma, valor]) =>
            `<div class="resumo-row"><span>${escaparHtml(forma)}</span><span>${formatarMoeda(valor)}</span></div>`),
        `<div class="resumo-row"><span>Entradas manuais</span><span>+ ${formatarMoeda(calc.entradas)}</span></div>`,
        `<div class="resumo-row"><span>Saídas manuais</span><span>- ${formatarMoeda(calc.saidas)}</span></div>`,
        `<div class="resumo-row"><span>Despesas do dia</span><span>- ${formatarMoeda(calc.despesas)}</span></div>`,
        `<div class="resumo-row total-row"><span>Esperado em dinheiro</span><span>${formatarMoeda(calc.esperadoDinheiro)}</span></div>`
    ];
    if (contado !== null && !Number.isNaN(contado)) {
        const diferenca = contado - calc.esperadoDinheiro;
        linhas.push(`<div class="resumo-row"><span>Diferença (contado − esperado)</span><span class="${diferenca < 0 ? 'text-danger' : 'text-primary'}">${formatarMoeda(diferenca)}</span></div>`);
    } else if (contadoTexto !== '') {
        linhas.push('<div class="resumo-row text-danger"><span>Valor contado inválido</span><span>—</span></div>');
    }
    preview.innerHTML = linhas.join('');
}

async function fecharDia() {
    if (!ehDono()) return;
    garantirDatasPadrao();
    const dataChave = document.getElementById('fechamento-data').value || hojeChave();
    const contado = parseMoeda(document.getElementById('fechamento-contado').value);
    if (Number.isNaN(contado) || contado < 0) {
        alert('Informe o dinheiro contado (pode ser 0,00).');
        return;
    }
    if (fechamentos.some(f => f.data === dataChave) &&
        !confirm(`Já existe fechamento de ${formatarDataChave(dataChave)}. Substituir pelo novo?`)) {
        return;
    }
    try {
        const { error } = await sb.rpc('fechar_dia', { p_data: dataChave, p_contado: contado });
        if (error) throw error;
        await atualizarTela();
        const fechamento = fechamentos.find(f => f.data === dataChave);
        alert(`Dia ${formatarDataChave(dataChave)} fechado. Diferença: ${formatarMoeda(fechamento ? fechamento.diferenca : 0)}.`);
    } catch (e) {
        mostrarErro(e);
    }
}

function renderFechamentos() {
    const lista = document.getElementById('fechamentos-lista');
    if (!lista) return;
    lista.innerHTML = fechamentos.length === 0
        ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum fechamento gravado ainda.</p>'
        : fechamentos.map(f => {
            const calc = calcularFechamentoDia(f.data);
            const pagamentos = Object.entries(f.porPagamento || {})
                .map(([forma, valor]) => `${escaparHtml(forma)} ${formatarMoeda(valor)}`).join(' • ');
            const foto = (f.estoqueFoto || [])
                .map(p => `${escaparHtml(p.nome)}: ${p.qtd} un`).join('<br>');
            return `
                <details class="item-row historico-item">
                    <summary>
                        <strong>${formatarDataChave(f.data)}</strong>
                        <span>Vendas ${formatarMoeda(calc.totalVendas)} • Diferença <strong class="${numero(f.diferenca) < 0 ? 'text-danger' : 'text-primary'}">${formatarMoeda(f.diferenca)}</strong></span>
                    </summary>
                    <div class="historico-detalhe">
                        ${pagamentos ? pagamentos + '<br>' : ''}
                        Entradas ${formatarMoeda(calc.entradas)} • Saídas ${formatarMoeda(calc.saidas)} • Despesas ${formatarMoeda(calc.despesas)}<br>
                        Esperado em dinheiro ${formatarMoeda(f.esperadoDinheiro)} • Contado ${formatarMoeda(f.contado)}<br>
                        <small>Estoque no fechamento:<br>${foto || '—'}</small>
                    </div>
                </details>
            `;
        }).join('');
}

// ===== Dashboard e tabela mensal =====
function dadosTabelaMensal() {
    const agora = new Date();
    const linhas = [];
    for (let i = 11; i >= 0; i--) {
        const referencia = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
        const periodo = periodoMes(referencia);
        linhas.push({
            rotulo: referencia.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }),
            ...resumoPeriodo(periodo.inicio, periodo.fim)
        });
    }
    return linhas;
}

function topProdutosDoMes() {
    const periodo = periodoMes();
    const porProduto = {};
    historico
        .filter(v => dentroDoPeriodo(chaveData(v.data), periodo.inicio, periodo.fim))
        .forEach(v => (v.itens || []).forEach(item => {
            if (!porProduto[item.nome]) porProduto[item.nome] = { nome: item.nome, qtd: 0, receita: 0 };
            porProduto[item.nome].qtd += inteiro(item.qtd);
            porProduto[item.nome].receita += numero(item.preco) * inteiro(item.qtd);
        }));
    return Object.values(porProduto).sort((a, b) => b.qtd - a.qtd).slice(0, 5);
}

function cartaoPeriodo(rotulo, resumo) {
    return `
        <div class="dash-card">
            <h4>${rotulo}</h4>
            <div class="dash-valor">${formatarMoeda(resumo.receita)}</div>
            <small>receita • ${resumo.vendas} ${resumo.vendas === 1 ? 'conta' : 'contas'}</small>
            <div class="resumo-row"><span>Lucro líquido</span><strong class="${resumo.liquido < 0 ? 'text-danger' : 'text-primary'}">${formatarMoeda(resumo.liquido)}</strong></div>
            <div class="resumo-row"><span>Despesas</span><span>${formatarMoeda(resumo.despesas)}</span></div>
        </div>
    `;
}

function renderDashboard() {
    if (!ehDono()) return;
    const hoje = periodoHoje();
    const semana = periodoSemana();
    const mes = periodoMes();
    const mesasOcupadas = mesas.filter(m => m.cliente.trim() !== '' || m.itens.length > 0);
    const valorAberto = mesasOcupadas.reduce((acc, m) => acc + totalMesa(m), 0);
    const alertas = estoque.filter(emAlerta);
    const top = topProdutosDoMes();

    document.getElementById('dashboard-conteudo').innerHTML = `
        <div class="dash-grid">
            ${cartaoPeriodo('Hoje', resumoPeriodo(hoje.inicio, hoje.fim))}
            ${cartaoPeriodo('Semana', resumoPeriodo(semana.inicio, semana.fim))}
            ${cartaoPeriodo('Mês', resumoPeriodo(mes.inicio, mes.fim))}
            <div class="dash-card">
                <h4>Mesas abertas</h4>
                <div class="dash-valor">${mesasOcupadas.length}</div>
                <small>de ${mesas.length} mesas</small>
                <div class="resumo-row"><span>Valor em aberto</span><strong class="text-primary">${formatarMoeda(valorAberto)}</strong></div>
            </div>
        </div>
        <div class="card">
            <h3>⚠️ Alertas de estoque (${alertas.length})</h3>
            ${alertas.length === 0
                ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum produto abaixo do mínimo.</p>'
                : alertas.map(p => `
                    <div class="resumo-row">
                        <span>${escaparHtml(p.nome)}</span>
                        <strong class="${p.qtd <= 0 ? 'text-danger' : 'text-primary'}">${textoCaixas(p)} (mín. ${p.minimoCaixas} cx)</strong>
                    </div>`).join('')}
        </div>
        <div class="card">
            <h3>🏆 Top 5 produtos do mês</h3>
            ${top.length === 0
                ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhuma venda neste mês ainda.</p>'
                : top.map((p, i) => `
                    <div class="resumo-row">
                        <span>${i + 1}. ${escaparHtml(p.nome)}</span>
                        <span>${p.qtd} un • ${formatarMoeda(p.receita)}</span>
                    </div>`).join('')}
        </div>
    `;

    document.getElementById('tabela-mensal').innerHTML = `
        <table class="tabela">
            <thead><tr><th>Mês</th><th>Receita</th><th>Custo</th><th>Despesas</th><th>Líquido</th></tr></thead>
            <tbody>
                ${dadosTabelaMensal().map(l => `
                    <tr>
                        <td>${escaparHtml(l.rotulo)}</td>
                        <td>${formatarMoeda(l.receita)}</td>
                        <td>${formatarMoeda(l.custo)}</td>
                        <td>${formatarMoeda(l.despesas)}</td>
                        <td class="${l.liquido < 0 ? 'text-danger' : 'text-primary'}"><strong>${formatarMoeda(l.liquido)}</strong></td>
                    </tr>`).join('')}
            </tbody>
        </table>
    `;
}


// ===== Cópia de segurança (só dono) =====
// Exporta todas as tabelas visíveis ao dono em um JSON, paginando de
// 1.000 em 1.000 linhas para não truncar histórico grande. Não inclui
// senhas (ficam no Auth do Supabase, fora das tabelas).
const TABELAS_BACKUP = ['perfis', 'produtos', 'mesas', 'comanda_itens',
    'vendas', 'venda_itens', 'despesas', 'caixa_movimentos',
    'fechamentos', 'auditoria'];

async function baixarTabelaBackup(tabela) {
    const linhas = [];
    const pagina = 1000;
    for (let inicio = 0; ; inicio += pagina) {
        const { data, error } = await sb.from(tabela)
            .select('*').range(inicio, inicio + pagina - 1);
        if (error) throw error;
        linhas.push(...(data || []));
        if (!data || data.length < pagina) break;
    }
    return linhas;
}

async function baixarBackup() {
    if (!ehDono()) return;
    const botao = document.getElementById('btn-backup');
    const status = document.getElementById('backup-status');
    if (botao) botao.disabled = true;
    try {
        const tabelas = {};
        const contagens = {};
        for (const tabela of TABELAS_BACKUP) {
            if (status) status.textContent = `Copiando ${tabela}...`;
            tabelas[tabela] = await baixarTabelaBackup(tabela);
            contagens[tabela] = tabelas[tabela].length;
        }
        const agora = new Date();
        const backup = {
            app: 'Boteco do Bairro',
            gerado_em: agora.toISOString(),
            gerado_por: perfil ? perfil.nome : null,
            contagens,
            tabelas
        };
        const nome = `backup-boteco-do-bairro-${agora.toISOString().slice(0, 10)}.json`;
        const blob = new Blob([JSON.stringify(backup, null, 2)],
            { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = nome;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        const total = Object.values(contagens).reduce((a, b) => a + b, 0);
        if (status) {
            status.textContent = `✅ Cópia baixada (${nome}): ${total} registros no total. Guarde fora do celular.`;
        }
    } catch (e) {
        if (status) status.textContent = '⚠️ Não consegui gerar a cópia. Confira a internet e tente de novo.';
        mostrarErro(e);
    } finally {
        if (botao) botao.disabled = false;
    }
}

// ===== Estoque (só dono) =====
function renderInventario() {
    if (!ehDono()) return;
    const totalUnidades = estoque.reduce((acc, p) => acc + p.qtd, 0);
    const valorCusto = estoque.reduce((acc, p) => acc + p.custo * p.qtd, 0);
    const valorVarejo = estoque.reduce((acc, p) => acc + p.preco * p.qtd, 0);
    const alertas = estoque.filter(emAlerta).length;
    const semPreco = estoque.filter(semPrecoVarejo).length;
    const alertaSemPreco = document.getElementById('estoque-alerta-sem-preco');
    if (alertaSemPreco) {
        alertaSemPreco.innerHTML = semPreco > 0
            ? `⚠️ <strong>${semPreco} ${semPreco === 1 ? 'produto sem preço' : 'produtos sem preço'}</strong> — é preciso cadastrar o preço do produto (Editar) para poder lançar na comanda.`
            : '';
        alertaSemPreco.classList.toggle('hidden', semPreco === 0);
    }
    document.getElementById('estoque-totais').innerHTML = `
        <div class="resumo-row"><span>Produtos cadastrados</span><strong>${estoque.length}</strong></div>
        ${semPreco > 0 ? `<div class="resumo-row linha-sem-preco"><span>⚠️ Produtos sem preço</span><strong>${semPreco}</strong></div>` : ''}
        <div class="resumo-row"><span>Unidades em estoque</span><strong>${totalUnidades}</strong></div>
        <div class="resumo-row"><span>Valor em estoque (custo)</span><span>${formatarMoeda(valorCusto)}</span></div>
        <div class="resumo-row"><span>Valor em estoque (varejo)</span><span>${formatarMoeda(valorVarejo)}</span></div>
        <div class="resumo-row"><span>Produtos em alerta</span><strong class="${alertas > 0 ? 'text-danger' : ''}">${alertas}</strong></div>
    `;

    const busca = (document.getElementById('prod-busca')?.value || '').trim().toLowerCase();
    const lista = document.getElementById('inventario-lista');
    const visiveis = estoque.filter(p => p.nome.toLowerCase().includes(busca));

    if (visiveis.length === 0) {
        lista.innerHTML = '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum produto encontrado.</p>';
        return;
    }

    lista.innerHTML = visiveis.map(prod => {
        const alerta = prod.qtd <= 0
            ? '<span class="badge badge-danger">ESGOTADO</span>'
            : (emAlerta(prod) ? '<span class="badge badge-warning">ESTOQUE BAIXO</span>' : '');
        const margemVarejo = margem(prod.preco, prod.custo);
        const margemAtacado = margem(prod.precoAtacado, prod.custo * prod.unFardo);
        const semPreco = semPrecoVarejo(prod);
        return `
            <div class="item-row produto-row ${semPreco ? 'produto-sem-preco' : ''}">
                ${htmlFotoProduto(prod)}
                <div class="produto-info">
                    <strong>${escaparHtml(prod.nome)}</strong> ${alerta}${seloPromo(prod)}${semPreco ? ' <span class="badge badge-sem-preco">⚠️ SEM PREÇO — cadastre o preço do produto</span>' : ''}<br>
                    ${semPreco ? '<small class="texto-sem-preco">⚠️ Sem preço de varejo: este produto não pode ser lançado na comanda. Toque em Editar e cadastre o preço.</small><br>' : ''}
                    <small>Custo ${formatarMoeda(prod.custo)} • Varejo <span style="color: var(--primary);">${formatarMoeda(prod.preco)}</span> • Atacado/fardo (${prod.unFardo} un) ${formatarMoeda(prod.precoAtacado)}</small><br>
                    ${temPromo(prod) ? `<small class="promo-economia">Promoção no varejo: ${escaparHtml(textoPromo(prod))}</small><br>` : ''}
                    <small style="color: var(--text-muted);">Margem varejo ${formatarMoeda(margemVarejo.valor)} (${formatarPercentual(margemVarejo.percentual)}) • atacado ${formatarMoeda(margemAtacado.valor)} (${formatarPercentual(margemAtacado.percentual)})</small><br>
                    <small>Estoque: <strong>${textoCaixas(prod)}</strong> • mínimo ${prod.minimoCaixas} cx</small>
                </div>
                <div class="qty-controls">
                    <button class="btn btn-danger btn-sm" onclick="ajustarEstoque('${prod.id}', -1)">-1</button>
                    <button class="btn btn-primary btn-sm" onclick="ajustarEstoque('${prod.id}', 1)">+1</button>
                    <button class="btn btn-primary btn-sm" onclick="entradaFardo('${prod.id}')">+ Fardo</button>
                    <button class="btn btn-primary btn-sm" onclick="editarProduto('${prod.id}')">Editar</button>
                    <button class="btn btn-danger btn-sm" onclick="removerProduto('${prod.id}')">Excluir</button>
                </div>
            </div>
        `;
    }).join('');
}

function lerMoedaCampo(id, rotulo, obrigatorio = true) {
    const texto = document.getElementById(id).value.trim();
    if (texto === '') return obrigatorio ? NaN : null;
    const valor = parseMoeda(texto);
    if (Number.isNaN(valor) || valor < 0) {
        alert(`${rotulo} inválido. Use por exemplo 16,00.`);
        return NaN;
    }
    return valor;
}

async function salvarProduto() {
    if (!ehDono()) return;
    const nome = document.getElementById('prod-nome').value.trim();
    const custo = lerMoedaCampo('prod-custo', 'Custo', false) ?? 0;
    const preco = lerMoedaCampo('prod-preco', 'Preço varejo');
    const atacadoLido = lerMoedaCampo('prod-atacado', 'Preço atacado', false);
    const qtd = Number(document.getElementById('prod-qtd').value);
    const unFardo = Number(document.getElementById('prod-un-fardo').value);
    const minimoCaixas = Number(document.getElementById('prod-minimo-caixas').value);
    const fotoUrl = document.getElementById('prod-foto-url').value.trim() || null;
    const promoQtdTexto = document.getElementById('prod-promo-qtd').value.trim();
    const promoPrecoTexto = document.getElementById('prod-promo-preco').value.trim();
    const promoQtd = promoQtdTexto === '' ? null : Number(promoQtdTexto);
    const promoPreco = promoPrecoTexto === '' ? null : parseMoeda(promoPrecoTexto);

    if (!nome) { alert('Informe o nome do produto.'); return; }
    if (Number.isNaN(custo) || Number.isNaN(preco) || Number.isNaN(atacadoLido)) return;
    if (!Number.isInteger(qtd) || qtd < 0) { alert('Quantidade inválida: use um número inteiro a partir de 0.'); return; }
    if (!Number.isInteger(unFardo) || unFardo < 1) { alert('Unidades por fardo: use um número inteiro a partir de 1.'); return; }
    if (!Number.isInteger(minimoCaixas) || minimoCaixas < 0) { alert('Estoque mínimo em caixas: use um número inteiro a partir de 0.'); return; }
    if (fotoUrl && !/^(https?:\/\/|\/|\.\/)/i.test(fotoUrl)) {
        alert('Foto inválida: informe uma URL começando com http:// ou https:// (ou deixe vazio).');
        return;
    }
    if ((promoQtd === null) !== (promoPreco === null)) {
        alert('Promoção incompleta: informe a quantidade E o preço do combo, ou deixe os dois vazios.');
        return;
    }
    if (promoQtd !== null && (!Number.isInteger(promoQtd) || promoQtd <= 1)) {
        alert('Quantidade da promoção: use um número inteiro maior que 1 (ex.: 3).');
        return;
    }
    if (promoPreco !== null && (Number.isNaN(promoPreco) || promoPreco <= 0)) {
        alert('Preço da promoção inválido. Use por exemplo 10,00.');
        return;
    }

    const duplicado = estoque.some(p =>
        p.nome.trim().toLowerCase() === nome.toLowerCase() && p.id !== editandoProdutoId);
    if (duplicado) { alert('Já existe um produto com esse nome. Edite o existente em vez de duplicar.'); return; }

    const dados = {
        nome,
        custo,
        preco_varejo: preco,
        preco_atacado: atacadoLido === null ? preco : atacadoLido,
        estoque_un: qtd,
        un_por_fardo: unFardo,
        estoque_min_caixas: minimoCaixas,
        foto_url: fotoUrl,
        promo_qtd: promoQtd,
        promo_preco: promoPreco,
        ativo: true
    };

    try {
        const { error } = editandoProdutoId !== null
            ? await sb.from('produtos').update(dados).eq('id', editandoProdutoId)
            : await sb.from('produtos').insert(dados);
        if (error) throw error;
        cancelarEdicaoProduto();
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

function limparFormularioProduto() {
    document.getElementById('prod-nome').value = '';
    document.getElementById('prod-custo').value = '';
    document.getElementById('prod-preco').value = '';
    document.getElementById('prod-atacado').value = '';
    document.getElementById('prod-qtd').value = '';
    document.getElementById('prod-un-fardo').value = '1';
    document.getElementById('prod-minimo-caixas').value = '2';
    document.getElementById('prod-foto-url').value = '';
    document.getElementById('prod-promo-qtd').value = '';
    document.getElementById('prod-promo-preco').value = '';
    atualizarPreviewFotoProduto();
}

function atualizarPreviewFotoProduto() {
    const campo = document.getElementById('prod-foto-url');
    const preview = document.getElementById('prod-foto-preview');
    if (!campo || !preview) return;
    const url = campo.value.trim();
    if (url) {
        preview.src = url;
        preview.classList.remove('hidden');
        preview.onerror = () => preview.classList.add('hidden');
    } else {
        preview.removeAttribute('src');
        preview.classList.add('hidden');
    }
}

function moedaParaCampo(valor) {
    return numero(valor).toFixed(2).replace('.', ',');
}

function editarProduto(id) {
    const prod = estoque.find(p => p.id === id);
    if (!prod) return;
    editandoProdutoId = id;
    document.getElementById('prod-nome').value = prod.nome;
    document.getElementById('prod-custo').value = moedaParaCampo(prod.custo);
    document.getElementById('prod-preco').value = moedaParaCampo(prod.preco);
    document.getElementById('prod-atacado').value = moedaParaCampo(prod.precoAtacado);
    document.getElementById('prod-qtd').value = prod.qtd;
    document.getElementById('prod-un-fardo').value = prod.unFardo;
    document.getElementById('prod-minimo-caixas').value = prod.minimoCaixas;
    document.getElementById('prod-foto-url').value = prod.fotoUrl || '';
    document.getElementById('prod-promo-qtd').value = prod.promoQtd ?? '';
    document.getElementById('prod-promo-preco').value =
        prod.promoPreco === null || prod.promoPreco === undefined ? '' : moedaParaCampo(prod.promoPreco);
    atualizarPreviewFotoProduto();
    document.getElementById('produto-form-titulo').innerText = 'Editar Produto';
    document.getElementById('produto-salvar-btn').innerText = 'Salvar alterações';
    document.getElementById('produto-cancelar-btn').classList.remove('hidden');
    document.getElementById('prod-nome').focus();
}

function cancelarEdicaoProduto() {
    editandoProdutoId = null;
    limparFormularioProduto();
    document.getElementById('produto-form-titulo').innerText = 'Adicionar Produto ao Estoque';
    document.getElementById('produto-salvar-btn').innerText = 'Salvar Produto';
    document.getElementById('produto-cancelar-btn').classList.add('hidden');
}

async function ajustarEstoque(id, delta) {
    if (!ehDono()) return;
    const prod = estoque.find(p => p.id === id);
    if (!prod) return;
    try {
        const { error } = await sb.from('produtos')
            .update({ estoque_un: Math.max(0, prod.qtd + delta) }).eq('id', id);
        if (error) throw error;
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

async function entradaFardo(id) {
    if (!ehDono()) return;
    const prod = estoque.find(p => p.id === id);
    if (!prod) return;
    const resposta = prompt(`Quantos fardos de "${prod.nome}" entraram? (1 fardo = ${prod.unFardo} un)`, '1');
    if (resposta === null) return;
    const fardos = Number(resposta);
    if (!Number.isInteger(fardos) || fardos < 1) {
        alert('Informe a quantidade de fardos (número inteiro a partir de 1).');
        return;
    }
    try {
        const { error } = await sb.rpc('entrada_fardos',
            { p_produto_id: id, p_fardos: fardos });
        if (error) throw error;
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

// Excluir = inativar (preserva histórico, auditoria e vendas antigas).
async function removerProduto(id) {
    if (!ehDono()) return;
    const emComanda = mesas.some(mesa => mesa.itens.some(item => item.id === id));
    if (emComanda) {
        alert('Este produto está em uma comanda aberta. Feche ou esvazie a mesa antes de excluir.');
        return;
    }
    if (!confirm('Excluir este produto do inventário? Ele sai das listas, mas o histórico é mantido.')) return;
    try {
        const { error } = await sb.from('produtos').update({ ativo: false }).eq('id', id);
        if (error) throw error;
        if (editandoProdutoId === id) cancelarEdicaoProduto();
        await atualizarTela();
    } catch (e) {
        mostrarErro(e);
    }
}

// ===== Conexão / inicialização =====
function atualizarAvisoConexao() {
    const aviso = document.getElementById('aviso-conexao');
    if (!aviso) return;
    if (navigator.onLine === false) {
        aviso.textContent = '📴 Sem internet: o app abre, mas os dados são online e precisam de conexão para carregar e salvar.';
        aviso.classList.remove('hidden');
    } else {
        aviso.classList.add('hidden');
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { atualizarAvisoConexao(); agendarAtualizacao(); });
    window.addEventListener('offline', atualizarAvisoConexao);

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('./sw.js').catch(() => {});
        });
    }

    atualizarAvisoConexao();
    if (!sb) {
        mostrarLogin('Não foi possível carregar o sistema (sem internet?). Recarregue a página quando a conexão voltar.');
    } else {
        sb.auth.onAuthStateChange((_evento, session) => {
            // Evita travar o callback do Auth com chamadas ao banco dentro dele
            setTimeout(() => aoMudarSessao(session), 0);
        });
        sb.auth.getSession()
            .then(({ data }) => aoMudarSessao(data.session))
            .catch(() => mostrarLogin());
    }
}
