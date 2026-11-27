# RV Climatização · Site institucional

Site institucional da RV Climatização, construído com [Astro](https://astro.build) (saída estática), GSAP + ScrollTrigger e Lenis.

## Desenvolvimento

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # gera /dist
```

## Configuração

| Variável | Descrição |
| --- | --- |
| `PUBLIC_WHATSAPP_NUMBER` | Número com DDI e DDD, só dígitos (ex.: `5531999999999`). Quando definido, os botões abrem conversa com mensagem pronta. Sem valor, usam o link `wa.me/message/...` publicado no Instagram. |

Na Vercel: *Project Settings > Environment Variables*, depois um novo deploy.

## Conteúdo

- Textos, contatos e navegação: `src/data/site.ts`
- Serviços, diferenciais e galeria: `src/data/images.ts`
- As fotografias são ilustrativas (Unsplash) e servidas pela CDN do Unsplash. Para usar fotos próprias, coloque os arquivos em `public/` e ajuste o componente `src/components/Media.astro`.

## Estrutura

```
src/
  components/   Header, Hero, About, Services, Differentials, Gallery, Contact, Footer, Media, Button, Icon
  data/         conteúdo e configuração
  layouts/      Layout com SEO, Open Graph e dados estruturados (schema.org)
  scripts/      animações (GSAP/ScrollTrigger), rolagem suave, menu e header
  styles/       tokens de design e estilos globais
```

As animações respeitam `prefers-reduced-motion`; a rolagem suave só é ativada em desktop com mouse.
