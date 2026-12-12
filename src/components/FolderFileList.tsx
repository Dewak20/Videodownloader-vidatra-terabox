'use client';

import React, { useState } from 'react';
import { FolderOpen, PlayCircle, Download, Loader2, Film } from 'lucide-react';
import { FolderFile } from '@/types';
import { formatDuration } from '@/lib/utils';

/**
 * Thumbnail that loads straight from the CDN (no Vercel bandwidth), retries once
 * through /api/proxy if the CDN blocks hotlinking, then falls back to an icon.
 */
const FileThumb: React.FC<{ file: FolderFile; active: boolean; loading: boolean }> = ({
  file,
  active,
  loading,
}) => {
  const [attempt, setAttempt] = useState<0 | 1 | 2>(file.thumbnail ? 0 : 2);
  const src =
    attempt === 0
      ? file.thumbnail
      : attempt === 1
        ? `/api/proxy?url=${encodeURIComponent(file.thumbnail || '')}&ref=${encodeURIComponent('https://www.terabox.app/')}`
        : undefined;

  return (
    <div
      className={`relative w-28 sm:w-32 aspect-video rounded-lg overflow-hidden flex-shrink-0 bg-black/50 border ${
        active ? 'border-blue-500' : 'border-white/5'
      }`}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setAttempt((a) => (a === 0 ? 1 : 2))}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          <Film className="w-6 h-6 text-gray-600" />
        </div>
      )}

      <div
        className={`absolute inset-0 flex items-center justify-center transition-colors ${
          loading ? 'bg-black/60' : 'bg-black/0 group-hover:bg-black/40'
        }`}
      >
        {loading ? (
          <Loader2 className="w-6 h-6 text-white animate-spin" />
        ) : (
          <PlayCircle
            className={`w-7 h-7 text-white drop-shadow transition-opacity ${
              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          />
        )}
      </div>

      {file.duration ? (
        <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-[9px] font-semibold text-white">
          {formatDuration(file.duration)}
        </span>
      ) : null}
    </div>
  );
};

interface FolderFileListProps {
  title: string;
  files: FolderFile[];
  activeFileId?: string;
  loadingFileId?: string | null;
  onSelect: (file: FolderFile) => void;
  onDownloadAll: (files: FolderFile[]) => void;
}

export const FolderFileList: React.FC<FolderFileListProps> = ({
  title,
  files,
  activeFileId,
  loadingFileId,
  onSelect,
  onDownloadAll,
}) => {
  if (files.length === 0) return null;

  return (
    <div className="w-full max-w-5xl mx-auto mt-6 px-4">
      <div className="rounded-2xl bg-surface border border-surfaceLight/60 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-surfaceLight/60">
          <div className="flex items-center gap-2 min-w-0">
            <FolderOpen className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <h3 className="text-sm font-bold text-white truncate">{title}</h3>
            <span className="text-[11px] text-gray-400 flex-shrink-0">{files.length} video</span>
          </div>
          <button
            onClick={() => onDownloadAll(files)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors"
          >
            <Download className="w-3.5 h-3.5" /> Download semua
          </button>
        </div>

        <ul className="max-h-[520px] overflow-y-auto divide-y divide-surfaceLight/40">
          {files.map((file, idx) => {
            const isActive = file.id === activeFileId;
            const isLoading = file.id === loadingFileId;
            return (
              <li key={file.id}>
                <button
                  onClick={() => onSelect(file)}
                  disabled={isLoading}
                  className={`group w-full flex items-center gap-3 px-3 sm:px-4 py-2.5 text-left transition-colors ${
                    isActive ? 'bg-blue-500/10' : 'hover:bg-white/5'
                  }`}
                >
                  <span className="hidden sm:block w-6 text-[11px] text-gray-500 text-right flex-shrink-0">
                    {idx + 1}
                  </span>
                  <FileThumb file={file} active={isActive} loading={isLoading} />
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-xs leading-snug line-clamp-2 break-words ${
                        isActive ? 'text-white font-semibold' : 'text-gray-200'
                      }`}
                    >
                      {file.name}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-gray-500 mt-1">
                      {file.folderPath && file.folderPath !== '/' && (
                        <span className="truncate max-w-full">{file.folderPath}</span>
                      )}
                      {file.sizeLabel && <span>{file.sizeLabel}</span>}
                    </div>
                  </div>
                  {isActive && (
                    <span className="text-[10px] font-semibold text-blue-400 uppercase flex-shrink-0">
                      Diputar
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
