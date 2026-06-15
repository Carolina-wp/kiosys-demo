import {supabase } from '../config/supabase.js'
import { getUserProfile } from './authGuard.js'

// ─── Proteção de acesso ───────────────────────────────────────────────────────
const profile = await getUserProfile()
if (!profile) throw new Error("unauthenticated")
if (!["admin", "manager"].includes(profile.role)) {
  window.location.href = "/kiosk"
  throw new Error("unauthorized")
}

// Bloqueia em tempo real se a empresa for suspensa
if (profile.company_id) {
  supabase
    .channel("company-block-dashboard")
    .on("postgres_changes", {
      event: "UPDATE",
      schema: "public",
      table: "companies"
    }, (payload) => {
      console.log("company update recebido:", payload)
      if (payload.new.id === profile.company_id && payload.new.status === "blocked") {
        window.location.href = "/blocked"
      }
    })
    .subscribe((status) => {
      console.log("company channel status:", status)
    })
}

// Email no header
const { data: { user } } = await supabase.auth.getUser()
const userEmailEl = document.getElementById("userEmail")
if (userEmailEl && user) userEmailEl.textContent = user.email

// Logout
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await supabase.auth.signOut()
  window.location.href = "/index"
})

// ─── Estado global ────────────────────────────────────────────────────────────
let currentFilter  = "today"
let currentKiosk   = ""
let chartInstance  = null
let allData        = []
let kiosksList     = []   // cache dos quiosques

let tableFilters = {
  dateFrom: "",
  dateTo:   "",
  operator: "",
  shift:    "",
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmt(value) {
  return `R$ ${Number(value || 0).toFixed(2).replace(".", ",")}`
}

function fmtNum(value) {
  return Number(value || 0).toFixed(2)
}

function showError(msg) {
  const box = document.getElementById("errorBox")
  if (!box) return
  box.style.display = "block"
  box.innerHTML = `<div class="error-msg">${msg}</div>`
}

function hideError() {
  const box = document.getElementById("errorBox")
  if (!box) return
  box.style.display = "none"
  box.innerHTML = ""
}

// ─── Filtro de período ────────────────────────────────────────────────────────
function setFilter(filter) {
  currentFilter = filter
  document.querySelectorAll(".filter-bar button").forEach(b => b.classList.remove("active"))
  const active = document.querySelector(`.filter-bar button[data-filter="${filter}"]`)
  if (active) active.classList.add("active")
  loadDashboard()
}

// ─── Popula selects de quiosques ──────────────────────────────────────────────
async function loadKiosks() {
  const { data, error } = await supabase.from("kiosks").select("id, name").order("name")
  if (error || !data) return

  kiosksList = data

  // select do filtro do dashboard
  const sel = document.getElementById("kioskFilter")
  data.forEach(k => {
    const opt = document.createElement("option")
    opt.value = k.id
    opt.textContent = k.name
    sel.appendChild(opt)
  })


  // select da aba Equipe
  const teamKioskSel = document.getElementById("teamKiosk")
  if (teamKioskSel) {
    data.forEach(k => {
      const opt = document.createElement("option")
      opt.value = k.id
      opt.dataset.name = k.name
      opt.textContent = k.name
      teamKioskSel.appendChild(opt)
    })
  }
}

// ─── Carrega dados do dashboard ───────────────────────────────────────────────
async function loadDashboard() {
  hideError()

  const body = document.getElementById("dashboardBody")
  body.innerHTML = `<tr><td colspan="15" class="loading"><span class="spinner"></span> carregando...</td></tr>`

  const today = new Date().toLocaleDateString("en-CA")
  const month = today.substring(0, 7)

  const dateLabels = { today: "— hoje", month: "— este mês", all: "— todos os registros" }
  const dateLabel = document.getElementById("dateLabel")
  if (dateLabel) dateLabel.textContent = dateLabels[currentFilter] ?? ""

  let query = supabase
    .from("shifts")
    .select("*, kiosks:kiosk_id(name)")

  if (currentFilter === "today") {
    query = query.eq("date", today)
  } else if (currentFilter === "month") {
    query = query.gte("date", `${month}-01`)
  }

  if (currentKiosk) {
    query = query.eq("kiosk_id", currentKiosk)
  }

  query = query.order("date", { ascending: true })

  const { data, error } = await query

  if (error) {
    console.error("Erro Supabase:", error)
    showError(`Erro ao buscar dados: ${error.message}`)
    body.innerHTML = `<tr><td colspan="15" class="loading">Falha ao carregar.</td></tr>`
    return
  }

  allData = data || []
  renderTable()
  loadAlerts()
}

// ─── Filtra dados client-side ─────────────────────────────────────────────────
function getFilteredData() {
  return allData.filter(item => {
    if (tableFilters.dateFrom && item.date < tableFilters.dateFrom) return false
    if (tableFilters.dateTo   && item.date > tableFilters.dateTo)   return false
    if (tableFilters.operator && !item.operator_name?.toLowerCase().includes(tableFilters.operator.toLowerCase())) return false
    if (tableFilters.shift    && item.shift !== tableFilters.shift)  return false
    return true
  })
}

function updateFilterActiveDot() {
  const active = Object.values(tableFilters).some(v => v !== "")
  const dot = document.getElementById("filterActiveDot")
  if (dot) dot.style.display = active ? "inline-block" : "none"
  const btn = document.getElementById("tableFilterToggle")
  if (btn) btn.classList.toggle("has-filters", active)
}

// ─── SUBSTITUA a função renderTable() existente por esta ─────────────────────
function renderTable() {
  const body = document.getElementById("dashboardBody")
  const data = getFilteredData()

  updateFilterActiveDot()

  if (!data || data.length === 0) {
    const msg = allData.length === 0
      ? "Nenhum registro neste período."
      : "Nenhum registro corresponde aos filtros aplicados."
    body.innerHTML = `<tr><td colspan="9" class="loading">${msg}</td></tr>`
    ;["totalSales","totalDigital","totalExpenses","totalSaldo","totalDiff","totalCount","countBadge"].forEach(id => {
      const el = document.getElementById(id)
      if (el) el.textContent = id === "totalCount" ? "0" : id === "countBadge" ? "0 registros" : fmt(0)
    })
    renderChart([], [])
    return
  }

  let sumSales = 0, sumDigital = 0, sumExpenses = 0, sumSaldo = 0, sumDiff = 0
  body.innerHTML = ""

  data.forEach(item => {
    const total      = Number(item.total_sales) || (Number(item.machine_sales||0) + Number(item.ifood_sales||0) + Number(item.delivery_sales||0))
    const ifood      = Number(item.ifood_sales)      || 0
    const delivery   = Number(item.delivery_sales)   || 0
    const expenses   = Number(item.expenses)         || 0
    const cash       = Number(item.cash_counted)     || 0
    const cashSales  = Number(item.cash_sales)       || 0
    const pixSales   = Number(item.pix_sales)        || 0
    const openingBal = Number(item.opening_balance)  || 0
    const machineSales = Number(item.machine_sales)  || 0
    const digital    = ifood + delivery
    const saldo      = openingBal + cashSales - expenses
    const diff       = Math.round((cash - saldo) * 100) / 100

    sumSales += total; sumDigital += digital; sumExpenses += expenses; sumSaldo += saldo; sumDiff += diff

    const diffClass = diff > 0.01 ? "reg-positive" : diff < -0.01 ? "reg-negative" : "reg-neutral"
    const diffLabel = diff > 0.01
      ? `+${fmt(diff)}`
      : diff < -0.01
        ? `−${fmt(Math.abs(diff))}`
        : "✓ Correto"

    // Conciliação compacta
    const dc = item.digital_check || {}
    const recItems = [
      { key: "card", label: "Cartão" },
      { key: "pix",  label: "Pix" },
      { key: "ifood", label: "iFood" },
      { key: "delivery", label: "Del." },
    ]
    const recHtml = `<div class="rec-chips">${
      recItems.map(r => {
        if (!dc[r.key]) return `<span class="rec-chip none">${r.label}</span>`
        return dc[r.key] === "ok"
          ? `<span class="rec-chip ok">✓ ${r.label}</span>`
          : `<span class="rec-chip err">✗ ${r.label}</span>`
      }).join("")
    }</div>`

    // Aviso inline
    let noteHtml = ""
    if (item.note) {
      noteHtml = item.note_read
        ? `<button class="note-btn action-btn note-read note-inline-badge read" data-id="${item.id}" style="border:none;cursor:pointer">✓ Lido</button>`
        : `<button class="note-btn action-btn note-unread note-inline-badge unread" data-id="${item.id}" style="border:none;cursor:pointer">● Aviso</button>`
    }

    // Linha principal
    const tr = document.createElement("tr")
    tr.className = "reg-row"
    tr.dataset.id = item.id
    tr.innerHTML = `
      <td>
        <button class="reg-expand-btn" data-id="${item.id}" title="Ver detalhes">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
      </td>
      <td>${item.date ? (() => { const [y,m,d] = item.date.split("-"); return `${d}/${m}/${y}` })() : "—"}</td>
      <td>${item.kiosks?.name ?? "—"}</td>
      <td><span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px;background:${item.shift?.toLowerCase().startsWith("manh") ? "#e8f0fd" : "#f0effd"};color:${item.shift?.toLowerCase().startsWith("manh") ? "#1670e0" : "#6c63e8"}">${item.shift ?? "—"}</span></td>
      <td>${item.operator_name ?? "—"}</td>
      <td><strong>${fmt(total)}</strong></td>
      <td class="${diffClass}">${diffLabel}</td>
      <td>${recHtml}</td>
      <td class="actions-cell">
        ${noteHtml ? `<span style="margin-right:4px">${noteHtml}</span>` : ""}
        <button class="action-btn edit-btn" data-id="${item.id}" title="Editar">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button class="action-btn delete-btn" data-id="${item.id}" title="Excluir">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
        </button>
      </td>
    `

    // Maquininhas
    let maqsHtml = ""
    if (Array.isArray(item.machines) && item.machines.length > 0) {
      maqsHtml = `
        <div class="reg-maqs-list">
          ${item.machines.map(m => `
            <span class="reg-maq-chip">
              <strong>${m.name}</strong> ${fmt(m.value)}
            </span>`).join("")}
        </div>`
    } else if (item.machine_sales) {
      maqsHtml = `
        <div class="reg-maqs-list">
          <span class="reg-maq-chip"><strong>Maquininha</strong> ${fmt(item.machine_sales)}</span>
        </div>`
    }

    // Linha de detalhe
    const trDetail = document.createElement("tr")
    trDetail.className = "reg-detail-row"
    trDetail.dataset.id = item.id
    trDetail.innerHTML = `
      <td colspan="9" class="reg-detail-cell">
        <div class="reg-detail-grid">
          <div class="reg-detail-item">
            <div class="reg-detail-label">Abertura de caixa</div>
            <div class="reg-detail-value">${fmt(openingBal)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Vendas Dinheiro</div>
            <div class="reg-detail-value">${fmt(cashSales)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Vendas Pix</div>
            <div class="reg-detail-value">${fmt(pixSales)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">iFood</div>
            <div class="reg-detail-value">${fmt(ifood)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Delivery</div>
            <div class="reg-detail-value">${fmt(delivery)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Despesas</div>
            <div class="reg-detail-value danger">${fmt(expenses)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Saldo Esperado</div>
            <div class="reg-detail-value">${fmt(saldo)}</div>
          </div>
          <div class="reg-detail-item">
            <div class="reg-detail-label">Dinheiro Contado</div>
            <div class="reg-detail-value">${fmt(cash)}</div>
          </div>
        </div>
        ${maqsHtml}
      </td>
    `

    body.appendChild(tr)
    body.appendChild(trDetail)

    // Expandir ao clicar na linha ou botão
    const expandBtn = tr.querySelector(".reg-expand-btn")
    const toggleExpand = (e) => {
      // Não expande se clicar nos botões de ação ou aviso
      if (e.target.closest(".edit-btn") || e.target.closest(".delete-btn") || e.target.closest(".note-btn")) return
      tr.classList.toggle("expanded")
      trDetail.classList.toggle("open")
    }
    tr.addEventListener("click", toggleExpand)
  })

  document.getElementById("totalSales").textContent    = fmt(sumSales)
  document.getElementById("totalDigital").textContent  = fmt(sumDigital)
  document.getElementById("totalExpenses").textContent = fmt(sumExpenses)
  document.getElementById("totalSaldo").textContent    = fmt(sumSaldo)
  document.getElementById("totalDiff").textContent     = fmt(sumDiff)
  document.getElementById("totalCount").textContent    = data.length
  document.getElementById("countBadge").textContent    = `${data.length} registros`

  const chartLabels = data.map(item => item.date)
  const chartData   = data.map(item =>
    Number(item.total_sales) || ((Number(item.machine_sales)||0)+(Number(item.ifood_sales)||0)+(Number(item.delivery_sales)||0))
  )
  renderChart(chartLabels, chartData)
  renderNotes(data)
}

// ─── Caderno de avisos ────────────────────────────────────────────────────────
// ─── Estado dos filtros do caderno de avisos ─────────────────────────────────
let notesFilters = { dateFrom: "", dateTo: "", kiosk: "", status: "" }

// Guarda todos os avisos para filtrar client-side
let allNotesData = []

function renderNotes(data) {
  // Atualiza cache global de avisos
  allNotesData = data.filter(d => d.note)
  applyNotesFilters()
}

function applyNotesFilters() {
  const list  = document.getElementById("notesList")
  const badge = document.getElementById("notesBadge")

  let filtered = allNotesData.filter(item => {
    if (notesFilters.dateFrom && item.date < notesFilters.dateFrom) return false
    if (notesFilters.dateTo   && item.date > notesFilters.dateTo)   return false
    if (notesFilters.kiosk    && item.kiosk_id !== notesFilters.kiosk) return false
    if (notesFilters.status === "read"   && !item.note_read)  return false
    if (notesFilters.status === "unread" &&  item.note_read)  return false
    return true
  })

  badge.textContent = `${filtered.length} aviso${filtered.length !== 1 ? "s" : ""}`

  if (filtered.length === 0) {
    list.innerHTML = `<p style="color:var(--text-soft,#b0b0aa);font-size:13px;padding-top:1.25rem">Nenhum aviso encontrado para os filtros aplicados.</p>`
    return
  }

  list.innerHTML = filtered.map(item => `
    <div class="note-card ${item.note_read ? 'note-card--read' : ''}">
      <div class="note-card-meta">
        <span class="note-card-who">${item.operator_name ?? "Operador"}</span>
        <span class="note-card-when">${item.date} · ${item.shift ?? ""} · ${item.kiosks?.name ?? ""}</span>
        ${item.note_read
          ? '<span class="note-status-tag note-status-tag--read">✓ Lido</span>'
          : '<span class="note-status-tag note-status-tag--unread">Não lido</span>'}
      </div>
      <p class="note-card-text">${item.note}</p>
      ${item.note_reply ? `
        <div class="note-reply-box">
          <span class="note-reply-label">Resposta do admin</span>
          <p class="note-reply-text">${item.note_reply}</p>
        </div>` : ''}
    </div>
  `).join("")
}

// ─── Gráfico ──────────────────────────────────────────────────────────────────
function renderChart(labels, salesData) {
  const canvas = document.getElementById("salesChart")
  if (!canvas) return

  if (chartInstance) { chartInstance.destroy(); chartInstance = null }

  chartInstance = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [{
        label: "Vendas",
        data: salesData,
        borderColor: "#16a07a",
        backgroundColor: "rgba(22,160,122,0.06)",
        pointBackgroundColor: "#16a07a",
        pointBorderColor: "#ffffff",
        pointBorderWidth: 2,
        pointRadius: 5,
        tension: 0.4,
        fill: true,
        borderWidth: 2
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#ffffff",
          borderColor: "#e8e8e4",
          borderWidth: 1,
          titleColor: "#8a8a85",
          bodyColor: "#1a1a18",
          bodyFont: { weight: "600", size: 13 },
          padding: 10,
          callbacks: { label: ctx => ` ${fmt(ctx.raw)}` }
        }
      },
      scales: {
        x: {
          ticks: { color: "#b0b0aa", font: { size: 11, family: "'Plus Jakarta Sans', sans-serif" } },
          grid: { color: "#f0f0ec" }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: "#b0b0aa",
            font: { size: 11, family: "'Plus Jakarta Sans', sans-serif" },
            callback: v => `R$ ${Number(v).toFixed(0)}`
          },
          grid: { color: "#f0f0ec" }
        }
      }
    }
  })
}


