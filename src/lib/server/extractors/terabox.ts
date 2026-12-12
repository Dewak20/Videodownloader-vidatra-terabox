import { StreamExtractResult, QualityOption, FolderFile } from '@/types';
import { BROWSER_UA } from '../safe-fetch';
import { parseMasterM3u8 } from '../hls-parser';

export function extractTeraboxKey(url: string): string | null {
  const u = url.trim();

  // 1. Query parameter e.g. ?surl=xyz or &surl=xyz
  const surlMatch = u.match(/[?&]surl=([a-zA-Z0-9_-]+)/i);
  if (surlMatch) {
    const raw = surlMatch[1];
    return raw.startsWith('1') ? raw : '1' + raw;
  }

  // 2. Path matching e.g. /s/1xyz or /s/xyz or /sharing/link/1xyz
  const slashMatch = u.match(/(?:\/s\/|\/sharing\/link\/|\/d\/)([a-zA-Z0-9_-]+)/i);
  if (slashMatch) {
    const raw = slashMatch[1];
    return raw.startsWith('1') ? raw : '1' + raw;
  }

  // 3. Bare key e.g. 1iWp... or iWp...
  if (/^[a-zA-Z0-9_-]{15,40}$/.test(u)) {
    return u.startsWith('1') ? u : '1' + u;
  }

  return null;
}

export function isTeraboxUrl(url: string): boolean {
  const lower = url.toLowerCase();
  const teraboxDomains = [
    'terabox',
    '1024tera',
    'teradl',
    'nephobox',
    '4funbox',
    'mirrobox',
    'momerybox',
    'gibibox',
    'goaibox',
    'terasharelink',
    'teraboxlink',
    'terafileshare',
    'freeterabox',
  ];

  // Domain match only — bare keys are routed by the caller, so short Vidara
  // filecodes are not mistaken for TeraBox share keys.
  return teraboxDomains.some((d) => lower.includes(d));
}

const TERAVIDEO_API = 'https://teravideo.in/terabox-api/api.php';
const TERAVIDEO_REFERER = 'https://teravideo.in/';

