'use strict';

// Extrai do CHANGELOG.md a seção de uma versão, para usar como notas do release.
// Uso: node scripts/release-notes.js <versão> [arquivo-de-saída]

const fs = require('node:fs');
const path = require('node:path');

/**
 * Extrai do changelog as notas correspondentes a uma versão específica.
 *
 * @param {string} changelog Conteúdo completo do CHANGELOG.
 * @param {string} version Versão exata que deve ser localizada.
 * @returns {string | null} Notas da versão ou null quando não encontradas.
 */
function extractReleaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const escaped = version.replace(/\./g, '\\.');
  const start = lines.findIndex(line => new RegExp(`^## \\[?${escaped}\\]?(?:\\s|$)`).test(line));
  if (start < 0) return null;
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end).join('\n').trim();
  return body || null;
}

if (require.main === module) {
  const [version, output] = process.argv.slice(2);
  if (!version) {
    console.error('Uso: node scripts/release-notes.js <versão> [arquivo-de-saída]');
    process.exit(2);
  }
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  const notes = extractReleaseNotes(changelog, version);
  if (!notes) {
    console.error(`A versão ${version} não tem seção preenchida no CHANGELOG.md.`);
    process.exit(1);
  }
  if (output) fs.writeFileSync(output, `${notes}\n`);
  else process.stdout.write(`${notes}\n`);
}

module.exports = { extractReleaseNotes };
