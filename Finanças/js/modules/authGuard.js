import { supabase } from '../config/supabase.js'

export async function getUserProfile() {

  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    window.location.replace("/index")
    return null
  }

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single()

  if (error || !profile) {
    window.location.replace("/index")
    return null
  }

  // Verifica status da empresa — bloqueia toda a empresa se pendente
  if (profile.company_id) {
    const { data: company, error: companyError } = await supabase
      .from("companies")
      .select("status")
      .eq("id", profile.company_id)
      .single()

    if (companyError || company?.status === "pending") {
      window.location.replace("/blocked")
      return null
    }
  }

  return profile
}
