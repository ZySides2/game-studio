/**
 * Detecção de aprovação no Pedidos (pt-BR).
 *
 * "Sim", "aprovo", "pode começar" etc. NÃO são pedidos novos: são a
 * usuária mandando construir. Antes, essas mensagens caíam no planejador
 * e geravam um plano novo (muitas vezes duplicado) em vez de executar
 * as tarefas pendentes — o loop que a ZySide criticou em 10/12/2026.
 *
 * A checagem é conservadora por desenho: só o que casa com um padrão
 * inteiro de aprovação vira execução; qualquer outra coisa continua
 * sendo um pedido novo (o planejador, com dedupe, absorve o resto).
 *
 * Espelho em `supabase/functions/_shared/approval.ts` — manter igual.
 */

function normalizeApprovalText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // tira acentos
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ') // pontuação e emoji viram espaço
    .replace(/\s+/g, ' ')
    .trim();
}

const APPROVAL_PATTERNS: RegExp[] = [
  /^sim$/,
  /^sim sim$/,
  /^sim eu aprovo( os ajustes)?$/,
  /^sim aprovo( os ajustes)?$/,
  /^aprovo( os ajustes| tudo| isso)?$/,
  /^aprovado$/,
  /^aprovada$/,
  /^pode$/,
  /^pode sim$/,
  /^pode ser$/,
  /^pode crer$/,
  /^pode comecar$/,
  /^pode ir$/,
  /^pode fazer$/,
  /^pode aplicar$/,
  /^pode seguir$/,
  /^pode mandar$/,
  /^comeca$/,
  /^comece$/,
  /^comecem$/,
  /^comecar$/,
  /^comecar a construir$/,
  /^comecem a construir$/,
  /^comeca a construir$/,
  /^aplica$/,
  /^aplicar$/,
  /^aplique$/,
  /^aplica os ajustes$/,
  /^aplicar os ajustes$/,
  /^aplique os ajustes$/,
  /^vai$/,
  /^vamos$/,
  /^vamos la$/,
  /^vamos nessa$/,
  /^bora$/,
  /^bora la$/,
  /^manda ver$/,
  /^manda bala$/,
  /^faz$/,
  /^faz isso$/,
  /^faca$/,
  /^faca isso$/,
  /^isso$/,
  /^isso ai$/,
  /^isso mesmo$/,
  /^isso pode$/,
  /^exato$/,
  /^exatamente$/,
  /^perfeito$/,
  /^beleza$/,
  /^ok$/,
  /^okay$/,
  /^combinado$/,
  /^fechado$/,
  /^certo$/,
  /^claro$/,
  /^ta bom$/,
  /^ta certo$/,
  /^de acordo$/,
  /^concordo$/,
  /^segue$/,
  /^continua$/,
  /^continuar$/,
  /^prossiga$/,
  /^prossigam$/,
  /^trabalhem$/,
  /^construa$/,
  /^construir$/,
  /^constroi$/,
  /^sim pode$/,
  /^sim pode comecar$/,
  /^sim vai$/,
  /^sim faz$/,
  /^sim aplica$/,
  /^sim comeca$/,
  /^sim vamos$/,
  /^sim bora$/,
  /^sim continua$/,
  /^sim segue$/,
  /^ok pode comecar$/,
];

export function isApprovalMessage(text: string): boolean {
  const n = normalizeApprovalText(text);
  if (!n) return false;
  return APPROVAL_PATTERNS.some((re) => re.test(n));
}
