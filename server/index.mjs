// Tribunal da IA — servidor principal.
//   npm start              → conecta na live do TikTok (usuário em config.json)
//   npm run teste          → chat falso, pra testar sem estar ao vivo
// A cena fica em http://localhost:3939 (é essa URL que vai no OBS).
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { limparComentario, nomeSeguro, nivelDoPresente, confissaoPadrao } from "../public/shared.mjs"
import { criarCerebro } from "./brain.mjs"
import { criarVoz } from "./voz.mjs"
import { conectarTikTok, chatFalso } from "./chat.mjs"

const RAIZ = path.resolve(".")
const config = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"))
const TESTE = process.argv.includes("--teste")
const extras = config.moderacao?.palavrasExtras || []
const log = (...a) => console.log(new Date().toLocaleTimeString("pt-BR"), ...a)

// Chaves das IAs de reserva podem ficar num arquivo .env (CHAVE=valor por linha).
try {
  for (const l of fs.readFileSync(path.join(RAIZ, ".env"), "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
} catch { /* sem .env, tudo bem */ }

const julgar = criarCerebro(config, log)
const falar = criarVoz(config, path.join(RAIZ, "public", "audio"), log)

// ── Estado ──────────────────────────────────────────────────────────────
const fila = []                 // casos esperando
const efeitos = []              // danças, anistias etc. pra tocar entre casos
const padrinhos = new Map()     // user → moedas na hora atual (ranking)
const ultimaVez = new Map()     // user → quando foi julgado (anti-spam)
const vezes = new Map()         // user → quantas vezes já foi julgado (reincidente)
const preparando = new Set()    // users tirados da fila que estão sendo julgados agora ou logo
let julgados = 0, curtidas = 0, proximaMeta = config.metaCurtidas
let juri = null                 // { id, culpado, inocente, votaram:Set } enquanto um caso está na tela

setInterval(() => padrinhos.clear(), 60 * 60_000)
// Numa live 24h esses mapas cresceriam pra sempre: limpa o que já não serve
setInterval(() => {
  const limite = Date.now() - config.esperaEntreJulgamentosMs
  for (const [u, t] of ultimaVez) if (t < limite) ultimaVez.delete(u)
  while (vezes.size > 20000) vezes.delete(vezes.keys().next().value)
}, 10 * 60_000)

function estado() {
  return {
    tipo: "estado",
    fila: fila.slice(0, 10).map((c) => ({ id: c.id, nome: c.nome, advogado: c.advogado, prioridade: c.prioridade })),
    tamanhoFila: fila.length, julgados, curtidas, proximaMeta, metaPasso: config.metaCurtidas,
    padrinhos: [...padrinhos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([nome, moedas]) => ({ nome, moedas })),
  }
}

// ── Cenas conectadas (Server-Sent Events) ───────────────────────────────
const cenas = new Set()
function enviar(msg) {
  const linha = `data: ${JSON.stringify(msg)}\n\n`
  for (const res of cenas) res.write(linha)
}
let estadoAgendado = false
const avisarEstado = () => { if (!estadoAgendado) { estadoAgendado = true; setTimeout(() => { estadoAgendado = false; enviar(estado()) }, 300) } }
let juriAgendado = false
const avisarJuri = () => { if (!juriAgendado) { juriAgendado = true; setTimeout(() => { juriAgendado = false; if (juri) enviar({ tipo: "juri", culpado: juri.culpado, inocente: juri.inocente }) }, 250) } }
// Mantém a conexão com o OBS viva mesmo quando nada acontece
setInterval(() => { for (const res of cenas) res.write(": ping\n\n") }, 20_000)

// ── Regras do chat ──────────────────────────────────────────────────────
function entrarNaFila(user, nick, confissao, extrasCaso = {}) {
  const nome = nomeSeguro(nick, user, extras) || "Réu misterioso"
  const caso = { id: randomUUID().slice(0, 8), user, nome, confissao, advogado: false, recurso: false, prioridade: 0, t: Date.now(), ...extrasCaso }
  if (caso.prioridade > 0) {
    const i = fila.findIndex((c) => c.prioridade < caso.prioridade)
    fila.splice(i < 0 ? fila.length : i, 0, caso)
  } else fila.push(caso)
  if (fila.length > config.filaMaxima) { const i = fila.findLastIndex((c) => !c.prioridade); if (i >= 0) fila.splice(i, 1) }
  avisarEstado()
  return caso
}

// "culpado", "inocente" (ou C / I) durante um julgamento viram voto do júri popular
const VOTO = /^\s*(culpad[oa]|inocente|c|i)\s*[!.]*\s*$/i
function aoComentar({ user, nick, texto }) {
  const voto = String(texto || "").match(VOTO)
  if (voto) {
    // Fora de um julgamento, "culpado"/"inocente" é só torcida: não vira confissão
    if (juri && !juri.votaram.has(user)) { juri.votaram.add(user); juri[/^c/i.test(voto[1]) ? "culpado" : "inocente"]++; avisarJuri() }
    return
  }
  if (fila.some((c) => c.user === user) || preparando.has(user)) return
  if (Date.now() - (ultimaVez.get(user) || 0) < config.esperaEntreJulgamentosMs) return
  // Todo mundo que comenta entra na fila; se o texto não serve, vira uma confissão genérica
  entrarNaFila(user, nick, limparComentario(texto, extras) || confissaoPadrao())
}

function subir(user, nick, mudancas, confissaoPadrao) {
  // Já é o próximo (pré-julgado): aplica o presente e julga de novo, com advogado se for o caso
  if (proximo?.caso.user === user) {
    Object.assign(proximo.caso, mudancas)
    proximo.pronto = prepararCaso(proximo.caso)
    return
  }
  const caso = fila.find((c) => c.user === user)
  if (caso) {
    fila.splice(fila.indexOf(caso), 1)
    Object.assign(caso, mudancas)
    const i = fila.findIndex((c) => c.prioridade < caso.prioridade)
    fila.splice(i < 0 ? fila.length : i, 0, caso)
  } else entrarNaFila(user, nick, confissaoPadrao, mudancas)
}

function aoPresentear({ user, nick, moedas }) {
  const nome = nomeSeguro(nick, user, extras) || "Alguém"
  padrinhos.set(nome, (padrinhos.get(nome) || 0) + moedas)
  const nivel = nivelDoPresente(moedas)
  if (!nivel) { avisarEstado(); return }
  enviar({ tipo: "presente", nome, nivel: nivel.id, titulo: nivel.titulo, moedas })
  log(`[presente] ${nome}: ${moedas} moedas → ${nivel.titulo}`)
  switch (nivel.id) {
    case "furar": subir(user, nick, { prioridade: 1 }, "mandou presente e exigiu ser julgado agora"); break
    case "advogado": subir(user, nick, { prioridade: 2, advogado: true }, "contratou advogado antes mesmo de cometer o crime"); break
    case "recurso": subir(user, nick, { prioridade: 3, advogado: true, recurso: true }, "pediu recurso da última sentença"); break
    case "danca": efeitos.push({ tipo: "efeito", efeito: "danca", nome }); break
    case "anistia":
      for (const c of fila) c.advogado = true
      if (proximo && !proximo.caso.advogado) { proximo.caso.advogado = true; proximo.pronto = prepararCaso(proximo.caso) }
      efeitos.push({ tipo: "efeito", efeito: "anistia", nome })
      break
  }
  avisarEstado()
}

function aoCurtir({ total, qtd }) {
  curtidas = total ?? curtidas + qtd
  if (curtidas >= proximaMeta) {
    efeitos.push({ tipo: "efeito", efeito: "recesso", nome: `${proximaMeta} curtidas` })
    proximaMeta += config.metaCurtidas
  }
  avisarEstado()
}

// ── O julgamento, em loop ───────────────────────────────────────────────
let aoTerminar = null
// O que está na tela agora: se o OBS recarregar a cena no meio, ela recebe de novo em vez de ficar parada
let mostrando = null
const esperarCena = (id, ms) => new Promise((r) => {
  const t = setTimeout(() => { aoTerminar = null; r() }, ms)
  aoTerminar = (doneId) => { if (doneId === id) { clearTimeout(t); aoTerminar = null; r() } }
})
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))