// ─── EDIÇÃO ───────────────────────────────────────────────────────────────────
function openEditModal(id) {
  const item = allData.find(d => String(d.id) === String(id))
  if (!item) return

  document.getElementById("editId").value             = item.id
  document.getElementById("editDate").value            = item.date ?? ""
  document.getElementById("editShift").value           = item.shift ?? "manha"
  document.getElementById("editOperator").value        = item.operator_name ?? ""
  document.getElementById("editOpeningBalance").value  = fmtNum(item.opening_balance)
  document.getElementById("editCashSales").value       = fmtNum(item.cash_sales)
  document.getElementById("editPixSales").value        = fmtNum(item.pix_sales)
  document.getElementById("editIfood").value           = fmtNum(item.ifood_sales)
  document.getElementById("editDelivery").value        = fmtNum(item.delivery_sales)
  document.getElementById("editExpenses").value        = fmtNum(item.expenses)
  document.getElementById("editCash").value            = fmtNum(item.cash_counted)

  function recalcDiff() {
    const openingBal = parseFloat(document.getElementById("editOpeningBalance").value) || 0
    const cashSales  = parseFloat(document.getElementById("editCashSales").value)      || 0
    const pixSales   = parseFloat(document.getElementById("editPixSales").value)       || 0
    const ifood      = parseFloat(document.getElementById("editIfood").value)          || 0
    const delivery   = parseFloat(document.getElementById("editDelivery").value)       || 0
    const cash       = parseFloat(document.getElementById("editCash").value)           || 0
    const exp        = parseFloat(document.getElementById("editExpenses").value)       || 0
    const maq        = Number(item.machine_sales || 0)

    const totalSales   = cashSales + pixSales + maq + ifood + delivery
    // Despesas saem do caixa em dinheiro, reduzem o saldo esperado
    const expectedCash = openingBal + cashSales - exp
    const difference   = Math.round((cash - expectedCash) * 100) / 100

    document.getElementById("editTotalSales").value   = fmtNum(totalSales)
    document.getElementById("editExpectedCash").value = fmtNum(expectedCash)
    document.getElementById("editDifference").value   = fmtNum(difference)
  }

  recalcDiff() // Preenche os campos readonly ao abrir

  ;["editOpeningBalance","editCashSales","editPixSales","editIfood","editDelivery","editExpenses","editCash"].forEach(fieldId => {
    document.getElementById(fieldId).removeEventListener("input", recalcDiff)
    document.getElementById(fieldId).addEventListener("input", recalcDiff)
  })

  document.getElementById("editModal").style.display = "flex"

  // Carrega maquininhas do turno para vincular empresa
  renderEditMaquininhas(item)
}

async function saveEdit() {
  const id  = document.getElementById("editId").value
  const btn = document.getElementById("modalSave")
  btn.textContent = "Salvando…"
  btn.disabled = true

  const openingBalance = parseFloat(document.getElementById("editOpeningBalance").value) || 0
  const cashSales      = parseFloat(document.getElementById("editCashSales").value)       || 0
  const pixSales       = parseFloat(document.getElementById("editPixSales").value)        || 0
  const ifood          = parseFloat(document.getElementById("editIfood").value)           || 0
  const delivery       = parseFloat(document.getElementById("editDelivery").value)        || 0
  const expenses       = parseFloat(document.getElementById("editExpenses").value)        || 0
  const cash           = parseFloat(document.getElementById("editCash").value)            || 0
  const item           = allData.find(d => String(d.id) === String(id))
  const machineSales   = Number(item?.machine_sales || 0)

  // Mesma fórmula do operador (kiosk.js)
  const totalSales   = cashSales + pixSales + machineSales + ifood + delivery
  // Despesas saem do caixa em dinheiro, reduzem o saldo esperado
  const expectedCash = openingBalance + cashSales - expenses
  const difference   = Math.round((cash - expectedCash) * 100) / 100

  const shiftRaw = document.getElementById("editShift").value
  const shiftNorm = shiftRaw.toLowerCase().startsWith("manh") ? "manha" : "tarde"

  const updates = {
    date:            document.getElementById("editDate").value,
    shift:           shiftNorm,
    operator_name:   document.getElementById("editOperator").value,
    opening_balance: openingBalance,
    cash_sales:      cashSales,
    pix_sales:       pixSales,
    total_sales:     totalSales,
    ifood_sales:     ifood,
    delivery_sales:  delivery,
    expenses:        expenses,
    cash_counted:    cash,
    difference:      difference,
  }

  const { data: updated, error } = await supabase
    .from("shifts")
    .update(updates)
    .eq("id", String(id))
    .select()

  btn.textContent = "Salvar alterações"
  btn.disabled = false

  if (error) { showError(`Erro ao salvar: ${error.message}`); return }
  if (!updated || updated.length === 0) {
    showError("Sem permissão para editar este registro.")
    return
  }

closeEditModal()
loadDashboard()
const activeTab = location.hash.replace("#", "")
if (activeTab === "status") loadStatus()
}

function closeEditModal() {
  document.getElementById("editModal").style.display = "none"
}

// ─── EXCLUSÃO ─────────────────────────────────────────────────────────────────
function openDeleteModal(id) {
  document.getElementById("deleteId").value = id
  document.getElementById("deleteModal").style.display = "flex"
}

async function confirmDelete() {
  const id  = document.getElementById("deleteId").value
  const btn = document.getElementById("deleteConfirmBtn")
  btn.textContent = "Excluindo…"
  btn.disabled = true

  const { error } = await supabase.from("shifts").delete().eq("id", String(id))

  btn.textContent = "Sim, excluir"
  btn.disabled = false

  if (error) { showError(`Erro ao excluir: ${error.message}`); closeDeleteModal(); return }

  closeDeleteModal()
loadDashboard()
const activeTab = location.hash.replace("#", "")
if (activeTab === "status") loadStatus()
}

function closeDeleteModal() {
  document.getElementById("deleteModal").style.display = "none"
}

