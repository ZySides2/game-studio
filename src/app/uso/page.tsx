import { BarChart3 } from 'lucide-react';
import { SoonPage } from '@/components/SoonPage';

export default function UsoPage() {
  return (
    <SoonPage
      icon={BarChart3}
      title="Uso"
      subtitle="Quanto cada IA já trabalhou neste estúdio."
      items={[
        'Porcentagem de uso de cada IA, por tokens e por custo.',
        'Ranking de quem está trabalhando mais.',
        'Orçamento diário de cada agente, com aviso aos 85%.',
        'Erros 429 e tempo de cooldown de cada agente.',
      ]}
      note="A aba Uso chega na Fase 3, junto com o Papo: ela lê os eventos reais de uso das APIs, então os números só aparecem depois que as chaves estiverem cadastradas e testadas."
    />
  );
}
