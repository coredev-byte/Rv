const rawNumber = (import.meta.env.PUBLIC_WHATSAPP_NUMBER ?? '').replace(/\D/g, '');

const whatsappMessage = 'Olá, RV Climatização! Gostaria de solicitar um orçamento.';

export const site = {
  name: 'RV Climatização',
  title: 'RV Climatização | Instalação, limpeza e manutenção de ar-condicionado',
  description:
    'Instalação, limpeza, higienização e manutenção de ar-condicionado residencial e comercial. Equipamentos profissionais, garantia nos serviços e emissão de nota fiscal.',
  email: 'contato.rvclimatizacao031@gmail.com',
  instagram: {
    handle: '@rvclimatizacao0',
    url: 'https://www.instagram.com/rvclimatizacao0/',
  },
  hours: { open: '09:00', close: '18:00', label: '09:00 às 18:00' },
  /**
   * WhatsApp configurável: defina PUBLIC_WHATSAPP_NUMBER no ambiente
   * (Vercel > Settings > Environment Variables) para usar o número direto.
   * Sem número, usa o link de mensagem publicado no perfil do Instagram.
   */
  whatsapp: rawNumber
    ? `https://wa.me/${rawNumber}?text=${encodeURIComponent(whatsappMessage)}`
    : 'https://wa.me/message/NHKO4DOHEETNH1',
} as const;

export const nav = [
  { href: '#sobre', label: 'Sobre' },
  { href: '#servicos', label: 'Serviços' },
  { href: '#diferenciais', label: 'Diferenciais' },
  { href: '#trabalhos', label: 'Trabalhos' },
  { href: '#contato', label: 'Contato' },
] as const;