// ─── EXPORT EXCEL ─────────────────────────────────────────────────────────────
function exportExcel() {
  if (!allData.length) return

  const rows = allData.map(item => {
    const total = Number(item.total_sales) || (Number(item.machine_sales||0)+Number(item.ifood_sales||0)+Number(item.delivery_sales||0))
    const openingBal = Number(item.opening_balance) || 0
    const cashSales  = Number(item.cash_sales)      || 0
    const expenses   = Number(item.expenses)        || 0
    const cash       = Number(item.cash_counted)    || 0
    const saldoEsperado = openingBal + cashSales - expenses
    const diff       = Math.round((cash - saldoEsperado) * 100) / 100
    return {
      "Data":              item.date,
      "Quiosque":          item.kiosks?.name ?? "—",
      "Turno":             item.shift ?? "—",
      "Operador":          item.operator_name ?? "—",
      "Total Vendas":      total,
      "iFood":             Number(item.ifood_sales)    || 0,
      "Delivery":          Number(item.delivery_sales) || 0,
      "Despesas":          expenses,
      "Saldo Esperado":    saldoEsperado,
      "Dinheiro Contado":  cash,
      "Sobra/Falta":       diff,
    }
  })

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(rows)
  ws["!cols"] = [{wch:12},{wch:18},{wch:10},{wch:18},{wch:14},{wch:12},{wch:12},{wch:12},{wch:14},{wch:12},{wch:12}]
  XLSX.utils.book_append_sheet(wb, ws, "Registros")
  const period = { today:"hoje", month:"mes", all:"completo" }[currentFilter] ?? "export"
  XLSX.writeFile(wb, `kiosk_relatorio_${period}_${new Date().toLocaleDateString("en-CA")}.xlsx`)
}

