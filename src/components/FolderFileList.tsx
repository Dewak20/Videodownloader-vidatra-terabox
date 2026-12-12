'use client';

import React from 'react';
import { FolderOpen, PlayCircle, Download, Loader2 } from 'lucide-react';
import { FolderFile } from '@/types';
import { formatDuration } from '@/lib/utils';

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

        <ul className="max-h-[420px] overflow-y-auto divide-y divide-surfaceLight/40">
          {files.map((file, idx) => {
            const isActive = file.id === activeFileId;
            const isLoading = file.id === loadingFileId;
            return (
              <li key={file.id}>
                <button
                  onClick={() => onSelect(file)}
                  disabled={isLoading}
                  className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${
                    isActive ? 'bg-blue-500/10' : 'hover:bg-white/5'
                  }`}
                >
                  <span className="w-6 text-[11px] text-gray-500 text-right flex-shrink-0">{idx + 1}</span>
                  {isLoading ? (
                    <Loader2 className="w-5 h-5 text-blue-400 animate-spin flex-shrink-0" />
                  ) : (
                    <PlayCircle
                      className={`w-5 h-5 flex-shrink-0 ${isActive ? 'text-blue-400' : 'text-gray-500'}`}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className={`text-xs truncate ${isActive ? 'text-white font-semibold' : 'text-gray-200'}`}>
                      {file.name}
                    </p>
                    <div className="flex items-center gap-2 text-[10px] text-gray-500 mt-0.5">
                      {file.folderPath && file.folderPath !== '/' && (
                        <span className="truncate">{file.folderPath}</span>
                      )}
                      {file.sizeLabel && <span>{file.sizeLabel}</span>}
                      {file.duration ? <span>{formatDuration(file.duration)}</span> : null}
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
