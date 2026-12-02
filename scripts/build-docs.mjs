// 把 docs/*.md 轉成獨立的說明書網站（docs-site/dist），部署到自己的網址
import { marked } from 'marked';
import { mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs-site', 'dist');
const APP_URL = process.env.APP_URL || '';

const PAGES = [
  { src: 'SETUP.md', out: 'setup.html', title: '架設說明' },
  { src: 'GUIDE.md', out: 'guide.html', title: '使用說明' },
];
const LINKS = new Map([...PAGES.map((p) => [p.src, p.out]), ['ARCHITECTURE.md', 'https://github.com/antony910911/researchcanvas/blob/main/docs/ARCHITECTURE.md'], ['ROADMAP.md', 'https://github.com/antony910911/researchcanvas/blob/main/docs/ROADMAP.md']]);

// 與 GitHub 相同的標題錨點
const slug = (s) => s.trim().toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
marked.use({
  gfm: true,
  renderer: {
    heading({ tokens, depth, text }) {
      const id = slug(text.replace(/[`*_]/g, ''));
      return `<h${depth} id="${id}"><a class="anchor" href="#${id}">#</a>${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
    link({ href, title, tokens }) {
      const [file, hash] = href.split('#');
      const mapped = LINKS.get(file);
      const url = mapped ? mapped + (hash ? '#' + hash : '') : href;
      const ext = /^https?:/.test(url);
      return `<a href="${url}"${title ? ` title="${title}"` : ''}${ext ? ' target="_blank" rel="noreferrer"' : ''}>${this.parser.parseInline(tokens)}</a>`;
    },
  },
});

const CSS = `
:root{--bg:#f4f4f2;--surface:#fff;--sunken:#ececea;--border:#dddcd8;--text:#2b2b29;--text-2:#5f5e5a;--accent:#3a3a38;--link:#4b5f7a;--mark:#fff1b8}
@media (prefers-color-scheme:dark){:root{--bg:#1c1c1b;--surface:#252524;--sunken:#2f2f2d;--border:#3a3a38;--text:#e8e7e3;--text-2:#a9a8a3;--accent:#e8e7e3;--link:#9fb3cf}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.75 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--surface);border-bottom:1px solid var(--border)}
header .in{max-width:880px;margin:0 auto;padding:10px 16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
header .brand{font-weight:700;margin-right:auto;color:var(--text);text-decoration:none}
header a{color:var(--text-2);text-decoration:none;font-size:14px}header a.on{color:var(--text);font-weight:600}
header a.app{background:var(--accent);color:var(--bg);padding:4px 12px;border-radius:6px}
main{max-width:880px;margin:0 auto;padding:24px 16px 80px}
article{min-width:0;overflow-wrap:anywhere;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:8px 28px 28px}
@media (max-width:600px){article{padding:4px 16px 20px}}
h1{font-size:26px;margin:24px 0 8px}h2{font-size:20px;margin:40px 0 8px;padding-top:12px;border-top:1px solid var(--border)}h3{font-size:16px;margin:24px 0 4px}
h1,h2,h3{position:relative;scroll-margin-top:64px}.anchor{position:absolute;left:-18px;color:var(--border);text-decoration:none;opacity:0}h1:hover .anchor,h2:hover .anchor,h3:hover .anchor{opacity:1}
a{color:var(--link);overflow-wrap:anywhere}code{overflow-wrap:anywhere;background:var(--sunken);padding:1px 5px;border-radius:4px;font-size:.9em}
pre{max-width:100%;background:var(--sunken);padding:12px 14px;border-radius:8px;overflow-x:auto;line-height:1.5}pre code{background:none;padding:0;overflow-wrap:normal}
blockquote{margin:12px 0;padding:6px 14px;border-left:3px solid var(--border);color:var(--text-2);background:var(--bg);border-radius:0 6px 6px 0}
table{border-collapse:collapse;width:100%;display:block;overflow-x:auto;font-size:14px}th,td{border:1px solid var(--border);padding:6px 10px;text-align:left;vertical-align:top}th{background:var(--sunken)}
img{max-width:100%}hr{border:0;border-top:1px solid var(--border);margin:28px 0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:20px 0}
.card{display:block;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px;text-decoration:none;color:var(--text)}.card b{display:block;font-size:17px;margin-bottom:4px}.card span{color:var(--text-2);font-size:14px}
footer{text-align:center;color:var(--text-2);font-size:13px;margin-top:24px}`;

const page = (title, body, active) => `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}｜Research Canvas</title><link rel="icon" href="icon.svg"><style>${CSS}</style></head>
<body><header><div class="in"><a class="brand" href="index.html">Research Canvas 說明書</a>
${PAGES.map((p) => `<a href="${p.out}"${p.out === active ? ' class="on"' : ''}>${p.title}</a>`).join('')}
${APP_URL ? `<a class="app" href="${APP_URL}">開啟 App</a>` : ''}</div></header>
<main>${body}<footer>Research Canvas · <a href="https://github.com/antony910911/researchcanvas">GitHub</a></footer></main></body></html>`;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFileSync(join(root, 'public', 'icon.svg'), join(out, 'icon.svg'));
for (const p of PAGES) {
  let md = readFileSync(join(root, 'docs', p.src), 'utf8');
  if (APP_URL) md = md.replaceAll('https://researchcanvas.<你的子網域>.workers.dev', APP_URL.replace(/\/$/, ''));
  writeFileSync(join(out, p.out), page(p.title, `<article>${marked.parse(md)}</article>`, p.out));
}
const index = `<article><h1>Research Canvas 說明書</h1>
<p>AI 證據導向研究工作台：建立可控的文獻池，在白板上用便利貼提問，每個答案都連回原文證據；也能把 ChatGPT 對話匯入逐條查證。</p>
<div class="cards">
<a class="card" href="setup.html"><b>架設說明</b><span>部署到 Cloudflare、跨裝置同步、安裝到 iPad／Mac／Windows、設定 Gemini 與 Ollama</span></a>
<a class="card" href="guide.html"><b>使用說明</b><span>從建立文獻池、白板提問、證據追溯，到查證 ChatGPT 對話與匯出</span></a>
${APP_URL ? `<a class="card" href="${APP_URL}"><b>開啟 App →</b><span>${APP_URL}</span></a>` : ''}
</div></article>`;
writeFileSync(join(out, 'index.html'), page('首頁', index, ''));
writeFileSync(join(out, '404.html'), page('找不到頁面', '<article><h1>找不到頁面</h1><p><a href="index.html">回說明書首頁</a></p></article>', ''));
console.log(`docs site → ${out}${APP_URL ? `（App：${APP_URL}）` : ''}`);