// ─── EXPORT PDF ───────────────────────────────────────────────────────────────
function exportPDF() {
  if (!allData.length) return

  const period  = { today:"Hoje", month:"Este mês", all:"Todos os registros" }[currentFilter] ?? ""
  const genDate = new Date().toLocaleDateString("pt-BR")

  let sumSales = 0, sumDigital = 0, sumExpenses = 0, sumDiff = 0

  const rows = allData.map(item => {
    const total    = Number(item.total_sales) || (Number(item.machine_sales||0)+Number(item.ifood_sales||0)+Number(item.delivery_sales||0))
    const ifood    = Number(item.ifood_sales)    || 0
    const delivery = Number(item.delivery_sales) || 0
    const expenses = Number(item.expenses)       || 0
    const cash     = Number(item.cash_counted)   || 0
    const openingBal = Number(item.opening_balance) || 0
    const cashSales  = Number(item.cash_sales)      || 0
    const saldoEsperado = openingBal + cashSales - expenses
    const diff     = Math.round((cash - saldoEsperado) * 100) / 100
    sumSales += total; sumDigital += ifood+delivery; sumExpenses += expenses; sumDiff += diff

    const diffLabel = diff > 0 ? `+${fmt(diff)}` : diff < 0 ? fmt(diff) : "Correto"
    const diffColor = diff > 0 ? "#16a07a" : diff < 0 ? "#e05252" : "#8a8a85"

    return `<tr>
      <td>${item.date}</td><td>${item.kiosks?.name ?? "—"}</td>
      <td>${item.shift ?? "—"}</td><td>${item.operator_name ?? "—"}</td>
      <td><strong>${fmt(total)}</strong></td><td>${fmt(ifood+delivery)}</td>
      <td>${fmt(expenses)}</td><td>${fmt(saldoEsperado)}</td>
      <td style="color:${diffColor};font-weight:600">${diffLabel}</td>
    </tr>`
  }).join("")

  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"/>
<title>Relatório kiosys</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Segoe UI',Arial,sans-serif;color:#1a1a18;padding:32px;font-size:12px}
  .header{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:24px;border-bottom:2px solid #16a07a;padding-bottom:14px}
  .logo{font-size:18px;font-weight:700}.logo span{color:#16a07a}
  .meta{text-align:right;color:#8a8a85;font-size:11px}
  .summary{display:flex;gap:12px;margin-bottom:20px}
  .sum-card{flex:1;background:#f7f7f5;border:1px solid #e8e8e4;border-radius:8px;padding:10px 14px}
  .sum-label{font-size:10px;color:#8a8a85;text-transform:uppercase;letter-spacing:.6px;margin-bottom:4px}
  .sum-value{font-size:15px;font-weight:700}
  .sum-card.green .sum-value{color:#16a07a}.sum-card.red .sum-value{color:#e05252}
  table{width:100%;border-collapse:collapse}
  thead th{padding:8px 10px;background:#f7f7f5;border-bottom:1px solid #e8e8e4;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.6px;color:#8a8a85;white-space:nowrap}
  tbody td{padding:9px 10px;border-bottom:1px solid #f0f0ec;font-size:11px}
  tbody tr:last-child td{border-bottom:none}
  tbody tr:nth-child(even){background:#fafaf8}
  .footer{margin-top:20px;text-align:center;color:#b0b0aa;font-size:10px}
</style></head><body>
<div class="header">
  <div><div class="logo">kiosys<span>Admin</span></div><div style="color:#8a8a85;font-size:11px;margin-top:4px">Relatório — ${period}</div></div>
  <div class="meta">Gerado em ${genDate}<br>${allData.length} registros</div>
</div>
<div class="summary">
  <div class="sum-card green"><div class="sum-label">Total Vendas</div><div class="sum-value">${fmt(sumSales)}</div></div>
  <div class="sum-card"><div class="sum-label">iFood + Delivery</div><div class="sum-value">${fmt(sumDigital)}</div></div>
  <div class="sum-card red"><div class="sum-label">Despesas</div><div class="sum-value">${fmt(sumExpenses)}</div></div>
  <div class="sum-card"><div class="sum-label">Sobra / Falta total</div><div class="sum-value">${fmt(sumDiff)}</div></div>
</div>
<table><thead><tr>
  <th>Data</th><th>Quiosque</th><th>Turno</th><th>Operador</th>
  <th>Total Venda</th><th>iFood+Del.</th><th>Despesas</th><th>Saldo Esperado</th><th>Sobra/Falta</th>
</tr></thead><tbody>${rows}</tbody></table>
<div class="footer">kiosys · Relatório gerado automaticamente</div>
</body></html>`

  const win = window.open("", "_blank")
  win.document.write(html)
  win.document.close()
  win.onload = () => { win.print() }
}

// ─── Event listeners ──────────────────────────────────────────────────────────
document.querySelectorAll(".filter-bar button[data-filter]").forEach(btn => {
  btn.addEventListener("click", () => setFilter(btn.dataset.filter))
})

document.getElementById("kioskFilter").addEventListener("change", e => {
  currentKiosk = e.target.value
  loadDashboard()
})

document.getElementById("tableFilterToggle").addEventListener("click", () => {
  const panel = document.getElementById("tableFilterPanel")
  const isOpen = panel.classList.toggle("open")
  document.getElementById("tableFilterToggle").classList.toggle("active", isOpen)
})

document.getElementById("filterApplyBtn").addEventListener("click", () => {
  tableFilters.dateFrom = document.getElementById("filterDateFrom").value
  tableFilters.dateTo   = document.getElementById("filterDateTo").value
  tableFilters.operator = document.getElementById("filterOperator").value.trim()
  tableFilters.shift    = document.getElementById("filterShift").value
  renderTable()
})

;["filterDateFrom","filterDateTo","filterOperator"].forEach(id => {
  document.getElementById(id).addEventListener("keydown", e => {
    if (e.key === "Enter") document.getElementById("filterApplyBtn").click()
  })
})

document.getElementById("filterClearBtn").addEventListener("click", () => {
  tableFilters = { dateFrom:"", dateTo:"", operator:"", shift:"" }
  document.getElementById("filterDateFrom").value = ""
  document.getElementById("filterDateTo").value   = ""
  document.getElementById("filterOperator").value = ""
  document.getElementById("filterShift").value    = ""
  renderTable()
})

document.getElementById("dashboardBody").addEventListener("click", e => {
  const editBtn   = e.target.closest(".edit-btn")
  const deleteBtn = e.target.closest(".delete-btn")
  const noteBtn   = e.target.closest(".note-btn")
  if (editBtn)   openEditModal(editBtn.dataset.id)
  if (deleteBtn) openDeleteModal(deleteBtn.dataset.id)
  if (noteBtn)   openNoteModal(noteBtn.dataset.id)
})

function openNoteModal(id) {
  const item = allData.find(d => String(d.id) === String(id))
  if (!item) return

  document.getElementById("noteMetaText").textContent =
    `${item.operator_name ?? "Operador"} · ${item.date} · ${item.shift ?? ""} · ${item.kiosks?.name ?? ""}`
  document.getElementById("noteBodyText").textContent = item.note ?? ""

  // Status lido
  const readBadge = document.getElementById("noteReadBadge")
  readBadge.style.display = item.note_read ? "block" : "none"

  // Resposta existente
  const existingReply = document.getElementById("noteExistingReply")
  const replyText     = document.getElementById("noteReplyText")
  const replyInput    = document.getElementById("noteReplyInput")

  if (item.note_reply) {
    replyText.textContent = item.note_reply
    existingReply.style.display = "block"
    replyInput.value = item.note_reply
  } else {
    existingReply.style.display = "none"
    replyInput.value = ""
  }

  // Botão: se já lido muda texto
  const markBtn = document.getElementById("noteMarkReadBtn")
  markBtn.textContent = item.note_read ? "✓ Atualizar resposta" : "✓ Marcar como lido e responder"
  markBtn.dataset.id = id

  document.getElementById("noteModal").style.display = "flex"
}

document.getElementById("noteMarkReadBtn").addEventListener("click", async () => {
  const id    = document.getElementById("noteMarkReadBtn").dataset.id
  const reply = document.getElementById("noteReplyInput").value.trim() || null
  const btn   = document.getElementById("noteMarkReadBtn")

  btn.textContent = "Salvando…"
  btn.disabled = true

  const { error } = await supabase
    .from("shifts")
    .update({ note_read: true, note_reply: reply })
    .eq("id", String(id))

  btn.disabled = false

  if (error) {
    console.error(error)
    btn.textContent = "Erro ao salvar"
    return
  }

  // Atualiza cache local
  const item = allData.find(d => String(d.id) === String(id))
  if (item) { item.note_read = true; item.note_reply = reply }

  document.getElementById("noteModal").style.display = "none"
  renderTable()
})

document.getElementById("noteModalClose").addEventListener("click", () => { document.getElementById("noteModal").style.display = "none" })
document.getElementById("noteModalOk").addEventListener("click",    () => { document.getElementById("noteModal").style.display = "none" })
document.getElementById("noteModal").addEventListener("click", e => { if (e.target === e.currentTarget) document.getElementById("noteModal").style.display = "none" })

document.getElementById("modalClose").addEventListener("click",  closeEditModal)
document.getElementById("modalCancel").addEventListener("click", closeEditModal)
document.getElementById("modalSave").addEventListener("click",   saveEdit)
document.getElementById("editModal").addEventListener("click", e => { if (e.target === e.currentTarget) closeEditModal() })

document.getElementById("deleteModalClose").addEventListener("click", closeDeleteModal)
document.getElementById("deleteCancelBtn").addEventListener("click",  closeDeleteModal)
document.getElementById("deleteConfirmBtn").addEventListener("click", confirmDelete)
document.getElementById("deleteModal").addEventListener("click", e => { if (e.target === e.currentTarget) closeDeleteModal() })

document.getElementById("exportExcel").addEventListener("click", exportExcel)
document.getElementById("exportPDF").addEventListener("click",   exportPDF)

// ─── ALERTAS DE FALTA ────────────────────────────────────────────────────────
const ALERT_DISMISS_KEY = "alertDismissedDate"

function isAlertDismissedToday() {
  return localStorage.getItem(ALERT_DISMISS_KEY) === new Date().toLocaleDateString("en-CA")
}

function dismissAlert() {
  localStorage.setItem(ALERT_DISMISS_KEY, new Date().toLocaleDateString("en-CA"))
  const bar = document.getElementById("alertBar")
  if (bar) bar.style.display = "none"
}

async function loadAlerts() {
  const bar = document.getElementById("alertBar")
  if (!bar) return

  // Se já dispensou hoje, não mostra a barra (mas ainda carrega aba de histórico)
  if (isAlertDismissedToday()) {
    bar.style.display = "none"
    await loadAlertsTab()
    return
  }

  const today = new Date().toLocaleDateString("en-CA")

  const { data, error } = await supabase
    .from("shifts")
    .select("*, kiosks:kiosk_id(name)")
    .eq("date", today)
    .lt("difference", -10)

  if (error || !data || data.length === 0) {
    bar.style.display = "none"
    await loadAlertsTab()
    return
  }

  const items = data.map(s => {
    const diff  = Math.abs(Number(s.difference))
    const shift = s.shift?.toLowerCase().startsWith("manh") ? "Manhã" : "Tarde"
    return `<span class="alert-item">
      <strong>${s.kiosks?.name ?? "—"}</strong> · ${shift} · Falta ${fmt(diff)}
    </span>`
  }).join("")

  bar.innerHTML = `
    <div class="alert-bar-inner">
      <span class="alert-icon">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      </span>
      <span class="alert-label">Atenção — falta no caixa hoje:</span>
      <div class="alert-items">${items}</div>
      <button class="alert-close" id="alertClose">×</button>
    </div>
  `
  bar.style.display = "block"

  document.getElementById("alertClose").addEventListener("click", dismissAlert)

  await loadAlertsTab()
}

// ─── ABA ALERTAS (histórico completo) ────────────────────────────────────────
let alertsTabKiosk = ""
let alertsTabFrom  = ""
let alertsTabTo    = ""

async function loadAlertsTab() {
  const container = document.getElementById("alertsTabList")
  const badge     = document.getElementById("alertsTabBadge")
  if (!container) return

  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  let query = supabase
    .from("shifts")
    .select("*, kiosks:kiosk_id(name)")
    .lt("difference", -10)
    .order("date", { ascending: false })

  if (alertsTabKiosk) query = query.eq("kiosk_id", alertsTabKiosk)
  if (alertsTabFrom)  query = query.gte("date", alertsTabFrom)
  if (alertsTabTo)    query = query.lte("date", alertsTabTo)

  const { data, error } = await query

  if (error) {
    container.innerHTML = `<p style="color:var(--danger);font-size:13px;padding:1rem">Erro ao carregar alertas.</p>`
    return
  }

  if (badge) badge.textContent = `${(data||[]).length} alertas`

  if (!data || data.length === 0) {
    container.innerHTML = `<p style="color:var(--text-soft);font-size:13px;padding:1rem 0">Nenhuma falta registrada no período.</p>`
    return
  }

  container.innerHTML = data.map(s => {
    const diff  = Math.abs(Number(s.difference))
    const shift = s.shift?.toLowerCase().startsWith("manh") ? "Manhã" : "Tarde"
    const [y, m, d] = (s.date ?? "").split("-")
    const dateFmt = d ? `${d}/${m}/${y}` : s.date
    return `
      <div class="alert-history-card">
        <div class="alert-history-meta">
          <span class="alert-history-kiosk">${s.kiosks?.name ?? "—"}</span>
          <span class="alert-history-shift">${shift}</span>
        </div>
        <div class="alert-history-bottom">
          <div class="alert-history-info">
            <span class="alert-history-date">${dateFmt}</span>
            <span class="alert-history-op">${s.operator_name ?? "—"}</span>
          </div>
          <span class="alert-history-amount">Falta ${fmt(diff)}</span>
        </div>
      </div>`
  }).join("")
}

// ─── Filtros da aba alertas ───────────────────────────────────────────────────
const alertsKioskSel = document.getElementById("alertsKioskFilter")
const alertsFromIn   = document.getElementById("alertsDateFrom")
const alertsToIn     = document.getElementById("alertsDateTo")
const alertsApplyBtn = document.getElementById("alertsApplyBtn")
const alertsClearBtn = document.getElementById("alertsClearBtn")

function updateAlertsFilterDot() {
  const active = alertsTabKiosk || alertsTabFrom || alertsTabTo
  const dot = document.getElementById("alertsFilterDot")
  if (dot) dot.style.display = active ? "inline-block" : "none"
  const btn = document.getElementById("alertsFilterToggle")
  if (btn) btn.classList.toggle("has-filters", !!active)
}

const alertsFilterToggle = document.getElementById("alertsFilterToggle")
if (alertsFilterToggle) {
  alertsFilterToggle.addEventListener("click", () => {
    const panel = document.getElementById("alertsFilterPanel")
    const isOpen = panel.classList.toggle("open")
    alertsFilterToggle.classList.toggle("active", isOpen)
  })
}

if (alertsApplyBtn) {
  alertsApplyBtn.addEventListener("click", () => {
    alertsTabKiosk = alertsKioskSel?.value ?? ""
    alertsTabFrom  = alertsFromIn?.value  ?? ""
    alertsTabTo    = alertsToIn?.value    ?? ""
    updateAlertsFilterDot()
    loadAlertsTab()
  })
}

if (alertsClearBtn) {
  alertsClearBtn.addEventListener("click", () => {
    alertsTabKiosk = ""
    alertsTabFrom  = ""
    alertsTabTo    = ""
    if (alertsKioskSel) alertsKioskSel.value = ""
    if (alertsFromIn)   alertsFromIn.value   = ""
    if (alertsToIn)     alertsToIn.value     = ""
    updateAlertsFilterDot()
    loadAlertsTab()
  })
}

// ─── Filtros do caderno de avisos ────────────────────────────────────────────
const notesApplyBtn = document.getElementById("notesApplyBtn")
const notesClearBtn = document.getElementById("notesClearBtn")
const notesKioskSel = document.getElementById("notesKioskFilter")

function updateNotesFilterDot() {
  const active = Object.values(notesFilters).some(v => v !== "")
  const dot = document.getElementById("notesFilterDot")
  if (dot) dot.style.display = active ? "inline-block" : "none"
  const btn = document.getElementById("notesFilterToggle")
  if (btn) btn.classList.toggle("has-filters", active)
}

const notesFilterToggle = document.getElementById("notesFilterToggle")
if (notesFilterToggle) {
  notesFilterToggle.addEventListener("click", () => {
    const panel = document.getElementById("notesFilterPanel")
    const isOpen = panel.classList.toggle("open")
    notesFilterToggle.classList.toggle("active", isOpen)
  })
}

if (notesApplyBtn) {
  notesApplyBtn.addEventListener("click", () => {
    notesFilters.dateFrom = document.getElementById("notesDateFrom").value
    notesFilters.dateTo   = document.getElementById("notesDateTo").value
    notesFilters.kiosk    = notesKioskSel?.value ?? ""
    notesFilters.status   = document.getElementById("notesStatusFilter").value
    updateNotesFilterDot()
    applyNotesFilters()
  })
}

if (notesClearBtn) {
  notesClearBtn.addEventListener("click", () => {
    notesFilters = { dateFrom: "", dateTo: "", kiosk: "", status: "" }
    document.getElementById("notesDateFrom").value    = ""
    document.getElementById("notesDateTo").value      = ""
    document.getElementById("notesStatusFilter").value = ""
    if (notesKioskSel) notesKioskSel.value = ""
    updateNotesFilterDot()
    applyNotesFilters()
  })
}

// ─── ABA EQUIPE ──────────────────────────────────────────────────────────────
async function loadTeam() {
  const container = document.getElementById("teamList")
  if (!container) return
  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  const { data, error } = await supabase
    .from("profiles")
    .select("*, kiosks:kiosk_id(name)")
    .eq("company_id", profile.company_id)
    .order("role")

  if (error) {
    container.innerHTML = `<p style="color:var(--danger);font-size:13px">Erro ao carregar equipe.</p>`
    return
  }

  document.getElementById("teamBadge").textContent = `${(data || []).length} membros`

  if (!data || data.length === 0) {
    container.innerHTML = `<p style="color:var(--text-soft);font-size:13px">Nenhum membro cadastrado.</p>`
    return
  }

  const roleLabel = { admin: "Admin", manager: "Gerente", operator: "Operador" }
  const roleMod   = { admin: "purple", manager: "blue", operator: "green" }

  container.innerHTML = data.map(m => `
    <div class="team-row">
      <div class="team-avatar">${(m.email?.[0] || "?").toUpperCase()}</div>
      <div class="team-info">
        <span class="team-email">${m.email}</span>
        <span class="team-kiosk">${m.kiosks?.name ?? "—"}</span>
      </div>
      <span class="team-role team-role--${roleMod[m.role] || "neutral"}">${roleLabel[m.role] || m.role}</span>
      ${m.id !== profile.id ? `
      <button class="action-btn delete-btn team-delete-btn" data-id="${m.id}" data-email="${m.email}" title="Remover">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
      </button>` : `<span style="width:28px"></span>`}
    </div>
  `).join("")

  // Listeners de exclusão
  container.querySelectorAll(".team-delete-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.getElementById("teamDeleteEmail").textContent = btn.dataset.email
      document.getElementById("teamDeleteId").value = btn.dataset.id
      document.getElementById("teamDeleteModal").style.display = "flex"
    })
  })
}

// Criar usuário via Edge Function
document.getElementById("teamCreateBtn")?.addEventListener("click", async () => {
  const email    = document.getElementById("teamEmail").value.trim()
  const password = document.getElementById("teamPassword").value.trim()
  const role     = document.getElementById("teamRole").value
  const kioskSel = document.getElementById("teamKiosk")
  const kiosk_id = kioskSel?.value || null
  const kioskName = kioskSel?.options[kioskSel.selectedIndex]?.dataset.name || ""

  if (!email || !password) {
    showTeamMsg("Preencha email e senha.", true); return
  }
  if (password.length < 6) {
    showTeamMsg("Senha deve ter ao menos 6 caracteres.", true); return
  }
  if (role === "operator" && !kiosk_id) {
    showTeamMsg("Selecione um quiosque para o operador.", true); return
  }

  const btn = document.getElementById("teamCreateBtn")
  btn.disabled = true
  btn.textContent = "Criando..."

  const { data: { session } } = await supabase.auth.getSession()

  try {
    const res = await fetch("https://tapjpkwkmuiviqrxotyw.supabase.co/functions/v1/create-user", {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${session.access_token}`
      },
      body: JSON.stringify({
        email,
        password,
        role,
        kiosk_id:   role === "operator" ? kiosk_id : null,
        company_id: profile.company_id
      })
    })

    const result = await res.json()

    if (!res.ok || result.error) {
      showTeamMsg(result.error || "Erro ao criar usuário.", true)
    } else {
      showTeamMsg("Usuário criado com sucesso!")
      document.getElementById("teamEmail").value    = ""
      document.getElementById("teamPassword").value = ""
      loadTeam()
    }
  } catch (err) {
    showTeamMsg("Erro de conexão. Tente novamente.", true)
  }

  btn.disabled = false
  btn.textContent = "Criar usuário"
})

function showTeamMsg(msg, isError = false) {
  const el = document.getElementById("teamMsg")
  if (!el) return
  el.textContent = msg
  el.style.color = isError ? "var(--danger)" : "var(--accent)"
  el.style.display = "block"
  setTimeout(() => { el.style.display = "none" }, 4000)
}

// Modal de confirmação de exclusão
document.getElementById("teamDeleteConfirm")?.addEventListener("click", async () => {
  const userId = document.getElementById("teamDeleteId").value
  console.log("userId capturado:", userId)
  if (!userId) return

  
  const btn = document.getElementById("teamDeleteConfirm")
  btn.disabled = true
  btn.textContent = "Removendo..."

  const { data: { session } } = await supabase.auth.getSession()

  // Deleta o profile (o auth user pode ser deletado via service_role se necessário)
  const { error } = await supabase
    .from("profiles")
    .delete()
    .eq("id", userId)

  btn.disabled = false
  btn.textContent = "Sim, remover"
  document.getElementById("teamDeleteModal").style.display = "none"

  if (error) {
    showTeamMsg("Erro ao remover usuário.", true)
    return
  }

  showTeamMsg("Usuário removido.")
  loadTeam()
})

document.getElementById("teamDeleteCancel")?.addEventListener("click", () => {
  document.getElementById("teamDeleteModal").style.display = "none"
})
document.getElementById("teamDeleteClose")?.addEventListener("click", () => {
  document.getElementById("teamDeleteModal").style.display = "none"
})

// ─── GERENCIAR QUIOSQUES ─────────────────────────────────────────────────────
async function loadKiosksMgmt() {
  const container = document.getElementById("kiosksMgmtList")
  const badge     = document.getElementById("kiosksMgmtBadge")
  if (!container) return

  const { data, error } = await supabase
    .from("kiosks")
    .select("id, name")
    .order("name")

  if (error) { console.error(error); return }

  if (badge) badge.textContent = `${(data || []).length} quiosques`

  if (!data || data.length === 0) {
    container.innerHTML = `<p class="pm-hint">Nenhum quiosque cadastrado ainda.</p>`
    return
  }

  container.innerHTML = data.map(k => `
    <div class="pm-item" data-id="${k.id}">
      <span class="pm-item-order">🏪</span>
      <input class="pm-item-input kiosk-name-input" type="text" value="${k.name}" data-id="${k.id}" maxlength="60" />
      <button class="pm-save-btn kiosk-save-btn" data-id="${k.id}" title="Salvar nome">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="pm-delete-btn kiosk-del-btn" data-id="${k.id}" data-name="${k.name}" title="Excluir">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
      </button>
    </div>
  `).join("")

  // Salvar nome
  container.querySelectorAll(".kiosk-save-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id    = btn.dataset.id
      const input = container.querySelector(`.kiosk-name-input[data-id="${id}"]`)
      const name  = input?.value.trim()
      if (!name) return

      btn.disabled = true
      const { error } = await supabase.from("kiosks").update({ name }).eq("id", id)
      btn.disabled = false
      if (error) { showKioskMsg("Erro ao salvar.", true); return }

      btn.style.color = "var(--accent)"
      setTimeout(() => btn.style.color = "", 1500)
      reloadKioskSelects()
    })
  })

  // Excluir
  container.querySelectorAll(".kiosk-del-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.getElementById("kioskDeleteName").textContent = `"${btn.dataset.name}"`
      document.getElementById("kioskDeleteId").value = btn.dataset.id
      document.getElementById("kioskDeleteModal").style.display = "flex"
    })
  })
}

