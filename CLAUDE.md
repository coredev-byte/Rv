# Tribunal da IA — contexto do projeto

Live 24h no TikTok: o chat confessa "crimes", um juiz 3D com IA julga, fala com voz e bate o martelo.
Tudo roda local no PC do dono (Windows): Ollama (IA), Kokoro (voz), OBS/TikTok LIVE Studio (transmissão).
Guia de instalação e uso: `LEIA-ME.md`.

## Arquivos

- `server/index.mjs` — servidor: fila, regras dos presentes, júri popular, loop de julgamento, SSE pra cena (porta 3939).
- `server/chat.mjs` — conexão com a live (`tiktok-live-connector` v2, `processInitialData: false`; ainda aceita v1) e o chat falso do `npm run teste`.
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
- **Closes:** a cabeça de quem fala fica em ~44% da altura (vão entre a ficha compacta `#processo.mini` e o júri). Câmera do juiz do lado esquerdo, pra fila não tapar. Movimento da câmera independe do FPS (`suave`).
- **Cena reconectada:** o servidor reenvia o caso em andamento (`mostrando`) pra quem conecta; a cena ignora ids repetidos (`jaRecebidos`).
- Personagens arredondados (caixas via `caixaRedonda`), visual de cada pessoa da fila sai do nome (`semente`), sempre igual pra mesma pessoa.

## O que ainda não foi testado de verdade

- Ollama respondendo (modelo `gemma3:4b`; se ficar fraco, testar `qwen2.5:7b`).
- Kokoro no Windows (pode precisar do eSpeak NG; se `python` não abrir, usar `py` em `config.json`).
- Conexão com o chat real do TikTok e áudio dentro do OBS.
- O 3D já renderiza no Chromium (WebGL por software, sem erros), mas falta ver no OBS com placa de vídeo.

## Como testar

- `npm run teste` → abrir http://localhost:3939 (chat falso no servidor).
- `http://localhost:3939/?modo=teste` → chat falso dentro da página, botão 🧪, opção "áreas do TikTok".
