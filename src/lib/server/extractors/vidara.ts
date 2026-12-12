import { StreamExtractResult, QualityOption } from '@/types';
import { parseMasterM3u8 } from '../hls-parser';
import { BROWSER_UA } from '../safe-fetch';

export async function extractVidara(url: string): Promise<StreamExtractResult> {
  const codeMatch = url.match(/(?:\/v\/|\/e\/|filecode=|\/d\/)?([a-zA-Z0-9_-]{8,30})/);
  const filecode = codeMatch ? codeMatch[1] : '';

  if (!filecode) {
    return {
      success: false,
      error: 'Invalid Vidara URL or filecode.',
    };
  }

  // 1. DIRECT API APPROACH (Primary & Fast - Signs token directly for caller IP)
  const vidaraDomains = ['vidara.so', 'vidara.to'];

  for (const domain of vidaraDomains) {
    try {
      // Parallel: Fetch embed page for Title + Thumbnail, and call /api/stream
      const embedUrl = `https://${domain}/e/${filecode}`;
      const streamApiUrl = `https://${domain}/api/stream`;

      const [embedRes, streamRes] = await Promise.all([
        fetch(embedUrl, {
          headers: {
            'User-Agent': BROWSER_UA,
            Referer: `https://${domain}/`,
          },
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        }).catch(() => null),
        fetch(streamApiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
            Referer: embedUrl,
          },
          body: JSON.stringify({
            filecode: filecode,
            device: 'web',
            codecs: ['h265', 'av1'],
          }),
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        }).catch(() => null),
      ]);

      if (streamRes && streamRes.ok) {
        const streamData = await streamRes.json();
        if (streamData && streamData.streaming_url) {
          const streamingUrl = streamData.streaming_url;
          const referer = embedUrl;

          // Extract title from embed page HTML if possible
          let title = '';
          let thumbnail = streamData.thumbnail || '';
          if (embedRes && embedRes.ok) {
            const html = await embedRes.text();
            const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
            if (titleMatch && titleMatch[1]) {
              title = titleMatch[1].trim();
            }
          }
          if (!title) {
            title = streamData.title || `Vidara_${filecode}`;
          }

          // Fetch master playlist to parse resolution variants
          let qualities: QualityOption[] = [];
          try {
            const manifestRes = await fetch(streamingUrl, {
              headers: {
                Referer: referer,
                'User-Agent': BROWSER_UA,
              },
              cache: 'no-store',
              signal: AbortSignal.timeout(15000),
            });
            if (manifestRes.ok) {
              const manifestText = await manifestRes.text();
              if (manifestText.includes('#EXT-X-STREAM-INF')) {
                qualities = parseMasterM3u8(manifestText, streamingUrl);
              }
            }
          } catch (e: any) {
            console.warn('Could not parse direct master m3u8:', e?.message);
          }

          if (qualities.length === 0) {
            qualities = [
              {
                label: 'Original Quality',
                resolution: 'Auto',
                bandwidth: 0,
                url: streamingUrl,
              },
            ];
          }

          return {
            success: true,
            url,
            site: 'vidara',
            siteName: 'Vidara Direct',
            title,
            thumbnail,
            filecode,
            streamType: 'hls',
            streamingUrl,
            referer,
            embedUrl,
            qualities,
          };
        }
      }
    } catch (err: any) {
      console.warn(`Direct Vidara on ${domain} failed, trying next fallback:`, err?.message);
    }
  }

  return {
    success: false,
    url,
    site: 'vidara',
    siteName: 'Vidara',
    filecode,
    embedUrl: `https://vidara.so/e/${filecode}`,
    error: 'Failed to extract video stream. Please ensure the Vidara link is active and accessible.',
  };
}
