// Maintain the existing populated author shape for app and CMS responses.
// CMS submissions have a public display name, not a fabricated User account.
export function withHubAuthor(post) {
  const value = post.toObject ? post.toObject() : post;
  const { createdByCmsAdmin, ...data } = value;
  if (data.source !== 'cms') return data;
  return { ...data, author: { name: data.authorName, profileImage: null } };
}
