import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'production';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-not-for-production-1234';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-not-for-production-1234';
process.env.CMS_JWT_SECRET = 'test-cms-secret-not-for-production-1234';

const { default: cmsRoutes } = await import('./routes.js');
const { default: hubRoutes } = await import('../routes/hub.routes.js');
const { errorHandler } = await import('../middlewares/errorHandler.js');
const { default: HubPost } = await import('../models/HubPost.js');
const { default: CmsAuditLog } = await import('../models/CmsAuditLog.js');
const { default: CmsAdmin } = await import('../models/CmsAdmin.js');
const { default: User } = await import('../models/User.js');
const { withHubAuthor } = await import('../utils/hubPost.js');

const oid = () => new mongoose.Types.ObjectId();
const story = { type: 'story', title: 'Remembering Srila Prabhupada', body: 'A devotional recollection.', authorName: 'Contributor' };

test('model preserves legacy user ownership and supports named CMS contributors', () => {
  assert.ok(new HubPost({ type: 'story', title: 'Story', status: 'pending' }).validateSync()?.errors.author);
  assert.ok(new HubPost({ type: 'story', title: 'Story', status: 'published', source: 'cms' }).validateSync()?.errors.authorName);
  assert.ok(new HubPost({ ...story, status: 'published', source: 'cms' }).validateSync()?.errors.createdByCmsAdmin);
  const userPost = new HubPost({ type: 'story', title: 'Story', status: 'pending', author: oid() });
  assert.equal(userPost.validateSync(), undefined);
  const adminPost = new HubPost({ ...story, status: 'published', source: 'cms', createdByCmsAdmin: oid(), publishedAt: new Date() });
  assert.equal(adminPost.validateSync(), undefined);
  assert.equal(adminPost.author, undefined);
  assert.deepEqual(withHubAuthor(adminPost).author, { name: 'Contributor', profileImage: null });
  assert.equal(withHubAuthor(adminPost).createdByCmsAdmin, undefined);
  assert.equal(HubPost.schema.path('createdByCmsAdmin').options.select, false);
  const legacy = { author: { name: 'Devotee' }, title: 'Legacy story' };
  assert.deepEqual(withHubAuthor(legacy), legacy);
});

