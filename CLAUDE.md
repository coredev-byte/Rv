# Tribunal da IA — contexto do projeto

Live 24h no TikTok: o chat confessa "crimes", um juiz 3D com IA julga, fala com voz e bate o martelo.
Tudo roda local no PC do dono (Windows): Ollama (IA), Kokoro (voz), OBS/TikTok LIVE Studio (transmissão).
Guia de instalação e uso: `LEIA-ME.md`.

## Arquivos

- `server/index.mjs` — servidor: fila, regras dos presentes, júri popular, loop de julgamento, SSE pra cena (porta 3939).
- `server/chat.mjs` — conexão com a live (`tiktok-live-connector`, aceita v1 e v2) e o chat falso do `npm run teste`.
- `server/brain.mjs` — prompt do juiz e a cadeia de IAs: Ollama → Groq → Gemini → juiz reserva (sem IA).
- `server/voz.mjs` + `tts/kokoro_worker.py` — voz Kokoro num processo Python que fica aberto (JSON por linha, UTF-8).
- `public/shared.mjs` — lógica usada no servidor e na cena: moderação, níveis de presente, memes, categorias, castigos, juiz reserva.
- `public/index.html` — cena 3D (Three.js r128 via CDN) + HUD. Sem servidor (ou com `?modo=teste`), roda um chat falso com painel 🧪.
- `config.json` — usuário do TikTok, modelos de IA, vozes, tempos. Chaves das IAs de reserva vão no `.env`.

## Decisões já tomadas (não desfazer sem perguntar)

- **Layout pro TikTok:** HUD só na faixa ~9% a ~72% da altura; topo e rodapé ficam livres pros elementos do app (comentários, teclado).
  Unidades do HUD: `1em = 1% da largura` (variável `--u`), pra escalar igual no OBS (1080x1920) e no celular.
- **Todo comentário entra na fila**; texto inválido ou bloqueado vira confissão genérica (`confissaoPadrao`). Nada do chat é falado sem passar no filtro.
- **Moderação por palavra inteira** (`textoProibido`); `palavra*` = prefixo. Não voltar pra busca por pedaço de texto ("computador" caía em "puta").
- **Júri popular:** "culpado"/"inocente"/"C"/"I" durante um caso é voto (1 por pessoa), não entra na fila.
- **Uma pessoa por vez no banco dos réus**; o próximo (já pré-julgado) continua como 1º da fila até ser chamado.
- **Live 24h:** personagens que saem são descartados com `descartar()` (libera memória de vídeo); geometrias do cache ficam em `geoCompartilhada`.
- Juiz com voz masculina (`pm_alex`); réus com vozes variadas por nome; advogado `pf_dora`.
- Personagens arredondados (caixas via `caixaRedonda`), visual de cada pessoa da fila sai do nome (`semente`), sempre igual pra mesma pessoa.

## O que ainda não foi testado de verdade

- Ollama respondendo (modelo `gemma3:4b`; se ficar fraco, testar `qwen2.5:7b`).
- Kokoro no Windows (pode precisar do eSpeak NG; se `python` não abrir, usar `py` em `config.json`).
- Conexão com o chat real do TikTok e áudio dentro do OBS.
- O 3D só foi testado com um Three.js simulado (sem WebGL); conferir visualmente no navegador.

## Como testar

- `npm run teste` → abrir http://localhost:3939 (chat falso no servidor).
- `http://localhost:3939/?modo=teste` → chat falso dentro da página, botão 🧪, opção "áreas do TikTok".

## Outro projeto neste repositório: OMEGA (`omega/`)

Sistema multiagente independente do Tribunal (não compartilha código). Guia: `omega/README.md`.
- `cd omega && npm install && npm start` → painel em http://127.0.0.1:4747; `npm test` roda os testes.
- Os especialistas também existem como subagentes do Claude Code em `.claude/agents/omega-*.md` e o comando `/omega` em `.claude/commands/omega.md`; são gerados por `npm run agents:claude` a partir de `omega/src/agents/catalog.mjs` (edite o catálogo, não os `.md`).
