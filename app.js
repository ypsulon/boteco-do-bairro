// ===== Estado (carrega do LocalStorage com proteção contra dado corrompido) =====
function carregar(chave, padrao) {
    try {
        const bruto = localStorage.getItem(chave);
        if (!bruto) return padrao;
        const valor = JSON.parse(bruto);
        return Array.isArray(valor) ? valor : padrao;
    } catch {
        return padrao;
    }
}

function numero(valor, padrao = 0) {
    const n = Number(valor);
    return Number.isFinite(n) ? n : padrao;
}

function inteiro(valor, padrao = 0) {
    const n = Number(valor);
    return Number.isInteger(n) ? n : padrao;
}

// Migração de produtos antigos: custo 0, atacado = varejo, 1 un/fardo, mínimo 2 caixas
function normalizarProduto(p) {
    const preco = Math.max(0, numero(p.preco));
    return {
        id: p.id ?? novoId(),
        nome: String(p.nome ?? ''),
        preco,
        precoAtacado: p.precoAtacado === undefined ? preco : Math.max(0, numero(p.precoAtacado, preco)),
        custo: Math.max(0, numero(p.custo)),
        unFardo: Math.max(1, inteiro(p.unFardo, 1)),
        minimoCaixas: Math.max(0, inteiro(p.minimoCaixas, 2)),
        qtd: Math.max(0, inteiro(p.qtd))
    };
}

function normalizarItem(item) {
    return {
        id: item.id,
        nome: String(item.nome ?? ''),
        preco: Math.max(0, numero(item.preco)),
        custo: Math.max(0, numero(item.custo)),
        tipo: item.tipo === 'atacado' ? 'atacado' : 'varejo',
        qtd: Math.max(0, inteiro(item.qtd))
    };
}

let estoque = carregar('bar_estoque', [
    { id: 1, nome: 'Cerveja Heineken 600ml', preco: 16.00, qtd: 50 },
    { id: 2, nome: 'Porção de Batata Frita', preco: 28.00, qtd: 20 },
    { id: 3, nome: 'Refrigerante Lata', preco: 6.00, qtd: 40 }
]).map(normalizarProduto);

let mesas = carregar('bar_mesas', Array.from({ length: 8 }, (_, i) => ({
    numero: i + 1,
    cliente: '',
    itens: []
}))).map(mesa => ({
    numero: inteiro(mesa.numero, 1),
    cliente: String(mesa.cliente ?? ''),
    itens: Array.isArray(mesa.itens) ? mesa.itens.map(normalizarItem) : []
}));

let historico = carregar('bar_historico', []);
let despesas = carregar('bar_despesas', []);
let movimentos = carregar('bar_movimentos_caixa', []);
let fechamentos = carregar('bar_fechamentos', []);

let mesaAtualIndex = null;
let editandoProdutoId = null;

function novoId() {
    return Date.now() * 1000 + Math.floor(Math.random() * 1000);
}

