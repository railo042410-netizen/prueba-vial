import { hashPassword, newSalt } from '../src/utils/teacherSecurity';

const password = process.argv[2];
if (!password) {
  console.error('Uso: node --import tsx scripts/hash-teacher-password.ts <contraseña>');
  process.exit(1);
}

const salt = newSalt();
const hash = await hashPassword(password, salt);
console.log(JSON.stringify({ salt, hash, note: 'Pega salt y hash en TEACHERS_JSON; no compartas la contraseña.' }, null, 2));
