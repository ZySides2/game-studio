import { NextRequest, NextResponse } from 'next/server';
import { StudioProjectState } from '@/lib/types';
import { guardApi } from '@/lib/auth/server';
import { isGateActive } from '@/lib/auth/config';
import { runOnProject } from '@/lib/projects/store';

/**
 * Rota de Rollback Compensatório (1 clique).
 * Nunca apaga histórico: cria uma nova versão compensatória para cada arquivo
 * e incrementa lease_epoch para invalidar respostas atrasadas.
 */
async function handleRollback(state: StudioProjectState) {
  try {
    if (!state || state.checkpoints.length <= 1) {
      return NextResponse.json(
        { error: 'Não há turno anterior para desfazer além do estado inicial.' },
        { status: 400 }
      );
    }

    const [latestCp, previousCp, ...olderCps] = state.checkpoints;
    const now = new Date().toISOString();
    const nextEpoch = state.leaseEpoch + 1;

    const restoredFiles = state.files
      .map((file) => {
        const modInfo = latestCp.payload.modified_files.find((m) => m.path === file.path);
        if (!modInfo) return file;

        if (modInfo.from_version === 0) {
          // Arquivo criado no turno desfeito -> tombstone (isDeleted = true)
          return {
            ...file,
            currentVersion: file.currentVersion + 1,
            content: '',
            isDeleted: true,
            updatedAt: now,
          };
        }

        const prevVer = state.fileVersions.find(
          (v) => v.path === file.path && v.version === modInfo.from_version
        );

        return {
          ...file,
          currentVersion: file.currentVersion + 1,
          content: prevVer ? prevVer.content : file.content,
          isDeleted: prevVer ? prevVer.isDeleted : false,
          updatedAt: now,
        };
      });

    const compensatoryVersions = restoredFiles
      .filter((f) => latestCp.payload.modified_files.some((m) => m.path === f.path))
      .map((f) => ({
        id: `ver-rollback-${crypto.randomUUID().slice(0, 8)}`,
        fileId: f.id,
        path: f.path,
        version: f.currentVersion,
        content: f.content,
        isDeleted: f.isDeleted,
        checkpointId: previousCp.id,
        createdByAgent: 'user-rollback',
        createdAt: now,
      }));

    const revertedTasks = state.tasks.map((t) =>
      t.id === latestCp.taskId
        ? { ...t, status: 'pending' as const, assignedAgentId: null }
        : t
    );

    const rollbackEvent = {
      id: `evt-${crypto.randomUUID()}`,
      taskId: latestCp.taskId,
      agentId: null,
      actorType: 'user' as const,
      layer: 'raw' as const,
      eventType: 'rollback_compensatory',
      summary: `Rollback compensatório executado: desfeito turno ${latestCp.turnNumber} (${latestCp.agentId}). Epoch agora é ${nextEpoch}.`,
      createdAt: now,
    };

    return NextResponse.json({
      state: {
        ...state,
        status: 'active',
        activeAgentId: null,
        activeTaskId: null,
        leaseEpoch: nextEpoch,
        tasks: revertedTasks,
        files: restoredFiles,
        fileVersions: [...state.fileVersions, ...compensatoryVersions],
        checkpoints: [previousCp, ...olderCps],
        events: [rollbackEvent, ...state.events],
      },
      message: `Turno ${latestCp.turnNumber} desfeito com versões compensatórias (epoch ${nextEpoch}).`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao executar rollback' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;

  let body: { projectId?: string; state?: StudioProjectState };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  if (body.projectId) {
    return runOnProject(body.projectId, (state) => handleRollback(state));
  }
  if (isGateActive()) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  if (!body.state) {
    return NextResponse.json({ error: 'Estado do projeto ausente' }, { status: 400 });
  }
  return handleRollback(body.state);
}
