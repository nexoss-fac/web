import type {NavigationTab} from '../components/Navbar';

export function allowsLexxWorkspace(tab:NavigationTab):boolean{
 // Health and Reception contain clinical workflows. The company's
 // commercial and administrative workspaces keep their existing tools.
 return tab!=='health'&&tab!=='clinicBilling';
}
