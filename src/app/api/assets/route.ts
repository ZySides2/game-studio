/**
 * GET /api/assets?projectId=... — lista os assets do projeto com URLs
 * assinadas (1h) para preview/download. POST e DELETE chegam com o
 * upload (aba Arquivos).
 */
import { NextRequest, NextResponse } from 'next/server';
import { guardApi, getUserClient } from '@/lib/auth/server';
import { createSignedAssetUrls, listProjectAssets } from '@/lib/assets/store';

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
