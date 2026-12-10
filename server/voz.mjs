// Ponte com a voz Kokoro (Python). Se a voz não estiver instalada ou falhar,
// devolve null e a cena usa a voz do navegador/Windows como reserva.
import { spawn } from "node:child_process"
import path from "node:path"
import fs from "node:fs"

export function criarVoz(config, pastaAudio, log = console.log) {
  if (!config.voz?.ativo) return async () => null
  fs.mkdirSync(pastaAudio, { recursive: true })
  let proc = null, pronto = false, buffer = "", falhas = 0
  const pendentes = new Map()

  function iniciar() {
    pronto = false
    const este = spawn(config.voz.python || "python", [path.resolve("tts/kokoro_worker.py")], { stdio: ["pipe", "pipe", "pipe"] })
    proc = este
    proc.stdout.on("data", (d) => {
      buffer += d
      let i
      while ((i = buffer.indexOf("\n")) >= 0) {
        const linha = buffer.slice(0, i); buffer = buffer.slice(i + 1)
        try {
          const j = JSON.parse(linha)
          if (j.pronto) { pronto = true; falhas = 0; log("[voz] Kokoro pronto"); continue }
          pendentes.get(j.id)?.(j.ok); pendentes.delete(j.id)
        } catch { /* linha de log do Python, ignora */ }
      }
    })
    proc.stderr.on("data", () => {})
    // Sem estes dois, um Python ausente ou que morreu derrubava o servidor inteiro
    proc.stdin.on("error", () => {})
    proc.on("error", (e) => {
      if (proc !== este) return
      log(`[voz] não consegui abrir o Python (${e.code || e.message}). Confira "voz.python" no config.json. A cena usa a voz reserva enquanto isso.`)
      proc = null; pronto = false; setTimeout(iniciar, 60_000)
    })
    proc.on("exit", (c) => {
      if (proc !== este) return
      // Espera cada vez mais entre tentativas (15 s, 30 s, 1 min... até 10 min) pra não lotar o log
      const espera = Math.min(15_000 * 2 ** falhas, 10 * 60_000)
      if (falhas === 0 && !pronto) log("[voz] o Kokoro não abriu. Instalou? pip install kokoro soundfile numpy (no Windows, também o eSpeak NG). A cena usa a voz reserva enquanto isso.")
      log(`[voz] Kokoro saiu (código ${c}); tentando de novo em ${Math.round(espera / 1000)} s`)
      falhas++
      for (const r of pendentes.values()) r(false)
      pendentes.clear(); proc = null; pronto = false
      setTimeout(iniciar, espera)
    })
  }
  iniciar()

  // Apaga áudios velhos pra pasta não crescer pra sempre numa live 24h.
  setInterval(() => {
    for (const f of fs.readdirSync(pastaAudio)) {
      const p = path.join(pastaAudio, f)
      if (Date.now() - fs.statSync(p).mtimeMs > 10 * 60_000) fs.rmSync(p, { force: true })
    }
  }, 5 * 60_000)

  return function falar(id, texto, voz = config.voz.vozJuiz) {
    if (!proc || !pronto) return Promise.resolve(null)
    const arquivo = path.join(pastaAudio, id + ".wav")
    return new Promise((resolve) => {
      const t = setTimeout(() => { pendentes.delete(id); resolve(null) }, 20_000)
      pendentes.set(id, (ok) => { clearTimeout(t); resolve(ok ? `/audio/${id}.wav` : null) })
      proc.stdin.write(JSON.stringify({ id, texto, voz, arquivo, velocidade: config.voz.velocidade }) + "\n")
    })
  }
}
