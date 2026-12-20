import { z } from 'zod';

const httpUrl = z.string().url().refine(value => /^https?:\/\//i.test(value), 'Media must use an HTTP(S) URL');

// CMS callers may set content and displayed contributor only, never status or internal ownership.
export const cmsCreatePostSchema = z.object({
  type: z.enum(['tribute', 'story']),
  title: z.string().trim().min(2).max(160),
  body: z.string().trim().max(5000).optional(),
  mediaUrl: httpUrl.optional(),
  thumbnailUrl: httpUrl.optional(),
  durationSeconds: z.number().min(1).max(60).optional(),
  authorName: z.string().trim().min(1).max(120)
}).strict().superRefine((data, ctx) => {
  if (data.type === 'tribute' && (!data.mediaUrl || !data.durationSeconds)) {
    ctx.addIssue({ code: 'custom', message: 'Tribute requires mediaUrl and durationSeconds (1 to 60)' });
  }
  if (data.type === 'story' && !data.body) {
    ctx.addIssue({ code: 'custom', message: 'Story requires body text' });
  }
});
