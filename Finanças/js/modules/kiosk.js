import { supabase } from '../config/supabase.js'
import { getUserProfile } from './authGuard.js'

const profile = await getUserProfile()
if (!profile) throw new Error("unauthenticated")

// Bloqueia botão "voltar" — ao sair da página só é possível acessar logando novamente
history.pushState(null, '', location.href)
window.addEventListener('popstate', () => {
  supabase.auth.getSession().then(({ data: { session } }) => {
    if (!session) {
      location.replace('/index')
    } else {
      history.pushState(null, '', location.href)
    }
  })
})

// Bloqueia em tempo real se a empresa for suspensa
if (profile.company_id) {
  supabase
    .channel("company-block-kiosk")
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

const { data: { user } } = await supabase.auth.getUser()
const userEmailEl = document.getElementById("userEmail")
if (userEmailEl && user) userEmailEl.textContent = user.email

document.getElementById("logoutBtn").addEventListener("click", async () => {
  await supabase.auth.signOut()
  location.replace("/index")  // ← usa replace para não ficar no histórico
})

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmt(v) {
  return `R$ ${Number(v || 0).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`
}
function formatDate(date) {
  if (!date) return "—"
  const [y, m, d] = date.split("-")
  return `${d}/${m}/${y}`
}
function formatShift(shift) {
  if (!shift) return "—"
  const s = shift.toLowerCase()
  if (s.startsWith("manh")) return "Manhã"
  if (s.startsWith("tard")) return "Tarde"
  return shift
}
function formatCurrency(input) {
  let raw = input.value.replace(/\D/g, "")
  if (!raw) { input.value = ""; return }
  const num = parseInt(raw, 10) / 100
  input.value = num.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function parseInput(input) {
  if (!input) return 0
  const raw = (typeof input === "string" ? input : (input.value || ""))
    .replace(/\./g, "").replace(",", ".")
  return parseFloat(raw) || 0
}
function showToast(msg, isError = false) {
  const toast = document.getElementById("toast")
  toast.textContent = msg
  toast.className = "toast" + (isError ? " error" : "")
  toast.classList.add("show")
  setTimeout(() => toast.classList.remove("show"), 3000)
}

// Data fixa = hoje
const dateEl = document.getElementById("date")
dateEl.value = new Date().toLocaleDateString("en-CA")
dateEl.addEventListener("keydown", e => e.preventDefault())
dateEl.addEventListener("mousedown", e => e.preventDefault())

// ─── Campos fixos ─────────────────────────────────────────────────────────────
;["ifood_sales", "delivery_sales", "opening_balance", "cash_counted", "expenses"].forEach(id => {
  const el = document.getElementById(id)
  if (!el) return
  el.setAttribute("type", "text")
  el.setAttribute("inputmode", "numeric")
  el.addEventListener("input", () => { formatCurrency(el); updatePreview() })
})

// ─── Maquininhas dinâmicas ────────────────────────────────────────────────────
let machineCount = 0

function addMachine(label = null) {
  machineCount++
  const index = machineCount
  const name  = label || `Maquininha ${index}`
  const container = document.getElementById("machinesContainer")

  const wrap = document.createElement("div")
  wrap.className = "machine-block"
  wrap.dataset.index = index

  wrap.innerHTML = `
    <div class="machine-block-header">
      <button type="button" class="machine-toggle-btn" data-index="${index}">
        <span class="machine-block-icon">🖥️</span>
        <span class="machine-block-name">${name}</span>
        <span class="machine-block-total" id="totalMaq${index}">R$ 0,00</span>
        <span class="machine-chevron" id="chevronMaq${index}">▼</span>
      </button>
      <button type="button" class="machine-remove-btn" data-index="${index}" title="Remover maquininha">🗑</button>
    </div>
    <div class="machine-block-body" id="bodyMaq${index}">

      <!-- Débito -->
      <div class="card-section-label">Débito</div>
      <div class="card-brand-row">
        <label class="card-brand-label">Visa</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_debito_visa" data-maq="${index}" placeholder="0,00"/>
      </div>
      <div class="card-brand-row">
        <label class="card-brand-label">Elo</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_debito_elo" data-maq="${index}" placeholder="0,00"/>
      </div>
      <div class="card-brand-row">
        <label class="card-brand-label">Mastercard</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_debito_mastercard" data-maq="${index}" placeholder="0,00"/>
      </div>

      <!-- Crédito -->
      <hr class="divider" style="margin:0.75rem 0"/>
      <div class="card-section-label">Crédito</div>
      <div class="card-brand-row">
        <label class="card-brand-label">Visa</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_credito_visa" data-maq="${index}" placeholder="0,00"/>
      </div>
      <div class="card-brand-row">
        <label class="card-brand-label">Elo</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_credito_elo" data-maq="${index}" placeholder="0,00"/>
      </div>
      <div class="card-brand-row">
        <label class="card-brand-label">Mastercard</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_credito_mastercard" data-maq="${index}" placeholder="0,00"/>
      </div>

      <!-- Voucher Boleria -->
      <hr class="divider" style="margin:0.75rem 0"/>
      <div class="card-section-label">Voucher Boleria</div>
      <div class="card-brand-row">
        <label class="card-brand-label">Boleria</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_voucher_boleria" data-maq="${index}" placeholder="0,00"/>
      </div>

      <!-- Alelo / Sodexo -->
      <hr class="divider" style="margin:0.75rem 0"/>
      <div class="card-section-label">Vale Alimentação / Refeição</div>
      <div class="card-brand-row">
        <label class="card-brand-label">Alelo</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_voucher_alelo" data-maq="${index}" placeholder="0,00"/>
      </div>
      <div class="card-brand-row">
        <label class="card-brand-label">Sodexo</label>
        <input type="text" inputmode="numeric" class="card-brand-input maq-input"
          id="maq${index}_voucher_sodexo" data-maq="${index}" placeholder="0,00"/>
      </div>

    </div>
  `

  container.appendChild(wrap)

  wrap.querySelectorAll(".maq-input").forEach(input => {
    input.addEventListener("input", () => {
      formatCurrency(input)
      updateMachineTotal(index)
      updatePreview()
    })
  })

  wrap.querySelector(".machine-toggle-btn").addEventListener("click", () => {
    const body    = document.getElementById(`bodyMaq${index}`)
    const chevron = document.getElementById(`chevronMaq${index}`)
    const isOpen  = body.style.display !== "none"
    body.style.display = isOpen ? "none" : "block"
    chevron.textContent = isOpen ? "▶" : "▼"
  })

  wrap.querySelector(".machine-remove-btn").addEventListener("click", () => {
    wrap.remove()
    updatePreview()
  })

  updatePreview()
}

function updateMachineTotal(index) {
  const ids = [
    `maq${index}_debito_visa`, `maq${index}_debito_elo`, `maq${index}_debito_mastercard`,
    `maq${index}_credito_visa`, `maq${index}_credito_elo`, `maq${index}_credito_mastercard`,
    `maq${index}_voucher_boleria`, `maq${index}_voucher_alelo`, `maq${index}_voucher_sodexo`
  ]
  const total = ids.reduce((sum, id) => {
    const el = document.getElementById(id)
    return sum + (el ? parseInput(el) : 0)
  }, 0)
  const el = document.getElementById(`totalMaq${index}`)
  if (el) el.textContent = fmt(total)
  return total
}

function getAllMachinesData() {
  const blocks = document.querySelectorAll(".machine-block")
  return [...blocks].map(block => {
    const index = block.dataset.index
    const name  = block.querySelector(".machine-block-name").textContent.trim()
    const brands = ["debito_visa","debito_elo","debito_mastercard","credito_visa","credito_elo","credito_mastercard","voucher_boleria","voucher_alelo","voucher_sodexo"]
    const values = {}
    brands.forEach(b => {
      const el = document.getElementById(`maq${index}_${b}`)
      values[b] = el ? parseInput(el) : 0
    })
    const total = Object.values(values).reduce((s, v) => s + v, 0)
    return { name, index, total, ...values }
  })
}

document.getElementById("addMachine").addEventListener("click", () => addMachine())

// Inicia com 1 maquininha
addMachine()

// ─── Conciliação digital ──────────────────────────────────────────────────────
;["card", "ifood", "delivery"].forEach(target => {
  document.querySelectorAll(`[data-target="${target}"]`).forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(`[data-target="${target}"]`).forEach(b => b.classList.remove("active"))
      btn.classList.add("active")
      document.getElementById(`rec_${target}`).value = btn.dataset.val
    })
  })
})