function showKioskMsg(msg, isError = false) {
  const el = document.getElementById("kiosksMgmtMsg")
  if (!el) return
  el.textContent = msg
  el.style.color = isError ? "var(--danger)" : "var(--accent)"
  el.style.display = "block"
  setTimeout(() => el.style.display = "none", 3500)
}

// Recarrega todos os selects de quiosques após criar/editar/excluir
async function reloadKioskSelects() {
  const { data } = await supabase.from("kiosks").select("id, name").order("name")
  if (!data) return
  kiosksList = data

  const repopulate = (selId, addBlank, blankLabel) => {
    const sel = document.getElementById(selId)
    if (!sel) return
    const current = sel.value
    sel.innerHTML = addBlank ? `<option value="">${blankLabel}</option>` : ""
    data.forEach(k => {
      const opt = document.createElement("option")
      opt.value = k.id
      opt.textContent = k.name
      sel.appendChild(opt)
    })
    sel.value = current
  }

  repopulate("kioskFilter",   true,  "Todos os quiosques")
  repopulate("teamKiosk",     true,  "Selecione…")
  repopulate("alertsKioskFilter", true, "Todos")
  repopulate("notesKioskFilter",  true, "Todos")
  repopulate("cartoesKioskFilter", true, "Todos os quiosques")
}

// Adicionar quiosque
document.getElementById("kiosksMgmtAddBtn")?.addEventListener("click", async () => {
  const input = document.getElementById("kiosksMgmtName")
  const name  = input?.value.trim()
  if (!name) return

  const btn = document.getElementById("kiosksMgmtAddBtn")
  btn.disabled = true

  const { error } = await supabase
    .from("kiosks")
    .insert([{ name, company_id: profile.company_id }])

  btn.disabled = false

  if (error) { showKioskMsg("Erro ao criar quiosque.", true); return }

  input.value = ""
  showKioskMsg("Quiosque criado!")
  loadKiosksMgmt()
  reloadKioskSelects()
})

document.getElementById("kiosksMgmtName")?.addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("kiosksMgmtAddBtn")?.click()
})

// Confirmar exclusão
document.getElementById("kioskDeleteConfirm")?.addEventListener("click", async () => {
  const id = document.getElementById("kioskDeleteId").value
  if (!id) return

  const btn = document.getElementById("kioskDeleteConfirm")
  btn.disabled = true
  btn.textContent = "Excluindo..."

  const { error } = await supabase.from("kiosks").delete().eq("id", id)

  btn.disabled = false
  btn.textContent = "Sim, excluir"
  document.getElementById("kioskDeleteModal").style.display = "none"

  if (error) { showKioskMsg("Erro ao excluir.", true); return }

  showKioskMsg("Quiosque excluído.")
  loadKiosksMgmt()
  reloadKioskSelects()
})

document.getElementById("kioskDeleteCancel")?.addEventListener("click", () => {
  document.getElementById("kioskDeleteModal").style.display = "none"
})
document.getElementById("kioskDeleteClose")?.addEventListener("click", () => {
  document.getElementById("kioskDeleteModal").style.display = "none"
})

// ─── CONSOLIDAÇÃO DE CARTÕES ─────────────────────────────────────────────────
let cartoesFilters = { dateFrom: "", dateTo: "", kiosk: "", empresa: "", bandeira: "", forma: "", status: "" }
let allCartoesData = []   // cache das transações com taxas já mescladas
let maquininhaEmpresaMap = {}  // "nome_maquininha" → { empresa_nome, cnpj }

async function loadCardConsolidation() {
  const body = document.getElementById("cartoesBody")
  if (!body) return
  body.innerHTML = `<tr><td colspan="12" class="loading"><span class="spinner"></span> carregando...</td></tr>`

  // Busca transações, taxas e vínculos em paralelo
  const [txRes, ratesRes, vinculosRes] = await Promise.all([
    supabase
      .from("card_transactions")
      .select("*, kiosks:kiosk_id(name)")
      .order("shift_date", { ascending: false }),
    supabase
      .from("card_rates")
      .select("bandeira, forma, taxa, prazo_dias")
      .eq("company_id", profile.company_id),
    supabase
      .from("maquininha_empresas")
      .select("nome_maquininha, empresa_nome, cnpj")
      .eq("company_id", profile.company_id)
  ])

  if (txRes.error) {
    body.innerHTML = `<tr><td colspan="12" class="loading">Erro ao carregar transações.</td></tr>`
    return
  }

  // Mapa de taxas
  const ratesMap = {}
  ;(ratesRes.data || []).forEach(r => {
    ratesMap[`${r.bandeira}|${r.forma}`] = { taxa: Number(r.taxa) || 0, prazo: Number(r.prazo_dias) || 1 }
  })

  // Mapa de vínculos maquininha → empresa
  maquininhaEmpresaMap = {}
  ;(vinculosRes.data || []).forEach(v => {
    maquininhaEmpresaMap[v.nome_maquininha?.trim().toLowerCase()] = {
      empresa_nome: v.empresa_nome,
      cnpj: v.cnpj
    }
  })

  // Atualiza select de empresa no filtro
  popularEmpresaFilterSelect()

  const today = new Date().toLocaleDateString("en-CA")

  allCartoesData = (txRes.data || []).map(tx => {
    const key    = `${tx.bandeira}|${tx.forma}`
    const rate   = ratesMap[key] || { taxa: 0, prazo: tx.forma === "credito" ? 30 : 1 }
    const bruto  = Number(tx.valor_bruto) || 0
    const taxa   = rate.taxa
    const valorTaxa = Math.round(bruto * taxa / 100 * 100) / 100
    const liquido   = Math.round((bruto - valorTaxa) * 100) / 100

    const saleDate = new Date(tx.shift_date + "T00:00:00")
    saleDate.setDate(saleDate.getDate() + rate.prazo)
    const receiveDate = saleDate.toLocaleDateString("en-CA")

    // Vincula empresa pelo nome da maquininha
    const vinculo = maquininhaEmpresaMap[tx.maquininha?.trim().toLowerCase()] || null

    return { ...tx, taxa, valorTaxa, liquido, receiveDate,
      status: receiveDate <= today ? "recebido" : "pendente",
      empresa_nome: vinculo?.empresa_nome ?? null,
      cnpj: vinculo?.cnpj ?? null
    }
  })

  renderCartoesTable()
  updateCartoesCards()
  renderReceivableAlerts()
}

function popularEmpresaFilterSelect() {
  const sel = document.getElementById("cartoesEmpresaFilter")
  if (!sel) return
  const current = sel.value
  sel.innerHTML = `<option value="">Todas</option>`
  const empresas = [...new Set(Object.values(maquininhaEmpresaMap).map(v => v.empresa_nome))].sort()
  empresas.forEach(e => {
    const opt = document.createElement("option")
    opt.value = e
    opt.textContent = e
    sel.appendChild(opt)
  })
  sel.value = current
}

function applyCartoesFilters() {
  return allCartoesData.filter(tx => {
    if (cartoesFilters.dateFrom && tx.shift_date < cartoesFilters.dateFrom) return false
    if (cartoesFilters.dateTo   && tx.shift_date > cartoesFilters.dateTo)   return false
    if (cartoesFilters.kiosk    && tx.kiosk_id !== cartoesFilters.kiosk)    return false
    if (cartoesFilters.empresa  && tx.empresa_nome !== cartoesFilters.empresa) return false
    if (cartoesFilters.bandeira && tx.bandeira !== cartoesFilters.bandeira)  return false
    if (cartoesFilters.forma    && tx.forma    !== cartoesFilters.forma)     return false
    if (cartoesFilters.status   && tx.status   !== cartoesFilters.status)    return false
    return true
  })
}

const BANDEIRA_LABEL = {
  visa: "Visa", elo: "Elo", mastercard: "Mastercard",
  boleria: "Boleria", alelo: "Alelo", sodexo: "Sodexo"
}
const FORMA_LABEL = { debito: "Débito", credito: "Crédito", voucher: "Voucher" }
const FORMA_COLOR = { debito: "#2563eb", credito: "#7c3aed", voucher: "#16a07a" }

