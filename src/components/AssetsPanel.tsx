'use client';

import { useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  Download,
  File as FileIcon,
  FileText,
  FolderUp,
  Image as ImageIcon,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  ASSETS_BUCKET,
  MAX_ASSET_BYTES,
  formatAssetSize,
  normalizeAssetPath,
  type AssetItem,
} from '@/lib/assets/types';

interface AssetsPanelProps {
  projectId: string;
  assets: AssetItem[];
  onChanged: () => void;
}

/** Um .zip maior que isso nem é aberto (evita estourar a memória do celular). */
const MAX_ZIP_BYTES = 50 * 1024 * 1024;

interface PendingUpload {
  /** Caminho relativo dentro do projeto (ex.: 'sprites/hero.png'). */
  relPath: string;
  blob: Blob;
  mimeType: string;
}

export function AssetsPanel({ projectId, assets, onChanged }: AssetsPanelProps) {
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  // webkitdirectory não existe no tipo do React: liga por atributo.
  function openFolderPicker() {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.click();
  }

  async function expandFiles(files: File[]): Promise<PendingUpload[]> {
    const out: PendingUpload[] = [];
    const skipped: string[] = [];
    for (const file of files) {
      const relBase =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      if (file.name.toLowerCase().endsWith('.zip')) {
        if (file.size > MAX_ZIP_BYTES) {
          skipped.push(`${file.name}: zip maior que 50 MB`);
          continue;
        }
        try {
          const zip = await JSZip.loadAsync(file);
          const entries = Object.values(zip.files).filter(
            (e) => !e.dir && !e.name.startsWith('__MACOSX/')
          );
          for (const entry of entries) {
            const blob = await entry.async('blob');
            if (blob.size > MAX_ASSET_BYTES) {
              skipped.push(`${entry.name}: maior que 10 MB`);
              continue;
            }
            out.push({
              relPath: entry.name,
              blob,
              mimeType: blob.type || 'application/octet-stream',
            });
          }
        } catch {
          skipped.push(`${file.name}: não consegui abrir o zip`);
        }
      } else {
        out.push({ relPath: relBase, blob: file, mimeType: file.type || 'application/octet-stream' });
      }
    }
    if (skipped.length > 0) {
      setStatus(`Alguns arquivos foram ignorados: ${skipped.join('; ')}.`);
    }
    return out;
  }

  async function handlePicked(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || uploading) return;
    setUploading(true);
    setStatus(null);
    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) {
        setStatus('Não consegui conectar ao armazenamento. Recarregue a página.');
        return;
      }
      const pending = await expandFiles(Array.from(fileList));
      let sent = 0;
      let failed = 0;
      for (const item of pending) {
        const path = normalizeAssetPath(item.relPath);
        if (!path) {
          failed++;
          continue;
        }
        if (item.blob.size > MAX_ASSET_BYTES) {
          setStatus(`"${item.relPath}" é maior que 10 MB e não foi enviado.`);
          failed++;
          continue;
        }
        const storagePath = `${projectId}/${path}`;
        const { error: upErr } = await supabase.storage
          .from(ASSETS_BUCKET)
          .upload(storagePath, item.blob, {
            upsert: true,
            contentType: item.mimeType,
          });
        if (upErr) {
          failed++;
          continue;
        }
        const res = await fetch('/api/assets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId,
            path,
            mimeType: item.mimeType,
            sizeBytes: item.blob.size,
          }),
        });
        if (res.ok) sent++;
        else failed++;
      }
      if (sent > 0) onChanged();
      setStatus(
        failed > 0
          ? `${sent} arquivo(s) enviado(s); ${failed} falharam. Tente de novo.`
          : `${sent} arquivo(s) enviado(s). As IAs já podem usar no jogo.`
      );
    } catch {
      setStatus('Falha no envio. Tente de novo.');
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(asset: AssetItem) {
    if (deletingId) return;
    if (!window.confirm(`Excluir "${asset.path}"? O jogo pode parar de usar este arquivo.`)) {
      return;
    }
    setDeletingId(asset.id);
    try {
      const res = await fetch(
        `/api/assets?id=${encodeURIComponent(asset.id)}&projectId=${encodeURIComponent(projectId)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        onChanged();
        setStatus(`"${asset.path}" excluído.`);
      } else {
        setStatus('Não consegui excluir. Tente de novo.');
      }
    } catch {
      setStatus('Não consegui excluir. Tente de novo.');
    } finally {
      setDeletingId(null);
    }
  }

  function kindIcon(kind: AssetItem['kind']) {
    if (kind === 'image') return <ImageIcon className="h-4 w-4 shrink-0 text-neon-cyan" />;
    if (kind === 'pdf') return <FileText className="h-4 w-4 shrink-0 text-warn" />;
    return <FileIcon className="h-4 w-4 shrink-0 text-muted" />;
  }

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface/80 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">
          Assets do projeto ({assets.length})
        </h3>
        <div className="flex gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handlePicked(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handlePicked(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated disabled:opacity-40"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {uploading ? 'Enviando…' : 'Enviar arquivos'}
          </button>
          <button
            disabled={uploading}
            onClick={openFolderPicker}
            className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated disabled:opacity-40"
          >
            <FolderUp className="h-3.5 w-3.5" />
            Enviar pasta
          </button>
        </div>
      </div>

      <p className="text-[11px] text-muted">
        Imagens (png, jpg, gif, webp), PDFs e outros arquivos — até 10 MB cada.
        Um .zip é extraído: os arquivos dentro viram assets individuais. Os
        caminhos ficam sob assets/ e as IAs usam no jogo.
      </p>

      {status && (
        <p className="rounded-lg border border-line bg-base px-3 py-2 text-xs text-ink">
          {status}
        </p>
      )}

      {assets.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-base/60 p-3 text-xs text-muted">
          Nenhum asset ainda. Envie uma spritesheet e peça no Pedidos para o
          jogo usar a imagem.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {assets.map((a) => (
            <li key={a.id} className="flex items-center gap-2 py-2 text-xs">
              {kindIcon(a.kind)}
              <span className="min-w-0 flex-1 truncate font-mono text-ink" title={a.path}>
                {a.path}
              </span>
              <span className="shrink-0 text-muted">{formatAssetSize(a.sizeBytes)}</span>
              {a.url && (
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  title="Baixar"
                  className="shrink-0 rounded-lg bg-elevated p-1.5 text-ink hover:bg-elevated"
                >
                  <Download className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                disabled={deletingId === a.id}
                onClick={() => void handleDelete(a)}
                title="Excluir"
                className="shrink-0 rounded-lg bg-elevated p-1.5 text-danger hover:bg-elevated disabled:opacity-40"
              >
                {deletingId === a.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