function getDigitalCheck() {
  return {
    card:     document.getElementById("rec_card").value     || null,
    ifood:    document.getElementById("rec_ifood").value    || null,
    delivery: document.getElementById("rec_delivery").value || null,
  }
}

// ─── Preview em tempo real ────────────────────────────────────────────────────
function updatePreview() {
  const allMachines   = getAllMachinesData()
  const totalCartao   = allMachines.reduce((s, m) => s + m.total, 0)
  const ifoodSales    = parseInput(document.getElementById("ifood_sales"))
  const deliverySales = parseInput(document.getElementById("delivery_sales"))

  document.getElementById("rec-card-display").textContent     = fmt(totalCartao)
  document.getElementById("rec-ifood-display").textContent    = fmt(ifoodSales)
  document.getElementById("rec-delivery-display").textContent = fmt(deliverySales)
}

// ─── Carregar quiosques ───────────────────────────────────────────────────────
async function loadKiosks() {
  const { data, error } = await supabase
    .from("kiosks").select("*").eq("id", profile.kiosk_id).single()
  if (error) { console.error(error); return }
  const select = document.getElementById("kiosk")
  select.innerHTML = `<option value="${data.id}">${data.name}</option>`
  select.disabled = true
}

// ─── Telegram ─────────────────────────────────────────────────────────────────
const TELEGRAM_RECIPIENTS = [
  { label: "Admin",   username: "moraiscr" },
  { label: "Gerente", username: "username_gerente" },
]

