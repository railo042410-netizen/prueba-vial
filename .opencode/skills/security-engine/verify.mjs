import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const files = [
  '.opencode/skills/security-engine/SKILL.md',
  '.opencode/skills/security-engine/CHECKLIST.md',
];
const contents = new Map();
let failed = 0;

for (const file of files) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) {
    console.error(`✗ falta ${file}`);
    failed++;
    continue;
  }
  contents.set(file, fs.readFileSync(full, 'utf8'));
  console.log(`✓ ${file}`);
}

const skill = contents.get('.opencode/skills/security-engine/SKILL.md') || '';
const checklist = contents.get('.opencode/skills/security-engine/CHECKLIST.md') || '';

const patterns = [
  ['esquema: identidad/sesion', /Token HMAC|HMAC-SHA256|PBKDF2/.test(skill)],
  ['esquema: expiracion/jti', /exp|iat|jti/.test(skill)],
  ['esquema: rate limit', /Rate limit/.test(skill)],
  ['esquema: RBAC', /requireTeacher|requireMaster/.test(skill)],
  ['esquema: auditoria encadenada', /hash.*prevHash|audit chain/i.test(skill)],
  ['esquema: install grant', /install[\/_]grant|Install grant/i.test(skill)],
  ['checklist: identidad', /Identidad y sesión/.test(checklist)],
  ['checklist: autorizacion', /Autorizaci/i.test(checklist)],
  ['checklist: subcuentas', /Subcuentas/.test(checklist)],
];

for (const [name, ok] of patterns) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) failed++;
}

process.exit(failed ? 1 : 0);
