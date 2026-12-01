import { useEffect, useState } from 'react';
import { get, post } from './api';
import { PasswordInput } from './PasswordInput';
import { Btn, Field, Modal, useAction } from './ui';

/** Recuperar el acceso desde la misma computadora donde corre el sistema: elegir el usuario, cambiarle la clave y/o el nombre. Sin mails ni archivos .bat. */
export function LocalRecovery({ initialUser, onClose, onDone }: { initialUser?: string; onClose: () => void; onDone: (username: string, password?: string) => void }) {
  const [list, setList] = useState<{ username: string; fullName: string; active: boolean }[] | null>(null); const [err, setErr] = useState('');
  const [sel, setSel] = useState(''); const [password, setPassword] = useState(''); const [newUsername, setNewUsername] = useState(''); const [fullName, setFullName] = useState(''); const { run, busy } = useAction();
  useEffect(() => { get('/auth/local/users').then((l: any[]) => { setList(l); const m = l.find((x) => x.username === (initialUser ?? '').trim().toLowerCase()); setSel(m?.username ?? l[0]?.username ?? ''); }).catch((e: any) => setErr(e?.message ?? 'No se pudo cargar la lista')); }, []);
  const cur = list?.find((x) => x.username === sel);
  const nothing = !password && !newUsername.trim() && !fullName.trim();
  return <Modal title="Restablecer acceso" onClose={onClose}>
    {err ? <p className="alert">{err}</p> : !list ? <p className="muted">Cargando usuarios…</p> : <>
      <p className="muted">Estás en la computadora donde corre el sistema, así que podés cambiar el acceso sin código ni mail. Completá solo lo que quieras cambiar.</p>
      <Field label="Usuario"><select value={sel} onChange={(e) => setSel(e.target.value)}>{list.map((u) => <option key={u.username} value={u.username}>{u.username} — {u.fullName}{u.active ? '' : ' (inactivo)'}</option>)}</select></Field>
      <Field label="Contraseña nueva" hint="Mínimo 4 caracteres. Si la dejás vacía, no se cambia. Al cambiarla, el usuario se reactiva y se desbloquea."><PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
      <Field label="Nombre de usuario nuevo (con el que se ingresa)" hint="Opcional, sin espacios."><input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} autoCapitalize="none" placeholder={cur?.username} /></Field>
      <Field label="Nombre completo nuevo (el que se muestra)" hint="Opcional."><input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder={cur?.fullName} /></Field>
      <Btn disabled={busy || !sel || nothing || (!!password && password.length < 4)} onClick={async () => {
        const r = await run(() => post('/auth/local/update', { username: sel, password: password || undefined, newUsername: newUsername.trim() || undefined, fullName: fullName.trim() || undefined }), 'Listo: ya podés ingresar con los datos nuevos');
        if (r) onDone(r.username, password || undefined);
      }}>Guardar cambios</Btn></>}
  </Modal>;
}