let lastSavedShift = null

function shareOnTelegram() {
  if (!lastSavedShift) return

  const {
    date, kioskName, operator_name, shift,
    machinesData, ifood_sales, delivery_sales,
    opening_balance, total_expenses, cash_counted,
    difference, liquid_revenue, deposit_value, digital_check
  } = lastSavedShift

  const dateFormatted = formatDate(date)
  const shiftLabel    = formatShift(shift)

  let diffLine
  if (difference > 0.01)       diffLine = `Sobra: ${fmt(difference)}`
  else if (difference < -0.01) diffLine = `Falta: ${fmt(Math.abs(difference))}`
  else                         diffLine = `Caixa correto`

  const recStatus = v => v === "ok" ? "OK" : v === "err" ? "DIVERGENTE" : "-"

  const machineLines = machinesData.map(m => `
${m.name}: ${fmt(m.total)}
  Débito Visa: ${fmt(m.debito_visa)}
  Débito Elo: ${fmt(m.debito_elo)}
  Débito Mastercard: ${fmt(m.debito_mastercard)}
  Crédito Visa: ${fmt(m.credito_visa)}
  Crédito Elo: ${fmt(m.credito_elo)}
  Crédito Mastercard: ${fmt(m.credito_mastercard)}
  Voucher Boleria: ${fmt(m.voucher_boleria)}
  Voucher Alelo: ${fmt(m.voucher_alelo)}
  Voucher Sodexo: ${fmt(m.voucher_sodexo)}`).join("\n")

  const message =
`*Fechamento -- ${dateFormatted}*
Quiosque: ${kioskName}
Operador: ${operator_name}
Turno: ${shiftLabel}

*Vendas*
${machineLines}
iFood: ${fmt(ifood_sales)}
Delivery: ${fmt(delivery_sales)}

*Caixa fisico*
Abertura: ${fmt(opening_balance)}
Despesas: ${fmt(total_expenses)}
Dinheiro fisico fechamento: ${fmt(cash_counted)}
${diffLine}

*Conciliacao*
Cartao: ${recStatus(digital_check?.card)}
iFood: ${recStatus(digital_check?.ifood)}
Delivery: ${recStatus(digital_check?.delivery)}

*Resultado*
Receita liquida: ${fmt(liquid_revenue)}
Valor p/ deposito: ${fmt(deposit_value)}`

  TELEGRAM_RECIPIENTS.forEach(recipient => {
    window.open(`https://t.me/${recipient.username}?text=${encodeURIComponent(message)}`, "_blank")
  })
}

