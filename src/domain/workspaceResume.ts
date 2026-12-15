import type { NavigationTab } from '../components/Navbar';

const key = 'nexoss_resume_workspace_v1';
const modules = new Set<string>(['pos','clinicBilling','health','inventory','credit','layaways','reports','cash',
  'expenses','conciliacion','contabilidad','inventoryReport','fiscal','production','admin','firmaContable','collections','shelfVisits']);
type Resume = {uid:string;companyId:string;tab:NavigationTab};

export function readWorkspaceResume(uid: string): Resume | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    return data?.uid === uid && typeof data.companyId === 'string' && data.companyId &&
      modules.has(data.tab) ? data : null;
  } catch { return null; }
}
export function rememberWorkspace(uid: string, companyId: string, tab: NavigationTab): void {
  if (!uid || !companyId || !modules.has(tab)) return;
  try { sessionStorage.setItem(key,JSON.stringify({uid,companyId,tab})); } catch { /* storage may be blocked */ }
}
export function clearWorkspaceResume(): void {
  try { sessionStorage.removeItem(key); } catch { /* storage may be blocked */ }
}

export function workspaceStartTab(
  industry: string, role: string, companyName: string, browserRole: string, requested?: NavigationTab,
): NavigationTab {
  const health=industry==='health';
  const admin=role==='owner'||role==='admin';
  const makd=companyName.toLowerCase().includes('makd');
  const manufacturing=industry==='manufacturing'||industry==='food_manufacturing';
  if (role==='collector') return !makd && !health ? (requested==='shelfVisits' ? requested : 'collections') : 'pos';
  if (health && role==='doctor') return 'health';
  if (health && role==='cashier') return requested==='pos' ? 'pos' : 'clinicBilling';
  if (role==='cashier'||browserRole==='cajera') return !health && requested==='fiscal' ? 'fiscal' : 'pos';
  const fallback=health && admin ? 'health' : 'pos';
  if (!requested || !modules.has(requested)) return fallback;
  if (health) return admin && ['health','clinicBilling','admin','contabilidad','fiscal','pos','inventory','reports'].includes(requested) ? requested : fallback;
  if (['health','clinicBilling'].includes(requested)) return fallback;
  if ((requested==='credit'||requested==='admin')&&!admin) return fallback;
  if (requested==='production'&&(!admin||!manufacturing)) return fallback;
  if (requested==='firmaContable'&&(!admin||makd)) return fallback;
  if ((requested==='layaways'||requested==='collections')&&makd) return fallback;
  if (requested==='contabilidad'&&browserRole!=='admin') return fallback;
  return requested;
}