function renderCartoesTable() {
  const body = document.getElementById("cartoesBody")
  if (!body) return
  const data = applyCartoesFilters()
  const badge = document.getElementById("cartoesCountBadge")
  if (badge) badge.textContent = `${data.length} transaç${data.length !== 1 ? "ões" : "ão"}`

  if (data.length === 0) {
    body.innerHTML = `<tr><td colspan="12" class="loading">Nenhuma transação no período.</td></tr>`
    return
  }

  body.innerHTML = data.map(tx => {
    const [y, m, d]   = (tx.shift_date   || "").split("-")
    const [ry,rm,rd]  = (tx.receiveDate  || "").split("-")
    const dateFmt     = d  ? `${d}/${m}/${y}`   : tx.shift_date
    const recFmt      = rd ? `${rd}/${rm}/${ry}` : tx.receiveDate
    const isToday     = tx.receiveDate === new Date().toLocaleDateString("en-CA")
    const isSoon      = tx.status === "pendente" && tx.receiveDate <= (() => {
      const d7 = new Date(); d7.setDate(d7.getDate() + 7); return d7.toLocaleDateString("en-CA")
    })()
    const recStyle = isToday ? "color:#e05252;font-weight:700" : isSoon ? "color:#d97706;font-weight:600" : ""
    const statusHtml = tx.status === "recebido"
      ? `<span style="font-size:11px;font-weight:600;color:#16a07a">✅ Recebido</span>`
      : isToday
        ? `<span style="font-size:11px;font-weight:700;color:#e05252">🔴 Hoje!</span>`
        : isSoon
          ? `<span style="font-size:11px;font-weight:600;color:#d97706">⏳ Em breve</span>`
          : `<span style="font-size:11px;color:#8a8a85">Pendente</span>`

    const empresaHtml = tx.empresa_nome
      ? `<span style="font-size:11px;font-weight:600;color:#1a1a18">${tx.empresa_nome}</span>${tx.cnpj ? `<br><span style="font-size:10px;color:#8a8a85">${tx.cnpj}</span>` : ""}`
      : `<span style="color:#b0b0aa;font-size:11px">—</span>`

    return `<tr>
      <td>${dateFmt}</td>
      <td style="${recStyle}">${recFmt}</td>
      <td>${empresaHtml}</td>
      <td>${tx.kiosks?.name ?? "—"}</td>
      <td>${tx.maquininha ?? "—"}</td>
      <td>${BANDEIRA_LABEL[tx.bandeira] ?? tx.bandeira}</td>
      <td><span style="font-size:11px;font-weight:600;color:${FORMA_COLOR[tx.forma] ?? "#8a8a85"}">${FORMA_LABEL[tx.forma] ?? tx.forma}</span></td>
      <td><strong>${fmt(tx.valor_bruto)}</strong></td>
      <td>${tx.taxa > 0 ? tx.taxa.toFixed(2) + "%" : "—"}</td>
      <td>${tx.valorTaxa > 0 ? fmt(tx.valorTaxa) : "—"}</td>
      <td><strong>${fmt(tx.liquido)}</strong></td>
      <td>${statusHtml}</td>
    </tr>`
  }).join("")
}

function updateCartoesCards() {
  const data = applyCartoesFilters()
  const bruto   = data.reduce((s, tx) => s + (Number(tx.valor_bruto) || 0), 0)
  const taxas   = data.reduce((s, tx) => s + (tx.valorTaxa || 0), 0)
  const liquido = data.reduce((s, tx) => s + (tx.liquido || 0), 0)

  const today = new Date()
  const d7    = new Date(); d7.setDate(d7.getDate() + 7)
  const d7Str = d7.toLocaleDateString("en-CA")
  const todayStr = today.toLocaleDateString("en-CA")

  const breve = allCartoesData
    .filter(tx => tx.status === "pendente" && tx.receiveDate >= todayStr && tx.receiveDate <= d7Str)
    .reduce((s, tx) => s + (tx.liquido || 0), 0)

  const el = id => document.getElementById(id)
  if (el("cartoesBruto"))       el("cartoesBruto").textContent   = fmt(bruto)
  if (el("cartoesTaxas"))       el("cartoesTaxas").textContent   = fmt(taxas)
  if (el("cartoesLiquido"))     el("cartoesLiquido").textContent = fmt(liquido)
  if (el("cartoesReceberBreve")) el("cartoesReceberBreve").textContent = fmt(breve)

  // Cards por empresa
  const empresasSection = document.getElementById("cartoesEmpresasCards")
  const empresasInner   = document.getElementById("cartoesEmpresasCardsInner")
  if (empresasSection && empresasInner) {
    const porEmpresa = {}
    data.forEach(tx => {
      const nome = tx.empresa_nome ?? "Sem vínculo"
      if (!porEmpresa[nome]) porEmpresa[nome] = { bruto: 0, liquido: 0 }
      porEmpresa[nome].bruto   += Number(tx.valor_bruto) || 0
      porEmpresa[nome].liquido += tx.liquido || 0
    })
    const empresas = Object.entries(porEmpresa)
    if (empresas.length <= 1) {
      empresasSection.style.display = "none"
    } else {
      const COLORS = ["green","blue","purple","orange","neutral"]
      empresasInner.innerHTML = empresas.map(([nome, vals], i) => `
        <div class="card ${COLORS[i % COLORS.length]}">
          <div class="card-label"><span class="card-dot"></span>${nome}</div>
          <div class="card-value" style="font-size:15px">${fmt(vals.liquido)}</div>
          <div style="font-size:11px;color:var(--text-soft,#8a8a85);margin-top:2px">Bruto: ${fmt(vals.bruto)}</div>
        </div>`).join("")
      empresasSection.style.display = "block"
    }
  }
}

// Alertas de recebimentos chegando — aparece na aba Cartões e no alertBar do dashboard
const CARTOES_ALERT_DISMISS_KEY = "cartoesAlertDismissedDate"

function isCartoesAlertDismissedToday() {
  return localStorage.getItem(CARTOES_ALERT_DISMISS_KEY) === new Date().toLocaleDateString("en-CA")
}

function dismissCartoesAlert() {
  localStorage.setItem(CARTOES_ALERT_DISMISS_KEY, new Date().toLocaleDateString("en-CA"))
  const box = document.getElementById("cartoesAlertasRecebimento")
  if (box) box.style.display = "none"
}

function renderReceivableAlerts() {
  const today = new Date().toLocaleDateString("en-CA")
  const d3    = new Date(); d3.setDate(d3.getDate() + 3)
  const d3Str = d3.toLocaleDateString("en-CA")

  const alertas = allCartoesData.filter(tx =>
    tx.status === "pendente" &&
    tx.receiveDate >= today &&
    tx.receiveDate <= d3Str
  )

  // Bloco interno da aba Cartões
  const cartoesAlertBox = document.getElementById("cartoesAlertasRecebimento")
  if (cartoesAlertBox) {
    if (alertas.length === 0 || isCartoesAlertDismissedToday()) {
      cartoesAlertBox.style.display = "none"
    } else {
      const total = alertas.reduce((s, tx) => s + (tx.liquido || 0), 0)
      const items = alertas.slice(0, 5).map(tx => {
        const [ry,rm,rd] = (tx.receiveDate || "").split("-")
        const recFmt = rd ? `${rd}/${rm}/${ry}` : tx.receiveDate
        const isToday = tx.receiveDate === today
        return `<span class="alert-item"><strong>${BANDEIRA_LABEL[tx.bandeira] ?? tx.bandeira}</strong> · ${FORMA_LABEL[tx.forma] ?? tx.forma} · ${fmt(tx.liquido)} · ${isToday ? "<strong>Hoje</strong>" : recFmt}</span>`
      }).join("")
      const mais = alertas.length > 5 ? `<span class="alert-item" style="color:#8a8a85">+${alertas.length - 5} mais...</span>` : ""
      cartoesAlertBox.innerHTML = `
        <div class="alert-bar-inner" style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;color:#92400e">
          <span class="alert-icon">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          </span>
          <span class="alert-label">Recebimentos nos próximos 3 dias — ${fmt(total)} líquido:</span>
          <div class="alert-items">${items}${mais}</div>
          <button id="cartoesAlertClose" style="margin-left:auto;background:none;border:none;cursor:pointer;color:#92400e;font-size:18px;line-height:1;padding:0 4px;opacity:.7" title="Fechar até amanhã">×</button>
        </div>`
      cartoesAlertBox.style.display = "block"

      document.getElementById("cartoesAlertClose")?.addEventListener("click", dismissCartoesAlert)
    }
  }

  // Injeta também no alertBar global
  injectReceivableInAlertBar(alertas)
}