document.getElementById("shareTelegram").addEventListener("click", shareOnTelegram)

// ─── Salvar turno ─────────────────────────────────────────────────────────────
document.getElementById("saveShift").addEventListener("click", async () => {
  const kiosk_id      = document.getElementById("kiosk").value
  const date          = document.getElementById("date").value
  const shift         = document.getElementById("shift").value
  const operator_name = document.getElementById("operator_name").value.trim()

  if (!kiosk_id)      { showToast("Selecione um quiosque.", true); return }
  if (!date)          { showToast("Informe a data.", true); return }
  if (!operator_name) { showToast("Informe o nome do operador.", true); return }

  const machinesData = getAllMachinesData()
  if (machinesData.length === 0) { showToast("Adicione pelo menos uma maquininha.", true); return }

  const machine_sales = machinesData.reduce((s, m) => s + m.total, 0)

  const machines = machinesData.map(m => ({
    name:               m.name,
    value:              m.total,
    debito_visa:        m.debito_visa,
    debito_elo:         m.debito_elo,
    debito_mastercard:  m.debito_mastercard,
    credito_visa:       m.credito_visa,
    credito_elo:        m.credito_elo,
    credito_mastercard: m.credito_mastercard,
    voucher_boleria:    m.voucher_boleria,
    voucher_alelo:      m.voucher_alelo,
    voucher_sodexo:     m.voucher_sodexo,
  }))

  const ifood_sales    = parseInput(document.getElementById("ifood_sales"))
  const delivery_sales = parseInput(document.getElementById("delivery_sales"))
  const cash_sales     = 0
  const total_sales    = machine_sales + ifood_sales + delivery_sales

  if (total_sales <= 0) { showToast("Informe ao menos uma forma de pagamento.", true); return }

  const opening_balance = parseInput(document.getElementById("opening_balance"))
  const cash_counted    = parseInput(document.getElementById("cash_counted"))
  const total_expenses  = parseInput(document.getElementById("expenses"))
  const digital_check   = getDigitalCheck()

  const expected_cash  = opening_balance + cash_sales - total_expenses
  const difference     = Math.round((cash_counted - expected_cash) * 100) / 100
  const liquid_revenue = Math.round((total_sales - total_expenses) * 100) / 100
  const deposit_value  = Math.max(Math.round((cash_counted - opening_balance) * 100) / 100, 0)

  const btn = document.getElementById("saveShift")
  btn.textContent = "Salvando..."
  btn.disabled = true

  const kioskSelect = document.getElementById("kiosk")
  const kioskName   = kioskSelect.options[kioskSelect.selectedIndex]?.text?.trim() || "—"
  const note        = document.getElementById("note").value.trim() || null

  const { data: shiftData, error } = await supabase.from("shifts").insert([{
    company_id: profile.company_id,
    kiosk_id, date, shift, operator_name,
    total_sales, machine_sales, machines,
    cash_sales, pix_sales: 0,
    ifood_sales, delivery_sales,
    opening_balance,
    expenses: total_expenses,
    expenses_detail: [],
    cash_counted, difference, digital_check, note
  }]).select("id").single()

  btn.textContent = "Salvar turno"
  btn.disabled = false

  if (error) {
    console.error(error)
    showToast("Erro ao salvar. Tente novamente.", true)
    return
  }

  // ─── Popular card_transactions ──────────────────────────────────────────────
  const shift_id   = shiftData.id
  const company_id = profile.company_id
  const shift_date = date

  const CARD_MAP = [
    { key: "debito_visa",        bandeira: "visa",       forma: "debito"  },
    { key: "debito_elo",         bandeira: "elo",        forma: "debito"  },
    { key: "debito_mastercard",  bandeira: "mastercard", forma: "debito"  },
    { key: "credito_visa",       bandeira: "visa",       forma: "credito" },
    { key: "credito_elo",        bandeira: "elo",        forma: "credito" },
    { key: "credito_mastercard", bandeira: "mastercard", forma: "credito" },
    { key: "voucher_boleria",    bandeira: "boleria",    forma: "voucher" },
    { key: "voucher_alelo",      bandeira: "alelo",      forma: "voucher" },
    { key: "voucher_sodexo",     bandeira: "sodexo",     forma: "voucher" },
  ]

  const cardRows = []
  for (const machine of machinesData) {
    for (const { key, bandeira, forma } of CARD_MAP) {
      const valor_bruto = machine[key] || 0
      if (valor_bruto <= 0) continue
      cardRows.push({
        company_id,
        kiosk_id,
        shift_id,
        shift_date,
        maquininha: machine.name,
        bandeira,
        forma,
        valor_bruto,
      })
    }
  }

  if (cardRows.length > 0) {
    const { error: cardError } = await supabase.from("card_transactions").insert(cardRows)
    if (cardError) {
      console.error("card_transactions:", cardError)
      showToast("Turno salvo, mas erro ao registrar transações de cartão.", true)
      return
    }
  }
  // ────────────────────────────────────────────────────────────────────────────

  lastSavedShift = {
    date, kioskName, operator_name, shift,
    machinesData, ifood_sales, delivery_sales,
    opening_balance, total_expenses, cash_counted,
    expected_cash, difference, liquid_revenue, deposit_value, digital_check
  }

  document.getElementById("shareTelegram").style.display = "inline-flex"
  showToast("Turno salvo com sucesso!")

  // Reset
  document.getElementById("operator_name").value = ""
  document.getElementById("note").value = ""
  ;["ifood_sales", "delivery_sales", "opening_balance", "cash_counted", "expenses"]
    .forEach(id => { document.getElementById(id).value = "" })
  ;["card", "ifood", "delivery"].forEach(t => {
    document.getElementById(`rec_${t}`).value = ""
    document.querySelectorAll(`[data-target="${t}"]`).forEach(b => b.classList.remove("active"))
  })

  // Reset maquininhas
  document.getElementById("machinesContainer").innerHTML = ""
  machineCount = 0
  addMachine()
  updatePreview()
})

