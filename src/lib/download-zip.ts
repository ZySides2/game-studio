/**
 * Baixar o jogo como .zip (gerado no navegador, sem servidor).
 * Empacota os arquivos de código do projeto + os assets enviados, com os
 * mesmos caminhos — o jogo baixado roda offline abrindo o index.html.
 */
import JSZip from 'jszip';
import type { ProjectFile } from '@/lib/types';

export interface ZipAssetInput {
  path: string;
  url: string;
}

export async function buildGameZip(opts: {
  gameName: string;
  files: ProjectFile[];
  assets: ZipAssetInput[];
}): Promise<{ blob: Blob; failedAssets: string[] }> {
  const zip = new JSZip();
  for (const f of opts.files.filter((f) => !f.isDeleted)) {
    zip.file(f.path, f.content);
  }
  const failedAssets: string[] = [];
  for (const a of opts.assets) {
    try {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      zip.file(a.path, buf);
    } catch {
      failedAssets.push(a.path);
    }
  }
  const readme = `${opts.gameName} — jogo criado no Multi-IA Game Studio

COMO JOGAR
1. Descompacte este arquivo em uma pasta.
2. Abra o arquivo index.html no navegador (dois cliques).
Não precisa de internet nem de servidor: o jogo roda direto do arquivo.

ARQUIVOS
- index.html: página do jogo (canvas #game 800x500).
- src/main.js: código do jogo.
- assets/: imagens e outros arquivos enviados (spritesheets etc.).

Se algum asset estiver faltando no zip, o jogo pode rodar sem a imagem —
reenvie o arquivo na aba Arquivos do projeto e baixe o jogo de novo.
`;
  zip.file('README.txt', readme);
  const blob = await zip.generateAsync({ type: 'blob' });
  return { blob, failedAssets };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
