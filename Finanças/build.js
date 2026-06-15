const fs = require("fs")
const path = require("path")

const URL = process.env.SUPABASE_URL
const KEY = process.env.SUPABASE_KEY

if (!URL || !KEY) {
  console.error("❌ SUPABASE_URL ou SUPABASE_KEY não definidas")
  process.exit(1)
}

const OUTPUT = ".output"
const IGNORE = [OUTPUT, "node_modules", ".git", "build.js", "vercel.json"]

function copyDir(src, dest) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true })
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    if (IGNORE.includes(entry.name)) continue
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath)
    } else {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

console.log("📁 Copiando arquivos para .output...")
copyDir(".", OUTPUT)

const filePath = path.join(OUTPUT, "js", "config", "supabase.js")

if (!fs.existsSync(filePath)) {
  console.error(`❌ Arquivo não encontrado: ${filePath}`)
  process.exit(1)
}

let content = fs.readFileSync(filePath, "utf8")
content = content.replaceAll("%%SUPABASE_URL%%", URL)
content = content.replaceAll("%%SUPABASE_KEY%%", KEY)
fs.writeFileSync(filePath, content)

console.log("✅ supabase.js atualizado com as variáveis de ambiente")
