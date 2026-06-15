import { login } from "./login.js"

const form = document.getElementById("loginForm")
const btn = document.getElementById("loginBtn")
const errorEl = document.getElementById("error")

form.addEventListener("submit", async (e) => {
  e.preventDefault()

  const email = document.getElementById("email").value.trim()
  const password = document.getElementById("password").value

  if (!email || !password) {
    errorEl.textContent = "Preencha email e senha."
    return
  }

  btn.textContent = "Entrando..."
  btn.disabled = true
  errorEl.textContent = ""

  try {
    await login(email, password)
  } catch (err) {
    errorEl.textContent = err.message || "Erro ao entrar. Tente novamente."
    btn.textContent = "Entrar"
    btn.disabled = false
  }
})