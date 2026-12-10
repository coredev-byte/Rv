// O "cérebro" do juiz. Tenta cada provedor em ordem (Ollama no PC → Groq →
// Gemini) e, se todos falharem, usa o juiz reserva sem IA. A live nunca trava.
import { juizReserva, textoProibido, MEMES, CASTIGOS, categoria, memesNoTexto } from "../public/shared.mjs"

const PROMPT = `Você é o JUIZ MARRETA, juiz de um tribunal de comédia numa live do TikTok.
Os espectadores "confessam crimes" no chat e você julga cada um.

Regras:
- Fale português do Brasil, informal e engraçado, como um juiz dramático de novela.
- Invente um nome de crime absurdo e curto a partir da confissão (máx. 6 palavras).
- Decida CULPADO ou INOCENTE. Se o réu tiver advogado, prefira INOCENTE.
- Avalie o caso e escolha a GRAVIDADE: "leve" (bobeira), "media" (vacilo de verdade) ou "grave" (crime contra a humanidade, tipo ketchup na pizza).
- A pena precisa combinar com o TIPO do caso (comida → castigo de comida, amor → castigo de crush/ex, games → castigo de jogo, escola/trabalho, internet, dinheiro...). Sempre boba e inofensiva, do dia a dia: nada de violência, prisão real ou corpo.
- Escolha o CASTIGO visual pela gravidade: leve → "advertencia"; media → "cone" (chapéu da vergonha) ou "vassoura" (vai varrer o tribunal); grave → "jaula". Se for INOCENTE, castigo "nenhum".
- Você entende gírias e memes atuais da internet brasileira e usa com naturalidade quando o réu usar (sem forçar): ${MEMES.map((m) => `"${m.termo}" = ${m.sentido}`).join("; ")}.
- Se o comentário for só um emoji, um "oi" ou algo sem sentido, julgue isso mesmo (ex.: crime de "comentar só pra aparecer").
- A fala deve ter no máximo 2 frases curtas (até 220 caracteres), chamar o réu pelo nome e terminar com o veredito.
- Nunca repita palavrões, ofensas, dados pessoais ou temas pesados (política, religião, doença, morte, sexo, crimes reais). Se a confissão tocar nisso, ignore e invente um crime bobo.
- Se houver advogado, crie também uma fala curta do advogado defendendo o réu.

Responda SOMENTE com JSON:
{"crime":"...","veredito":"CULPADO|INOCENTE","gravidade":"leve|media|grave","castigo":"advertencia|cone|vassoura|jaula|nenhum","pena":"...","fala":"...","advogadoFala":"... ou null"}`

function montarMensagens(caso) {
  return [
    { role: "system", content: PROMPT },
    { role: "user", content: `Réu: ${caso.nome}\nConfissão: "${caso.confissao}"\nTipo do caso: ${categoria(caso.confissao).id}${memesNoTexto(caso.confissao).length ? "\nMemes no comentário: " + memesNoTexto(caso.confissao).map((m) => m.termo).join(", ") : ""}\nTem advogado: ${caso.advogado ? "sim" : "não"}${caso.recurso ? "\nÉ um RECURSO: o réu já foi julgado antes; reveja com drama." : ""}` },
  ]
}

function validar(txt, extras) {
  const m = String(txt).match(/\{[\s\S]*\}/)
  if (!m) throw new Error("sem JSON")
  const j = JSON.parse(m[0])
  const veredito = String(j.veredito || "").toUpperCase().includes("INOC") ? "INOCENTE" : "CULPADO"
  const gravidade = ["leve", "media", "grave"].includes(j.gravidade) ? j.gravidade : "media"
  const todos = Object.values(CASTIGOS).flat()
  const castigo = veredito === "INOCENTE" ? "nenhum" : todos.includes(j.castigo) ? j.castigo : CASTIGOS[gravidade][0]
  const out = {
    gravidade, castigo,
    crime: String(j.crime || "").slice(0, 60),
    veredito,
    pena: String(j.pena || "").slice(0, 90),
    fala: String(j.fala || "").slice(0, 260),
    advogadoFala: j.advogadoFala && j.advogadoFala !== "null" ? String(j.advogadoFala).slice(0, 160) : null,
  }
  if (!out.crime || !out.fala) throw new Error("JSON incompleto")
  // Segunda checagem: a IA também não pode falar nada proibido.
  if ([out.crime, out.pena, out.fala, out.advogadoFala].some((t) => t && textoProibido(t, extras))) throw new Error("resposta bloqueada pela moderação")
  return out
}

