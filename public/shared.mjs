// Lógica compartilhada entre o servidor (Node) e a cena (navegador):
// moderação, níveis de presente e o "juiz reserva" (sem IA), usado quando
// nenhuma IA responde a tempo.

// ── Moderação ────────────────────────────────────────────────────────────
// Palavras inteiras (não pega pedaço de outra palavra: "computador" não bate em "puta").
// Termine com * pra bloquear tudo que começa assim (ex.: "estupr*" pega estupro, estuprador).
// Amplie em config.json → moderacao.palavrasExtras.
const BLOQUEADAS = [
  "porra", "caralh*", "buceta", "puta", "puto", "putaria", "viado", "viadinho", "bicha", "macaco", "macaca",
  "preto imundo", "retardad*", "mongol", "estupr*", "pedof*", "nazi*", "hitler", "suicid*", "se mata", "se matar",
  "vai morrer", "arrombad*", "cuzao", "cu", "fdp", "vagabunda", "piranha", "nigga", "nigger", "faggot", "kys",
  "xota", "xoxota", "pau no", "pinto duro", "foder", "fode", "fodase", "foda se", "porn*", "nude*", "nudes", "sexo",
]

const normalizar = (s) => String(s || "")
  .toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[@$]/g, "a").replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s")
  .replace(/(.)\1{2,}/g, "$1$1")

const escapar = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const cacheRe = new Map()
function regexDe(lista) {
  const chave = lista.join("|")
  if (!cacheRe.has(chave)) {
    const partes = lista.map((p) => { const n = normalizar(p).replace(/\s+/g, " ").trim(); const prefixo = n.endsWith("*"); return escapar(prefixo ? n.slice(0, -1) : n).replace(/ /g, "[\\s._-]*") + (prefixo ? "" : "(?![a-z0-9])") })
    cacheRe.set(chave, new RegExp("(?<![a-z0-9])(?:" + partes.join("|") + ")"))
  }
  return cacheRe.get(chave)
}

export function textoProibido(texto, extras = []) {
  const t = normalizar(texto)
  // também confere sem espaços/pontos pra pegar "p.o.r.r.a" e "p o r r a"
  const junto = t.replace(/(?<=\b\w)[\s._-]+(?=\w\b)/g, "")
  const re = regexDe([...BLOQUEADAS, ...extras])
  return re.test(t) || re.test(junto)
}