function salvarDados() {
    localStorage.setItem('bar_estoque', JSON.stringify(estoque));
    localStorage.setItem('bar_mesas', JSON.stringify(mesas));
    localStorage.setItem('bar_historico', JSON.stringify(historico));
    localStorage.setItem('bar_despesas', JSON.stringify(despesas));
    localStorage.setItem('bar_movimentos_caixa', JSON.stringify(movimentos));
    localStorage.setItem('bar_fechamentos', JSON.stringify(fechamentos));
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
    // Com vírgula, ponto é milhar (1.234,56). Sem vírgula, ponto é decimal (16.50).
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

// ===== Datas (sempre no fuso local, chave YYYY-MM-DD) =====
function chaveData(data) {
    const d = data instanceof Date ? data : new Date(data);
    if (Number.isNaN(d.getTime())) return '';
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mes}-${dia}`;
}

function hojeChave() {
    return chaveData(new Date());
}

function dataDaChave(chave) {
    const [ano, mes, dia] = String(chave).split('-').map(Number);
    return new Date(ano, (mes || 1) - 1, dia || 1);
}

function formatarDataChave(chave) {
    if (!chave) return '';
    return dataDaChave(chave).toLocaleDateString('pt-BR');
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

// ===== Cálculos financeiros =====
function custoVenda(venda) {
    if (venda.custoTotal !== undefined) return numero(venda.custoTotal);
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
    return {
        vendas: vendas.length,
        receita,
        custo,
        despesas: totalDespesas,
        bruto,
        liquido: bruto - totalDespesas
    };
}

function margem(precoVenda, custo) {
    const valor = precoVenda - custo;
    const percentual = precoVenda > 0 ? (valor / precoVenda) * 100 : 0;
    return { valor, percentual };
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

// ===== Navegação =====
function mudarAba(aba) {
    ['mesas', 'inventario', 'historico', 'dashboard'].forEach(nome => {
        document.getElementById('view-' + nome).classList.toggle('hidden', aba !== nome);
        document.getElementById('tab-' + nome).classList.toggle('active', aba === nome);
    });
    if (aba === 'mesas') renderMesas();
    if (aba === 'inventario') renderInventario();
    if (aba === 'historico') renderHistorico();
    if (aba === 'dashboard') renderDashboard();
}

// ===== Mesas =====
function totalMesa(mesa) {
    return mesa.itens.reduce((acc, item) => acc + (item.preco * item.qtd), 0);
}

function renderMesas() {
    const container = document.getElementById('mesas-container');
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

function adicionarMesa() {
    const proximoNumero = mesas.length > 0 ? Math.max(...mesas.map(m => m.numero)) + 1 : 1;
    mesas.push({ numero: proximoNumero, cliente: '', itens: [] });
    salvarDados();
    renderMesas();
}

// ===== Modal da comanda =====
function abrirModalMesa(index) {
    mesaAtualIndex = index;
    const mesa = mesas[index];
    document.getElementById('modal-titulo').innerText = `Mesa ${mesa.numero}`;
    document.getElementById('mesa-cliente').value = mesa.cliente;

    const select = document.getElementById('select-produto');
    select.innerHTML = estoque.length === 0
        ? '<option value="">Nenhum produto cadastrado</option>'
        : estoque.map(p =>
            `<option value="${p.id}" ${p.qtd <= 0 ? 'disabled' : ''}>${escaparHtml(p.nome)} — varejo ${formatarMoeda(p.preco)} / atacado ${formatarMoeda(p.precoAtacado)} (Disp: ${p.qtd} un)${p.qtd <= 0 ? ' — ESGOTADO' : ''}</option>`
        ).join('');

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
    mesas[mesaAtualIndex].cliente = document.getElementById('mesa-cliente').value.trim();
    salvarDados();
}

function adicionarItemMesa() {
    if (mesaAtualIndex === null) return;
    const prodId = Number(document.getElementById('select-produto').value);
    const tipo = document.getElementById('pedido-tipo').value === 'atacado' ? 'atacado' : 'varejo';
    const qtd = Number(document.getElementById('pedido-qtd').value);
    if (!prodId || !Number.isInteger(qtd) || qtd < 1) {
        alert('Informe uma quantidade válida (número inteiro a partir de 1).');
        return;
    }

    const produtoEstoque = estoque.find(p => p.id === prodId);
    if (!produtoEstoque || produtoEstoque.qtd < qtd) {
        alert('Quantidade insuficiente no estoque!');
        return;
    }

    produtoEstoque.qtd -= qtd;

    const preco = tipo === 'atacado' ? produtoEstoque.precoAtacado : produtoEstoque.preco;
    const mesa = mesas[mesaAtualIndex];
    const itemExistente = mesa.itens.find(i =>
        i.id === prodId && i.tipo === tipo && i.preco === preco && i.custo === produtoEstoque.custo);
    if (itemExistente) {
        itemExistente.qtd += qtd;
    } else {
        mesa.itens.push({
            id: prodId,
            nome: produtoEstoque.nome,
            preco,
            custo: produtoEstoque.custo,
            tipo,
            qtd
        });
    }

    salvarDados();
    abrirModalMesa(mesaAtualIndex);
}

function alterarQtdItemMesa(itemIndex, delta) {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    const item = mesa.itens[itemIndex];
    if (!item) return;
    const produtoEstoque = estoque.find(p => p.id === item.id);

    if (delta > 0) {
        if (!produtoEstoque || produtoEstoque.qtd < 1) {
            alert('Sem estoque disponível!');
            return;
        }
        item.qtd += 1;
        produtoEstoque.qtd -= 1;
    } else {
        item.qtd -= 1;
        if (produtoEstoque) produtoEstoque.qtd += 1;
        if (item.qtd <= 0) mesa.itens.splice(itemIndex, 1);
    }

    salvarDados();
    abrirModalMesa(mesaAtualIndex);
}

function renderItensMesa() {
    const mesa = mesas[mesaAtualIndex];
    const lista = document.getElementById('mesa-itens-lista');
    lista.innerHTML = '';

    if (mesa.itens.length === 0) {
        lista.innerHTML = '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum item consumido.</p>';
    }

    mesa.itens.forEach((item, index) => {
        const subtotal = item.preco * item.qtd;
        lista.innerHTML += `
            <div class="item-row">
                <div>
                    <strong>${escaparHtml(item.nome)}</strong>
                    <span class="badge ${item.tipo === 'atacado' ? 'badge-warning' : 'badge-neutra'}">${item.tipo.toUpperCase()}</span><br>
                    <small style="color: var(--text-muted);">${formatarMoeda(item.preco)} un. | Sub: ${formatarMoeda(subtotal)}</small>
                </div>
                <div class="qty-controls">
                    <button class="btn btn-danger btn-sm" onclick="alterarQtdItemMesa(${index}, -1)">-</button>
                    <span>${item.qtd}</span>
                    <button class="btn btn-success btn-sm" onclick="alterarQtdItemMesa(${index}, 1)">+</button>
                </div>
            </div>
        `;
    });

    renderResumoFechamento();
}

// ===== Fechamento da conta =====
function calcularFechamento() {
    const mesa = mesas[mesaAtualIndex];
    const subtotal = totalMesa(mesa);
    const taxa = document.getElementById('fechar-taxa').checked ? subtotal * 0.10 : 0;
    const descontoTexto = document.getElementById('fechar-desconto').value.trim();
    const desconto = descontoTexto === '' ? 0 : parseMoeda(descontoTexto);
    const total = Number.isNaN(desconto) ? subtotal + taxa : Math.max(0, subtotal + taxa - desconto);
    return { subtotal, taxa, desconto, total };
}

function renderResumoFechamento() {
    if (mesaAtualIndex === null) return;
    const { subtotal, taxa, desconto, total } = calcularFechamento();
    const linhas = [`<div class="resumo-row"><span>Subtotal</span><span>${formatarMoeda(subtotal)}</span></div>`];
    if (taxa > 0) linhas.push(`<div class="resumo-row"><span>Taxa de serviço (10%)</span><span>${formatarMoeda(taxa)}</span></div>`);
    if (!Number.isNaN(desconto) && desconto > 0) linhas.push(`<div class="resumo-row"><span>Desconto</span><span>- ${formatarMoeda(desconto)}</span></div>`);
    if (Number.isNaN(desconto)) linhas.push('<div class="resumo-row text-danger"><span>Desconto inválido</span><span>—</span></div>');
    document.getElementById('fechar-resumo').innerHTML = linhas.join('');
    document.getElementById('mesa-total').innerText = formatarMoeda(total);
}

function fecharConta() {
    if (mesaAtualIndex === null) return;
    const mesa = mesas[mesaAtualIndex];
    if (mesa.itens.length === 0) {
        alert('Esta mesa não tem consumo para fechar.');
        return;
    }

    const { subtotal, taxa, desconto, total } = calcularFechamento();
    if (Number.isNaN(desconto) || desconto < 0 || desconto > subtotal + taxa) {
        alert('Desconto inválido: confira o valor (não pode passar do total da conta).');
        return;
    }
    const pagamento = document.getElementById('fechar-pagamento').value;

    const resumo = [
        `Fechar a conta da Mesa ${mesa.numero}${mesa.cliente ? ' (' + mesa.cliente + ')' : ''}?`,
        `Subtotal: ${formatarMoeda(subtotal)}`,
        taxa > 0 ? `Taxa de serviço: ${formatarMoeda(taxa)}` : null,
        desconto > 0 ? `Desconto: - ${formatarMoeda(desconto)}` : null,
        `Total: ${formatarMoeda(total)}`,
        `Pagamento: ${pagamento}`
    ].filter(Boolean).join('\n');

    if (!confirm(resumo)) return;

    historico.push({
        id: novoId(),
        data: new Date().toISOString(),
        mesa: mesa.numero,
        cliente: mesa.cliente,
        itens: mesa.itens.map(item => ({ ...item })),
        subtotal, taxa, desconto, total, pagamento,
        custoTotal: mesa.itens.reduce((acc, item) => acc + item.custo * item.qtd, 0)
    });

    mesa.cliente = '';
    mesa.itens = [];
    document.getElementById('fechar-taxa').checked = false;
    document.getElementById('fechar-desconto').value = '';
    salvarDados();
    fecharModal();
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
        : [...vendas].reverse().map(v => {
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
function salvarDespesa() {
    const data = document.getElementById('despesa-data').value;
    const categoria = document.getElementById('despesa-categoria').value;
    const descricao = document.getElementById('despesa-descricao').value.trim();
    const valor = parseMoeda(document.getElementById('despesa-valor').value);
    if (!data) { alert('Informe a data da despesa.'); return; }
    if (!descricao) { alert('Informe a descrição da despesa.'); return; }
    if (Number.isNaN(valor) || valor <= 0) { alert('Valor inválido. Use por exemplo 350,00.'); return; }

    despesas.push({ id: novoId(), data, categoria, descricao, valor });
    document.getElementById('despesa-descricao').value = '';
    document.getElementById('despesa-valor').value = '';
    salvarDados();
    renderHistorico();
}

function excluirDespesa(id) {
    if (!confirm('Excluir esta despesa?')) return;
    despesas = despesas.filter(d => d.id !== id);
    salvarDados();
    renderHistorico();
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
            [...visiveis].sort((a, b) => b.data.localeCompare(a.data)).map(d => `
                <div class="item-row">
                    <div>
                        <strong>${escaparHtml(d.descricao)}</strong><br>
                        <small style="color: var(--text-muted);">${formatarDataChave(d.data)} • ${escaparHtml(d.categoria)}</small>
                    </div>
                    <div class="qty-controls">
                        <strong class="text-danger">- ${formatarMoeda(d.valor)}</strong>
                        <button class="btn btn-danger btn-sm" onclick="excluirDespesa(${d.id})">Excluir</button>
                    </div>
                </div>
            `).join('');
}

// --- Entrada/saída manual ---
const TIPOS_ENTRADA = ['Suprimento', 'Outra entrada'];

function ehEntrada(movimento) {
    return TIPOS_ENTRADA.includes(movimento.tipo);
}

function salvarMovimento() {
    const data = document.getElementById('movimento-data').value;
    const tipo = document.getElementById('movimento-tipo').value;
    const descricao = document.getElementById('movimento-descricao').value.trim();
    const valor = parseMoeda(document.getElementById('movimento-valor').value);
    if (!data) { alert('Informe a data do lançamento.'); return; }
    if (!descricao) { alert('Informe a descrição do lançamento.'); return; }
    if (Number.isNaN(valor) || valor <= 0) { alert('Valor inválido. Use por exemplo 100,00.'); return; }

    movimentos.push({ id: novoId(), data, tipo, descricao, valor });
    document.getElementById('movimento-descricao').value = '';
    document.getElementById('movimento-valor').value = '';
    salvarDados();
    renderHistorico();
}

function excluirMovimento(id) {
    if (!confirm('Excluir este lançamento de caixa?')) return;
    movimentos = movimentos.filter(m => m.id !== id);
    salvarDados();
    renderHistorico();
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
            [...visiveis].sort((a, b) => b.data.localeCompare(a.data)).map(m => `
                <div class="item-row">
                    <div>
                        <strong>${escaparHtml(m.descricao)}</strong><br>
                        <small style="color: var(--text-muted);">${formatarDataChave(m.data)} • ${escaparHtml(m.tipo)}</small>
                    </div>
                    <div class="qty-controls">
                        <strong class="${ehEntrada(m) ? 'text-primary' : 'text-danger'}">${ehEntrada(m) ? '+' : '-'} ${formatarMoeda(m.valor)}</strong>
                        <button class="btn btn-danger btn-sm" onclick="excluirMovimento(${m.id})">Excluir</button>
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
    const esperadoDinheiro = numero(porPagamento['Dinheiro']) + entradas - saidas;
    return {
        data: dataChave,
        vendas: vendasDia.length,
        totalVendas: vendasDia.reduce((acc, v) => acc + numero(v.total), 0),
        porPagamento,
        entradas,
        saidas,
        despesas: totalDespesas,
        esperadoDinheiro
    };
}