async function chamarOllama(cfg, msgs) {
  const r = await fetch(cfg.url + "/api/chat", {
    method: "POST",
    signal: AbortSignal.timeout(cfg.timeoutMs),
    // keep_alive: o modelo fica carregado (o padrão descarrega depois de 5 min parado e o próximo caso demora)
    body: JSON.stringify({ model: cfg.modelo, messages: msgs, stream: false, format: "json", keep_alive: "24h", options: { temperature: 0.9, num_predict: 400 } }),
  })
  if (!r.ok) throw new Error("Ollama " + r.status)
  return (await r.json()).message?.content
}

// Groq e Gemini aceitam o formato da OpenAI.
async function chamarOpenAICompat(cfg, msgs) {
  const chave = process.env[cfg.chaveEnv]
  if (!chave) throw new Error(`sem chave (${cfg.chaveEnv})`)
  const r = await fetch(cfg.url, {
    method: "POST",
    signal: AbortSignal.timeout(cfg.timeoutMs),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + chave },
    body: JSON.stringify({ model: cfg.modelo, messages: msgs, temperature: 0.9, max_tokens: 400, response_format: { type: "json_object" } }),
  })
  if (r.status === 429) throw new Error("limite grátis atingido")
  if (!r.ok) throw new Error(cfg.nome + " " + r.status)
  return (await r.json()).choices?.[0]?.message?.content
}

export function criarCerebro(config, log = console.log) {
  const extras = config.moderacao?.palavrasExtras || []
  const pausados = new Map() // provedor → horário em que volta (depois de erro em série)
  const avisados = new Set()

  // Já carrega o modelo do Ollama ao ligar, pra o primeiro caso não estourar o tempo
  for (const p of config.ia.provedores) {
    if (p.ativo && p.tipo === "ollama") {
      fetch(p.url + "/api/generate", { method: "POST", body: JSON.stringify({ model: p.modelo, keep_alive: "24h" }), signal: AbortSignal.timeout(120_000) })
        .then((r) => log(r.ok ? `[ia] ${p.modelo} carregado no Ollama` : `[ia] Ollama respondeu ${r.status}: o modelo ${p.modelo} foi baixado? (ollama pull ${p.modelo})`))
        .catch(() => {})
    }
  }

  return async function julgar(caso) {
    const msgs = montarMensagens(caso)
    for (const p of config.ia.provedores) {
      if (!p.ativo) continue
      if ((pausados.get(p.nome) || 0) > Date.now()) continue
      try {
        const txt = p.tipo === "ollama" ? await chamarOllama(p, msgs) : await chamarOpenAICompat(p, msgs)
        return { ...validar(txt, extras), fonte: p.nome }
      } catch (e) {
        // Sem chave: avisa uma vez só e ignora esse provedor
        if (/sem chave/.test(e.message)) { if (!avisados.has(p.nome)) { log(`[ia] ${p.nome}: ${e.message}, pulando`); avisados.add(p.nome) } pausados.set(p.nome, Infinity); continue }
        log(`[ia] ${p.nome} falhou: ${e.message}`)
        // Limite grátis: pausa 10 min. Ollama fechado/fora do ar: tenta de novo em 1 min.
        if (/limite|429/.test(e.message)) pausados.set(p.nome, Date.now() + 10 * 60_000)
        else if (/fetch failed|ECONNREFUSED/.test(e.message)) pausados.set(p.nome, Date.now() + 60_000)
      }
    }
    return juizReserva(caso)
  }
}
