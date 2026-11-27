/**
 * Fotografias ilustrativas (Unsplash License), servidas pela CDN do Unsplash
 * com redimensionamento e formato automático (AVIF/WebP).
 * Substitua pelos registros próprios da RV quando estiverem disponíveis.
 */
export const unsplash = (id: string, w: number, h?: number, q = 72) =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}${h ? `&h=${h}` : ''}&q=${q}`;

export const images = {
  hero: { id: '1761330440311-16e160cad236', alt: 'Sala de estar contemporânea com ar-condicionado split instalado sobre painel ripado', credit: 'Caroline Badran' },
  aboutMain: { id: '1762341123870-d706f257a12e', alt: 'Ar-condicionado split em funcionamento exibindo 22 graus no display', credit: 'Zulfugar Karimov' },
  aboutDetail: { id: '1660330590022-9f4ff56b63f6', alt: 'Técnico trabalhando em um quadro de componentes elétricos', credit: 'Raze Solar' },
  contact: { id: '1758565811176-ccd94357a844', alt: 'Sala ampla e iluminada com grandes janelas voltadas para a natureza', credit: 'Caroline Badran' },
} as const;

export const services = [
  {
    title: 'Instalação de ar-condicionado',
    text: 'Instalação planejada para cada ambiente, com posicionamento correto, infraestrutura bem executada e acabamento limpo. O equipamento é entregue testado e pronto para uso.',
    tags: ['Avaliação do ambiente', 'Infraestrutura', 'Teste final'],
    image: { id: '1757219525975-03b5984bc6e8', alt: 'Unidade condensadora instalada em suporte na parede', credit: 'Andrianto Cahyono Putro' },
  },
  {
    title: 'Limpeza e higienização',
    text: 'Remoção de poeira, fungos e bactérias de filtros, serpentinas e bandejas. Um ar mais saudável, menos odores e melhor rendimento do aparelho.',
    tags: ['Filtros', 'Serpentinas', 'Bandeja e dreno'],
    image: { id: '1759772238012-9d5ad59ae637', alt: 'Evaporadora de ar-condicionado split branca fixada na parede', credit: 'Illia Horokhovsky' },
  },
  {
    title: 'Manutenção preventiva e corretiva',
    text: 'Inspeções periódicas que evitam falhas e prolongam a vida útil do sistema. Quando algo sai do esperado, diagnóstico preciso e correção no tempo certo.',
    tags: ['Inspeção', 'Diagnóstico', 'Correção'],
    image: { id: '1758101755915-462eddc23f57', alt: 'Técnico medindo componentes elétricos com multímetro', credit: 'Toolmash Expo' },
  },
  {
    title: 'Reparo de equipamentos',
    text: 'Identificação técnica do problema e reparo de componentes, com orientação clara sobre o que foi feito e como manter o equipamento em bom estado.',
    tags: ['Componentes', 'Testes', 'Orientação'],
    image: { id: '1698479603408-1a66a6d9e80f', alt: 'Ventiladores e tubulações de unidades condensadoras vistos de cima', credit: 'Kettenreaktion' },
  },
  {
    title: 'Atendimento residencial e comercial',
    text: 'Da sala de estar ao escritório, soluções dimensionadas para a rotina de cada espaço, com organização e cuidado com o ambiente do cliente.',
    tags: ['Residências', 'Escritórios', 'Comércios'],
    image: { id: '1667983453881-4992fe86ab1b', alt: 'Fachada comercial com unidades condensadoras alinhadas', credit: 'Kien Nguyen' },
  },
] as const;

export const differentials = [
  { title: 'Atendimento ágil', text: 'Retorno rápido pelo WhatsApp e agendamento organizado, sem burocracia.' },
  { title: 'Equipamentos profissionais', text: 'Ferramentas e insumos adequados para cada etapa, do diagnóstico à finalização.' },
  { title: 'Garantia nos serviços', text: 'Serviços executados com garantia, para você contratar com segurança.' },
  { title: 'Emissão de nota fiscal', text: 'Documentação regular para residências e empresas, em todos os atendimentos.' },
  { title: 'Residencial e comercial', text: 'Casas, apartamentos, escritórios e estabelecimentos comerciais.' },
] as const;

export const gallery = [
  { id: '1776860150250-757406c52438', alt: 'Três unidades condensadoras fixadas em parede branca', caption: 'Unidades condensadoras', meta: 'Fachada', ratio: '4/3', area: 'a', credit: 'alpha innotec' },
  { id: '1681042803902-f79c240d8f03', alt: 'Unidade condensadora sobre platibanda contra o céu azul', caption: 'Condensadora', meta: 'Cobertura', ratio: '3/4', area: 'b', credit: 'aboodi vesakaran' },
  { id: '1758448500688-3ababa93fd67', alt: 'Recepção corporativa com balcão em mármore e painéis de madeira', caption: 'Recepção corporativa', meta: 'Comercial', ratio: '4/5', area: 'c', credit: 'Aalo Lens' },
  { id: '1718203862467-c33159fdc504', alt: 'Unidade externa de ar-condicionado junto a uma parede de tijolos escuros', caption: 'Unidade externa', meta: 'Residencial', ratio: '3/2', area: 'd', credit: 'Everett Pachmann' },
  { id: '1702443418982-9aeb9e04b322', alt: 'Fotografia em preto e branco de condensadora fixada na parede', caption: 'Detalhe de instalação', meta: 'Suporte', ratio: '1/1', area: 'e', credit: 'Christiaan' },
  { id: '1758565811178-6341e9999f48', alt: 'Sala de estar com grandes janelas e vista para a vegetação', caption: 'Sala de estar', meta: 'Conforto térmico', ratio: '16/10', area: 'f', credit: 'Caroline Badran' },
  { id: '1642749776312-aa42ce20c9f5', alt: 'Técnicos trabalhando em sistema de climatização na cobertura de um edifício', caption: 'Sistema comercial', meta: 'Cobertura', ratio: '3/2', area: 'g', credit: 'Singapore Stock Photos' },
  { id: '1724488751821-1415f5cf4960', alt: 'Condensadora instalada em área técnica com fechamento azul', caption: 'Área técnica', meta: 'Condensadora', ratio: '4/5', area: 'h', credit: 'yanagi' },
] as const;
