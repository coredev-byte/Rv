// Fonte de eventos do chat: a live real do TikTok ou um chat falso pra testar.
// Os dois emitem os mesmos eventos: comentario, presente, curtidas, seguiu.
import { EventEmitter } from "node:events"

const u = (d) => ({
  user: d.uniqueId ?? d.user?.uniqueId ?? "anon",
  nick: d.nickname ?? d.user?.nickname ?? "",
})

export async function conectarTikTok(usuario, log = console.log) {
  const ev = new EventEmitter()
  const lib = await import("tiktok-live-connector")
  const Classe = lib.TikTokLiveConnection || lib.WebcastPushConnection || lib.default?.WebcastPushConnection
  if (!Classe) throw new Error("tiktok-live-connector: versão não reconhecida")
  let espera = 5_000, atual = null, agendado = null

  // Uma reconexão por vez: sem isso, uma queda que também dava erro abria duas conexões
  // e cada comentário chegava duplicado.
  const reconectar = (motivo) => {
    if (agendado) return
    log(`[chat] ${motivo}; tentando de novo em ${espera / 1000}s`)
    agendado = setTimeout(() => { agendado = null; conectar() }, espera)
    espera = Math.min(espera * 2, 120_000)
  }

  const conectar = async () => {
    if (atual) { atual.removeAllListeners?.(); try { atual.disconnect?.() } catch {} }
    const conn = atual = new Classe(usuario, {
      // Sem isso, a cada (re)conexão o TikTok manda os últimos comentários de novo e eles entravam na fila outra vez
      processInitialData: false,
      // Opcional: chave grátis da Euler Stream (assina a conexão) aumenta o limite de conexões. Vai no .env
      ...(process.env.TIKTOK_SIGN_API_KEY ? { signApiKey: process.env.TIKTOK_SIGN_API_KEY } : {}),
    })
    const deste = (f) => (d) => { if (conn === atual) f(d) }
    conn.on("chat", deste((d) => ev.emit("comentario", { ...u(d), texto: d.comment })))
    conn.on("gift", deste((d) => {
      // Presentes em sequência (combo) chegam várias vezes; só conta no final.
      const tipo = d.giftType ?? d.giftDetails?.giftType
      if (tipo === 1 && !d.repeatEnd) return
      const moedas = (d.diamondCount ?? d.giftDetails?.diamondCount ?? 1) * (d.repeatCount || 1)
      ev.emit("presente", { ...u(d), moedas, nome: d.giftName ?? d.giftDetails?.giftName ?? "presente" })
    }))
    conn.on("like", deste((d) => ev.emit("curtidas", { ...u(d), total: d.totalLikeCount ?? null, qtd: d.likeCount || 1 })))
    conn.on("follow", deste((d) => ev.emit("seguiu", u(d))))
    conn.on("disconnected", deste(() => reconectar("desconectado")))
    conn.on("streamEnd", deste(() => log("[chat] a live terminou")))
    conn.on("error", () => {}) // erro solto do EventEmitter derrubaria o servidor
    try {
      await conn.connect()
      if (conn !== atual) return
      espera = 5_000
      log(`[chat] conectado na live de @${usuario}`)
    } catch (e) {
      if (conn === atual) reconectar(`não conectou (${e.message || e}). A live está no ar?`)
    }
  }
  conectar()
  return ev
}

// ── Chat falso ──────────────────────────────────────────────────────────
const NOMES = ["ana_clara", "joaopedro", "gamer_br", "luizinho77", "bia.silva", "caio_rx", "mari_sz", "thiaguin", "duda.oficial", "rafa_bolado", "nanda_k", "pedrinho.exe"]
const CONFISSOES = [
  "comi o último pedaço de pizza e culpei meu irmão", "deixei meu amigo no vácuo 3 dias",
  "dei like sem querer na foto de 2015 da ex", "falei que tava chegando e nem tinha saído de casa",
  "roubei o wifi do vizinho", "fingi que tava dormindo pra não lavar a louça",
  "assisti o episódio sem o meu namorado", "coloquei ketchup na pizza", "pulei a abertura da novela",
  "mandei áudio de 5 minutos", "esqueci o aniversário da minha mãe", "zerei o jogo do meu primo",
]
const pick = (a) => a[Math.floor(Math.random() * a.length)]

export function chatFalso(opcoes = {}) {
  const ev = new EventEmitter()
  const porMin = opcoes.comentariosPorMinuto ?? 6
  let curtidas = 0
  setInterval(() => {
    const user = pick(NOMES) + Math.floor(Math.random() * 90)
    ev.emit("comentario", { user, nick: user, texto: pick(CONFISSOES) })
  }, 60_000 / porMin)
  // votos do júri popular
  setInterval(() => { const user = pick(NOMES) + Math.floor(Math.random() * 900); ev.emit("comentario", { user, nick: user, texto: pick(["culpado", "CULPADO!", "inocente", "c", "i"]) }) }, 1500)
  setInterval(() => {
    const user = pick(NOMES)
    ev.emit("presente", { user, nick: user, moedas: pick([1, 1, 1, 5, 5, 30, 100, 500]), nome: "presente teste" })
  }, opcoes.presenteACadaMs ?? 25_000)
  setInterval(() => { curtidas += 15 + Math.floor(Math.random() * 40); ev.emit("curtidas", { total: curtidas, qtd: 30 }) }, 3_000)
  return ev
}
