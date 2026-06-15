import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm'

// Copie este arquivo para supabase.js e preencha com suas credenciais
// Encontre em: https://supabase.com/dashboard → Settings → API

const supabaseUrl = 'https://SEU_PROJECT_ID.supabase.co'
const supabaseKey = 'SUA_ANON_KEY_AQUI'

export const supabase = createClient(supabaseUrl, supabaseKey)
