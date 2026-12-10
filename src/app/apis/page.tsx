import { KeyRound } from 'lucide-react';
import { SoonPage } from '@/components/SoonPage';

export default function ApisPage() {
  return (
    <SoonPage
      icon={KeyRound}
      title="APIs"
      subtitle="Cadastre quantas APIs quiser. Cada uma vira um agente da equipe."
      items={[
        'Presets para Anthropic, Google Gemini e serviços compatíveis com OpenAI.',
        'Botão Testar para validar a chave antes de usar.',
        'Limite diário de tokens por agente e pausa geral.',
        'Suas chaves ficam criptografadas no servidor e nunca aparecem na tela.',
      ]}
      note="O cadastro de APIs chega na Fase 2. Nunca cole chaves de API no chat: o cadastro será feito só dentro desta tela, direto no servidor."
    />
  );
}