function injectReceivableInAlertBar(alertas) {
  if (!alertas || alertas.length === 0) return
  const bar = document.getElementById("alertBar")
  if (!bar) return

  const todayStr = new Date().toLocaleDateString("en-CA")
  const total = alertas.reduce((s, tx) => s + (tx.liquido || 0), 0)
  const todayItems = alertas.filter(tx => tx.receiveDate === todayStr)
  const labelPrimary = todayItems.length > 0
    ? `💳 ${todayItems.length} recebimento${todayItems.length > 1 ? "s" : ""} hoje — ${fmt(total)} líquido`
    : `💳 Recebimentos chegando (próx. 3 dias) — ${fmt(total)} líquido`

  // Badge na aba Cartões
  const cartoesBadge = document.getElementById("cartoesBadge")
  if (cartoesBadge) {
    cartoesBadge.textContent = alertas.length
    cartoesBadge.style.display = "inline-flex"
  }

  if (bar.style.display === "none" && todayItems.length === 0) return
  if (bar.querySelector(".receivable-alert-inline")) return

  const div = document.createElement("div")
  div.className = "receivable-alert-inline"
  div.style.cssText = "background:#fffbeb;border-top:1px solid #fde68a;padding:8px 16px;font-size:12px;color:#92400e;display:flex;align-items:center;gap:8px"
  div.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
    <span>${labelPrimary}</span>
    <a href="#cartoes" style="margin-left:auto;font-size:11px;color:#92400e;font-weight:600;text-decoration:underline" onclick="document.querySelector('[data-tab=cartoes]').click();return false">Ver detalhes →</a>`
  bar.appendChild(div)
  bar.style.display = "block"
}

// Toggle do painel de filtros de Cartões
document.getElementById("cartoesFilterToggle")?.addEventListener("click", () => {
  const panel = document.getElementById("cartoesFilterPanel")
  const isOpen = panel.classList.toggle("open")
  document.getElementById("cartoesFilterToggle").classList.toggle("active", isOpen)
})

function updateCartoesFilterDot() {
  const active = Object.values(cartoesFilters).some(v => v !== "")
  const dot = document.getElementById("cartoesFilterDot")
  if (dot) dot.style.display = active ? "inline-block" : "none"
  const btn = document.getElementById("cartoesFilterToggle")
  if (btn) btn.classList.toggle("has-filters", active)
}

// Event listeners dos filtros de Cartões
document.getElementById("cartoesApplyBtn")?.addEventListener("click", () => {
  cartoesFilters.dateFrom  = document.getElementById("cartoesDateFrom")?.value  ?? ""
  cartoesFilters.dateTo    = document.getElementById("cartoesDateTo")?.value    ?? ""
  cartoesFilters.kiosk     = document.getElementById("cartoesKioskFilter")?.value ?? ""
  cartoesFilters.empresa   = document.getElementById("cartoesEmpresaFilter")?.value ?? ""
  cartoesFilters.bandeira  = document.getElementById("cartoesBandeiraFilter")?.value ?? ""
  cartoesFilters.forma     = document.getElementById("cartoesFormaFilter")?.value ?? ""
  cartoesFilters.status    = document.getElementById("cartoesStatusFilter")?.value ?? ""
  updateCartoesFilterDot()
  renderCartoesTable()
  updateCartoesCards()
})

document.getElementById("cartoesClearBtn")?.addEventListener("click", () => {
  cartoesFilters = { dateFrom: "", dateTo: "", kiosk: "", empresa: "", bandeira: "", forma: "", status: "" }
  ;["cartoesDateFrom","cartoesDateTo","cartoesKioskFilter","cartoesEmpresaFilter","cartoesBandeiraFilter","cartoesFormaFilter","cartoesStatusFilter"]
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = "" })
  updateCartoesFilterDot()
  renderCartoesTable()
  updateCartoesCards()
})

// ─── TAXAS DE CARTÃO (Configurações) ─────────────────────────────────────────
const BANDEIRA_ORDER = [
  ["visa","debito"],["elo","debito"],["mastercard","debito"],
  ["visa","credito"],["elo","credito"],["mastercard","credito"],
  ["boleria","voucher"],["alelo","voucher"],["sodexo","voucher"]
]

async function loadCardRates() {
  const container = document.getElementById("cardRatesList")
  if (!container) return
  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  const { data, error } = await supabase
    .from("card_rates")
    .select("id, bandeira, forma, taxa, prazo_dias")
    .eq("company_id", profile.company_id)

  if (error) {
    container.innerHTML = `<p style="color:var(--danger);font-size:13px">Erro ao carregar taxas.</p>`
    return
  }

  // Mapa para acesso rápido
  const rateMap = {}
  ;(data || []).forEach(r => { rateMap[`${r.bandeira}|${r.forma}`] = r })

  const SECTION_LABELS = {
    debito: "Débito", credito: "Crédito", voucher: "Vale Alimentação / Voucher"
  }

  let lastForma = null
  const rows = BANDEIRA_ORDER.map(([bandeira, forma]) => {
    const rate = rateMap[`${bandeira}|${forma}`]
    const taxa = rate ? Number(rate.taxa) : 0
    const prazo = rate ? Number(rate.prazo_dias) : (forma === "credito" ? 30 : 1)
    const id   = rate?.id ?? ""

    let header = ""
    if (forma !== lastForma) {
      lastForma = forma
      header = `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--text-soft,#8a8a85);padding:12px 0 6px;border-top:1px solid var(--border,#e8e8e4);margin-top:4px">${SECTION_LABELS[forma]}</div>`
    }

    return `${header}
    <div class="pm-item" style="align-items:center;gap:10px">
      <span style="min-width:90px;font-size:13px;font-weight:500">${BANDEIRA_LABEL[bandeira] ?? bandeira}</span>
      <span style="font-size:11px;color:var(--text-soft,#8a8a85);min-width:58px">${FORMA_LABEL[forma] ?? forma}</span>
      <span style="font-size:11px;color:var(--text-soft,#8a8a85)">Taxa:</span>
      <input class="pm-item-input rate-input" type="number" step="0.01" min="0" max="100"
        value="${taxa.toFixed(2)}"
        data-bandeira="${bandeira}" data-forma="${forma}" data-id="${id}"
        style="width:80px;text-align:right" />
      <span style="font-size:12px;color:var(--text-soft,#8a8a85)">%</span>
      <span style="font-size:11px;color:var(--text-soft,#8a8a85);margin-left:8px">Prazo:</span>
      <input class="pm-item-input prazo-input" type="number" step="1" min="0" max="90"
        value="${prazo}"
        data-bandeira="${bandeira}" data-forma="${forma}" data-id="${id}"
        style="width:56px;text-align:right" />
      <span style="font-size:11px;color:var(--text-soft,#8a8a85)">dias</span>
      <button class="pm-save-btn rate-save-btn" data-bandeira="${bandeira}" data-forma="${forma}" title="Salvar taxa">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
    </div>`
  }).join("")

  container.innerHTML = rows

  // Listeners de salvar
  container.querySelectorAll(".rate-save-btn").forEach(btn => {
    btn.addEventListener("click", () => saveCardRate(btn.dataset.bandeira, btn.dataset.forma, btn))
  })

  // Enter nos inputs também salva
  container.querySelectorAll(".rate-input, .prazo-input").forEach(input => {
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        const btn = container.querySelector(`.rate-save-btn[data-bandeira="${input.dataset.bandeira}"][data-forma="${input.dataset.forma}"]`)
        btn?.click()
      }
    })
  })
}

async function saveCardRate(bandeira, forma, btn) {
  const container = document.getElementById("cardRatesList")
  const taxaInput  = container.querySelector(`.rate-input[data-bandeira="${bandeira}"][data-forma="${forma}"]`)
  const prazoInput = container.querySelector(`.prazo-input[data-bandeira="${bandeira}"][data-forma="${forma}"]`)

  const taxa  = parseFloat(taxaInput?.value)  ?? 0
  const prazo = parseInt(prazoInput?.value)    ?? 1

  if (isNaN(taxa) || taxa < 0 || taxa > 100) {
    showCardRatesMsg("Taxa inválida (0–100%).", true); return
  }

  if (btn) { btn.disabled = true }

  const { error } = await supabase
    .from("card_rates")
    .upsert(
      { company_id: profile.company_id, bandeira, forma, taxa, prazo_dias: prazo },
      { onConflict: "company_id,bandeira,forma" }
    )

  if (btn) { btn.disabled = false }

  if (error) { showCardRatesMsg("Erro ao salvar taxa.", true); return }

  if (btn) { btn.style.color = "var(--accent)"; setTimeout(() => btn.style.color = "", 1500) }
  showCardRatesMsg(`Taxa de ${BANDEIRA_LABEL[bandeira]} ${FORMA_LABEL[forma]} salva! Os valores líquidos serão recalculados ao reabrir a aba Cartões.`)
}

function showCardRatesMsg(msg, isError = false) {
  const el = document.getElementById("cardRatesMsg")
  if (!el) return
  el.textContent = msg
  el.style.color = isError ? "var(--danger,#e05252)" : "var(--accent,#16a07a)"
  el.style.display = "block"
  setTimeout(() => { el.style.display = "none" }, 5000)
}

// ─── EMPRESAS E MAQUININHAS ───────────────────────────────────────────────────
let empresasCache = []

async function loadEmpresas() {
  const container = document.getElementById("empresasList")
  if (!container) return

  const { data, error } = await supabase
    .from("maquininha_empresas")
    .select("id, nome_maquininha, empresa_nome, cnpj")
    .eq("company_id", profile.company_id)
    .order("empresa_nome")

  // Extrai empresas únicas
  const empresasMap = {}
  ;(data || []).forEach(r => {
    if (!empresasMap[r.empresa_nome]) {
      empresasMap[r.empresa_nome] = { nome: r.empresa_nome, cnpj: r.cnpj }
    }
  })
  empresasCache = Object.values(empresasMap)

  if (empresasCache.length === 0) {
    container.innerHTML = `<p style="color:var(--text-soft,#8a8a85);font-size:12px">Nenhuma empresa cadastrada ainda.</p>`
    return
  }

  container.innerHTML = empresasCache.map(e => `
    <div class="pm-item" style="align-items:center;gap:10px">
      <span style="font-size:13px;font-weight:600;min-width:120px">${e.nome}</span>
      <span style="font-size:12px;color:var(--text-soft,#8a8a85)">${e.cnpj || "Sem CNPJ"}</span>
      <button class="pm-delete-btn empresa-del-btn" data-nome="${e.nome}" title="Remover empresa e seus vínculos" style="margin-left:auto">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
      </button>
    </div>`).join("")

  container.querySelectorAll(".empresa-del-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const nome = btn.dataset.nome
      if (!confirm(`Remover empresa "${nome}" e todos os vínculos?`)) return
      await supabase.from("maquininha_empresas")
        .delete()
        .eq("company_id", profile.company_id)
        .eq("empresa_nome", nome)
      showEmpresaMsg("Empresa removida.")
      loadEmpresas()
      loadMaquininhaVinculos()
    })
  })
}

async function loadMaquininhaVinculos() {
  const container = document.getElementById("maquininhaVinculoList")
  if (!container) return
  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  // Busca todos os nomes distintos de maquininhas usados nos turnos
  const { data: shifts } = await supabase
    .from("shifts")
    .select("machines")
    .eq("company_id", profile.company_id)

  // Extrai nomes únicos de maquininhas
  const nomesSet = new Set()
  ;(shifts || []).forEach(s => {
    if (Array.isArray(s.machines)) {
      s.machines.forEach(m => { if (m.name) nomesSet.add(m.name.trim()) })
    }
  })

  if (nomesSet.size === 0) {
    container.innerHTML = `<p style="color:var(--text-soft,#8a8a85);font-size:12px">Nenhuma maquininha encontrada nos lançamentos ainda.</p>`
    return
  }

  // Busca vínculos já existentes
  const { data: vinculos } = await supabase
    .from("maquininha_empresas")
    .select("nome_maquininha, empresa_nome")
    .eq("company_id", profile.company_id)

  const vinculoMap = {}
  ;(vinculos || []).forEach(v => { vinculoMap[v.nome_maquininha?.trim().toLowerCase()] = v.empresa_nome })

  const nomes = [...nomesSet].sort()
  const empresaOptions = empresasCache.map(e => `<option value="${e.nome}">${e.nome}</option>`).join("")

  container.innerHTML = nomes.map(nome => {
    const vinculado = vinculoMap[nome.toLowerCase()] ?? ""
    return `
      <div class="pm-item" style="align-items:center;gap:10px;margin-bottom:6px">
        <span style="font-size:13px;font-weight:500;min-width:120px">${nome}</span>
        <select class="pm-item-input vinculo-select" data-nome="${nome}" style="flex:1;max-width:200px">
          <option value="">Sem vínculo</option>
          ${empresaOptions}
        </select>
        <button class="pm-save-btn vinculo-save-btn" data-nome="${nome}" title="Salvar vínculo">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
      </div>`
  }).join("")

  // Seta valores atuais
  nomes.forEach(nome => {
    const sel = container.querySelector(`.vinculo-select[data-nome="${nome}"]`)
    if (sel && vinculoMap[nome.toLowerCase()]) sel.value = vinculoMap[nome.toLowerCase()]
  })

  // Listeners de salvar
  container.querySelectorAll(".vinculo-save-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const nome    = btn.dataset.nome
      const sel     = container.querySelector(`.vinculo-select[data-nome="${nome}"]`)
      const empresa = sel?.value ?? ""

      btn.disabled = true

      if (!empresa) {
        // Remove vínculo
        await supabase.from("maquininha_empresas")
          .delete()
          .eq("company_id", profile.company_id)
          .eq("nome_maquininha", nome)
      } else {
        const cnpj = empresasCache.find(e => e.nome === empresa)?.cnpj ?? null
        await supabase.from("maquininha_empresas")
          .upsert(
            { company_id: profile.company_id, nome_maquininha: nome, empresa_nome: empresa, cnpj },
            { onConflict: "company_id,nome_maquininha" }
          )
      }

      btn.disabled = false
      btn.style.color = "var(--accent)"
      setTimeout(() => btn.style.color = "", 1500)
      showVinculoMsg("Vínculo salvo!")
    })
  })
}

// Adicionar empresa
document.getElementById("empresaAddBtn")?.addEventListener("click", async () => {
  const nome = document.getElementById("empresaNome")?.value.trim()
  const cnpj = document.getElementById("empresaCnpj")?.value.trim() || null
  if (!nome) { showEmpresaMsg("Digite o nome da empresa.", true); return }

  // Cria um registro placeholder com nome_maquininha vazio para registrar a empresa
  const { error } = await supabase.from("maquininha_empresas").upsert(
    { company_id: profile.company_id, nome_maquininha: `__empresa__${nome}`, empresa_nome: nome, cnpj },
    { onConflict: "company_id,nome_maquininha" }
  )

  if (error) { showEmpresaMsg("Erro ao salvar empresa.", true); return }

  document.getElementById("empresaNome").value = ""
  document.getElementById("empresaCnpj").value = ""
  showEmpresaMsg("Empresa adicionada!")
  loadEmpresas()
  loadMaquininhaVinculos()
})

