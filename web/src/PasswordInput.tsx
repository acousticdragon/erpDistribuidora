import { InputHTMLAttributes, useState } from 'react';

/** Campo de contraseña con botón para ver lo que se escribe. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
    <input {...props} type={show ? 'text' : 'password'} style={{ flex: 1, minWidth: 0, ...props.style }} />
    <button type="button" className="btn ghost" onClick={() => setShow(!show)} aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'} style={{ whiteSpace: 'nowrap' }}>{show ? 'Ocultar' : 'Ver'}</button>
  </span>;
}
