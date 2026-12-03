/**
 * Additive YouTube first-comment helper (Unified Publisher).
 *
 * New file — no existing YouTube module is modified. Uses the official
 * commentThreads.insert endpoint for a top-level comment on an already
 * published video, with the shared toYoutubeError classifier (imported, never
 * modified). Never reports success without a comment id in the response.
 */
import { YOUTUBE_API_BASE } from '../config/youtubeEnv.ts';
import {
  toYoutubeError,
  type YoutubeFetchImpl,
} from './youtubeOAuthService.ts';

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

export interface YoutubeCommentResult {
  commentThreadId: string;
  commentId: string | null;
}

/**
 * Publish a top-level comment on a video. Throws YoutubeError on any API
 * failure. Returns only when the response carries a thread id.
 */
export async function postVideoTopLevelComment(
  accessToken: string,
  videoId: string,
  text: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<YoutubeCommentResult> {
  const body = (text || '').trim();
  if (!body) {
    throw new Error('Comment text is required.');
  }
  const res = await fetchImpl(`${YOUTUBE_API_BASE}/commentThreads?part=snippet`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      snippet: {
        videoId,
        topLevelComment: { snippet: { textOriginal: body } },
      },
    }),
  });
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_COMMENT_FAILED');
  const data = (await res.json()) as {
    id?: string;
    snippet?: { topLevelComment?: { id?: string } };
  };
  if (!data?.id) {
    throw await toYoutubeError(
      new Response(JSON.stringify({ error: { message: 'YouTube returned no comment id.' } }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
      'YOUTUBE_COMMENT_FAILED'
    );
  }
  return {
    commentThreadId: String(data.id),
    commentId: data.snippet?.topLevelComment?.id
      ? String(data.snippet.topLevelComment.id)
      : null,
  };
}