async function prepararCaso(caso) {
  const v = await julgar(caso)
  const vozesReus = config.voz?.vozesReus || ["pm_santa"]
  let n = 0; for (const ch of caso.nome) n += ch.charCodeAt(0)
  // Um caso pode ser julgado de novo (presente chegou depois): cada versão tem seus próprios áudios
  const tag = caso.id + "-" + (caso.versao = (caso.versao || 0) + 1)
  const [audioReu, audio, audioAdvogado] = await Promise.all([
    falar(tag + "-reu", "Eu confesso: " + caso.confissao, vozesReus[n % vozesReus.length]),
    falar(tag, v.fala),
    v.advogadoFala ? falar(tag + "-adv", v.advogadoFala, config.voz?.vozAdvogado) : null,
  ])
  return { tipo: "caso", id: caso.id, nome: caso.nome, confissao: caso.confissao, advogado: caso.advogado, recurso: caso.recurso, prioridade: caso.prioridade, vezes: caso.vezes, ...v, audio, audioAdvogado, audioReu }
}

function tirarDaFila() {
  const c = fila.shift()
  c.vezes = (vezes.get(c.user) || 0) + 1; vezes.set(c.user, c.vezes)
  preparando.add(c.user)
  return { caso: c, pronto: prepararCaso(c) }
}

