/** Display the selected company's membership, never the legacy POS mode. */
export function companyRoleDisplay(role: string | undefined) {
  switch (role) {
    case 'owner': return { label: 'Propietario', badge: 'Propietario', initials: 'PR', elevated: true };
    case 'admin': return { label: 'Administrador de la empresa', badge: 'Admin', initials: 'AD', elevated: true };
    case 'doctor': return { label: 'Médico', badge: 'Médico', initials: 'MD', elevated: false };
    case 'cashier': return { label: 'Caja', badge: 'Caja', initials: 'CJ', elevated: false };
    case 'supervisor': return { label: 'Supervisor', badge: 'Supervisor', initials: 'SU', elevated: false };
    case 'auditor': return { label: 'Auditor', badge: 'Auditor', initials: 'AU', elevated: false };
    case 'accountant': return { label: 'Contador', badge: 'Contador', initials: 'CO', elevated: false };
    case 'collector': return { label: 'Cobranzas', badge: 'Cobranzas', initials: 'CB', elevated: false };
    default: return { label: 'Rol sin confirmar', badge: 'Sin confirmar', initials: '—', elevated: false };
  }
}
