// Screenshot key screens on an iPhone-sized viewport. usage: node shots.mjs BASE OUTDIR [scriptId]
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
const BASE = process.argv[2], OUT = process.argv[3], SID = process.argv[4] || 'wusuo';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ proxy: (() => { const u = new URL(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy); return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }; })(), args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
await ctx.route(/fonts\.(loli\.net|gstatic|googleapis)/, r => r.abort());
const page = await ctx.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message));
import { writeFileSync } from 'fs';
let cdp;
const shot = async (n) => { cdp = cdp || await ctx.newCDPSession(page); const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(r.data, 'base64')); console.log('shot', n); };
const S = () => page.evaluate(() => window.__S && window.__S());

await page.goto(BASE + '/', { waitUntil: 'networkidle' });
await sleep(1500); await shot('01-home');
await page.click(`.s-card[data-id="${SID}"]`); await sleep(700);
await page.click('#h-inc'); await sleep(200); await page.click('#h-dec');
await page.click('#fast-sw'); await sleep(400); await shot('02-create');
await page.click('#create-go');
await page.waitForURL(/room=/); await sleep(1500);
await page.fill('#nick', '小王'); await page.click('#nick-btn'); await sleep(1500);
await shot('03-lobby');
await page.click('#start-btn'); await sleep(1500);
await shot('04-draw');
await page.click('.flip:not(.taken)'); await sleep(3500);
await shot('05-card');
await sleep(2000);
await page.waitForFunction(() => window.__S && window.__S().phase === 'act1', null, { timeout: 20000 });
await sleep(3000); await shot('06-script');
await page.click('#ready-btn');
await page.waitForFunction(() => window.__S().phase === 'intro', null, { timeout: 20000 });
await page.click('[data-tab=chat]');
// introduce when it's my turn
for (let i = 0; i < 120; i++) {
  const s = await S();
  if (s.phase !== 'intro') break;
  if (s.intro && s.intro.order[s.intro.idx] === s.me.seat && !(await page.evaluate(() => window._i))) {
    await page.evaluate(() => window._i = 1);
    await page.fill('#msg', '我是' + s.myChar.name + '，今晚我一直在楼下，什么也没看到。'); await page.click('#send');
  }
  await sleep(1000);
}
await sleep(12000);
await shot('07-chat');
const ai = (await S()).players.find(p => p.isAI);
await page.click('[data-tab=people]'); await sleep(600); await shot('08-people');
await page.click(`[data-pm="${ai.seat}"]`); await sleep(500);
await page.fill('#msg', '我们私下聊聊，你十点半在哪？'); await page.click('#send');
await sleep(9000); await shot('09-pm');
await page.click('#force-btn').catch(() => {});
page.on('dialog', d => d.accept());
await page.click('#force-btn'); await sleep(2500);
await page.waitForFunction(() => window.__S().phase === 'search1', null, { timeout: 20000 });
await sleep(2600);
await page.click('.loc:not(.none)'); await sleep(1200); await shot('10-clue-found');
await page.click('#keep'); await sleep(8000); await shot('11-clues');
for (const ph of ['act2', 'search2', 'discuss2', 'vote']) {
  await page.click('#force-btn'); await page.waitForFunction((p) => window.__S().phase === p, ph, { timeout: 20000 }); await sleep(1200);
}
await sleep(2000);
const me = (await S()).myChar.id;
const cid = (await S()).script.characters.find(c => c.id !== me).id;
await page.click(`.vcard[data-c="${cid}"]`); await sleep(500); await shot('12-vote');
await page.click('#vote-go');
await page.waitForFunction(() => window.__S().phase === 'reveal', null, { timeout: 90000 });
await sleep(4500); await shot('13-reveal');
await page.evaluate(() => document.querySelector('#v-reveal').scrollTo(0, 900)); await sleep(3000); await shot('14-reveal-2');
// desktop
await page.setViewportSize({ width: 1280, height: 800 }); cdp = null;
await page.goto(BASE + '/'); await sleep(1500); await shot('15-desktop-home');
await browser.close();