let proximo = null // pré-julga o próximo caso enquanto o atual passa na tela
async function loop() {
  let avisouSemCena = false
  for (;;) {
    let atual = null
    try {
      // Sem OBS/navegador aberto, não gasta a fila à toa
      if (!cenas.size) { if (!avisouSemCena) { log("[cena] esperando o OBS (ou o navegador) abrir a cena..."); avisouSemCena = true } await dormir(1000); continue }
      avisouSemCena = false
      if (efeitos.length) {
        const e = { ...efeitos.shift(), id: randomUUID().slice(0, 8) }
        mostrando = e; enviar(e); await esperarCena(e.id, 12_000); mostrando = null; continue
      }
      if (!fila.length && !proximo) { enviar({ tipo: "ocioso" }); await dormir(1500); continue }
      atual = proximo ?? tirarDaFila()
      proximo = null
      const msg = await atual.pronto
      if (fila.length) proximo = tirarDaFila()
      julgados++
      log(`[caso] ${msg.nome}: ${msg.crime} → ${msg.veredito}/${msg.gravidade} (${msg.fonte})`)
      juri = { id: msg.id, culpado: 0, inocente: 0, votaram: new Set() }
      mostrando = msg; enviar(msg); avisarEstado()
      await esperarCena(msg.id, config.tempoMaximoCasoMs)
      mostrando = null
      if (juri.culpado + juri.inocente) log(`[júri] culpado ${juri.culpado} x ${juri.inocente} inocente`)
      juri = null
      ultimaVez.set(atual.caso.user, Date.now())
      preparando.delete(atual.caso.user)
    } catch (e) {
      log("[loop] erro:", e.message)
      juri = null; mostrando = null
      if (atual) preparando.delete(atual.caso.user)
      await dormir(2000)
    }
  }
}

// ── Servidor web ────────────────────────────────────────────────────────
const TIPOS = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".wav": "audio/wav", ".png": "image/png", ".css": "text/css" }
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x")
  if (url.pathname === "/eventos") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" })
    cenas.add(res); res.write(`data: ${JSON.stringify(estado())}\n\n`)
    if (mostrando) res.write(`data: ${JSON.stringify(mostrando)}\n\n`)
    req.on("close", () => cenas.delete(res)); return
  }
  if (url.pathname === "/terminou" && req.method === "POST") {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { aoTerminar?.(JSON.parse(b).id) } catch {} res.end("ok") }); return
  }
  const arquivo = path.join(RAIZ, "public", path.normalize(url.pathname === "/" ? "index.html" : url.pathname).replace(/^(\.\.[/\\])+/, ""))
  if (!arquivo.startsWith(path.join(RAIZ, "public")) || !fs.existsSync(arquivo) || fs.statSync(arquivo).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { "Content-Type": TIPOS[path.extname(arquivo)] || "application/octet-stream", "Cache-Control": "no-store" })
  fs.createReadStream(arquivo).pipe(res)
}).listen(config.porta, () => log(`[cena] abra http://localhost:${config.porta} (no OBS: Fonte de navegador, 1080x1920)`))

// ── Liga tudo ───────────────────────────────────────────────────────────
const chat = TESTE ? chatFalso(config.teste) : await conectarTikTok(config.usuarioTikTok, log)
if (TESTE) log("[chat] modo TESTE: chat falso ligado")
chat.on("comentario", aoComentar)
chat.on("presente", aoPresentear)
chat.on("curtidas", aoCurtir)
chat.on("seguiu", ({ user, nick }) => enviar({ tipo: "seguiu", nome: nomeSeguro(nick, user, extras) || "Alguém" }))
loop()
