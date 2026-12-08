import { Navigate, Route, Routes } from 'react-router-dom';
import AuthPage from './pages/AuthPage.jsx';
import Profile from './pages/Profile.jsx';
import Dashboard from './pages/Dashboard.jsx';
import ModulePage from './pages/ModulePage.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import DashboardLayout from './layouts/DashboardLayout.jsx';
export default function App() {
  return <Routes><Route path="/login" element={<AuthPage key="it-login" businessType="it"/>}/><Route path="/register" element={<AuthPage key="it-register" businessType="it" register/>}/><Route path="/retail/login" element={<AuthPage key="retail-login" businessType="retail"/>}/><Route path="/retail/register" element={<AuthPage key="retail-register" businessType="retail" register/>}/><Route element={<ProtectedRoute/>}><Route element={<DashboardLayout/>}><Route index element={<Dashboard/>}/><Route path="profile" element={<Profile/>}/><Route path="modules/:id" element={<ModulePage/>}/></Route></Route><Route path="*" element={<Navigate to="/" replace/>}/></Routes>;
}
