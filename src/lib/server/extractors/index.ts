import { StreamExtractResult } from '@/types';
import { extractVidara } from './vidara';
import { extractTerabox, isTeraboxUrl } from './terabox';
import { parseMasterM3u8 } from '../hls-parser';
import { BROWSER_UA, safeFetch } from '../safe-fetch';

export async function extractStream(rawUrl: string): Promise<StreamExtractResult> {
  const url = rawUrl.trim();
  if (!url) {
    return { success: false, error: 'Please enter a valid URL or Video ID.' };
  }

  // Check if it's already a direct .m3u8 or .mp4 link
  if (/\.m3u8(\?|$)/i.test(url)) {
    let qualities = [{ label: 'Direct HLS Stream', resolution: 'Auto', bandwidth: 0, url }];
    try {
      const res = await safeFetch(url, { headers: { 'User-Agent': BROWSER_UA } });
      if (res.ok) {
        const text = await res.text();
        if (text.includes('#EXT-X-STREAM-INF')) {
          const parsed = parseMasterM3u8(text, url);
          if (parsed.length > 0) qualities = parsed;
        }
      }
    } catch {
      // ignore
    }

    return {
      success: true,
      url,
      site: 'direct',
      siteName: 'Direct HLS',
      title: 'Direct_HLS_Video',
      streamType: 'hls',
      streamingUrl: url,
      referer: '',
      qualities,
    };
  }

  if (/\.mp4(\?|$)/i.test(url)) {
    return {
      success: true,
      url,
      site: 'direct',
      siteName: 'Direct MP4',
      title: 'Direct_MP4_Video',
      streamType: 'mp4',
      streamingUrl: url,
      referer: '',
      qualities: [{ label: 'Original MP4', resolution: 'Original', bandwidth: 0, url }],
    };
  }

  const lower = url.toLowerCase();

  // 1. Known hosts by domain (most reliable)
  if (lower.includes('vidara') || lower.includes('vidvara')) {
    return extractVidara(url);
  }
  if (isTeraboxUrl(url)) {
    return extractTerabox(url);
  }

  // 2. Bare IDs: TeraBox share keys start with "1" and are long (~23 chars),
  //    Vidara filecodes are shorter (~12-15 chars).
  if (/^1[a-zA-Z0-9_-]{19,40}$/.test(url)) {
    return extractTerabox(url);
  }
  if (/^[a-zA-Z0-9_-]{8,30}$/.test(url)) {
    return extractVidara(url);
  }

  // 3. Unknown mirror domains that use TeraBox-style share paths
  if (/\/s\/1?[a-zA-Z0-9_-]{10,}|[?&]surl=/i.test(url)) {
    return extractTerabox(url);
  }

  return extractVidara(url);
}
