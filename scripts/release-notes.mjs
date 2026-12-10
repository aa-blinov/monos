import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Return the Markdown body under the exact `## <version>` heading in a Keep a Changelog file. */
export function extractReleaseNotes(changelog, tag) {
  const version = String(tag || '').trim().replace(/^v/, '');
  if (!version) throw new Error('A release tag is required');
  const lines = String(changelog || '').split(/\r?\n/);
  const heading = new RegExp(`^##\\s+\\[?${escapeRegExp(version)}\\]?(?:\\s+[—-]\\s+.*)?$`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) throw new Error(`CHANGELOG.md has no entry for ${version}`);

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) {
      end = index;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  if (!body) throw new Error(`CHANGELOG.md entry for ${version} is empty`);
  return `${body}\n`;
}

function main() {
  const [file = 'CHANGELOG.md', tag] = process.argv.slice(2);
  if (!tag) throw new Error('Usage: node scripts/release-notes.mjs [CHANGELOG.md] <tag>');
  const changelog = fs.readFileSync(path.resolve(file), 'utf8');
  process.stdout.write(extractReleaseNotes(changelog, tag));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
