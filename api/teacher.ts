// Endpoint serverless para la cuenta maestra y sus subcuentas en Vercel.
// Vercel acepta una app de Express como handler (req, res).
import express from 'express';
import { createTeacherRouter } from '../server/teacherSecurity.ts';

const app = express();
app.use(express.json());
app.use('/api/teacher', createTeacherRouter());

export default app;