function renderFechamentoPreview() {
    const preview = document.getElementById('fechamento-preview');
    if (!preview) return;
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

function fecharDia() {
    garantirDatasPadrao();
    const dataChave = document.getElementById('fechamento-data').value || hojeChave();
    const contado = parseMoeda(document.getElementById('fechamento-contado').value);
    if (Number.isNaN(contado) || contado < 0) {
        alert('Informe o dinheiro contado (pode ser 0,00).');
        return;
    }

    const existente = fechamentos.find(f => f.data === dataChave);
    if (existente && !confirm(`Já existe fechamento de ${formatarDataChave(dataChave)}. Substituir pelo novo?`)) {
        return;
    }

    const calc = calcularFechamentoDia(dataChave);
    const fechamento = {
        id: existente ? existente.id : novoId(),
        data: dataChave,
        criadoEm: new Date().toISOString(),
        vendas: calc.vendas,
        totalVendas: calc.totalVendas,
        porPagamento: calc.porPagamento,
        entradas: calc.entradas,
        saidas: calc.saidas,
        despesas: calc.despesas,
        esperadoDinheiro: calc.esperadoDinheiro,
        contado,
        diferenca: contado - calc.esperadoDinheiro,
        estoqueFoto: estoque.map(p => ({
            nome: p.nome, qtd: p.qtd, unFardo: p.unFardo, custo: p.custo, preco: p.preco
        }))
    };

    fechamentos = fechamentos.filter(f => f.data !== dataChave);
    fechamentos.push(fechamento);
    salvarDados();
    renderHistorico();
    alert(`Dia ${formatarDataChave(dataChave)} fechado. Diferença: ${formatarMoeda(fechamento.diferenca)}.`);
}

function renderFechamentos() {
    const lista = document.getElementById('fechamentos-lista');
    if (!lista) return;
    lista.innerHTML = fechamentos.length === 0
        ? '<p style="color: var(--text-muted); font-size: 0.9rem;">Nenhum fechamento gravado ainda.</p>'
        : [...fechamentos].sort((a, b) => b.data.localeCompare(a.data)).map(f => {
            const pagamentos = Object.entries(f.porPagamento || {})
                .map(([forma, valor]) => `${escaparHtml(forma)} ${formatarMoeda(valor)}`).join(' • ');
            const foto = (f.estoqueFoto || [])
                .map(p => `${escaparHtml(p.nome)}: ${p.qtd} un`).join('<br>');
            return `
                <details class="item-row historico-item">
                    <summary>
                        <strong>${formatarDataChave(f.data)}</strong>
                        <span>Vendas ${formatarMoeda(f.totalVendas)} • Diferença <strong class="${numero(f.diferenca) < 0 ? 'text-danger' : 'text-primary'}">${formatarMoeda(f.diferenca)}</strong></span>
                    </summary>
                    <div class="historico-detalhe">
                        ${pagamentos ? pagamentos + '<br>' : ''}
                        Entradas ${formatarMoeda(f.entradas)} • Saídas ${formatarMoeda(f.saidas)} • Despesas ${formatarMoeda(f.despesas)}<br>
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
        const resumo = resumoPeriodo(periodo.inicio, periodo.fim);
        linhas.push({
            rotulo: referencia.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }),
            ...resumo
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

// ===== Estoque =====
function renderInventario() {
    const totalUnidades = estoque.reduce((acc, p) => acc + p.qtd, 0);
    const valorCusto = estoque.reduce((acc, p) => acc + p.custo * p.qtd, 0);
    const valorVarejo = estoque.reduce((acc, p) => acc + p.preco * p.qtd, 0);
    const alertas = estoque.filter(emAlerta).length;
    document.getElementById('estoque-totais').innerHTML = `
        <div class="resumo-row"><span>Produtos cadastrados</span><strong>${estoque.length}</strong></div>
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
        const margemAtacado = margem(prod.precoAtacado, prod.custo);
        return `
            <div class="item-row produto-row">
                <div class="produto-info">
                    <strong>${escaparHtml(prod.nome)}</strong> ${alerta}<br>
                    <small>Custo ${formatarMoeda(prod.custo)} • Varejo <span style="color: var(--primary);">${formatarMoeda(prod.preco)}</span> • Atacado ${formatarMoeda(prod.precoAtacado)}</small><br>
                    <small style="color: var(--text-muted);">Margem varejo ${formatarMoeda(margemVarejo.valor)} (${formatarPercentual(margemVarejo.percentual)}) • atacado ${formatarMoeda(margemAtacado.valor)} (${formatarPercentual(margemAtacado.percentual)})</small><br>
                    <small>Estoque: <strong>${textoCaixas(prod)}</strong> • mínimo ${prod.minimoCaixas} cx</small>
                </div>
                <div class="qty-controls">
                    <button class="btn btn-danger btn-sm" onclick="ajustarEstoque(${prod.id}, -1)">-1</button>
                    <button class="btn btn-primary btn-sm" onclick="ajustarEstoque(${prod.id}, 1)">+1</button>
                    <button class="btn btn-primary btn-sm" onclick="entradaFardo(${prod.id})">+ Fardo</button>
                    <button class="btn btn-primary btn-sm" onclick="editarProduto(${prod.id})">Editar</button>
                    <button class="btn btn-danger btn-sm" onclick="removerProduto(${prod.id})">Excluir</button>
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

function salvarProduto() {
    const nome = document.getElementById('prod-nome').value.trim();
    const custo = lerMoedaCampo('prod-custo', 'Custo', false) ?? 0;
    const preco = lerMoedaCampo('prod-preco', 'Preço varejo');
    const atacadoLido = lerMoedaCampo('prod-atacado', 'Preço atacado', false);
    const qtd = Number(document.getElementById('prod-qtd').value);
    const unFardo = Number(document.getElementById('prod-un-fardo').value);
    const minimoCaixas = Number(document.getElementById('prod-minimo-caixas').value);

    if (!nome) { alert('Informe o nome do produto.'); return; }
    if (Number.isNaN(custo) || Number.isNaN(preco) || Number.isNaN(atacadoLido)) return;
    if (!Number.isInteger(qtd) || qtd < 0) { alert('Quantidade inválida: use um número inteiro a partir de 0.'); return; }
    if (!Number.isInteger(unFardo) || unFardo < 1) { alert('Unidades por fardo: use um número inteiro a partir de 1.'); return; }
    if (!Number.isInteger(minimoCaixas) || minimoCaixas < 0) { alert('Estoque mínimo em caixas: use um número inteiro a partir de 0.'); return; }

    const duplicado = estoque.some(p =>
        p.nome.trim().toLowerCase() === nome.toLowerCase() && p.id !== editandoProdutoId);
    if (duplicado) { alert('Já existe um produto com esse nome. Edite o existente em vez de duplicar.'); return; }

    const dados = {
        nome,
        custo,
        preco,
        precoAtacado: atacadoLido === null ? preco : atacadoLido,
        qtd,
        unFardo,
        minimoCaixas
    };

    if (editandoProdutoId !== null) {
        const prod = estoque.find(p => p.id === editandoProdutoId);
        if (prod) Object.assign(prod, dados);
        cancelarEdicaoProduto();
    } else {
        estoque.push({ id: novoId(), ...dados });
        limparFormularioProduto();
    }

    salvarDados();
    renderInventario();
}

function limparFormularioProduto() {
    document.getElementById('prod-nome').value = '';
    document.getElementById('prod-custo').value = '';
    document.getElementById('prod-preco').value = '';
    document.getElementById('prod-atacado').value = '';
    document.getElementById('prod-qtd').value = '';
    document.getElementById('prod-un-fardo').value = '1';
    document.getElementById('prod-minimo-caixas').value = '2';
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

function ajustarEstoque(id, delta) {
    const prod = estoque.find(p => p.id === id);
    if (prod) {
        prod.qtd = Math.max(0, prod.qtd + delta);
        salvarDados();
        renderInventario();
    }
}

function entradaFardo(id) {
    const prod = estoque.find(p => p.id === id);
    if (!prod) return;
    const resposta = prompt(`Quantos fardos de "${prod.nome}" entraram? (1 fardo = ${prod.unFardo} un)`, '1');
    if (resposta === null) return;
    const fardos = Number(resposta);
    if (!Number.isInteger(fardos) || fardos < 1) {
        alert('Informe a quantidade de fardos (número inteiro a partir de 1).');
        return;
    }
    prod.qtd += fardos * prod.unFardo;
    salvarDados();
    renderInventario();
}

function removerProduto(id) {
    const emComanda = mesas.some(mesa => mesa.itens.some(item => item.id === id));
    if (emComanda) {
        alert('Este produto está em uma comanda aberta. Feche ou esvazie a mesa antes de excluir.');
        return;
    }
    if (confirm('Remover este produto do inventário?')) {
        estoque = estoque.filter(p => p.id !== id);
        if (editandoProdutoId === id) cancelarEdicaoProduto();
        salvarDados();
        renderInventario();
    }
}

// Registrar Service Worker (PWA instalável + offline)
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
}

// Inicializar (salva a migração dos dados antigos)
salvarDados();
renderMesas();
