// Endpoint serverless para la cuenta maestra y sus subcuentas en Vercel.
// Reutiliza exactamente el mismo router y middleware que el Express local.
import express from 'express';
import { createTeacherRouter } from '../server/teacherSecurity.ts';

const app = express();
app.use(express.json());
app.use('/api/teacher', createTeacherRouter());

export default async function handler(req: any, res: any): Promise<void> {
  await new Promise<void>((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    app(req, res, resolve);
  });
}
