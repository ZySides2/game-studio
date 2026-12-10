import { MessagesSquare } from 'lucide-react';
import { SoonPage } from '@/components/SoonPage';

export default function PapoPage() {
  return (
    <SoonPage
      icon={MessagesSquare}
      title="Papo"
      subtitle="Converse com as IAs como amigos, sem falar de projeto."
      items={[
        'Escolha quem responde: uma IA específica ou todas em rodízio.',
        'Conversa leve, sem acesso aos arquivos dos jogos.',
        'Primeiro uso real das suas APIs: valida chave, uso e custo.',
      ]}
      note="O Papo chega na Fase 3, junto com a aba Uso. Ele precisa de ao menos uma API cadastrada e testada na aba APIs."
    />
  );
}
