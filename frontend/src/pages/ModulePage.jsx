import Reports from './Reports.jsx';
import { Notifications, ActivityHistory } from './Activity.jsx';
import { Invoices, Analytics } from './Finance.jsx';
import { Vendors, PurchaseOrders } from './Sourcing.jsx';
import PurchaseRequests from './PurchaseRequests.jsx';
import ApprovalSettings from './ApprovalSettings.jsx';
import Departments from './Departments.jsx';
import Employees from './Employees.jsx';
import Budgets from './Budgets.jsx';
import RetailStores from './RetailStores.jsx';
import RetailProducts from './RetailProducts.jsx';
import RetailTeam from './RetailTeam.jsx';
import RetailPurchaseOrders from './RetailPurchaseOrders.jsx';
import RetailReceiving from './RetailReceiving.jsx';
import RetailQuickReceiving from './RetailQuickReceiving.jsx';
import RetailPos from './RetailPos.jsx';
import RetailSalesHistory from './RetailSalesHistory.jsx';
import RetailCustomers from './RetailCustomers.jsx';
import RetailInventory from './RetailInventory.jsx';
import RetailMovements from './RetailMovements.jsx';
import RetailReplenishment from './RetailReplenishment.jsx';
import RetailReports from './RetailReports.jsx';
import { Link, Navigate, useParams } from 'react-router-dom';
import { modulesList, canAccessModule, resolveBusinessType, retailModuleStages } from '../config/modules.js';
import { useAuth } from '../hooks/useAuth.js';
export default function ModulePage() {
  const { id } = useParams();
  const { session } = useAuth();
  const businessType = resolveBusinessType(session?.organization?.businessType);
  if (!canAccessModule(session?.user?.role, id, businessType)) return <Navigate to="/" replace/>;
  if (id === 'notifications') return <Notifications/>;
  if (id === 'activity') return <ActivityHistory/>;
  if (businessType === 'retail') {
    if (id === 'stores') return <RetailStores/>;
    if (id === 'retail-employees') return <RetailTeam/>;
    if (id === 'products') return <RetailProducts/>;
    if (id === 'vendors') return <Vendors apiBase="/retail/vendors" ordersPath="/modules/quick-receive" nextLabel="Receive stock from suppliers →"/>;
    if (id === 'retail-orders') return <RetailPurchaseOrders/>;
    if (id === 'receiving') return <RetailReceiving/>;
    if (id === 'quick-receive') return <RetailQuickReceiving/>;
    if (id === 'pos') return <RetailPos/>;
    if (id === 'sales') return <RetailSalesHistory/>;
    if (id === 'customers') return <RetailCustomers/>;
    if (id === 'inventory') return <RetailInventory/>;
    if (id === 'movements') return <RetailMovements/>;
    if (id === 'replenishment') return <RetailReplenishment/>;
    if (id === 'retail-reports') return <RetailReports/>;
  }
  if (businessType === 'it') {
    if (id === 'departments') return <Departments/>;
    if (id === 'employees') return <Employees/>;
    if (id === 'budgets') return <Budgets/>;
    if (id === 'requests') return <PurchaseRequests key="requests"/>;
    if (id === 'approvals') return <PurchaseRequests key="approvals" approvals/>;
    if (id === 'vendors') return <Vendors/>;
    if (id === 'orders') return <PurchaseOrders/>;
    if (id === 'invoices') return <Invoices/>;
    if (id === 'analytics') return <Analytics/>;
    if (id === 'reports') return <Reports/>;
    if (id === 'settings') return <ApprovalSettings/>;
  }
  const module = modulesList(businessType).find(m => m[0] === id);
  if (!module) return <section className="content"><h1>Page not found</h1><Link to="/">Back to overview</Link></section>;
  const stageLabel = businessType === 'retail' ? retailModuleStages[id] : null;
  return <section className="content page-enter"><span className="eyebrow">{stageLabel ? `RETAIL ROADMAP · ${stageLabel.toUpperCase()}` : 'PLANNED MODULE'}</span><h1>{module[1]}</h1><article className="panel"><h2>{module[2]}</h2><p>{stageLabel ? `This retail module is scheduled for ${stageLabel}. Backend schemas, store-scoped permissions and interactive workflows will be activated in that stage.` : 'This route is a placeholder. The business logic and database endpoints will be added in the next development steps.'}</p><div className="quick-links"><Link to="/">Return to overview →</Link></div></article></section>;
}