/** Limpa um comentário para virar "confissão". Devolve null se não serve. */
export function limparComentario(texto, extras = []) {
  let t = String(texto || "")
    .replace(/https?:\/\/\S+|www\.\S+/gi, "")   // links
    .replace(/@\w+/g, "")                        // marcações
    .replace(/[^\p{L}\p{N}\p{Emoji_Presentation}\s.,!?'"-]/gu, "")
    .replace(/\s+/g, " ").trim()
  if (t.length < 3) return null
  if (textoProibido(t, extras)) return null
  if (t.length > 140) t = t.slice(0, 137) + "..."
  return t
}

/** Nome que a IA pode falar em voz alta. */
export function nomeSeguro(nick, user, extras = []) {
  // Tenta o apelido; se ele for só emoji ou proibido, tenta o @ (que também passa no filtro)
  for (const bruto of [nick, user]) {
    const n = String(bruto || "").replace(/[^\p{L}\p{N}\s_.]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24)
    if (n && !textoProibido(n, extras)) return n
  }
  return null
}

// ── Presentes: por valor em moedas, não por nome (o nome muda por país) ──
export const NIVEIS_PRESENTE = [
  { min: 500, id: "anistia",  titulo: "Anistia geral",  desc: "Todo mundo da fila ganha advogado" },
  { min: 100, id: "danca",    titulo: "Juiz dança",      desc: "O juiz para tudo e dança" },
  { min: 30,  id: "recurso",  titulo: "Recurso",         desc: "Seu caso é julgado de novo, com advogado" },
  { min: 5,   id: "advogado", titulo: "Advogado",        desc: "Um advogado te defende no julgamento" },
  { min: 1,   id: "furar",    titulo: "Furar fila",      desc: "Você vai pro topo da fila" },
]
export const nivelDoPresente = (moedas) => NIVEIS_PRESENTE.find((n) => moedas >= n.min) || null

// ── Memes e gírias que o juiz entende (vai no prompt da IA e no juiz reserva) ──
// Edite à vontade: é só acrescentar { termo, sentido }.
export const MEMES = [
  { termo: "aura", sentido: "carisma/estilo; 'farmar aura' é fazer algo pra parecer descolado, 'perder aura' é passar vergonha" },
  { termo: "rizz", sentido: "lábia pra paquerar" },
  { termo: "npc", sentido: "pessoa sem personalidade, que age no automático" },
  { termo: "red flag", sentido: "sinal de alerta numa pessoa ou relacionamento" },
  { termo: "cringe", sentido: "vergonha alheia" },
  { termo: "brainrot", sentido: "cérebro derretido de tanto ver vídeo besta" },
  { termo: "skibidi", sentido: "meme de vídeo sem sentido, coisa de criança da internet" },
  { termo: "sigma", sentido: "o 'lobo solitário' que se acha superior" },
  { termo: "tankar", sentido: "aguentar uma situação difícil" },
  { termo: "de vasco", sentido: "se dar mal, perder feio" },
  { termo: "sextou", sentido: "comemoração de sexta-feira" },
  { termo: "é o pix", sentido: "pedir dinheiro de brincadeira" },
  { termo: "tá pago", sentido: "cumpri a tarefa (geralmente academia)" },
  { termo: "comeu quieto", sentido: "conseguiu algo sem contar pra ninguém" },
  { termo: "ranço", sentido: "antipatia por alguém" },
  { termo: "receba", sentido: "toma essa! (comemoração de vitória)" },
  { termo: "o pai tá on", sentido: "estou de volta / estou com tudo" },
  { termo: "chat", sentido: "falar com a live/plateia como se fosse uma pessoa" },
  { termo: "glazing", sentido: "puxar saco exageradamente" },
  { termo: "delulu", sentido: "iludido, vivendo na fantasia" },
  { termo: "pov", sentido: "'ponto de vista', começo de vídeo encenado" },
  { termo: "ratio", sentido: "quando a resposta tem mais curtida que o post original" },
  { termo: "sus", sentido: "suspeito" },
  { termo: "mewing", sentido: "fazer cara séria pra marcar o maxilar" },
]

// ── Castigos ─────────────────────────────────────────────────────────────
// gravidade decide a animação: leve = bronca, media = cone ou vassoura, grave = jaula
export const CASTIGOS = { leve: ["advertencia"], media: ["cone", "vassoura"], grave: ["jaula"] }

const pick = (a) => a[Math.floor(Math.random() * a.length)]

// Cada tipo de caso tem seus crimes e suas penas
const CATEGORIAS = [
  { id: "comida", re: /comi|comer|pizza|lanche|ketchup|abacaxi|geladeira|doce|chocolate|miojo|biscoito|bolacha|ifood|fome/,
    crimes: ["Crime gastronômico hediondo", "Furto qualificado de geladeira", "Atentado contra a culinária nacional"],
    penas: { leve: ["comer salada sem molho por um dia"], media: ["comer miojo cru por uma semana", "pagar um açaí pro juiz"], grave: ["ficar 30 dias sem iFood", "comer pizza com ketchup todo domingo"] } },
  { id: "amor", re: /ex\b|crush|namor|ficante|beij|amor|casad|trai|vacuo|vácuo|visualiz|stalke/,
    crimes: ["Estelionato emocional", "Formação de casalzinho ilegal", "Abandono de crush em local público"],
    penas: { leve: ["mandar bom dia pro crush sem emoji"], media: ["ouvir sofrência no volume máximo por 1 hora", "devolver o moletom do ex"], grave: ["prisão perpétua no vácuo", "assistir o ex feliz no story por 30 dias"] } },
  { id: "preguica", re: /dorm|sono|preguiç|cama|soneca|atras|acordei|não fui|nao fui|lav(ar|ei) (a )?louça|louca/,
    crimes: ["Preguiça em primeiro grau", "Sonegação de louça", "Fuga da responsabilidade com sono"],
    penas: { leve: ["arrumar a cama hoje"], media: ["lavar a louça da família por uma semana", "acordar às 5 da manhã amanhã"], grave: ["um mês sem soneca", "lavar a louça da festa de fim de ano inteira"] } },
  { id: "games", re: /jog|game|zerei|roblox|minecraft|free ?fire|fortnite|lol\b|valorant|ranked|lag|controle|ps5|xbox/,
    crimes: ["Rage quit qualificado", "Contrabando de skin", "Abandono de partida ranqueada"],
    penas: { leve: ["jogar uma partida sem reclamar do lag"], media: ["jogar com controle sem bateria", "ficar no bronze por um mês"], grave: ["internet discada por 30 dias", "jogar só no celular da avó"] } },
  { id: "escola", re: /prova|escola|faculdade|professor|trabalho|chefe|tarefa|cola|colei|reunião|reuniao|estudar/,
    crimes: ["Cola em primeiro grau", "Falsidade ideológica de 'estou estudando'", "Fuga da reunião que podia ser um e-mail"],
    penas: { leve: ["estudar 10 minutos sem celular"], media: ["fazer o trabalho em grupo sozinho", "apresentar seminário sem slide"], grave: ["recuperação em todas as matérias", "reunião de 3 horas toda segunda"] } },
  { id: "internet", re: /story|post|like|seguidor|tiktok|insta|zap|whats|grupo|áudio|audio|meme|print|figurinha/,
    crimes: ["Tráfico de indiretas", "Sonegação de áudio de 5 minutos", "Invasão de story alheio"],
    penas: { leve: ["responder o grupo da família hoje"], media: ["ouvir 10 áudios de 5 minutos", "postar foto sem filtro"], grave: ["ser admin do grupo da família por um ano", "celular com 1% de bateria pra sempre"] } },
  { id: "dinheiro", re: /pix|dinheiro|real|reais|devo|dívida|divida|pagar|emprest|caro|compra|shopee|cartão|cartao/,
    crimes: ["Calote afetivo", "Lavagem de troco", "Compra impulsiva em primeiro grau"],
    penas: { leve: ["devolver o troco da padaria"], media: ["pagar um sorvete pra plateia", "ficar uma semana sem abrir a Shopee"], grave: ["cartão bloqueado até o carnaval", "dividir a conta de todo rolê do ano"] } },
]
const GERAL = {
  crimes: ["Excesso de carisma em via pública", "Desacato ao algoritmo", "Porte ilegal de opinião", "Perturbação do sossego alheio", "Associação ao drama"],
  penas: { leve: ["pedir desculpa com figurinha de bom dia"], media: ["dançar na frente do espelho por 10 minutos", "trocar o toque do celular pra funk de 2009"], grave: ["usar Internet Explorer por 30 dias", "prisão perpétua no grupo da família"] },
}
// Só casa no começo de palavra ("caro" não pega "encarou")
for (const c of CATEGORIAS) c.re = new RegExp("(?<![a-z])(?:" + c.re.source + ")")
export function categoria(texto) {
  const t = normalizar(texto)
  return CATEGORIAS.find((c) => c.re.test(t)) || { id: "geral", ...GERAL }
}
// Coisas citadas na confissão que viram parte do nome do crime
const OBJETOS = ["pizza", "ketchup", "abacaxi", "geladeira", "chocolate", "miojo", "lanche", "brigadeiro", "coxinha", "marmita", "sorvete", "wi-fi", "wifi", "louça", "cama", "soneca",
  "roblox", "minecraft", "free fire", "fortnite", "controle", "ranked", "crush", "ex", "story", "áudio", "audio", "figurinha", "grupo da família", "print", "pix", "shopee", "cartão", "prova", "chefe", "reunião", "professor", "seminário"]
const MOLDES = ["Uso indevido de {x}", "Tráfico internacional de {x}", "Formação de quadrilha envolvendo {x}", "Porte ilegal de {x}", "Crime hediondo com {x}", "Atentado contra {x}"]
function objetoCitado(texto) {
  const t = normalizar(texto)
  return OBJETOS.find((o) => new RegExp("(?<![a-z])" + normalizar(o).replace("-", "[- ]?") + "(?![a-z])").test(t))
}
export function memesNoTexto(texto) {
  const t = normalizar(texto)
  return MEMES.filter((m) => t.includes(normalizar(m.termo)))
}

// Quando o comentário não serve (curto demais ou bloqueado), a pessoa entra na fila mesmo assim
export const CONFISSOES_PADRAO = [
  "ficou em silêncio e só encarou o juiz", "mandou só um emoji suspeito", "falou algo tão grave que foi censurado",
  "chegou no tribunal sem explicar nada", "só comentou pra entrar na fila", "tentou subornar o juiz com um 'oi'",
]
export const confissaoPadrao = () => pick(CONFISSOES_PADRAO)

const ABERTURAS = ["Ordem no tribunal!", "Silêncio! A sessão está aberta.", "Muito bem, réu.", "Vejamos o que temos aqui.", "Senhoras e senhores, mais um caso."]
const REACAO_MEME = {
  aura: "Perdeu toda a aura nesse momento.", rizz: "Zero rizz detectado.", npc: "Comportamento clássico de NPC.",
  "red flag": "Isso é uma red flag do tamanho do tribunal.", cringe: "O cringe foi tão grande que o júri desviou o olhar.",
  brainrot: "Caso grave de brainrot.", sigma: "Muito sigma da sua parte, mas a lei vale pra todos.", "de vasco": "Foi de vasco, né?",
  delulu: "Delulu demais pra esse tribunal.", sus: "Muito sus.", glazing: "Pare o glazing, réu.",
}
const CULPADO = ["Culpado!", "As provas são claras como água de piscina. Culpado!", "Nem o melhor advogado te salvaria. Culpado!"]
const INOCENTE = ["Por falta de provas e excesso de simpatia: inocente!", "O júri ficou com pena. Inocente!", "Caso arquivado. Inocente, mas fica de olho!"]

/** caso: { nome, confissao, advogado } → veredito no mesmo formato da IA */
export function juizReserva(caso) {
  const nome = caso.nome || "réu"
  const cat = categoria(caso.confissao)
  const meme = memesNoTexto(caso.confissao).find((m) => REACAO_MEME[m.termo])
  const obj = objetoCitado(caso.confissao)
  const crime = obj && Math.random() < .7 ? pick(MOLDES).replace("{x}", obj === "ex" ? "ex" : obj) : pick(cat.crimes)
  const inocente = Math.random() < (caso.advogado ? 0.7 : 0.3)
  const gravidade = inocente ? "leve" : pick(["leve", "media", "media", "grave"])
  const pena = inocente ? "liberado com advertência" : pick(cat.penas[gravidade])
  const fala = `${pick(ABERTURAS)} ${nome}, acusado de ${crime.toLowerCase()}. ${meme ? REACAO_MEME[meme.termo] + " " : ""}` +
    (inocente ? pick(INOCENTE) : `${pick(CULPADO)} Pena: ${pena}.`)
  return {
    crime, veredito: inocente ? "INOCENTE" : "CULPADO", gravidade, castigo: inocente ? "nenhum" : pick(CASTIGOS[gravidade]), pena, fala,
    advogadoFala: caso.advogado ? pick(["Meritíssimo, meu cliente é um cidadão exemplar! Às vezes.", "Objeção! Meu cliente estava dormindo na hora do crime.", "Peço clemência, meritíssimo. Ele mandou presente!"]) : null,
    fonte: "reserva",
  }
}