// ─── Init ─────────────────────────────────────────────────────────────────────
loadKiosks()
loadAdminReplies()

supabase
  .channel("shifts-operador")
  .on("postgres_changes", { event: "*", schema: "public", table: "shifts" }, () => {
    loadAdminReplies()
  })
  .subscribe()

// ─── Toggle filtro expansível — Respostas do admin ───────────────────────────
document.getElementById("repliesFilterToggle")?.addEventListener("click", () => {
  const body    = document.getElementById("repliesFilterBody")
  const chevron = document.getElementById("repliesFilterChevron")
  const isOpen  = body.style.display !== "none"
  body.style.display = isOpen ? "none" : "block"
  chevron.classList.toggle("open", !isOpen)
})

document.getElementById("repliesFilterClear")?.addEventListener("click", () => {
  document.getElementById("repliesDateFrom").value  = ""
  document.getElementById("repliesDateTo").value    = ""
  document.getElementById("repliesOperator").value  = ""
  document.getElementById("repliesShift").value     = ""
  document.getElementById("repliesFilterHint").textContent = "Mostrando as 5 últimas"
  loadAdminReplies()
})

// ─── Filtros — Respostas do admin ─────────────────────────────────────────────
document.getElementById("repliesDateFrom")?.addEventListener("change", loadAdminReplies)
document.getElementById("repliesDateTo")?.addEventListener("change", loadAdminReplies)
document.getElementById("repliesShift")?.addEventListener("change", loadAdminReplies)

