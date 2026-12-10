/**
 * GET /api/assets?projectId=... — lista os assets do projeto com URLs
 * assinadas (1h) para preview/download.
 * POST /api/assets — registra um asset cujos bytes já foram enviados
 * direto para o Storage pelo navegador (o upload passa por fora da Vercel
 * para não esbarrar no limite de 10s do plano Hobby).
 * DELETE /api/assets?id=...&projectId=... — remove o objeto e a linha.
 */
import { NextRequest, NextResponse } from 'next/server';
import { guardApi, getUserClient } from '@/lib/auth/server';
import {
  createSignedAssetUrls,
  deleteAsset,
  listProjectAssets,
  registerAsset,
} from '@/lib/assets/store';
import {
  ASSETS_BUCKET,
  MAX_ASSET_BYTES,
  formatAssetSize,
  normalizeAssetPath,
} from '@/lib/assets/types';

export async function GET(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;
  const projectId = req.nextUrl.searchParams.get('projectId') ?? '';
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  const ctx = await getUserClient();
  if (!ctx) {
    return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  }
  // O projeto precisa ser do usuário (o RLS de studio_projects garante).
  const { data: project, error: projErr } = await ctx.supabase
    .from('studio_projects')
    .select('id')
    .eq('id', projectId)
    .maybeSingle();
  if (projErr || !project) {
    return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
  }
  const assets = await listProjectAssets(ctx.supabase, projectId);
  const urls = await createSignedAssetUrls(ctx.supabase, assets);
  return NextResponse.json({
    assets: assets.map((a) => ({
      id: a.id,
      path: a.path,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      kind: a.kind,
      createdAt: a.createdAt,
      url: urls[a.path] ?? null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;
  const ctx = await getUserClient();
  if (!ctx) {
    return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  }
  let body: { projectId?: string; path?: string; mimeType?: string; sizeBytes?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }
  const projectId = body.projectId ?? '';
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  const path = normalizeAssetPath(body.path ?? '');
  if (!path) {
    return NextResponse.json({ error: 'Caminho de arquivo inválido.' }, { status: 400 });
  }
  const sizeBytes = typeof body.sizeBytes === 'number' ? body.sizeBytes : -1;
  if (sizeBytes <= 0 || sizeBytes > MAX_ASSET_BYTES) {
    return NextResponse.json(
      { error: `Arquivo maior que ${formatAssetSize(MAX_ASSET_BYTES)}. Envie arquivos de até 10 MB.` },
      { status: 413 }
    );
  }
  // O projeto precisa ser do usuário (o RLS de studio_projects garante).
  const { data: project, error: projErr } = await ctx.supabase
    .from('studio_projects')
    .select('id')
    .eq('id', projectId)
    .maybeSingle();
  if (projErr || !project) {
    return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
  }
  // Os bytes já precisam estar no Storage (upload direto do navegador).
  const storagePath = `${projectId}/${path}`;
  const lastSlash = storagePath.lastIndexOf('/');
  const { data: listed } = await ctx.supabase.storage
    .from(ASSETS_BUCKET)
    .list(storagePath.slice(0, lastSlash), {
      search: storagePath.slice(lastSlash + 1),
      limit: 1,
    });
  const exists = (listed ?? []).some((o) => o.name === storagePath.slice(lastSlash + 1));
  if (!exists) {
    return NextResponse.json(
      { error: 'Arquivo não encontrado no armazenamento. Envie de novo.' },
      { status: 400 }
    );
  }
  const asset = await registerAsset(ctx.supabase, ctx.user.id, projectId, {
    path,
    mimeType: body.mimeType ?? 'application/octet-stream',
    sizeBytes,
  });
  if (!asset) {
    return NextResponse.json({ error: 'Não consegui registrar o asset.' }, { status: 500 });
  }
  const urls = await createSignedAssetUrls(ctx.supabase, [asset]);
  return NextResponse.json({
    asset: {
      id: asset.id,
      path: asset.path,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      kind: asset.kind,
      createdAt: asset.createdAt,
      url: urls[asset.path] ?? null,
    },
  });
}

export async function DELETE(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;
  const ctx = await getUserClient();
  if (!ctx) {
    return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  }
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const projectId = req.nextUrl.searchParams.get('projectId') ?? '';
  if (!id || !projectId) {
    return NextResponse.json({ error: 'id e projectId são obrigatórios.' }, { status: 400 });
  }
  const { data: project } = await ctx.supabase
    .from('studio_projects')
    .select('id')
    .eq('id', projectId)
    .maybeSingle();
  if (!project) {
    return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
  }
  const ok = await deleteAsset(ctx.supabase, projectId, id);
  if (!ok) {
    return NextResponse.json({ error: 'Asset não encontrado.' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
