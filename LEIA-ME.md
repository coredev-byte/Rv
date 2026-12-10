# Tribunal da IA — live 24h no TikTok

O chat confessa "crimes", o Juiz Marreta (IA local) julga, fala com voz e bate o martelo.
Presentes compram vantagens (furar fila, advogado, recurso, dança, anistia), e o chat
vota no júri popular comentando CULPADO ou INOCENTE.

## Como funciona

```
TikTok (chat/presentes) → server/chat.mjs → fila + regras + júri (server/index.mjs)
   → IA: Ollama → Groq → Gemini → juiz reserva sem IA (server/brain.mjs)
   → voz: Kokoro local (tts/kokoro_worker.py) → reserva: voz do navegador
   → cena 3D em http://localhost:3939 (public/index.html) → OBS → TikTok LIVE
```

## Regras do chat

- **Qualquer comentário** coloca a pessoa na fila (o texto vira a confissão).
  Comentário curto, só emoji ou bloqueado pelo filtro vira uma confissão genérica.
- Durante um julgamento, comentar **culpado**, **inocente**, **C** ou **I** é voto do júri
  (um voto por pessoa por caso) e não entra na fila.
- Quem já foi julgado espera `esperaEntreJulgamentosMs` (10 min) pra entrar de novo e
  volta marcado como **REINCIDENTE**.

## Instalar (uma vez)

1. Node 20+ e Python 3.10+ instalados (no instalador do Python, marque "Add to PATH").
2. Na pasta do projeto: `npm install`
3. Voz: `pip install kokoro soundfile numpy` (no 1º uso ele baixa o modelo, ~300 MB).
   No Windows o Kokoro costuma pedir o **eSpeak NG** instalado.
   Se o comando `python` não funcionar no seu PC, troque `voz.python` no `config.json` para `py`.
4. IA: `ollama pull gemma3:4b` (ou um modelo maior, como `qwen2.5:7b`, se a placa aguentar;
   troque em `config.json` → `ia.provedores[0].modelo`).
5. Reservas (opcional): copie `.env.example` para `.env` e cole as chaves grátis do Groq e do Gemini.
6. Em `config.json`, troque `usuarioTikTok` pelo seu @ (sem arroba).

## Testar sem estar ao vivo

`npm run teste` → abra http://localhost:3939 . Um chat falso gera comentários, presentes e votos.
Pra ver o protótipo sem servidor (chat falso dentro da página), abra
`http://localhost:3939/?modo=teste`: aparece o botão 🧪 com o painel de teste e a opção
"áreas do TikTok", que mostra o que o app cobre por cima da live.

## Ir ao vivo

1. Comece a live pelo TikTok LIVE Studio (ou OBS com chave de transmissão).
2. Rode `iniciar-live.bat` (reinicia sozinho se cair).
3. No OBS/LIVE Studio: fonte **Navegador**, URL `http://localhost:3939`, 1080×1920,
   marcar "Controlar áudio pelo OBS".
   O servidor só começa a julgar quando a cena estiver aberta (não gasta a fila à toa).

## Ajustes rápidos

- `config.json`
  - `esperaEntreJulgamentosMs`: espera pra mesma pessoa ser julgada de novo.
  - `metaCurtidas`: a cada X curtidas tem RECESSO (festa).
  - `moderacao.palavrasExtras`: palavras a mais pra bloquear (termine com `*` pra pegar o começo da palavra).
  - `voz.vozJuiz` / `voz.vozAdvogado` / `voz.vozesReus`: `pm_alex`, `pm_santa`, `pf_dora`.
- `public/shared.mjs`
  - `NIVEIS_PRESENTE`: o que cada faixa de moedas faz.
  - `MEMES`: gírias e memes que o juiz entende (é só acrescentar).
  - `CATEGORIAS`: tipos de caso, crimes e penas do juiz reserva.
- `server/brain.mjs` → `PROMPT`: personalidade do juiz com IA.

## Observações

- A conexão com o chat usa a biblioteca não oficial `tiktok-live-connector`; se o TikTok mudar algo,
  ela pode parar até ser atualizada (`npm update`). O projeto usa a versão 2; se a conexão for
  bloqueada por limite, ponha uma chave grátis da Euler Stream em `TIKTOK_SIGN_API_KEY` no `.env`.
- Nada do que o chat escreve é falado sem passar no filtro: a moderação roda no comentário,
  no nome e na resposta da IA.
- O layout deixa o topo (~9%) e o rodapé (~30%) livres pros elementos do app do TikTok.