document.getElementById("empresaNome")?.addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("empresaAddBtn")?.click()
})

function showEmpresaMsg(msg, isError = false) {
  const el = document.getElementById("empresaMsg")
  if (!el) return
  el.textContent = msg
  el.style.color = isError ? "var(--danger,#e05252)" : "var(--accent,#16a07a)"
  el.style.display = "block"
  setTimeout(() => el.style.display = "none", 3500)
}

function showVinculoMsg(msg, isError = false) {
  const el = document.getElementById("vinculoMsg")
  if (!el) return
  el.textContent = msg
  el.style.color = isError ? "var(--danger,#e05252)" : "var(--accent,#16a07a)"
  el.style.display = "block"
  setTimeout(() => el.style.display = "none", 3500)
}

// ─── MAQUININHAS NO MODAL DE EDIÇÃO ──────────────────────────────────────────
async function renderEditMaquininhas(item) {
  const section = document.getElementById("editMaquininhasSection")
  const container = document.getElementById("editMaquininhasList")
  if (!section || !container) return

  const machines = Array.isArray(item.machines) ? item.machines : []
  if (machines.length === 0) { section.style.display = "none"; return }

  section.style.display = "block"
  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  // Busca empresas disponíveis e vínculos já existentes
  const [empresasRes, vinculosRes] = await Promise.all([
    supabase.from("maquininha_empresas")
      .select("empresa_nome, cnpj")
      .eq("company_id", profile.company_id),
    supabase.from("maquininha_empresas")
      .select("nome_maquininha, empresa_nome")
      .eq("company_id", profile.company_id)
  ])

  // Empresas únicas
  const empresasMap = {}
  ;(empresasRes.data || []).forEach(r => {
    if (!empresasMap[r.empresa_nome]) empresasMap[r.empresa_nome] = r.cnpj
  })
  const empresas = Object.keys(empresasMap).sort()

  // Vínculos existentes
  const vinculoMap = {}
  ;(vinculosRes.data || []).forEach(v => {
    vinculoMap[v.nome_maquininha?.trim().toLowerCase()] = v.empresa_nome
  })

  if (empresas.length === 0) {
    container.innerHTML = `<p style="font-size:12px;color:var(--text-soft,#8a8a85)">Nenhuma empresa cadastrada. Adicione em Configurações → Empresas e Maquininhas.</p>`
    return
  }

  const empresaOptions = empresas.map(e => `<option value="${e}">${e}</option>`).join("")

  container.innerHTML = machines.map((m, i) => {
    const nome = m.name ?? m.label ?? `Maquininha ${i + 1}`
    const vinculado = vinculoMap[nome.trim().toLowerCase()] ?? ""
    const total = Object.entries(m).filter(([k]) =>
      k.startsWith("debito_") || k.startsWith("credito_") || k.startsWith("voucher_")
    ).reduce((s, [, v]) => s + (Number(v) || 0), 0)

    return `
      <div class="pm-item" style="align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap">
        <span style="font-size:13px;font-weight:600;min-width:110px">${nome}</span>
        <span style="font-size:12px;color:var(--text-soft,#8a8a85)">${fmt(total)}</span>
        <select class="pm-item-input edit-vinculo-select" data-nome="${nome}" style="flex:1;min-width:160px;max-width:220px">
          <option value="">Sem vínculo</option>
          ${empresaOptions}
        </select>
        <button class="pm-save-btn edit-vinculo-save" data-nome="${nome}" title="Salvar vínculo">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
      </div>`
  }).join("")

  // Seta valores atuais nos selects
  machines.forEach((m, i) => {
    const nome = m.name ?? m.label ?? `Maquininha ${i + 1}`
    const sel = container.querySelector(`.edit-vinculo-select[data-nome="${nome}"]`)
    if (sel && vinculoMap[nome.trim().toLowerCase()]) sel.value = vinculoMap[nome.trim().toLowerCase()]
  })

  // Listeners de salvar
  container.querySelectorAll(".edit-vinculo-save").forEach(btn => {
    btn.addEventListener("click", async () => {
      const nome    = btn.dataset.nome
      const sel     = container.querySelector(`.edit-vinculo-select[data-nome="${nome}"]`)
      const empresa = sel?.value ?? ""
      btn.disabled = true

      if (!empresa) {
        await supabase.from("maquininha_empresas")
          .delete()
          .eq("company_id", profile.company_id)
          .eq("nome_maquininha", nome)
     } else {
  const cnpj = empresasMap[empresa] ?? null
  await supabase.from("maquininha_empresas")
    .upsert(
      { company_id: profile.company_id, nome_maquininha: nome, empresa_nome: empresa, cnpj },
      { onConflict: "company_id,nome_maquininha" }
    )
}

      btn.disabled = false
      btn.style.color = "var(--accent)"
      setTimeout(() => btn.style.color = "", 1500)

      const msg = document.getElementById("editMaquininhasMsg")
      if (msg) {
        msg.textContent = empresa ? `Vínculo "${nome}" → "${empresa}" salvo!` : `Vínculo de "${nome}" removido.`
        msg.style.color = "var(--accent,#16a07a)"
        msg.style.display = "block"
        setTimeout(() => msg.style.display = "none", 3000)
      }

      // Atualiza o mapa global para refletir na aba Cartões
      if (typeof maquininhaEmpresaMap !== "undefined") {
        if (empresa) maquininhaEmpresaMap[nome.trim().toLowerCase()] = { empresa_nome: empresa, cnpj: empresasMap[empresa] ?? null }
        else delete maquininhaEmpresaMap[nome.trim().toLowerCase()]
      }
    })
  })
}

// ─── Init ─────────────────────────────────────────────────────────────────────
await loadKiosks()

// Popula select de quiosques da aba alertas
if (alertsKioskSel) {
  kiosksList.forEach(k => {
    const opt = document.createElement("option")
    opt.value = k.id
    opt.textContent = k.name
    alertsKioskSel.appendChild(opt)
  })
}

// Popula select de quiosques da aba avisos
if (notesKioskSel) {
  kiosksList.forEach(k => {
    const opt = document.createElement("option")
    opt.value = k.id
    opt.textContent = k.name
    notesKioskSel.appendChild(opt)
  })
}

// Popula select de quiosques da aba cartões
const cartoesKioskSel = document.getElementById("cartoesKioskFilter")
if (cartoesKioskSel) {
  kiosksList.forEach(k => {
    const opt = document.createElement("option")
    opt.value = k.id
    opt.textContent = k.name
    cartoesKioskSel.appendChild(opt)
  })
}

loadDashboard()

// Realtime
supabase
  .channel("shifts-admin")
  .on("postgres_changes", { event: "*", schema: "public", table: "shifts" }, () => {
    loadDashboard()
    loadAlerts()
    loadStatus()
  })
  .subscribe()

supabase
  .channel("card-transactions-admin")
  .on("postgres_changes", { event: "*", schema: "public", table: "card_transactions" }, () => {
    const activeTab = location.hash.replace("#", "")
    if (activeTab === "cartoes") loadCardConsolidation()
  })
  .subscribe()
  
// ─── NAVEGAÇÃO POR ABAS ───────────────────────────────────────────────────────
const TABS = ["resumo", "status", "registros", "cartoes", "avisos", "alertas", "equipe", "configuracoes"]

function switchTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tabId)
  })
  TABS.forEach(id => {
    const el = document.getElementById(`tab-${id}`)
    if (el) el.classList.toggle("active", id === tabId)
  })
  const exportBtns = document.getElementById("exportBtns")
  if (exportBtns) exportBtns.style.display = tabId === "registros" ? "flex" : "none"
  const filterRow = document.getElementById("filterRow")
  if (filterRow) filterRow.style.display = ["configuracoes", "status", "equipe", "alertas", "cartoes"].includes(tabId) ? "none" : ""
  if (tabId === "status")        loadStatus()
  if (tabId === "alertas")       loadAlertsTab()
  if (tabId === "equipe")        loadTeam()
  if (tabId === "cartoes")       loadCardConsolidation()
  if (tabId === "configuracoes") { loadKiosksMgmt(); loadCardRates(); loadEmpresas(); loadMaquininhaVinculos() }
  history.replaceState(null, "", `#${tabId}`)
}

document.querySelectorAll(".tab-btn[data-tab]").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab))
})

const hashTab = location.hash.replace("#", "")
if (TABS.includes(hashTab)) switchTab(hashTab)


// ─── STATUS DOS QUIOSQUES ─────────────────────────────────────────────────────
async function loadStatus() {
  const container = document.getElementById("statusGrid")
  if (!container) return

  container.innerHTML = `<p class="loading"><span class="spinner"></span> carregando...</p>`

  const today = new Date().toLocaleDateString("en-CA")

  const { data: shifts, error } = await supabase
    .from("shifts")
    .select("*, kiosks:kiosk_id(name)")
    .eq("date", today)

  if (error) {
    container.innerHTML = `<p style="color:var(--danger);font-size:13px">Erro ao carregar status.</p>`
    return
  }

  renderStatus(kiosksList, shifts || [], today)
}

function renderStatus(kiosks, shifts, today) {
  const container = document.getElementById("statusGrid")
  const dateEl    = document.getElementById("statusDate")
  if (dateEl) {
    const [y, m, d] = today.split("-")
    dateEl.textContent = `${d}/${m}/${y}`
  }

  if (!kiosks.length) {
    container.innerHTML = `<p style="color:var(--text-soft);font-size:13px">Nenhum quiosque cadastrado.</p>`
    return
  }

  container.innerHTML = kiosks.map(kiosk => {
    const turnos = shifts.filter(s => s.kiosk_id === kiosk.id)
    const manha  = turnos.find(s => s.shift?.toLowerCase().startsWith("manh"))
    const tarde  = turnos.find(s => s.shift?.toLowerCase().startsWith("tard"))

    function turnoCard(label, turno) {
      if (!turno) {
        return `
          <div class="status-turno status-turno--pending">
            <div class="status-turno-label">${label}</div>
            <div class="status-turno-status">Não fechou</div>
            <div class="status-turno-op">—</div>
          </div>`
      }
      const diff       = Number(turno.difference) || 0
      const isPositive = diff > 0
      const isNegative = diff < 0
      const mod        = isPositive ? "green" : isNegative ? "red" : "neutral"
      const diffLabel  = isPositive ? `Sobra ${fmt(diff)}` : isNegative ? `Falta ${fmt(Math.abs(diff))}` : "Correto"

      return `
        <div class="status-turno status-turno--${mod}">
          <div class="status-turno-label">${label}</div>
          <div class="status-turno-status">${diffLabel}</div>
          <div class="status-turno-op">${turno.operator_name ?? "—"}</div>
        </div>`
    }

    const totalTurnos = turnos.length
    const cardMod     = totalTurnos === 0 ? "pending"
                      : turnos.some(t => Number(t.difference) < 0) ? "red"
                      : turnos.some(t => Number(t.difference) > 0) ? "green"
                      : "neutral"

    return `
      <div class="status-card status-card--${cardMod}">
        <div class="status-card-header">
          <span class="status-card-name">${kiosk.name}</span>
          <span class="status-card-badge status-badge--${cardMod}">
            ${totalTurnos === 0 ? "Sem registro" : totalTurnos === 1 ? "1 turno" : "2 turnos"}
          </span>
        </div>
        <div class="status-turnos">
          ${turnoCard("Manhã", manha)}
          ${turnoCard("Tarde", tarde)}
        </div>
      </div>`
  }).join("")
}