/** Splits "<share url>#fid=123" into the share URL and the selected file id */
function splitFileSelector(rawUrl: string): { shareUrl: string; fid: string | null } {
  const trimmed = rawUrl.trim();
  const fidMatch = trimmed.match(/[#?&]fid=(\d+)/i);
  const shareUrl = trimmed.replace(/#.*$/, '').replace(/([?&])fid=\d+&?/i, '$1').replace(/[?&]$/, '');
  return { shareUrl, fid: fidMatch ? fidMatch[1] : null };
}

function absoluteTeravideoUrl(raw: string): string | undefined {
  const v = String(raw || '').trim();
  if (!v) return undefined;
  if (/^https?:/i.test(v)) return v;
  if (v.startsWith('//')) return `https:${v}`;
  return `https://teravideo.in/terabox-api/${v.replace(/^\/+/, '')}`;
}

function teravideoMasterUrl(file: any): string {
  let masterUrl: string = file?.masterUrl || file?.master_url || '';
  if (masterUrl && !/^https?:/i.test(masterUrl)) {
    masterUrl = `https://teravideo.in/terabox-api/${masterUrl.replace(/^\/+/, '')}`;
  }
  if (!masterUrl && file?.token) {
    masterUrl = `${TERAVIDEO_API}?action=master_m3u8&token=${encodeURIComponent(file.token)}`;
  }
  return masterUrl;
}

function friendlyTeraVideoError(data: any): string | null {
  const cat = String(data?.error_category || data?.category || '');
  const msg = String(data?.error || '');
  if (cat === 'expired' || data?.upstream_code === 140 || data?.upstream_code === 105) {
    return 'Link TeraBox ini sudah kedaluwarsa atau dihapus pemiliknya.';
  }
  if (cat === 'password_required' || /extraction code|password/i.test(msg)) {
    return 'Link TeraBox ini dikunci dengan kode/password. Fitur link berpassword belum didukung.';
  }
  if (cat === 'file_empty' || /empty/i.test(msg)) {
    return 'Folder/link TeraBox ini kosong.';
  }
  return null;
}

export async function extractTerabox(rawUrl: string): Promise<StreamExtractResult> {
  const { shareUrl, fid } = splitFileSelector(rawUrl);
  const key = extractTeraboxKey(shareUrl);
  if (!key) {
    return {
      success: false,
      error: 'Invalid TeraBox URL or share key. Please check the link and try again.',
    };
  }

  const normalizedUrl = `https://1024tera.com/s/${key}`;
  const referer = `https://www.terabox.app/sharing/link?surl=${key.replace(/^1/, '')}`;

  // 1. TIER 1: TeraVideo resolver — handles single files AND folders (returns a file list)
  try {
    const res = await fetch(`${TERAVIDEO_API}?action=resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://teravideo.in',
        Referer: 'https://teravideo.in/terabox-player-online/',
        'User-Agent': BROWSER_UA,
      },
      body: JSON.stringify({ url: normalizedUrl }),
      cache: 'no-store',
      // Folder shares take noticeably longer to list than single files
      signal: AbortSignal.timeout(20000),
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data && data.success && data.data) {
      const d = data.data;

      if (d.type === 'empty' || d.empty) {
        return { success: false, error: 'Folder/link TeraBox ini kosong.' };
      }
      if (d.type === 'files_only' || d.type === 'archive') {
        return {
          success: false,
          error:
            'Folder TeraBox ini tidak berisi video yang bisa diputar (hanya dokumen/arsip/file lain).',
        };
      }

      const rawFiles: any[] = Array.isArray(d.files) && d.files.length > 0
        ? d.files
        : [d.active_file || d.file].filter(Boolean);

      const activeFile =
        (fid && rawFiles.find((f) => String(f.fs_id) === fid)) ||
        (!fid && (d.active_file || d.file)) ||
        rawFiles[0] ||
        {};

      const files: FolderFile[] = rawFiles
        .filter((f) => f && f.fs_id !== undefined)
        .map((f) => ({
          id: String(f.fs_id),
          name: String(f.name || f.server_filename || `Video ${f.fs_id}`),
          sizeLabel: f.sizeFormatted || undefined,
          duration: Number(f.duration) || undefined,
          thumbnail: absoluteTeravideoUrl(f.thumbnail || f.thumb || ''),
          folderPath: f.folder_path || undefined,
          url: `${shareUrl}#fid=${f.fs_id}`,
        }));

      const title = activeFile.name || d.title || `TeraBox_${key}`;
      const thumbnail = absoluteTeravideoUrl(activeFile.thumbnail || activeFile.thumb || '') || '';
      const duration = activeFile.duration || 0;
      const masterUrl = teravideoMasterUrl(activeFile);

      if (masterUrl) {
        // Try parsing variant resolutions from the master m3u8
        let qualities: QualityOption[] = [];
        try {
          const m3u8Res = await fetch(masterUrl, {
            headers: { 'User-Agent': BROWSER_UA, Referer: TERAVIDEO_REFERER },
            cache: 'no-store',
            signal: AbortSignal.timeout(15000),
          });

          if (m3u8Res.ok) {
            const manifestText = await m3u8Res.text();
            if (manifestText.includes('#EXT-X-STREAM-INF')) {
              qualities = parseMasterM3u8(manifestText, masterUrl);
            }
          }
        } catch (e: any) {
          console.warn('Could not parse TeraVideo master M3U8:', e?.message);
        }

        if (qualities.length === 0 && Array.isArray(activeFile.qualities)) {
          qualities = activeFile.qualities.map((q: any) => ({
            label: q.label || 'Standard',
            resolution: q.value || 'Auto',
            bandwidth: 0,
            url: masterUrl,
          }));
        }

        if (qualities.length === 0) {
          qualities = [{ label: 'Original Stream', resolution: 'Auto', bandwidth: 0, url: masterUrl }];
        }

        const isFolder = files.length > 1 || d.type === 'folder' || d.type === 'multi';

        return {
          success: true,
          url: rawUrl,
          site: 'terabox',
          siteName: isFolder ? 'TeraBox Folder' : 'TeraBox HLS Direct',
          title,
          thumbnail,
          filecode: key,
          streamType: 'hls',
          streamingUrl: masterUrl,
          referer: TERAVIDEO_REFERER,
          embedUrl: normalizedUrl,
          qualities,
          duration,
          ...(isFolder
            ? {
                folderTitle: d.title || 'Folder TeraBox',
                files,
                activeFileId: activeFile.fs_id !== undefined ? String(activeFile.fs_id) : undefined,
              }
            : {}),
        };
      }
    } else if (data && data.error) {
      const friendly = friendlyTeraVideoError(data);
      if (friendly) return { success: false, error: friendly };
    }
  } catch (err: any) {
    console.warn('TeraVideo resolver failed, trying Tier 2:', err?.message);
  }

  // 2. TIER 2: TeraBox Pro Fetch API (Direct stream / Fast download link)
  try {
    const fetchUrl = `https://teraboxdownloader.pro/api/fetch-video?url=${encodeURIComponent(
      normalizedUrl
    )}`;
    const res = await fetch(fetchUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: 'https://teraboxdownloader.pro/',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(4500),
    });

    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.status === 'success' && Array.isArray(data.list) && data.list.length > 0) {
        const file = data.list[0];
        const title = file.server_filename || file.file_name || `TeraBox_${key}`;
        const thumbnail = file.thumbnail || file.thumb || '';
        const streamUrl = file.stream_url || file.dlink || file.direct_link || file.downloadUrl || '';

        if (streamUrl) {
          const isHls = streamUrl.includes('.m3u8');
          const qualities: QualityOption[] = [
            {
              label: isHls ? 'Auto HD' : 'Original Video',
              resolution: 'Auto',
              bandwidth: 0,
              url: streamUrl,
            },
          ];

          return {
            success: true,
            url: rawUrl,
            site: 'terabox',
            siteName: 'TeraBox CDN',
            title,
            thumbnail,
            filecode: key,
            streamType: isHls ? 'hls' : 'mp4',
            streamingUrl: streamUrl,
            referer: 'https://teraboxdownloader.pro/',
            embedUrl: normalizedUrl,
            qualities,
          };
        }
      }
    }
  } catch (err: any) {
    console.warn('Tier 2 fetch-video failed, trying Tier 3:', err?.message);
  }

  // 3. TIER 3: TeraBox Official Web SSR Scraping
  try {
    const surlClean = key.replace(/^1/, '');
    const webUrl = `https://www.terabox.app/sharing/link?surl=${surlClean}`;

    const pageRes = await fetch(webUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(4500),
    });

    if (pageRes.ok) {
      const html = await pageRes.text();
      const stateMatch = html.match(/__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});/);

      if (stateMatch) {
        try {
          const state = JSON.parse(stateMatch[1]);
          const share = state.pinia?.share || {};
          const file =
            share.initialFileInfo?.file ||
            share.initialFiles?.[0] ||
            share.shareFiles?.[0] ||
            share.currentFile;

          if (file) {
            const title = file.server_filename || `TeraBox_${key}`;
            const thumbnail = file.thumbs?.url3 || file.thumbs?.url2 || file.thumbs?.url1 || '';
            const streamUrl = file.dlink || file.direct_link || '';

            if (streamUrl) {
              return {
                success: true,
                url: rawUrl,
                site: 'terabox',
                siteName: 'TeraBox Web',
                title,
                thumbnail,
                filecode: key,
                streamType: 'mp4',
                streamingUrl: streamUrl,
                referer: webUrl,
                embedUrl: normalizedUrl,
                qualities: [
                  {
                    label: 'Original Media',
                    resolution: 'Auto',
                    bandwidth: 0,
                    url: streamUrl,
                  },
                ],
              };
            }
          }
        } catch {
          // parse error
        }
      }
    }
  } catch (err: any) {
    console.warn('Tier 3 SSR scraping failed:', err?.message);
  }

  return {
    success: false,
    url: rawUrl,
    site: 'terabox',
    siteName: 'TeraBox',
    filecode: key,
    embedUrl: normalizedUrl,
    error:
      'Failed to resolve TeraBox video stream. The link may have expired, be password-protected, or restricted by TeraBox.',
  };
}
