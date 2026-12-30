import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown } from './clip.js';

test('htmlToMarkdown converts headings, formatting, links, code blocks, lists, and tables while stripping scripts', () => {
  const html = `
    <article>
      <script>alert("xss")</script>
      <nav>Menu</nav>
      <h1>Title</h1>
      <p>Hello <b>world</b> and <em>friends</em> with <a href="https://example.com">link</a>.</p>
      <ul><li>One</li><li>Two</li></ul>
      <pre><code class="language-js">const x = 1;</code></pre>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
    </article>
  `;
  const md = htmlToMarkdown(html);
  assert.doesNotMatch(md, /alert\(/);
  assert.doesNotMatch(md, /Menu/);
  assert.match(md, /# Title/);
  assert.match(md, /\*\*world\*\*/);
  assert.match(md, /\*friends\*/);
  assert.match(md, /\[link\]\(https:\/\/example\.com\)/);
  assert.match(md, /- One/);
  assert.match(md, /```js\nconst x = 1;\n```/);
  assert.match(md, /\| A \| B \|/);
  assert.match(md, /\| 1 \| 2 \|/);
});

test('htmlToMarkdown avoids double entity decoding, bounds numeric entities, and preserves apostrophes in attrs', () => {
  const md = htmlToMarkdown('<p>&amp;lt;script&amp;gt; &#99999999; <a href="https://en.wikipedia.org/wiki/O\'Reilly">O\'Reilly</a> <img src="https://example.com/a.png" alt="It\'s fine"></p>');
  assert.match(md, /&lt;script&gt;/);
  assert.doesNotMatch(md, /<script>/);
  assert.match(md, /\[O'Reilly\]\(https:\/\/en\.wikipedia\.org\/wiki\/O'Reilly\)/);
  assert.match(md, /!\[It's fine\]\(https:\/\/example\.com\/a\.png\)/);
});
