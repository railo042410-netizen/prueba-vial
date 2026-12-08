// Compliance Gate aplicado a la descarga/instalación en un dispositivo nuevo.
// Con backend: exige sesión docente, emite un grant público firmado y audita.
// Sin backend (Vercel estático): bloquea la UI con el código local y avisa.
import {
  sealAudit,
  sha256Hex,
  type AuditRecord,
  type InstallGrant,
  type InstallScope,
} from './teacherSecurity';

const DEVICE_KEY = 'vial_teacher_device_id';
const TOKEN_KEY = 'vial_teacher_token';
const LOCAL_HASH_KEY = 'vial_teacher_local_hash';
const LOCAL_AUDIT_KEY = 'vial_teacher_install_audit';

export interface InstallAuthorization {
  local: boolean;
  deviceId: string;
  grant?: InstallGrant;
  token?: string;
}

export function getInstallDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'unknown-device';
  }
}

export async function backendAvailable(): Promise<boolean> {
  try {
    const res = await fetch('/api/teacher/me');
    const type = res.headers.get('content-type') || '';
    if (!type.includes('application/json')) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data && 'error' in data);
  } catch {
    return false;
  }
}

async function readLocalAudit(): Promise<AuditRecord[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_AUDIT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendLocalAudit(
  teacherId: string,
  action: string,
  result: 'permitido' | 'denegado',
  detail: string
) {
  const list = await readLocalAudit();
  const prev = list[list.length - 1]?.hash || null;
  const entry = await sealAudit(
    { at: Date.now(), teacherId, roomId: 'local', action, result, detail },
    prev
  );
  list.push(entry);
  try {
    localStorage.setItem(LOCAL_AUDIT_KEY, JSON.stringify(list.slice(-200)));
  } catch {
    // best effort
  }
}

export async function verifyLocalInstallAudit(): Promise<boolean> {
  const list = await readLocalAudit();
  for (let i = 0; i < list.length; i++) {
    const expectedPrev = i === 0 ? null : list[i - 1].hash || null;
    const expected = await sha256Hex(
      `${expectedPrev || ''}|${list[i].at}|${list[i].teacherId}|${list[i].roomId}|${list[i].action}|${list[i].result}|${list[i].detail}`
    );
    if (list[i].prevHash !== expectedPrev || list[i].hash !== expected) return false;
  }
  return true;
}

export async function authorizeInstall(scope: InstallScope): Promise<InstallAuthorization> {
  const deviceId = getInstallDeviceId();
  const action = `install.${scope}`;

  if (await backendAvailable()) {
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (!token) {
      await appendLocalAudit('anónimo', action, 'denegado', 'sin_sesion_docente');
      throw new Error('Debes iniciar sesión como docente antes de instalar o descargar la app.');
    }
    try {
      const res = await fetch('/api/teacher/install/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ scope, deviceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const reason = data.error === 'rate_limited' ? 'rate_limited' : 'grant_denegado';
        await appendLocalAudit('sesion-docente', action, 'denegado', reason);
        throw new Error(
          reason === 'rate_limited'
            ? 'Demasiadas descargas. Espera un minuto antes de intentarlo.'
            : 'El servidor no autorizó la descarga en este dispositivo.'
        );
      }
      await appendLocalAudit(data.grant?.teacherId || 'docente', action, 'permitido', deviceId);
      return { local: false, deviceId, grant: data.grant, token: data.token };
    } catch (err) {
      if (err instanceof Error && err.message.includes('descarga')) throw err;
      await appendLocalAudit('sesion-docente', action, 'denegado', 'error_servidor');
      throw new Error('No se pudo verificar la autorización de instalación.');
    }
  }

  const localHash = localStorage.getItem(LOCAL_HASH_KEY);
  if (!localHash) {
    await appendLocalAudit('anónimo', action, 'denegado', 'sin_gate_local');
    throw new Error('Completa el acceso docente antes de instalar o descargar la app.');
  }
  await appendLocalAudit(localHash, action, 'permitido', `${deviceId} · modo_estatico`);
  return { local: true, deviceId };
}
