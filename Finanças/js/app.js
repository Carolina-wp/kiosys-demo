import { supabase } from './config/supabase.js'
import { login } from './auth/login.js'

console.log("app carregou")

// LOGIN
document.getElementById("loginBtn").addEventListener("click", (e) => {
  e.preventDefault()

  const email = document.getElementById("email").value
  const password = document.getElementById("password").value

  login(email, password)
})


// SALVAR SHIFT
document.getElementById("saveShift").addEventListener("click", async () => {

  const kiosk_id = document.getElementById("kiosk").value
  const date = document.getElementById("date").value
  const shift = document.getElementById("shift").value

  const machine_sales = Number(document.getElementById("machine_sales").value)
  const ifood_sales = Number(document.getElementById("ifood_sales").value)
  const delivery_sales = Number(document.getElementById("delivery_sales").value)
  const expenses = Number(document.getElementById("expenses").value)
  const cash_counted = Number(document.getElementById("cash_counted").value)

  const total = machine_sales + ifood_sales + delivery_sales
  const difference = cash_counted - (total - expenses)

  const { error } = await supabase
    .from("shifts")
    .insert([{
      kiosk_id,
      date,
      shift,
      machine_sales,
      ifood_sales,
      delivery_sales,
      expenses,
      cash_counted,
      difference
    }])

  if (error) {
    console.log(error)
    alert("Erro ao salvar")
    return
  }

  alert("Salvo com sucesso!")
})

loadHistory()


// CARREGAR QUIOSQUES
async function loadKiosks() {
  const { data, error } = await supabase
    .from("kiosks")
    .select("*")

  if (error) {
    console.log(error)
    return
  }

  const select = document.getElementById("kiosk")

  data.forEach(kiosk => {
    const option = document.createElement("option")
    option.value = kiosk.id
    option.textContent = kiosk.name
    select.appendChild(option)
  })
}

loadKiosks()

async function loadHistory() {
  const { data, error } = await supabase
    .from("shifts")
    .select(`
      date,
      shift,
      machine_sales,
      ifood_sales,
      delivery_sales,
      difference,
      kiosks(name)
    `)
    .order("date", { ascending: false })

  if (error) {
    console.log(error)
    return
  }

  const body = document.getElementById("historyBody")
  body.innerHTML = ""

  data.forEach(item => {
    const total =
      Number(item.machine_sales) +
      Number(item.ifood_sales) +
      Number(item.delivery_sales)

    body.innerHTML += `
      <tr>
        <td>${item.date}</td>
        <td>${item.kiosks.name}</td>
        <td>${item.shift}</td>
        <td>R$ ${total}</td>
        <td>R$ ${item.difference}</td>
      </tr>
    `
  })
}

loadHistory()
loadTodaySummary()

async function loadTodaySummary() {

  const today = new Date().toISOString().split("T")[0]

  const { data, error } = await supabase
    .from("shifts")
    .select("*")
    .eq("date", today)

  if (error) {
    console.log(error)
    return
  }

  let total = 0
  let diff = 0

  data.forEach(item => {
    total +=
      Number(item.machine_sales) +
      Number(item.ifood_sales) +
      Number(item.delivery_sales)

    diff += Number(item.difference)
  })

  document.getElementById("todayTotal").textContent = `R$ ${total}`
  document.getElementById("todayDiff").textContent = `R$ ${diff}`
  document.getElementById("todayCount").textContent = data.length
}

loadTodaySummary()