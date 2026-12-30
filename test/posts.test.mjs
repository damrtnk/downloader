// A profile's latest posts, read from the links on its page (no app, a stand-in for its page).
import assert from 'node:assert/strict';
import { listPosts, pagesOf, postsIn } from '../src/posts.js';

export async function run() {
  const results = [];
  const check = async (name, fn) => {
    await fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  // pages: address -> what the page is: where it really ends (at), its links, by how often it was read
  const stand = (pages) => {
    let now = '';
    let reads = 0;
    const opened = [];
    const api = {
      opened,
      openPage: async (u) => ((now = u), (reads = 0), opened.push(u)),
      view: { webContents: { getURL: () => pages[now]?.at ?? now, executeJavaScript: async (js) => {
        if (js.includes('set_eom')) return pages[now].answer?.() ?? false;
        if (js.includes('a[href]')) return pages[now]?.links?.(reads++) ?? [];
      } } },
    };
    return api;
  };

  await check('YouTube: the channel opens on its videos, each once, other links left out', () => {
    assert.deepEqual(pagesOf('youtube.com/@a'), ['https://youtube.com/@a/videos', 'https://youtube.com/@a/shorts']);
    assert.deepEqual(postsIn(['/watch?v=aaaaaaaaaaa&t=3', '/watch?v=aaaaaaaaaaa', '/shorts/bbbbbbbbbbb', '/feed', 'https://evil.test/watch?v=ccccccccccc'], 'https://www.youtube.com/@a/videos'), ['https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://www.youtube.com/shorts/bbbbbbbbbbb']);
  });
  await check('Instagram and TikTok: newest first, a pinned old one does not lead; photos left out', () => {
    assert.deepEqual(postsIn(['/n/reel/Chunk8-jurw/', '/n/reel/Dhk-vfAMfJD/', '/n/p/DhkAAAAAAAA/', '/n/reel/DhgTJxnxE_f/'], 'https://www.instagram.com/n/reels/').map((u) => u.split('/').at(-1)), ['Dhk-vfAMfJD', 'DhgTJxnxE_f', 'Chunk8-jurw']);
    assert.deepEqual(postsIn(['/@n/video/99', '/@n/video/7047596209028074758'], 'https://www.tiktok.com/@n').map((u) => u.split('/').at(-1)), ['7047596209028074758', '99']);
  });
  await check('scrolls until it has enough, and keeps rows the page has dropped', async () => {
    const api = stand({ 'https://x.com/n': { links: (i) => [`/n/status/${100 - i}`] } });
    assert.deepEqual((await listPosts(api, 'https://x.com/n', { count: 3 })).posts, ['https://x.com/n/status/100', 'https://x.com/n/status/99', 'https://x.com/n/status/98']);
  });
  await check("YouTube's cookie question is answered with a no, once", async () => {
    const page = { at: 'https://consent.youtube.com/m', links: () => ['/watch?v=aaaaaaaaaaa'], answer: () => ((page.at = undefined), true) };
    assert.equal((await listPosts(stand({ 'https://www.youtube.com/@a/videos': page }), 'https://www.youtube.com/@a', { count: 1 })).posts.length, 1);
    await assert.rejects(listPosts(stand({ 'https://www.youtube.com/@a/videos': { at: 'https://consent.youtube.com/m', answer: () => true } }), 'https://www.youtube.com/@a'), /cookies first/);
  });
  await check('a login wall and an unknown site say so', async () => {
    await assert.rejects(listPosts(stand({ 'https://www.instagram.com/n/reels/': { at: 'https://www.instagram.com/accounts/login/' } }), 'https://www.instagram.com/n'), /logged in/);
    await assert.rejects(listPosts(stand({}), 'https://example.com/n'), /not supported/);
  });
  return results;
}
