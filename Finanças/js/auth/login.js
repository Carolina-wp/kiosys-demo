import { supabase } from '../config/supabase.js'

// Ao carregar a tela de login, destrói qualquer sessão ativa.
await supabase.auth.signOut()

export async function login(email, password) {

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password
  })

  if (error) {
    throw new Error("Email ou senha incorretos.")
  }

  const user = data.user

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle()

  if (profileError || !profile) {
    throw new Error("Perfil não encontrado. Contate o administrador.")
  }

  // Verifica se a empresa está bloqueada
  if (profile.company_id) {
    const { data: company } = await supabase
      .from("companies")
      .select("status")
      .eq("id", profile.company_id)
      .single()

    if (company?.status === "blocked") {
      window.location.href = "/blocked"
      return
    }
  }

  const redirectMap = {
    superadmin: "superadmin",
    admin:      "dashboard",
    manager:    "dashboard",
    operator:   "kiosk"
  }

  const destination = redirectMap[profile.role]

  if (!destination) {
    throw new Error("Perfil sem permissão de acesso.")
  }

  // Registra log de acesso
  await supabase.from("access_logs").insert({
    email: user.email,
    company_id: profile.company_id ?? null,
    event_type: "login_success",
    user_agent: navigator.userAgent
  })

  window.location.href = destination
}