let repliesOperatorTimer = null
document.getElementById("repliesOperator")?.addEventListener("input", () => {
  clearTimeout(repliesOperatorTimer)
  repliesOperatorTimer = setTimeout(loadAdminReplies, 400)
})

// ─── Respostas do admin ───────────────────────────────────────────────────────
async function loadAdminReplies() {
  const section = document.getElementById("adminRepliesSection")
  const list    = document.getElementById("adminRepliesList")
  const badge   = document.getElementById("adminRepliesBadge")
  if (!section || !list) return

  const from     = document.getElementById("repliesDateFrom")?.value        || null
  const to       = document.getElementById("repliesDateTo")?.value          || null
  const operator = document.getElementById("repliesOperator")?.value.trim() || null
  const shiftVal = document.getElementById("repliesShift")?.value           || null

  // Sem filtro → mostra só as 5 últimas; com filtro → busca sem limite fixo
  const hasFilter = from || to || operator || shiftVal
  const limit     = hasFilter ? 100 : 5

  // Atualiza hint do botão de filtro
  const hint = document.getElementById("repliesFilterHint")
  if (hint) hint.textContent = hasFilter ? "Filtro ativo" : "Mostrando as 5 últimas"

  // Sempre mostra a seção quando há filtros ativos
  section.style.display = "block"
  list.innerHTML = `<p class="admin-replies-empty">Buscando...</p>`

  let query = supabase
    .from("shifts")
    .select("id, date, shift, operator_name, note, note_read, note_reply")
    .eq("kiosk_id", profile.kiosk_id)
    .not("note", "is", null)
    .order("date", { ascending: false })
    .limit(limit)

  if (from)     query = query.gte("date", from)
  if (to)       query = query.lte("date", to)
  if (operator) query = query.ilike("operator_name", `%${operator}%`)
  // turno: busca parcial para cobrir variações de acentuação no banco
  if (shiftVal) query = query.ilike("shift", `%${shiftVal.substring(0, 4)}%`)

  const { data, error } = await query

  if (error) {
    list.innerHTML = `<p class="admin-replies-empty">Erro ao carregar. Tente novamente.</p>`
    return
  }

  const comResposta = (data || []).filter(s => s.note_read || s.note_reply)

  if (comResposta.length === 0) {
    // Só esconde a seção inteira se não há filtros ativos — caso contrário mostra "sem resultado"
    if (!hasFilter) {
      section.style.display = "none"
    } else {
      badge.textContent = "0 respostas"
      list.innerHTML = `<p class="admin-replies-empty">Nenhuma resposta encontrada para os filtros selecionados.</p>`
    }
    return
  }

  badge.textContent = `${comResposta.length} resposta${comResposta.length !== 1 ? "s" : ""}`

  list.innerHTML = comResposta.map(s => {
    const [y, m, d] = (s.date || "").split("-")
    const dateFmt    = d ? `${d}/${m}/${y}` : s.date
    const shiftLabel = s.shift?.toLowerCase().startsWith("manh") ? "Manhã" : "Tarde"

    return `
      <div class="admin-reply-card">
        <div class="admin-reply-meta" style="display:flex;align-items:center;justify-content:space-between">
          <span>${dateFmt} — ${shiftLabel}${s.operator_name ? ` · ${s.operator_name}` : ""}</span>
          <span class="admin-reply-badge ${s.note_read ? "read" : "unread"}">
            ${s.note_read ? "✓ Lido" : "⏳ Aguardando"}
          </span>
        </div>
        <div class="admin-reply-note">💬 ${s.note}</div>
        ${s.note_reply
          ? `<div class="admin-reply-response">📣 Admin: ${s.note_reply}</div>`
          : `<div style="font-size:12px;color:var(--text-soft)">Sem resposta ainda.</div>`
        }
      </div>`
  }).join("")
}
