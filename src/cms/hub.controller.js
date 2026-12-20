import HubPost from '../models/HubPost.js';
import CmsAuditLog from '../models/CmsAuditLog.js';
import { cmsCreatePostSchema } from '../validators/hubPost.js';
import { withHubAuthor } from '../utils/hubPost.js';
import { success } from '../utils/apiResponse.js';
import { uploadHubMedia } from '../services/media.service.js';

export async function createCmsHubPost(req, res) {
  const content = cmsCreatePostSchema.parse(req.body);
  const post = await HubPost.create({
    ...content,
    source: 'cms',
    createdByCmsAdmin: req.cmsAdmin.id,
    status: 'published',
    publishedAt: new Date()
  });

  // The authoritative creator and publication timestamp are persisted on the post.
  // Avoid a misleading failed-create response (and duplicate retries) if only audit logging fails.
  try {
    await CmsAuditLog.create({
      admin: req.cmsAdmin.id,
      action: 'create',
      resource: 'HubPost',
      resourceId: String(post.id),
      after: { type: post.type, source: 'cms', status: 'published', publishedAt: post.publishedAt }
    });
  } catch (error) {
    req.log?.error({ err: error, postId: String(post.id) }, 'CMS post published but audit log could not be saved');
  }

  const { _id, ...data } = withHubAuthor(post);
  return success(res, { id: _id, ...data, isLiked: false }, 'Created and published successfully', 201);
}

export async function uploadCmsHubMedia(req, res) {
  const mediaUrl = await uploadHubMedia(`cms-${req.cmsAdmin.id}`, req.params.type, req.file);
  return success(res, { mediaUrl }, 'Media uploaded successfully', 201);
}