test('CMS creation API enforces both grants, publishes immediately, and preserves app submission behavior', async t => {
  const cmsAdmin = { id: String(oid()), role: 'admin', active: true, tokenVersion: 1 };
  const editor = { id: String(oid()), role: 'editor', active: true, tokenVersion: 1, permissions: [{ module: 'moderation', actions: ['create'] }] };
  const approver = { id: String(oid()), role: 'editor', active: true, tokenVersion: 1, permissions: [{ module: 'moderation', actions: ['approve'] }] };
  const publisher = { id: String(oid()), role: 'editor', active: true, tokenVersion: 1, permissions: [{ module: 'moderation', actions: ['create','approve'] }] };
  const user = { id: String(oid()), role: 'devotee', name: 'App devotee' };
  const admins = [cmsAdmin, editor, approver, publisher];
  const token = admin => jwt.sign({ sub: admin.id, type: 'cms_access', aud: 'prabhupadanuga-cms', ver: 1 }, process.env.CMS_JWT_SECRET);
  const userToken = jwt.sign({ sub: user.id, type: 'access' }, process.env.JWT_ACCESS_SECRET);
  const records = [], audits = [];
  t.mock.method(CmsAdmin, 'findById', async id => admins.find(a => a.id === id));
  t.mock.method(User, 'findOne', async () => user);
  t.mock.method(HubPost, 'create', async data => {
    const post = new HubPost(data);
    await post.validate();
    post.populate = async () => post;
    records.push(post);
    return post;
  });
  t.mock.method(CmsAuditLog, 'create', async data => { audits.push(data); return data; });
  const matching = filter => records.filter(p =>
    (!filter.type || p.type === filter.type) &&
    (!filter.status || p.status === filter.status) &&
    (!filter.author || String(p.author) === String(filter.author)) &&
    (!filter._id || p.id === filter._id));
  t.mock.method(HubPost, 'countDocuments', async filter => matching(filter).length);
  t.mock.method(HubPost, 'find', filter => ({
    sort(){ return this; }, skip(){ return this; }, limit(){ return this; },
    async populate(){ return matching(filter); }
  }));
  t.mock.method(HubPost, 'findOne', filter => ({ async populate(){ return matching(filter)[0] || null; } }));

  const app = express();
  app.use(express.json());
  app.use('/api/cms/v1', cmsRoutes);
  app.use('/api/v1/hub', hubRoutes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const cmsPath = '/api/cms/v1/moderation/posts';
  const cmsHeaders = admin => ({ 'X-CMS-Authorization': 'Bearer ' + token(admin) });
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { code: response.status, payload: await response.json() };
  };
  const create = (body, headers) => call(cmsPath, { method: 'POST', body, headers });

  assert.equal((await create(story, {})).code, 401);
  assert.equal((await create(story, { Authorization: 'Bearer ' + userToken })).code, 401);
  assert.equal((await create(story, cmsHeaders(editor))).code, 403);
  assert.equal((await create(story, cmsHeaders(approver))).code, 403);
  const auth = cmsHeaders(cmsAdmin);
  for (const invalid of [
    { ...story, authorName: ' ' }, { ...story, body: ' ' },
    { ...story, status: 'published' }, { ...story, createdByCmsAdmin: cmsAdmin.id },
    { ...story, mediaUrl: 'javascript:alert(1)' },
    { type: 'tribute', title: 'Video', authorName: 'Contributor', durationSeconds: 30 },
    { type: 'tribute', title: 'Video', authorName: 'Contributor', mediaUrl: 'https://example.com/video.mp4', durationSeconds: 61 },
    { type: 'tribute', title: 'Video', authorName: 'Contributor', mediaUrl: 'https://example.com/video.mp4', durationSeconds: 0 }
  ]) assert.equal((await create(invalid, auth)).code, 422);
  assert.equal(records.length, 0);

  const created = await create(story, auth);
  assert.equal(created.code, 201);
  assert.equal(created.payload.data.status, 'published');
  assert.ok(created.payload.data.publishedAt);
  assert.equal(created.payload.data.author.name, 'Contributor');
  assert.equal(created.payload.data.createdByCmsAdmin, undefined);
  assert.equal(String(records[0].createdByCmsAdmin), cmsAdmin.id);
  assert.equal(audits[0].after.status, 'published');
  assert.equal(audits[0].admin, cmsAdmin.id);

  const tribute = await create({ type: 'tribute', title: 'Video', authorName: 'Another contributor', mediaUrl: 'https://example.com/video.mp4', durationSeconds: 60 }, cmsHeaders(publisher));
  assert.equal(tribute.code, 201);
  assert.equal(tribute.payload.data.status, 'published');

  const published = await call(cmsPath + '?status=published&type=story', { headers: auth });
  assert.equal(published.payload.data.items[0].author.name, 'Contributor');
  const feed = await call('/api/v1/hub?type=story');
  assert.equal(feed.payload.data.items[0].id, created.payload.data.id);
  assert.equal(feed.payload.data.items[0].author.name, 'Contributor');
  const detail = await call('/api/v1/hub/' + created.payload.data.id);
  assert.equal(detail.payload.data.author.name, 'Contributor');
  assert.equal(detail.payload.data.createdByCmsAdmin, undefined);

  // App submitter cannot request CMS publication, authorship, or source.
  const submitted = await call('/api/v1/hub', {
    method: 'POST', headers: { Authorization: 'Bearer ' + userToken },
    body: { ...story, status: 'published', source: 'cms', createdByCmsAdmin: cmsAdmin.id }
  });
  assert.equal(submitted.code, 201);
  assert.equal(submitted.payload.data.status, 'pending');
  assert.equal(submitted.payload.data.source, 'app');
  assert.equal(String(records[2].author), user.id);
  assert.equal(records[2].authorName, undefined);
  const pending = await call(cmsPath + '?status=pending', { headers: auth });
  assert.equal(pending.payload.data.items.length, 1);
  assert.equal(pending.payload.data.items[0].status, 'pending');
  const updatedFeed = await call('/api/v1/hub?type=story');
  assert.equal(updatedFeed.payload.data.items.length, 1);

  const mediaPath = '/api/cms/v1/moderation/media/';
  assert.equal((await call(mediaPath + 'story-image', { method: 'POST', headers: cmsHeaders(editor) })).code, 403);
  assert.equal((await call(mediaPath + 'unsupported', { method: 'POST', headers: auth })).code, 400);
  assert.equal((await call(mediaPath + 'story-image', { method: 'POST', headers: auth })).code, 400);
});
