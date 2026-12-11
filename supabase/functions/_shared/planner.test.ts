/**
 * Testes de runtime do planejador — dependência fantasma.
 *
 * Incidente: "Battle 2d teste", 2026-12-11 ~04:51 — a tarefa 5
 * ("Power-up collection for path opening", task-84cdb6bf) dependia de
 * "task-1baf460f", um id que não existe no projeto. O seletor de turno
 * só considera elegível a tarefa cujas dependências estão concluídas,
 * então a cadeia 5→6→7 ficou bloqueada e o site mostrava "Nenhuma
 * tarefa elegível". O conserto é sanitizeTaskDependencies, aplicada em
 * toProjectTasks nos dois lados (Vercel + Edge).
 *
 * Roda com: deno test supabase/functions/_shared/planner.test.ts
 * (sem dependências externas — asserts locais).
 */
import {
  sanitizeTaskDependencies,
  toProjectTasks,
  validatePlan,
} from "./planner.ts";
import type { ProjectTask, StudioProjectState } from "./types.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assert falhou: ${msg}`);
}

function assertEquals<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`assertEquals falhou: ${msg}\n  esperado: ${e}\n  obtido:   ${a}`);
  }
}

function task(partial: Partial<ProjectTask> & { id: string }): ProjectTask {
  return {
    sequenceOrder: 1,
    title: "Tarefa",
    description: "Descrição.",
    dependsOn: [],
    requiredCapabilities: ["code"],
    interfaceContract: { objetivo: "Concluir a tarefa." },
    acceptanceCriteria: ["A tarefa está concluída."],
    status: "pending",
    assignedAgentId: null,
    attemptCount: 0,
    maxAttempts: 3,
    harnessFailureCount: 0,
    maxHarnessFailures: 2,
    lastFailureSource: "none",
    requireStrategyChange: false,
    qualityRetryUsed: false,
    lastQualityError: null,
    ...partial,
  };
}

function emptyState(existing: ProjectTask[] = []): StudioProjectState {
  return {
    id: "proj-test",
    name: "Teste",
    promptOriginal: "Teste",
    status: "active",
    activeAgentId: null,
    activeTaskId: null,
    activeOperationId: null,
    leaseExpiresAt: null,
    leaseEpoch: 0,
    totalCostUsd: 0,
    invariants: [],
    agents: [],
    tasks: existing,
    files: [],
    fileVersions: [],
    checkpoints: [],
    events: [],
  };
}

// Reprodução fiel do incidente: tarefa 5 depende de um id fantasma
// (task-1baf460f) além de uma dependência real. A fantasma some, a real
// fica, e a tarefa continua válida no plano.
Deno.test("dependência fantasma é descartada e o plano continua válido", () => {
  const t4 = task({ id: "task-d940f1ad", title: "Add basic enemies", status: "completed" });
  const t5 = task({
    id: "task-84cdb6bf",
    title: "Power-up collection for path opening",
    dependsOn: ["task-1baf460f", "task-d940f1ad"],
  });
  const { tasks, dropped } = sanitizeTaskDependencies([t4, t5], ["task-d940f1ad"]);
  assertEquals(dropped, 1, "uma dependência fantasma removida");
  assertEquals(tasks.length, 2, "nenhuma tarefa é descartada");
  assertEquals(tasks[1]!.dependsOn, ["task-d940f1ad"], "só a dependência real fica");
  assertEquals(tasks[1]!.status, "pending", "a tarefa continua válida no plano");
});

// Plano com só dependências válidas não muda nada — nem o conteúdo,
// nem a contagem de removidas.
Deno.test("plano com só dependências válidas não muda", () => {
  const t1 = task({ id: "task-0001", title: "Setup" });
  const t2 = task({ id: "task-0002", title: "Mapa", dependsOn: ["task-0001"] });
  const t3 = task({
    id: "task-0003",
    title: "Inimigos",
    dependsOn: ["task-0001", "task-0002"],
  });
  const before = JSON.stringify([t1, t2, t3]);
  const { tasks, dropped } = sanitizeTaskDependencies([t1, t2, t3]);
  assertEquals(dropped, 0, "nada removido");
  assertEquals(JSON.stringify(tasks), before, "tarefas idênticas");
  // Depender de tarefa já existente no jogo também é válido.
  const t4 = task({ id: "task-0004", title: "Extra", dependsOn: ["task-9999"] });
  const res = sanitizeTaskDependencies([t4], ["task-9999"]);
  assertEquals(res.dropped, 0, "dependência em tarefa existente é mantida");
  assertEquals(res.tasks[0]!.dependsOn, ["task-9999"], "dep existente preservada");
});

// Autodependência (tarefa dependendo dela mesma) também é descartada.
Deno.test("autodependência é descartada", () => {
  const t1 = task({ id: "task-0001", title: "Setup", dependsOn: ["task-0001"] });
  const { tasks, dropped } = sanitizeTaskDependencies([t1]);
  assertEquals(dropped, 1, "autodependência removida");
  assertEquals(tasks[0]!.dependsOn, [], "sem dependências restantes");
});

// Caminho completo: validatePlan → toProjectTasks. O plano validado
// vira tarefas com ids reais e dependências resolvidas; nenhuma tarefa
// sai com dependsOn apontando para fora do plano.
Deno.test("caminho completo não deixa dependência fora do plano", () => {
  const raw = {
    tasks: [
      {
        title: "Create basic game setup",
        description: "Base do jogo.",
        depends_on: [],
        interface_contract: { "src/main.js": "Entrada do jogo." },
        acceptance_criteria: ["O jogo abre sem erro."],
      },
      {
        title: "Power-up collection",
        description: "Coleta de power-ups.",
        depends_on: [0],
        interface_contract: { "src/main.js": "Power-ups." },
        acceptance_criteria: ["Power-up aparece no mapa."],
      },
    ],
  };
  const validated = validatePlan(raw);
  assert(!("error" in validated), "plano válido não é rejeitado");
  const { tasks, droppedDependencies } = toProjectTasks(
    validated.tasks,
    emptyState(),
  );
  assertEquals(tasks.length, 2, "duas tarefas criadas");
  assertEquals(droppedDependencies, 0, "nada removido num plano válido");
  assertEquals(
    tasks[1]!.dependsOn,
    [tasks[0]!.id],
    "dependência resolve para o id real da primeira tarefa",
  );
  const allIds = new Set(tasks.map((t) => t.id));
  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      assert(allIds.has(dep), `dependência ${dep} existe no plano`);
      assert(dep !== t.id, "sem autodependência");
    }
  }
});
