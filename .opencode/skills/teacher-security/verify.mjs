import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const files = [
  '.opencode/skills/teacher-security/SKILL.md',
  '.opencode/skills/teacher-security/CHECKLIST.md',
  'src/utils/teacherSecurity.ts',
  'server/teacherSecurity.ts',
  'src/components/TeacherGate.tsx',
  'src/utils/installGuard.ts',
  'tests/teacherSecurity.test.ts',
  'SECURITY_TEACHER.md',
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

const server = contents.get('server/teacherSecurity.ts') || '';
const app = contents.get('src/App.tsx') || fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
const sync = contents.get('src/utils/syncChannel.ts') || fs.readFileSync(path.join(root, 'src/utils/syncChannel.ts'), 'utf8');

const patterns = [
  ['middleware RBAC', /requireTeacher/.test(server) && /requireRoomOwnership/.test(server)],
  ['rate limit login', /loginLimiter/.test(server)],
  ['auditoría encadenada', /sealAudit|prevHash/.test(server)],
  ['PIN seguro', /generateRoomPin/.test(server)],
  ['gate en la app', /TeacherGate/.test(app)],
  ['token en eventos', /teacherSessionToken/.test(sync)],
  ['gate de instalación', /authorizeInstall/.test(contents.get('src/utils/installGuard.ts') || '')],
  ['grant firmado en servidor', /install\/grant/.test(server) && /signPayload/.test(server)],
  ['grant público en HTML', /__VIAL_INSTALL_GRANT__/.test(contents.get('src/utils/generateSingleHtml.ts') || fs.readFileSync(path.join(root, 'src/utils/generateSingleHtml.ts'), 'utf8'))],
  ['subcuentas con requireMaster', /subaccounts/.test(server) && /requireMaster/.test(server)],
  ['UI de subcuentas', fs.existsSync(path.join(root, 'src/components/SubaccountsPanel.tsx'))],
];
for (const [name, ok] of patterns) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) failed++;
}

process.exit(failed ? 1 : 0);
